import "dotenv/config";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { embedText, EmbeddingError } from "./rag-embedding.js";
import { checkGrounding, type GroundingSource } from "./rag-grounding.js";
import { createGeminiJudge, GROUNDING_MODEL } from "./rag-grounding-gemini.js";
import { retryEvaluationRead, safeDbErrorCode } from "./rag-evaluation-db.js";
import { retryEvaluationEmbedding } from "./rag-evaluation-retry.js";
import { HOLDOUT_CASES } from "./rag-holdout.js";
import { FINAL_CASES, evidenceCovers, type GroundingEvaluationCase } from "./rag-final-cases.js";

const args = process.argv.slice(2);
const finalRun = args.includes("--final");
const cases: readonly GroundingEvaluationCase[] = finalRun ? FINAL_CASES : HOLDOUT_CASES;

const THRESHOLD = 0.60;
let stage = "configuration";
let currentCase = "none";
async function main() {
  if (args.length > 1 || args.some(arg => arg !== "--final")) throw new Error("INVALID_ARGUMENTS");
  if (process.env.RAG_ENABLED !== "true") { console.log("RAG grounding disabled"); return; }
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
  pool.on("error", error => { console.error("RAG_DB_IDLE_CONNECTION_ERROR", safeDbErrorCode(error)); });

  const judge = createGeminiJudge(apiKey);
  let correctSupported = 0, correctRejected = 0, positiveCount = 0, negativeCount = 0;
  let falseAccepted = 0, missed = 0, unavailable = 0, candidateHits = 0, judgeCalls = 0, embeddingAttempts = 0;
  const failures: { case: string; reason: string }[] = [];
  try {
    stage = "database_identity";
    const identity = await retryEvaluationRead(() => pool.query<{ connected_role: string }>("SELECT current_user AS connected_role"));
    if (identity.rows[0]?.connected_role !== "ai_leadflow_worker") throw new Error("RAG_ROLE_MISMATCH");
    for (const [index, item] of cases.entries()) {
      currentCase = item.id;
      stage = "embedding";
      if (index) await sleep(2500);
      const positive = item.relevant.length > 0;
      if (positive) positiveCount++; else negativeCount++;
      const vector = JSON.stringify(await retryEvaluationEmbedding(
        () => { embeddingAttempts++; return embedText(apiKey, item.query, "RETRIEVAL_QUERY"); },
        sleep,
        (code, attempt) => console.log(JSON.stringify({ case: item.id, stage: "embedding", retry: attempt, code })),
      ));
      stage = "retrieval";
      const result = await retryEvaluationRead(() => pool.query<GroundingSource>(
        "SELECT document_id, chunk_id, content FROM leadflow_knowledge.hybrid_demo_search($1::text,$2::jsonb,5,$3::double precision) WITH ORDINALITY AS h ORDER BY h.ordinality",
        [item.query, vector, THRESHOLD],
      ), sleep, (code, attempt) => console.log(JSON.stringify({ case: item.id, stage, retry: attempt, code })));
      // Refuse to send unexpected corpus IDs to the external provider.
      if (result.rows.some(row => !/^a1000000-0000-4000-8000-0000000000(?:0[1-9]|10)$/.test(row.document_id))) {
        throw new Error("UNEXPECTED_CORPUS");
      }
      const candidateHit = result.rows.some(row => item.relevant.includes(row.document_id));
      if (positive && candidateHit) candidateHits++;
      stage = "grounding";
      let providerError: string | undefined;
      const decision = await checkGrounding(item.query, result.rows, async (query, sources) => {
        judgeCalls++;
        try { return await judge(query, sources); }
        catch (error) {
          providerError = error instanceof Error && /^GROUNDING_HTTP_\d{3}$/.test(error.message)
            ? error.message : "GROUNDING_PROVIDER_OR_FORMAT_ERROR";
          throw error;
        }
      });
      stage = "scoring";
      const supported = decision.status === "supported";
      const goodEvidence = supported && positive && decision.evidence.every(e => item.relevant.includes(e.document_id)) &&
        evidenceCovers(decision.evidence.map(e => e.quote), item.requiredPhrases ?? []);
      let outcome: string;
      if (decision.status === "unavailable") { unavailable++; outcome = providerError ?? "INVALID_EVIDENCE"; }
      else if (positive && goodEvidence) { correctSupported++; outcome = "correct_supported"; }
      else if (!positive && decision.status === "insufficient") { correctRejected++; outcome = "correct_rejected"; }
      else if (!positive && supported) { falseAccepted++; outcome = "false_accepted"; }
      else { missed++; outcome = "missed_or_wrong_evidence"; }
      if (!outcome.startsWith("correct_")) failures.push({ case: item.id, reason: outcome });
      console.log(JSON.stringify({ case: item.id, candidate_hit: candidateHit, status: decision.status, outcome }));
      if (providerError === "GROUNDING_HTTP_429" || providerError === "GROUNDING_HTTP_401" ||
          providerError === "GROUNDING_HTTP_403" || providerError === "GROUNDING_HTTP_404") {
        throw new Error(providerError);
      }
    }
    stage = "report";
    console.log(JSON.stringify({
      model: GROUNDING_MODEL, corpus: "synthetic-10-documents",
      split: finalRun ? "final-held-out-queries" : "development-former-holdout", candidate_threshold: THRESHOLD,
      queries: cases.length, embedding_requests: cases.length, embedding_attempts: embeddingAttempts, judge_requests: judgeCalls,
      candidate_hit_rate_at_5: candidateHits / positiveCount,
      correct_supported: correctSupported, correct_rejected: correctRejected,
      supported_rate: correctSupported / positiveCount, rejection_rate: correctRejected / negativeCount,
      false_accepted: falseAccepted, missed_or_wrong_evidence: missed, unavailable,
      failures,
    }, null, 2));
  } finally { await pool.end(); }
}
main().catch(error => {
  const code = error instanceof EmbeddingError ? error.code :
    error instanceof Error && /^(GROUNDING_HTTP_\d{3}|UNEXPECTED_CORPUS|RAG_ROLE_MISMATCH|CONFIGURATION_ERROR|INVALID_ARGUMENTS)$/.test(error.message) ? error.message : safeDbErrorCode(error);
  console.error("RAG_GROUNDING_EVALUATION_FAILED", JSON.stringify({ code, stage, case: currentCase }));
  process.exitCode = 1;
});
