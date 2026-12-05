import { containsObviousSensitiveData } from "./rag-sensitive.js";
import type { ContextResult, DemoCase } from "./rag-context.js";
import { isDemoDocument } from "./rag-context.js";

export const TEST_WEBHOOK_PATH = "/webhook-test/leadflow-rag-context-v1-demo";
export function validateTestWebhook(raw: string): string {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("N8N_INVALID_TEST_WEBHOOK"); }
  if (url.protocol !== "https:" || !/^[-a-z0-9]+\.app\.n8n\.cloud$/.test(url.hostname) ||
      url.port || url.username || url.password || url.search || url.hash ||
      url.pathname !== TEST_WEBHOOK_PATH) throw new Error("N8N_INVALID_TEST_WEBHOOK");
  return url.href;
}
export const TEST_MODE = "synthetic-smoke-v1";
export const UNKNOWN_DRAFT = "В базе знаний нет подтвержденного ответа. Требуется уточнение менеджера.";
export type DemoContext = ContextResult & { case: DemoCase };
const cases = ["pricing", "support", "unknown"] as const;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function makeTestPayload(contexts: readonly DemoContext[]) {
  if (contexts.length !== 3 || new Set(contexts.map(c => c.case)).size !== 3 ||
      !cases.every(key => contexts.some(c => c.case === key))) throw new Error("INVALID_DEMO_BATCH");
  for (const c of contexts) {
    const expected = c.case === "unknown" ? "insufficient" : "supported";
    if (c.version !== 1 || c.requires_review !== true || c.status !== expected ||
        !Array.isArray(c.evidence) || c.evidence.length > 5 ||
        (expected === "supported" ? !c.evidence.length : c.evidence.length !== 0) ||
        c.evidence.some(e => !isDemoDocument(e.document_id) || !uuid.test(e.chunk_id) ||
          typeof e.quote !== "string" || e.quote.trim().length < 8 || e.quote.length > 2000 || containsObviousSensitiveData(e.quote) ||
          /[\u2500-\u259f\ufffd]/u.test(e.quote))) throw new Error("INVALID_DEMO_CONTEXT");
  }
  return { mode: TEST_MODE, cases: contexts.map(c => ({
    case: c.case, version: c.version, status: c.status, requires_review: true,
    evidence: c.evidence.map(e => ({document_id: e.document_id, chunk_id: e.chunk_id, quote: e.quote})),
  })) };
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("N8N_INVALID_RESPONSE");
  return value as Record<string, unknown>;
}

export function verifyTestResponse(raw: unknown, contexts: readonly DemoContext[]) {
  const result = object(raw);
  if (result.ok !== true || result.mode !== TEST_MODE || !Array.isArray(result.results) ||
      result.results.length !== 3) throw new Error("N8N_INVALID_RESPONSE");
  return contexts.map(expected => {
    const matches = result.results as unknown[];
    const rows = matches.map(object).filter(r => r.case === expected.case);
    if (rows.length !== 1) throw new Error("N8N_CASE_MISMATCH");
    const row = rows[0]!;
    if (row.status !== expected.status || row.requires_review !== true || row.auto_send !== false ||
        !Array.isArray(row.evidence) || row.evidence.length !== expected.evidence.length) {
      throw new Error("N8N_CONTEXT_MISMATCH");
    }
    for (const [i, evidence] of expected.evidence.entries()) {
      const actual = object(row.evidence[i]);
      if (actual.document_id !== evidence.document_id || actual.chunk_id !== evidence.chunk_id ||
          actual.quote !== evidence.quote) throw new Error("N8N_EVIDENCE_MISMATCH");
    }
    const draft = expected.status === "supported" ? expected.evidence.map(e => e.quote).join("\n\n") : UNKNOWN_DRAFT;
    if (row.draft_response !== draft) throw new Error("N8N_DRAFT_MISMATCH");
    return { case: expected.case, status: expected.status, requires_review: true, auto_send: false,
      draft_response: draft, evidence: expected.evidence };
  });
}

export async function sendDemoContext(contexts: readonly DemoContext[], token: string, webhookUrl: string, fetcher: typeof fetch = fetch) {
  const payload = makeTestPayload(contexts);
  if (!/^[a-f0-9]{64}$/i.test(token)) throw new Error("INVALID_TEST_TOKEN");
  const response = await fetcher(validateTestWebhook(webhookUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8", "X-LeadFlow-RAG-Test": token },
    body: JSON.stringify(payload), redirect: "error", signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("N8N_TEST_HTTP_" + response.status);
  }
  if (!response.body) throw new Error("N8N_EMPTY_RESPONSE");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0, text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 128 * 1024) { await reader.cancel(); throw new Error("N8N_RESPONSE_TOO_LARGE"); }
      text += decoder.decode(value, { stream: true });
    }
    return verifyTestResponse(JSON.parse(text + decoder.decode()), contexts);
  } finally { reader.releaseLock(); }
}
