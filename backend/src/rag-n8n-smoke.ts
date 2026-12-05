import "dotenv/config";
import pg from "pg";
import { createInterface } from "node:readline/promises";
import { sendDemoContext, validateTestWebhook, type DemoContext } from "./rag-n8n-test.js";
import { setTimeout as sleep } from "node:timers/promises";
import { embedText } from "./rag-embedding.js";
import { createGeminiJudge } from "./rag-grounding-gemini.js";
import { prepareDemoContext, type DemoCase } from "./rag-context.js";
import { prepareDemoReplyContext, composeDemoReply } from "./rag-demo-reply.js";
import type { GroundingSource } from "./rag-grounding.js";
import { retryEvaluationEmbedding } from "./rag-evaluation-retry.js";
import { retryEvaluationRead, safeDbErrorCode } from "./rag-evaluation-db.js";

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || args.some(arg => arg !== "--reply")) throw new Error("INVALID_ARGUMENTS");
  const replyMode = args.includes("--reply");
  if (process.env.RAG_ENABLED !== "true") { console.log("RAG n8n smoke disabled"); return; }
  if (process.env.RAG_SYNTHETIC_DATA_ONLY !== "true") throw new Error("CONFIGURATION_ERROR");
  const user = process.env.RAG_DB_USER;
  const password = process.env.RAG_DB_PASSWORD;
  const apiKey = process.env.RAG_GEMINI_API_KEY;
  const token = process.env.RAG_N8N_TEST_TOKEN;
  if (!token || !/^[a-f0-9]{64}$/i.test(token)) throw new Error("INVALID_TEST_TOKEN");
  const webhookUrl = validateTestWebhook(process.env.RAG_N8N_TEST_WEBHOOK_URL ?? "");
  const contexts: DemoContext[] = [];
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
      const context = await (replyMode ? prepareDemoReplyContext : prepareDemoContext)(demoCase, { enabled: true, syntheticOnly: true }, {
        embed: query => retryEvaluationEmbedding(() => embedText(apiKey, query, "RETRIEVAL_QUERY")),
        search: async (sql, values) => (await retryEvaluationRead(() => pool.query<GroundingSource>(sql, values))).rows,
        judge,
      });
      const expected = demoCase === "unknown" ? "insufficient" : "supported";
      const passedCase = context.status === expected;
      if (passedCase) passed++;
      contexts.push({ case: demoCase, ...context });
      console.log(JSON.stringify({ case: demoCase, expected, status: context.status, passed: passedCase, evidence_count: context.evidence.length }));
    }
    console.log(JSON.stringify({ passed, total: cases.length }));
    if (passed !== cases.length) throw new Error("RAG_CONTEXT_NOT_READY");
  } finally { await pool.end(); }
  if (!process.stdin.isTTY) throw new Error("INTERACTIVE_TERMINAL_REQUIRED");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    await rl.question("Execute workflow in n8n, then press Enter here: ");
  } finally { rl.close(); }
  const results = await sendDemoContext(contexts, token, webhookUrl);
  for (const result of results) {
    if (!replyMode) { console.log(JSON.stringify(result)); continue; }
    const context = contexts.find(c => c.case === result.case)!;
    const customerDraft = composeDemoReply(result.case, context);
    if (customerDraft === null) throw new Error("RAG_REPLY_UNAVAILABLE");
    console.log(JSON.stringify({ ...result, customer_draft: customerDraft }));
  }
  console.log(replyMode ? "RAG CUSTOMER DRAFT: PASS" : "RAG N8N LIVE INTEGRATION: PASS");
}
main().catch(error => {
  const code = error instanceof Error && /^(?:N8N_[A-Z0-9_]+|INVALID_TEST_TOKEN|RAG_CONTEXT_NOT_READY|RAG_ROLE_MISMATCH|CONFIGURATION_ERROR|INTERACTIVE_TERMINAL_REQUIRED|INVALID_DEMO_BATCH|INVALID_DEMO_CONTEXT|INVALID_ARGUMENTS|RAG_REPLY_UNAVAILABLE)$/.test(error.message) ? error.message : safeDbErrorCode(error);
  console.error("RAG_N8N_SMOKE_FAILED", code);
  process.exitCode = 1;
});
