import assert from "node:assert/strict";
import { test } from "node:test";
import { ingestNext, type IngestionStore, type IngestionJob } from "./rag-ingestion.js";
import { EmbeddingError, EMBEDDING_MODEL } from "./rag-embedding.js";

const job: IngestionJob = {
  job_id: "job", document_id: "doc", document_version: 1,
  claim_token: "token", content: "Интеграция CRM.",
};
const vector = () => Array(768).fill(1);
function fixture(value: IngestionJob | undefined = job) {
  const calls: string[] = [];
  const store: IngestionStore = {
    async claim() { calls.push("claim"); return value; },
    async renew(actual) { assert.equal(actual, value); calls.push("renew"); return true; },
    async complete(actual, model, chunks) {
      assert.equal(actual, value);
      assert.equal(model, EMBEDDING_MODEL);
      assert.ok(chunks.length > 0);
      for (const chunk of chunks) {
        assert.equal(chunk.embedding.length, 768);
        assert.ok(Math.abs(Math.hypot(...chunk.embedding) - 1) < 1e-10);
      }
      calls.push("complete");
      return true;
    },
    async fail(actual, code) { assert.equal(actual, value); calls.push(code); return true; },
  };
  return { calls, store };
}

test("idle queue does not call Gemini", async () => {
  const { store, calls } = fixture();
  store.claim = async () => undefined;
  assert.equal(await ingestNext(store, async () => { throw new Error("unexpected"); }), "idle");
  assert.deepEqual(calls, []);
});

test("valid job is embedded and completed after lease renewal", async () => {
  const { store, calls } = fixture();
  assert.equal(await ingestNext(store, async text => {
    assert.equal(text, job.content);
    return vector();
  }), "completed");
  assert.deepEqual(calls, ["claim", "renew", "complete"]);
});

test("provider failure does not save partial chunks", async () => {
  const { store, calls } = fixture({ ...job, content: "x".repeat(2400) });
  let n = 0;
  assert.equal(await ingestNext(store, async () => {
    if (++n === 2) throw new EmbeddingError("RATE_LIMIT");
    return vector();
  }), "failed");
  assert.deepEqual(calls, ["claim", "RATE_LIMIT"]);
});

test("invalid document never reaches provider", async () => {
  const { store, calls } = fixture({ ...job, content: " " });
  assert.equal(await ingestNext(store, async () => { throw new Error("unexpected"); }), "failed");
  assert.deepEqual(calls, ["claim", "INVALID_DOCUMENT"]);
});

test("lost lease stops before saving", async () => {
  const { store, calls } = fixture();
  store.renew = async () => false;
  assert.equal(await ingestNext(store, async () => vector()), "lease_lost");
  assert.deepEqual(calls, ["claim"]);
});

test("long job renews its lease before the next provider call", async () => {
  const { store, calls } = fixture({ ...job, content: "x".repeat(2400) });
  let clock = 0;
  assert.equal(await ingestNext(store, async () => {
    calls.push("embed");
    clock += 121_000;
    return vector();
  }, () => false, () => clock), "completed");
  assert.deepEqual(calls, ["claim", "embed", "renew", "embed", "renew", "embed", "renew", "complete"]);
});

test("shutdown leaves the claim for lease-based recovery", async () => {
  const { store, calls } = fixture();
  let stop = false;
  assert.equal(await ingestNext(store, async () => {
    stop = true;
    return vector();
  }, () => stop), "stopped");
  assert.deepEqual(calls, ["claim"]);
});

test("whole document is screened before splitting or embedding", async () => {
  const {store,calls}=fixture({...job,content:"Документ. Контакт demo@example.test"});
  let sent=false;
  assert.equal(await ingestNext(store,async()=>{sent=true;return vector();}),"failed");
  assert.equal(sent,false);
  assert.deepEqual(calls,["claim","INVALID_DOCUMENT"]);
});
