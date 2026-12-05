import "dotenv/config";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { embedText, EmbeddingError, EMBEDDING_MODEL } from "./rag-embedding.js";
import { EVALUATION_CASES, summarizeEvaluation, type EvaluationResult } from "./rag-evaluation.js";

import { HOLDOUT_CASES } from "./rag-holdout.js";

const args = process.argv.slice(2);
const holdout = args.includes("--holdout");
const publish = args.includes("--publish-observability");
const cases = holdout ? HOLDOUT_CASES : EVALUATION_CASES;
const THRESHOLD = publish ? 0.60 : holdout ? 0.68 : 0.65;
const LIMIT = 5;

async function main() {
  if (new Set(args).size !== args.length || args.some(arg => arg !== "--holdout" && arg !== "--publish-observability") || (publish && !holdout)) throw new Error("INVALID_ARGUMENTS");
  if (process.env.RAG_ENABLED !== "true") {
    console.log("RAG evaluation disabled");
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
    max: 1, connectionTimeoutMillis: 10_000, query_timeout: 15_000,
  });
  pool.on("error", () => { console.error("RAG_DB_CONNECTION_ERROR"); process.exitCode = 1; });

  const semantic: EvaluationResult[] = [];
  const hybrid: EvaluationResult[] = [];
  let embeddingMs = 0;
  try {
    const identity = await pool.query<{ connected_role: string }>("SELECT current_user AS connected_role");
    if (identity.rows[0]?.connected_role !== "ai_leadflow_worker") throw new Error("RAG_ROLE_MISMATCH");
    for (const [index, item] of cases.entries()) {
      if (index) await sleep(2000);
      const start = performance.now();
      const vector = JSON.stringify(await embedText(apiKey, item.query, "RETRIEVAL_QUERY"));
      embeddingMs += performance.now() - start;

      const runSemantic = async () => {
        const t = performance.now();
        const result = await pool.query<{ document_id: string }>(
          "SELECT document_id FROM leadflow_knowledge.search_demo_knowledge($1::jsonb,$2::integer,$3::double precision) WITH ORDINALITY AS s ORDER BY s.ordinality",
          [vector, LIMIT, THRESHOLD],
        );
        semantic.push({ id: item.id, relevant: item.relevant,
          ranked: result.rows.map(row => row.document_id), latencyMs: performance.now() - t });
      };
      const runHybrid = async () => {
        const t = performance.now();
        const result = await pool.query<{ document_id: string }>(
          "SELECT document_id FROM leadflow_knowledge.hybrid_demo_search($1::text,$2::jsonb,$3::integer,$4::double precision) WITH ORDINALITY AS h ORDER BY h.ordinality",
          [item.query, vector, LIMIT, THRESHOLD],
        );
        hybrid.push({ id: item.id, relevant: item.relevant,
          ranked: result.rows.map(row => row.document_id), latencyMs: performance.now() - t });
      };
      // Alternate ordering to reduce systematic warm-cache bias.
      if (index % 2) { await runHybrid(); await runSemantic(); }
      else { await runSemantic(); await runHybrid(); }

      const shortIds = (ids: readonly string[]) => ids.map(x =>
        /^a1000000-0000-4000-8000-0000000000(?:0[1-9]|10)$/.test(x) ? x.slice(-2) : "other");
      console.log(JSON.stringify({
        case: item.id, expected: shortIds(item.relevant),
        semantic: shortIds(semantic.at(-1)!.ranked),
        hybrid: shortIds(hybrid.at(-1)!.ranked),
      }));
    }

    const semanticMetrics=summarizeEvaluation(semantic);
    const hybridMetrics=summarizeEvaluation(hybrid);
    if(publish){
      const result=await pool.query<{accepted:boolean}>("SELECT leadflow_knowledge.record_retrieval_benchmark($1::jsonb,$2::jsonb) AS accepted",[JSON.stringify(semanticMetrics),JSON.stringify(hybridMetrics)]);
      if(result.rows[0]?.accepted!==true)throw Error("BENCHMARK_NOT_SAVED");
      console.log("RAG RETRIEVAL BENCHMARK SAVED");
    }
    console.log(JSON.stringify({
      model: EMBEDDING_MODEL,
      corpus: "synthetic-10-documents",
      split: holdout ? "held-out-queries" : "calibration",
      threshold: THRESHOLD,
      limit: LIMIT,
      embedding_requests: cases.length,
      mean_embedding_latency_ms: embeddingMs / cases.length,
      semantic: semanticMetrics,
      hybrid: hybridMetrics,
    }, null, 2));
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error("RAG_EVALUATION_FAILED", error instanceof EmbeddingError ? error.code : "INTERNAL_ERROR");
  process.exitCode = 1;
});
