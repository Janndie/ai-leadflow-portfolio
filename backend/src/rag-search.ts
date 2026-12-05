import "dotenv/config";
import pg from "pg";
import { embedText } from "./rag-embedding.js";
import { retrieveKnowledge, type KnowledgeMatch } from "./rag-retrieval.js";

async function main() {
  if (process.env.RAG_ENABLED !== "true") {
    console.log("RAG search disabled");
    return;
  }
  if (process.env.RAG_SYNTHETIC_DATA_ONLY !== "true") {
    throw new Error("RAG_CONFIGURATION_ERROR");
  }
  const user = process.env.RAG_DB_USER;
  const password = process.env.RAG_DB_PASSWORD;
  const apiKey = process.env.RAG_GEMINI_API_KEY;
  if (!user || !/^ai_leadflow_worker(?:\.[a-z0-9]+)?$/.test(user) ||
      !password || !apiKey?.trim() || !process.env.DB_HOST || !process.env.DB_NAME) {
    throw new Error("RAG_CONFIGURATION_ERROR");
  }
  const queries = process.argv.slice(2);
  if (!queries.length || queries.length > 10 ||
      queries.some(q => !q.trim() || Array.from(q).length > 1200)) {
    throw new Error("INVALID_SEARCH_QUERY");
  }

  const ca = process.env.DB_CA_CERT?.trim().replace(/\\n/g, "\n");
  const pool = new pg.Pool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT ?? 5432),
    database: process.env.DB_NAME,
    user, password,
    ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) },
    max: 1,
    connectionTimeoutMillis: 10_000,
    query_timeout: 15_000,
  });
  pool.on("error", () => { console.error("RAG_DB_CONNECTION_ERROR"); process.exitCode = 1; });

  try {
    const identity = await pool.query<{ connected_role: string }>("SELECT current_user AS connected_role");
    if (identity.rows[0]?.connected_role !== "ai_leadflow_worker") {
      throw new Error("RAG_ROLE_MISMATCH");
    }
    for (const [index, query] of queries.entries()) {
      // Diagnostic mode: include low-scoring candidates to calibrate the threshold.
      const results = await retrieveKnowledge(
        query,
        text => embedText(apiKey, text, "RETRIEVAL_QUERY"),
        async (sql, values) => (await pool.query<KnowledgeMatch>(sql, values)).rows,
        { limit: 5, minSimilarity: -1 },
      );
      // Do not print document content, query text or credentials.
      console.log(JSON.stringify({
        query_number: index + 1,
        diagnostic_only: true,
        matches: results.map(row => ({
          document_id: row.document_id,
          chunk_index: row.chunk_index,
          similarity: row.similarity,
          passes_default_threshold: row.similarity >= 0.65,
        })),
      }, null, 2));
    }
  } finally {
    await pool.end();
  }
}

main().catch(() => {
  console.error("RAG_SEARCH_FAILED");
  process.exitCode = 1;
});
