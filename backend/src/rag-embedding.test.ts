import assert from "node:assert/strict";
import { test } from "node:test";
import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  embedText,
  normalizeEmbedding,
  EmbeddingError,
  type EmbeddingErrorCode,
} from "./rag-embedding.js";

const key = "test-key-not-a-credential";

const matchesCode = (code: EmbeddingErrorCode) =>
  (error: unknown) => error instanceof EmbeddingError && error.code === code;

test("embedding normalization rejects invalid dimensions, zeros and non-finite numbers", () => {
  for (const invalid of [
    null, [1, 2], Array(768).fill(0), Array(768).fill(NaN),
    Array(768).fill(Infinity), Array(768).fill("1"),
  ]) {
    assert.throws(() => normalizeEmbedding(invalid), matchesCode("INVALID_EMBEDDING"));
  }
  const normalized = normalizeEmbedding(Array(768).fill(0.01));
  assert.equal(normalized.length, EMBEDDING_DIMENSIONS);
  assert.ok(Math.abs(Math.hypot(...normalized) - 1) < 1e-10);
});

test("document and query modes use fixed model, size, HTTPS and header auth", async () => {
  for (const taskType of ["RETRIEVAL_DOCUMENT", "RETRIEVAL_QUERY"] as const) {
    const fakeFetch: typeof fetch = async (input, init) => {
      assert.equal(String(input),
        "https://generativelanguage.googleapis.com/v1beta/models/" + EMBEDDING_MODEL + ":embedContent");
      assert.equal(new Headers(init?.headers).get("x-goog-api-key"), key);
      assert.equal(init?.redirect, "error");
      const body = JSON.parse(String(init?.body));
      assert.equal(body.model, "models/" + EMBEDDING_MODEL);
      assert.equal(body.taskType, taskType);
      assert.equal(body.outputDimensionality, 768);
      assert.equal(body.content.parts[0].text, "Тестовый документ");
      return Response.json({ embedding: { values: Array(768).fill(1) } });
    };
    const embedding = await embedText(key, "Тестовый документ", taskType, fakeFetch);
    assert.ok(Math.abs(Math.hypot(...embedding) - 1) < 1e-10);
  }
});

test("provider errors expose only allowlisted error codes", async () => {
  const cases: Array<[number, EmbeddingErrorCode]> = [
    [429, "RATE_LIMIT"], [401, "AUTH_ERROR"], [403, "AUTH_ERROR"],
    [503, "PROVIDER_UNAVAILABLE"], [504, "PROVIDER_TIMEOUT"],
    [400, "CONFIGURATION_ERROR"],
  ];
  for (const [status, code] of cases) {
    const fakeFetch: typeof fetch = async () =>
      new Response("sensitive provider diagnostic", { status });
    await assert.rejects(embedText(key, "test", "RETRIEVAL_QUERY", fakeFetch), matchesCode(code));
  }
});

test("invalid responses, network failures and oversized payloads are rejected", async () => {
  const invalidResponses = [
    () => new Response("not JSON"),
    () => Response.json({ embedding: { values: [1, 2] } }),
    () => new Response("x".repeat(129 * 1024)),
  ];
  for (const make of invalidResponses) {
    await assert.rejects(
      embedText(key, "test", "RETRIEVAL_QUERY", async () => make()),
      matchesCode("INVALID_EMBEDDING"),
    );
  }
  await assert.rejects(
    embedText(key, "test", "RETRIEVAL_QUERY", async () => { throw new Error("private diagnostic"); }),
    matchesCode("NETWORK_ERROR"),
  );
});

test("invalid configuration or text is rejected before network request", async () => {
  let called = false;
  const fakeFetch: typeof fetch = async () => { called = true; throw new Error("unexpected"); };
  await assert.rejects(embedText("", "test", "RETRIEVAL_QUERY", fakeFetch), matchesCode("CONFIGURATION_ERROR"));
  await assert.rejects(embedText(key, "  ", "RETRIEVAL_QUERY", fakeFetch), matchesCode("INVALID_DOCUMENT"));
  await assert.rejects(embedText(key, "x".repeat(10_001), "RETRIEVAL_QUERY", fakeFetch), matchesCode("INVALID_DOCUMENT"));
  await assert.rejects(embedText(key, "Контакт demo@example.test", "RETRIEVAL_QUERY", fakeFetch), matchesCode("INVALID_DOCUMENT"));
  assert.equal(called, false);
});
