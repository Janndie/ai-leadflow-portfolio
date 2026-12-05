import "dotenv/config";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { embedText, EmbeddingError, EMBEDDING_MODEL } from "./rag-embedding.js";
import { EVALUATION_CASES, summarizeEvaluation, type EvaluationResult } from "./rag-evaluation.js";

const thresholds = [0.60, 0.65, 0.66, 0.67, 0.68, 0.69, 0.70, 0.72, 0.75];
type Mode = "semantic" | "hybrid";
type SearchRow = { threshold: number; semantic: string[]; hybrid: string[] };

const sql = `
SELECT t.threshold,
  ARRAY(
    SELECT s.document_id
    FROM leadflow_knowledge.search_demo_knowledge($1::jsonb, 5, t.threshold)
    WITH ORDINALITY AS s
    ORDER BY s.ordinality
  ) AS semantic,
  ARRAY(
    SELECT h.document_id
    FROM leadflow_knowledge.hybrid_demo_search($2::text, $1::jsonb, 5, t.threshold)
    WITH ORDINALITY AS h
    ORDER BY h.ordinality
  ) AS hybrid
FROM unnest($3::double precision[]) AS t(threshold)
ORDER BY t.threshold
`;

async function main() {
  if (process.env.RAG_ENABLED !== "true") {
    console.log("RAG calibration disabled");
    return;
  }
  if (process.env.RAG_SYNTHETIC_DATA_ONLY !== "true") throw new Error("RAG_CONFIGURATION_ERROR");
  const user = process.env.RAG_DB_USER;
  const password = process.env.RAG_DB_PASSWORD;
  const apiKey = process.env.RAG_GEMINI_API_KEY;
  if (!user || !/^ai_leadflow_worker(?:\.[a-z0-9]+)?$/.test(user) ||
      !password || !apiKey?.trim() || !process.env.DB_HOST || !process.env.DB_NAME) {
    throw new Error("RAG_CONFIGURATION_ERROR");
  }
  const ca = process.env.DB_CA_CERT?.trim().replace(/\\n/g, "\n");
  const pool = new pg.Pool({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT ?? 5432),
    database: process.env.DB_NAME, user, password,
    ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) },
    max: 1, connectionTimeoutMillis: 10_000, query_timeout: 30_000,
  });
  pool.on("error", () => { console.error("RAG_DB_CONNECTION_ERROR"); process.exitCode = 1; });

  const groups = new Map(thresholds.map(t => [t, {
    semantic: [] as EvaluationResult[], hybrid: [] as EvaluationResult[],
  }]));
  try {
    const identity = await pool.query<{ connected_role: string }>("SELECT current_user AS connected_role");
    if (identity.rows[0]?.connected_role !== "ai_leadflow_worker") throw new Error("RAG_ROLE_MISMATCH");

    for (const [index, item] of EVALUATION_CASES.entries()) {
      if (index) await sleep(2000);
      const vector = JSON.stringify(await embedText(apiKey, item.query, "RETRIEVAL_QUERY"));
      const result = await pool.query<SearchRow>(sql, [vector, item.query, thresholds]);
      if (result.rows.length !== thresholds.length ||
          new Set(result.rows.map(row => row.threshold)).size !== thresholds.length) {
        throw new Error("INVALID_CALIBRATION_RESULT");
      }
      for (const row of result.rows) {
        const group = groups.get(row.threshold);
        if (!group || !Array.isArray(row.semantic) || !Array.isArray(row.hybrid)) {
          throw new Error("INVALID_CALIBRATION_RESULT");
        }
        for (const mode of ["semantic", "hybrid"] as const) {
          group[mode].push({
            id: item.id, relevant: item.relevant, ranked: row[mode],
            // Batched SQL does not measure each algorithm separately.
            // Latency is omitted from the calibration report.
            latencyMs: 0,
          });
        }
      }
      console.log("Calibration case:", index + 1, "/", EVALUATION_CASES.length);
    }

    function report(mode: Mode, cases: EvaluationResult[]) {
      const { mean_search_latency_ms: _unused, ...metrics } = summarizeEvaluation(cases);
      return {
        mode, ...metrics,
        false_positive_cases: cases.filter(c => !c.relevant.length && c.ranked.length).map(c => c.id),
        missed_top3_cases: cases.filter(c => c.relevant.length &&
          ![...new Set(c.ranked)].slice(0, 3).some(id => c.relevant.includes(id))).map(c => c.id),
        incomplete_recall_cases: cases.filter(c => c.relevant.length &&
          !c.relevant.every(id => [...new Set(c.ranked)].slice(0, 5).includes(id))).map(c => c.id),
      };
    }

    console.log(JSON.stringify({
      model: EMBEDDING_MODEL,
      corpus: "synthetic-10-documents",
      split: "calibration-only-not-held-out",
      embedding_requests: EVALUATION_CASES.length,
      results: thresholds.map(threshold => {
        const group = groups.get(threshold)!;
        return { threshold, semantic: report("semantic", group.semantic), hybrid: report("hybrid", group.hybrid) };
      }),
    }, null, 2));
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error("RAG_CALIBRATION_FAILED", error instanceof EmbeddingError ? error.code : "INTERNAL_ERROR");
  process.exitCode = 1;
});
