import { createRuntimePool } from "./db.js";

async function checkDatabase() {
  const pool = createRuntimePool(process.argv[2] === "worker" ? "worker" : "api");
  try {
    const { rows } = await pool.query("SHOW statement_timeout");
    if (rows[0]?.statement_timeout !== "12s") throw new Error("Unexpected database timeout");
    console.info("Database connection verified");
  } catch {
    console.error("Database connection failed");
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

void checkDatabase();
