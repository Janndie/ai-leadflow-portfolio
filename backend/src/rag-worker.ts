import "dotenv/config";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { embedText } from "./rag-embedding.js";
import { ingestNext, type IngestionJob, type IngestionStore } from "./rag-ingestion.js";

// Diagnostic stage and allowlisted error codes only: never log a provider body or credentials.
let stage = "CONFIGURATION";
const safeErrorCodes = new Set([
  "28P01", "28000", "3D000", "42501", "42883", "3F000", "08001", "08006",
  "53300", "57P03", "57014", "40001", "40P01", "ENOTFOUND", "EAI_AGAIN",
  "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENETUNREACH", "EHOSTUNREACH",
  "SELF_SIGNED_CERT_IN_CHAIN", "DEPTH_ZERO_SELF_SIGNED_CERT",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "ERR_TLS_CERT_ALTNAME_INVALID", "CERT_HAS_EXPIRED", "ERR_OSSL_PEM_NO_START_LINE",
  "ERR_OSSL_ASN1_WRONG_TAG",
]);
function safeErrorCode(error: unknown): string {
  const code = (error as {code?: unknown} | null)?.code;
  if (typeof code === "string" && safeErrorCodes.has(code)) return code;
  if (error instanceof Error) {
    if (["RAG_ROLE_MISMATCH","RAG_CONFIGURATION_ERROR","RAG_MISSING_DB_USER","RAG_INVALID_DB_USER",
      "RAG_MISSING_DB_PASSWORD","RAG_MISSING_GEMINI_KEY","RAG_MISSING_DB_HOST","RAG_MISSING_DB_NAME"].includes(error.message)) return error.message;
    if (/timeout|timed out/i.test(error.message)) return "TIMEOUT";
  }
  return "UNKNOWN_ERROR";
}

async function main() {
  if (process.env.RAG_ENABLED !== "true") {
    console.log("RAG worker disabled");
    return;
  }
  // Explicit acknowledgement, not an automatic data classification mechanism.
  if (process.env.RAG_SYNTHETIC_DATA_ONLY !== "true") {
    throw new Error("RAG_CONFIGURATION_ERROR");
  }
  const user = process.env.RAG_DB_USER;
  const password = process.env.RAG_DB_PASSWORD;
  const apiKey = process.env.RAG_GEMINI_API_KEY;
  if (!user) throw new Error("RAG_MISSING_DB_USER");
  if (!/^ai_leadflow_worker(?:\.[a-z0-9]+)?$/.test(user)) throw new Error("RAG_INVALID_DB_USER");
  if (!password) throw new Error("RAG_MISSING_DB_PASSWORD");
  if (!apiKey?.trim()) throw new Error("RAG_MISSING_GEMINI_KEY");
  if (!process.env.DB_HOST) throw new Error("RAG_MISSING_DB_HOST");
  if (!process.env.DB_NAME) throw new Error("RAG_MISSING_DB_NAME");
  stage = "DATABASE_CONFIGURATION";

  const ca = process.env.DB_CA_CERT?.trim().replace(/\\n/g, "\n");
  const pool = new pg.Pool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT ?? 5432),
    database: process.env.DB_NAME,
    user,
    password,
    ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) },
    max: 1,
    connectionTimeoutMillis: 10_000,
    query_timeout: 60_000,
  });
  let stopping = false;
  const stop = () => { stopping = true; };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  pool.on("error", () => {
    console.error("RAG_DB_CONNECTION_ERROR");
    stopping = true;
    process.exitCode = 1;
  });

  async function booleanQuery(sql: string, values: unknown[]) {
    const result = await pool.query<{ accepted: boolean }>(sql, values);
    return result.rows[0]?.accepted === true;
  }
  const store: IngestionStore = {
    async claim() {
      stage = "CLAIM_JOB";
      const result = await pool.query<IngestionJob>(
        "SELECT * FROM leadflow_knowledge.claim_next_ingestion_job()",
      );
      return result.rows[0];
    },
    renew(job) {
      stage = "RENEW_LEASE";
      return booleanQuery(
        "SELECT leadflow_knowledge.renew_ingestion_lease($1::uuid, $2::uuid) AS accepted",
        [job.job_id, job.claim_token],
      );
    },
    complete(job, model, chunks) {
      stage = "COMPLETE_JOB";
      return booleanQuery(
        "SELECT leadflow_knowledge.complete_ingestion_job($1::uuid, $2::uuid, $3::text, $4::jsonb) AS accepted",
        [job.job_id, job.claim_token, model, JSON.stringify(chunks)],
      );
    },
    fail(job, code) {
      stage = "FAIL_JOB";
      return booleanQuery(
        "SELECT leadflow_knowledge.fail_ingestion_job($1::uuid, $2::uuid, $3::text) AS accepted",
        [job.job_id, job.claim_token, code],
      );
    },
  };
  try {
    stage = "DATABASE_CONNECT";
    const identity = await pool.query<{ connected_role: string }>(
      "SELECT current_user AS connected_role",
    );
    stage = "DATABASE_ROLE";
    if (identity.rows[0]?.connected_role !== "ai_leadflow_worker") {
      throw new Error("RAG_ROLE_MISMATCH");
    }
    const once = process.argv.includes("--once");
    console.log("RAG worker started");
    while (!stopping) {
      stage = "INGESTION";
      const result = await ingestNext(
        store,
        async text => {
          // Conservative pacing, not a guarantee of provider quota compliance.
          await sleep(1000);
          return embedText(apiKey, text, "RETRIEVAL_DOCUMENT");
        },
        () => stopping,
      );
      if (result !== "idle" || once) console.log("RAG ingestion:", result);
      if (once || result === "stopped") break;
      await sleep(result === "idle" ? 5000 : 1000);
    }
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    await pool.end();
  }
}

main().catch((error: unknown) => {
  // Do not log provider bodies, SQL parameters, passwords or document text.
  console.error("RAG_WORKER_FAILED:", stage, safeErrorCode(error));
  process.exitCode = 1;
});
