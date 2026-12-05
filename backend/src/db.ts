import "dotenv/config";
import pg from "pg";

export function createRuntimePool(role: "api" | "worker") {
  const prefix = role === "api" ? "API_DB" : "WORKER_DB";
  const user = process.env[`${prefix}_USER`];
  const password = process.env[`${prefix}_PASSWORD`];
  const runtimeUser = role === "api" ? "ai_leadflow_api" : "ai_leadflow_worker";
  if (!user || (user !== runtimeUser && !user.startsWith(`${runtimeUser}.`)) ||
      !password || !process.env.DB_HOST || !process.env.DB_NAME) {
    throw new Error("Incomplete runtime database configuration");
  }
  // Доверяем системному хранилищу CA либо сертификату, заданному оператором.
  const ca = process.env.DB_CA_CERT?.trim().replace(/\\n/g, "\n");
  const pool = new pg.Pool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT ?? 5432),
    user,
    password,
    database: process.env.DB_NAME,
    ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) },
    max: 5,
    connectionTimeoutMillis: 10_000,
    query_timeout: 15_000,
  });
  pool.on("error", () => console.error("Сбой фонового соединения с PostgreSQL"));
  return pool;
}
