import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareDemoContext, HYBRID_SQL } from "./rag-context.js";

const config = { enabled: true, syntheticOnly: true };
const doc = { document_id: "a1000000-0000-4000-8000-000000000002",
  chunk_id: "chunk-test", content: "Интеграция Bitrix24 стоит от 15000 рублей." };
const unreachable = async (): Promise<never> => { throw new Error("UNEXPECTED_CALL"); };
const blocked = { embed: unreachable, search: unreachable, judge: unreachable };

test("RAG context disabled by default without calling any provider", async () => {
  assert.deepEqual(await prepareDemoContext("pricing", {}, blocked),
    { version: 1, status: "disabled", requires_review: true, evidence: [] });
});

test("arbitrary lead text and missing synthetic flag never reach providers", async () => {
  let calls = 0;
  const unexpected = async (): Promise<never> => { calls++; throw new Error(); };
  const deps = { embed: unexpected, search: unexpected, judge: unexpected };
  for (const key of ["arbitrary query", "__proto__", "constructor"]) {
    assert.equal((await prepareDemoContext(key, config, deps)).status, "unavailable");
  }
  assert.equal((await prepareDemoContext("pricing", { enabled: true }, deps)).status, "unavailable");
  assert.equal(calls, 0);
});

test("context contains only validated evidence with real source identifiers", async () => {
  const result = await prepareDemoContext("pricing", config, {
    embed: async text => { assert.equal(text, "Сколько стоит интеграция Bitrix24?"); return Array(768).fill(1); },
    search: async (sql, values) => {
      assert.equal(sql, HYBRID_SQL);
      assert.equal(values[2], 5);
      assert.equal(values[3], 0.60);
      assert.equal(JSON.parse(values[1]).length, 768);
      return [doc];
    },
    judge: async () => ({ status: "supported", evidence: [{ source: 1, quote: doc.content }] }),
  });
  assert.deepEqual(result, { version: 1, status: "supported", requires_review: true,
    evidence: [{ document_id: doc.document_id, chunk_id: doc.chunk_id, quote: doc.content }] });
});

test("unexpected document IDs are never sent to grounding provider", async () => {
  let called = false;
  const result = await prepareDemoContext("pricing", config, {
    embed: async () => Array(768).fill(1),
    search: async () => [{ ...doc, document_id: "unexpected" }],
    judge: async () => { called = true; return null; },
  });
  assert.equal(result.status, "unavailable");
  assert.equal(called, false);
});

test("empty retrieval and unsupported questions return insufficient", async () => {
  for (const rows of [[], [doc]]) {
    const result = await prepareDemoContext("unknown", config, {
      embed: async () => Array(768).fill(1), search: async () => rows,
      judge: async () => ({ status: "insufficient", evidence: [] }),
    });
    assert.deepEqual(result, { version: 1, status: "insufficient", requires_review: true, evidence: [] });
  }
});

test("dependency failures never produce supported context", async () => {
  assert.equal((await prepareDemoContext("pricing", config, blocked)).status, "unavailable");
  assert.equal((await prepareDemoContext("pricing", config, {
    embed: async () => Array(768).fill(1), search: async () => [doc],
    judge: async () => ({ status: "supported", evidence: [{ source: 1, quote: "Неверная цитата" }] }),
  })).status, "unavailable");
});
