import assert from "node:assert/strict";
import { test } from "node:test";
import { EmbeddingError } from "./rag-embedding.js";
import { retryEvaluationEmbedding } from "./rag-evaluation-retry.js";

test("evaluation recovers from temporary embedding errors", async () => {
  let calls = 0;
  const delays: number[] = [];
  const result = await retryEvaluationEmbedding(async () => {
    calls++;
    if (calls === 1) throw new EmbeddingError("NETWORK_ERROR");
    if (calls === 2) throw new EmbeddingError("PROVIDER_TIMEOUT");
    return [1];
  }, async ms => { delays.push(ms); });
  assert.deepEqual(result, [1]);
  assert.equal(calls, 3);
  assert.deepEqual(delays, [2000, 4000]);
});

test("persistent network failure stops after three attempts", async () => {
  let calls = 0;
  await assert.rejects(retryEvaluationEmbedding(async () => {
    calls++; throw new EmbeddingError("NETWORK_ERROR");
  }, async () => {}), /NETWORK_ERROR/);
  assert.equal(calls, 3);
});

test("quota and authentication failures are not retried", async () => {
  for (const code of ["RATE_LIMIT", "AUTH_ERROR", "INVALID_EMBEDDING"] as const) {
    let calls = 0;
    await assert.rejects(retryEvaluationEmbedding(async () => {
      calls++; throw new EmbeddingError(code);
    }, async () => { throw new Error("UNEXPECTED_WAIT"); }), new RegExp(code));
    assert.equal(calls, 1);
  }
});
