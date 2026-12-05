import assert from "node:assert/strict";
import { test } from "node:test";
import { createGeminiJudge, fetchGroundingWithRetry } from "./rag-grounding-gemini.js";

const url = "https://example.invalid/";
function mock(statuses: number[], headers?: HeadersInit) {
  let calls = 0;
  const fetcher: typeof fetch = async () => {
    const status = statuses[calls++];
    if (status === undefined) throw new Error("UNEXPECTED_FETCH");
    return new Response("{}", { status, headers });
  };
  return { fetcher, calls: () => calls };
}

test("temporary provider failures recover with increasing backoff", async () => {
  const m = mock([503, 502, 200]);
  const delays: number[] = [];
  const response = await fetchGroundingWithRetry(m.fetcher, url, {},
    async ms => { delays.push(ms); }, () => 0);
  assert.equal(response.status, 200);
  assert.equal(m.calls(), 3);
  assert.deepEqual(delays, [2000, 4000]);
});

test("persistent provider failure stops after three attempts", async () => {
  const m = mock([503, 503, 503]);
  const response = await fetchGroundingWithRetry(m.fetcher, url, {}, async () => {}, () => 0);
  assert.equal(response.status, 503);
  assert.equal(m.calls(), 3);
});

test("client errors and quota errors do not retry", async () => {
  for (const status of [400, 401, 403, 404, 429]) {
    const m = mock([status]);
    const response = await fetchGroundingWithRetry(m.fetcher, url, {}, async () => {
      throw new Error("UNEXPECTED_WAIT");
    });
    assert.equal(response.status, status);
    assert.equal(m.calls(), 1);
  }
});

test("Retry-After respected, excessive server delay is not retried", async () => {
  const m = mock([503, 200], { "Retry-After": "8" });
  const delays: number[] = [];
  const response = await fetchGroundingWithRetry(m.fetcher, url, {},
    async ms => { delays.push(ms); }, () => 0);
  assert.equal(response.status, 200);
  assert.deepEqual(delays, [8000]);
  const long = mock([503], { "Retry-After": "120" });
  const stopped = await fetchGroundingWithRetry(long.fetcher, url, {}, async () => {
    throw new Error("UNEXPECTED_WAIT");
  });
  assert.equal(stopped.status, 503);
  assert.equal(long.calls(), 1);
});

 test("direct Gemini adapter refuses sensitive context before network", async () => {
   let calls = 0;
   const judge = createGeminiJudge("fixture", async () => { calls++; throw Error("unexpected"); });
   await assert.rejects(judge("Цена?", [{source:1,text:"Контакт demo@example.test"}]), /GROUNDING_SENSITIVE_INPUT/);
   assert.equal(calls,0);
 });
