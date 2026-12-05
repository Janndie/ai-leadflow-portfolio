import assert from "node:assert/strict";
import { test } from "node:test";
import { sendDemoContext, makeTestPayload, verifyTestResponse, validateTestWebhook, TEST_MODE, UNKNOWN_DRAFT, type DemoContext } from "./rag-n8n-test.js";

const evidence = { document_id: "a1000000-0000-4000-8000-000000000002",
  chunk_id: "2add0c99-dc95-4d67-9d90-c7af9878a5f9", quote: "Базовая стоимость —\nот 15000 рублей." };
const contexts: DemoContext[] = [
  { case: "pricing", version: 1, status: "supported", requires_review: true, evidence: [evidence] },
  { case: "support", version: 1, status: "supported", requires_review: true,
    evidence: [{...evidence, document_id: "a1000000-0000-4000-8000-000000000006", quote: "14 календарных дней"}] },
  { case: "unknown", version: 1, status: "insufficient", requires_review: true, evidence: [] },
];
function validResponse() {
  return { ok: true, mode: TEST_MODE, results: contexts.map(c => ({
    case: c.case, status: c.status, requires_review: true, auto_send: false,
    draft_response: c.status === "supported" ? c.evidence.map(e => e.quote).join("\n\n") : UNKNOWN_DRAFT,
    evidence: c.evidence.map(e => ({...e})),
  })) };
}
const TEST_WEBHOOK = "https://fixture.app.n8n.cloud/webhook-test/leadflow-rag-context-v1-demo";
const token = "a".repeat(64);

test("sends UTF-8 JSON only to the fixed test webhook and verifies every quote", async () => {
  const mock: typeof fetch = async (url, init) => {
    assert.equal(url, TEST_WEBHOOK);
    assert.equal(init?.method, "POST");
    assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init?.headers).get("X-LeadFlow-RAG-Test"), token);
    assert.deepEqual(JSON.parse(String(init?.body)), makeTestPayload(contexts));
    return new Response(JSON.stringify(validResponse()));
  };
  const result = await sendDemoContext(contexts, token, TEST_WEBHOOK, mock);
  assert.equal(result.length, 3);
  assert.equal(result[0]?.draft_response, evidence.quote);
});

test("rejects incomplete or duplicate fixture cases", () => {
  assert.throws(() => makeTestPayload(contexts.slice(0, 2)));
  assert.throws(() => makeTestPayload([contexts[0]!, contexts[0]!, contexts[2]!]));
});

test("rejects altered citations, drafts, and automatic sending", () => {
  const modified = validResponse();
  modified.results[0]!.evidence[0]!.quote = "Измененная цитата";
  assert.throws(() => verifyTestResponse(modified, contexts), /N8N_EVIDENCE_MISMATCH/);
  const draft = validResponse();
  draft.results[0]!.draft_response = "Другая цена";
  assert.throws(() => verifyTestResponse(draft, contexts), /N8N_DRAFT_MISMATCH/);
  const auto = validResponse();
  auto.results[0]!.auto_send = true;
  assert.throws(() => verifyTestResponse(auto, contexts), /N8N_CONTEXT_MISMATCH/);
});

test("rejects unexpected corpus and damaged text before making a request", async () => {
  let calls = 0;
  const mock: typeof fetch = async () => { calls++; throw new Error(); };
  for (const bad of [{...evidence, document_id: "unexpected"}, {...evidence, quote: "╨║╨░╨╗╨╡"}, {...evidence, quote: "Контакт demo@example.test"}]) {
    const input: DemoContext[] = [{...contexts[0]!, status: "supported", evidence: [bad]}, ...contexts.slice(1)];
    await assert.rejects(sendDemoContext(input, token, TEST_WEBHOOK, mock), /INVALID_DEMO_CONTEXT/);
  }
  assert.equal(calls, 0);
});

test("rejects HTTP errors, malformed JSON and invalid credentials", async () => {
  await assert.rejects(sendDemoContext(contexts, token, TEST_WEBHOOK, async () => new Response("", {status: 401})), /N8N_TEST_HTTP_401/);
  await assert.rejects(sendDemoContext(contexts, token, TEST_WEBHOOK, async () => new Response("not JSON")));
  await assert.rejects(sendDemoContext(contexts, "bad", TEST_WEBHOOK, async () => { throw new Error("UNEXPECTED_CALL"); }), /INVALID_TEST_TOKEN/);
});

 test("rejects unsafe or non-test webhook before any request", async () => {
   for (const url of ["", "http://fixture.app.n8n.cloud/webhook-test/leadflow-rag-context-v1-demo", "https://fixture.app.n8n.cloud.evil.test/webhook-test/leadflow-rag-context-v1-demo", "https://user@fixture.app.n8n.cloud/webhook-test/leadflow-rag-context-v1-demo", TEST_WEBHOOK + "?secret=x", TEST_WEBHOOK.replace("webhook-test", "webhook")]) {
     assert.throws(() => validateTestWebhook(url), /N8N_INVALID_TEST_WEBHOOK/);
     await assert.rejects(sendDemoContext(contexts, token, url, async () => { throw Error("UNEXPECTED_FETCH"); }), /N8N_INVALID_TEST_WEBHOOK/);
   }
 });
