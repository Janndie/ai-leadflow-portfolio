import assert from "node:assert/strict";
import { test } from "node:test";
import { retrieveKnowledge, SEARCH_SQL, type KnowledgeMatch } from "./rag-retrieval.js";

const vector = () => Array(768).fill(1);
const match: KnowledgeMatch = {
  document_id: "document", chunk_id: "chunk", document_title: "Тарифы",
  category: "services", chunk_index: 0, content: "Интеграция CRM", similarity: 0.8,
};

test("retrieval uses normalized query embedding and SQL parameters", async () => {
  const result = await retrieveKnowledge("  Сколько стоит CRM?  ", async text => {
    assert.equal(text, "Сколько стоит CRM?");
    return vector();
  }, async (sql, values) => {
    assert.equal(sql, SEARCH_SQL);
    const embedding = JSON.parse(values[0]);
    assert.equal(embedding.length, 768);
    assert.ok(Math.abs(Math.hypot(...embedding) - 1) < 1e-10);
    assert.equal(values[1], 5);
    assert.equal(values[2], 0.65);
    return [match];
  });
  assert.deepEqual(result, [match]);
});

test("no matching chunks returns an empty list", async () => {
  assert.deepEqual(await retrieveKnowledge("test", async () => vector(), async () => []), []);
});

test("invalid query and options do not reach providers", async () => {
  const embed = async () => { throw new Error("unexpected provider call"); };
  const query = async () => { throw new Error("unexpected database call"); };
  for (const text of [" ", "x".repeat(1201)]) {
    await assert.rejects(retrieveKnowledge(text, embed, query), /INVALID_SEARCH_QUERY/);
  }
  for (const options of [{ limit: 0 }, { limit: 11 }, { limit: 1.5 },
    { minSimilarity: NaN }, { minSimilarity: Infinity }, { minSimilarity: 2 }]) {
    await assert.rejects(retrieveKnowledge("test", embed, query, options), /INVALID_SEARCH_OPTIONS/);
  }
});

test("invalid embedding does not reach PostgreSQL", async () => {
  await assert.rejects(retrieveKnowledge("test", async () => [1], async () => {
    throw new Error("unexpected database call");
  }), /INVALID_EMBEDDING/);
});

test("malformed or out-of-threshold database results are rejected", async () => {
  for (const row of [{ ...match, similarity: NaN }, { ...match, similarity: 0.2 },
    { ...match, chunk_index: -1 }, { ...match, similarity: 1.1 }]) {
    await assert.rejects(retrieveKnowledge("test", async () => vector(), async () => [row]), /INVALID_SEARCH_RESULT/);
  }
  await assert.rejects(retrieveKnowledge("test", async () => vector(), async () => [match, match],
    { limit: 1 }), /INVALID_SEARCH_RESULT/);
});
