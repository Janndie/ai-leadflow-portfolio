import assert from "node:assert/strict";
import { test } from "node:test";
import { safeDbErrorCode, retryEvaluationRead } from "./rag-evaluation-db.js";

test("database diagnostics expose only safe error codes", () => {
  assert.equal(safeDbErrorCode({ code: "42501", message: "private content" }), "42501");
  assert.equal(safeDbErrorCode(new Error("Query read timeout")), "DB_QUERY_TIMEOUT");
  assert.equal(safeDbErrorCode(new Error("private content")), "INTERNAL_ERROR");
  assert.equal(safeDbErrorCode({ code: "private content" }), "INTERNAL_ERROR");
});

test("read-only transient failures recover with bounded retries", async () => {
  let calls = 0;
  const delays: number[] = [];
  const result = await retryEvaluationRead(async () => {
    calls++;
    if (calls === 1) throw Object.assign(new Error(), { code: "ECONNRESET" });
    if (calls === 2) throw new Error("Query read timeout");
    return "ok";
  }, async ms => { delays.push(ms); });
  assert.equal(result, "ok");
  assert.equal(calls, 3);
  assert.deepEqual(delays, [1000, 2000]);
});

test("permanent and exhausted failures propagate", async () => {
  for (const [code, expected] of [["42501", 1], ["ECONNRESET", 3]] as const) {
    let calls = 0;
    await assert.rejects(retryEvaluationRead(async () => {
      calls++;
      throw Object.assign(new Error(code), { code });
    }, async () => {}), new RegExp(code));
    assert.equal(calls, expected);
  }
});
