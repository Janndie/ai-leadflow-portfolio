import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareDemoReplyContext, composeDemoReply } from "./rag-demo-reply.js";
import type { ContextResult } from "./rag-context.js";

const cfg = { enabled: true, syntheticOnly: true };
const support = { document_id: "a1000000-0000-4000-8000-000000000006",
  chunk_id: "f087b224-09fc-4a00-b988-91abb773014a",
  content: "После внедрения предоставляется 14 календарных дней\nбесплатной технической поддержки." };
const deps = (content: string, quote: string) => ({
  embed: async () => Array(768).fill(1),
  search: async () => [{ ...support, content }],
  judge: async () => ({ status: "supported", evidence: [{ source: 1, quote }] }),
});

test("expands the verified short quote to the approved complete source passage", async () => {
  const result = await prepareDemoReplyContext("support", cfg, deps(support.content, "14 календарных дней"));
  assert.equal(result.status, "supported");
  assert.equal(result.evidence[0]?.quote, support.content);
  assert.equal(composeDemoReply("support", result), "Здравствуйте! После внедрения предоставляется 14 календарных дней бесплатной технической поддержки.");
});

test("rejects a short quote without the complete supporting fact", async () => {
  const result = await prepareDemoReplyContext("support", cfg, deps("Срок оплаты: 14 календарных дней.", "14 календарных дней"));
  assert.equal(result.status, "unavailable");
  assert.equal(composeDemoReply("support", result), null);
});

test("rejects changed prices rather than inserting the frozen template", () => {
  const result: ContextResult = { version: 1, status: "supported", requires_review: true, evidence: [
    { ...support, document_id: "a1000000-0000-4000-8000-000000000002", quote: "Базовая стоимость — от 16000 рублей." },
  ] };
  assert.equal(composeDemoReply("pricing", result), null);
});

test("renders the frozen pricing fixture only with the approved passage", () => {
  const result: ContextResult = { version: 1, status: "supported", requires_review: true, evidence: [
    { document_id: "a1000000-0000-4000-8000-000000000002", chunk_id: support.chunk_id, quote: "Базовая стоимость —\nот 15000 рублей." },
  ] };
  assert.equal(composeDemoReply("pricing", result), "Здравствуйте! Базовая стоимость интеграции Bitrix24 — от 15 000 рублей.");
});

test("unknown tax rate requires manual clarification, provider failure does not generate a draft", () => {
  assert.match(composeDemoReply("unknown", { version: 1, status: "insufficient", requires_review: true, evidence: [] })!, /уточнить у менеджера/);
  assert.equal(composeDemoReply("unknown", { version: 1, status: "unavailable", requires_review: true, evidence: [] }), null);
});
