import "dotenv/config";
import pg from "pg";
import { setTimeout as sleep } from "node:timers/promises";
import { embedText } from "./rag-embedding.js";
import { createGeminiJudge } from "./rag-grounding-gemini.js";
import { prepareDemoContext, type DemoCase } from "./rag-context.js";
import type { GroundingSource } from "./rag-grounding.js";
import { retryEvaluationEmbedding } from "./rag-evaluation-retry.js";
import { retryEvaluationRead, safeDbErrorCode } from "./rag-evaluation-db.js";

async function main() {
  if (process.env.RAG_ENABLED !== "true") { console.log("RAG context disabled"); return; }
  if (process.env.RAG_SYNTHETIC_DATA_ONLY !== "true") throw new Error("CONFIGURATION_ERROR");
  const user = process.env.RAG_DB_USER;
  const password = process.env.RAG_DB_PASSWORD;
  const apiKey = process.env.RAG_GEMINI_API_KEY;
  if (!user || !/^ai_leadflow_worker(?:\.[a-z0-9]+)?$/.test(user) ||
      !password || !apiKey?.trim() || !process.env.DB_HOST || !process.env.DB_NAME) {
    throw new Error("CONFIGURATION_ERROR");
  }
  const ca = process.env.DB_CA_CERT?.trim().replace(/\\n/g, "\n");
  const pool = new pg.Pool({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT ?? 5432),
    database: process.env.DB_NAME, user, password,
    ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) },
    max: 1, connectionTimeoutMillis: 10_000, query_timeout: 15_000,
  });
  pool.on("error", error => console.error("RAG_DB_IDLE_CONNECTION_ERROR", safeDbErrorCode(error)));
  try {
    const identity = await retryEvaluationRead(() =>
      pool.query<{ connected_role: string }>("SELECT current_user AS connected_role"));
    if (identity.rows[0]?.connected_role !== "ai_leadflow_worker") throw new Error("RAG_ROLE_MISMATCH");
    const cases: readonly DemoCase[] = ["pricing", "support", "unknown"];
    const judge = createGeminiJudge(apiKey);
    let passed = 0;
    for (const [index, demoCase] of cases.entries()) {
      if (index) await sleep(2500);
      const context = await prepareDemoContext(demoCase, { enabled: true, syntheticOnly: true }, {
        embed: query => retryEvaluationEmbedding(() => embedText(apiKey, query, "RETRIEVAL_QUERY")),
        search: async (sql, values) => (await retryEvaluationRead(() => pool.query<GroundingSource>(sql, values))).rows,
        judge,
      });
      const expected = demoCase === "unknown" ? "insufficient" : "supported";
      const passedCase = context.status === expected;
      if (passedCase) passed++;
      console.log(JSON.stringify({ case: demoCase, expected, passed: passedCase, ...context }));
    }
    console.log(JSON.stringify({ passed, total: cases.length }));
    if (passed !== cases.length) process.exitCode = 1;
  } finally { await pool.end(); }
}
main().catch(error => {
  console.error("RAG_CONTEXT_SMOKE_FAILED", safeDbErrorCode(error));
  process.exitCode = 1;
});
