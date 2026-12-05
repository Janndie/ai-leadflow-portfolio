import assert from "node:assert/strict";
import { test } from "node:test";
import { parseN8nWebhook, requestN8nAnalysis } from "./n8n-client.js";

const webhook = parseN8nWebhook("https://n8n.example.test/webhook/synthetic");
const request = {
  event: "lead.analyse" as const,
  leadId: "11111111-1111-4111-8111-111111111111",
  workflowRunId: "22222222-2222-4222-8222-222222222222",
  leaseToken: "33333333-3333-4333-8333-333333333333",
  scenario: "intake" as const,
};
const analysis = {
  leadId: request.leadId, workflowRunId: request.workflowRunId, category: "CRM", score: 55, priority: "low",
  summary: "Synthetic summary", recommended_action: "Review", needs_review: true, tags: ["example"], draft_response: "Please describe your test scenario.",
};

test("requires HTTPS for the n8n credential and rejects redirects", async () => {
  assert.throws(() => parseN8nWebhook("http://n8n.example.test/webhook/synthetic"), /HTTPS/);
  const result = await requestN8nAnalysis(webhook, "sample-token", request, async (_input, options) => {
    assert.equal(options?.redirect, "error");
    assert.ok(options?.signal);
    assert.deepEqual(JSON.parse(String(options?.body)), request);
    return Response.json(analysis);
  });
  assert.deepEqual(result, analysis);
});

test("rejects foreign run IDs and bounds the provider response", async () => {
  await assert.rejects(requestN8nAnalysis(webhook, "sample-token", request, async () => {
    return Response.json({ ...analysis, workflowRunId: request.leadId });
  }), { message: "N8N_RESPONSE_ID_MISMATCH" });
  await assert.rejects(requestN8nAnalysis(webhook, "sample-token", request, async () => {
    return new Response("a".repeat(256 * 1024 + 1));
  }), { message: "N8N_RESPONSE_TOO_LARGE" });
});

test("returns a safe error code even when upstream body contains data", async () => {
  await assert.rejects(requestN8nAnalysis(webhook, "sample-token", request, async () => {
    return new Response("Sensitive upstream message", { status: 503 });
  }), { message: "N8N_HTTP_503" });
});

test("handles quota exhaustion and a network failure without contacting the provider", async () => {
  await assert.rejects(requestN8nAnalysis(webhook, "sample-token", request, async () => {
    return new Response(null, { status: 429 });
  }), { message: "N8N_HTTP_429" });
  await assert.rejects(requestN8nAnalysis(webhook, "sample-token", request, async () => {
    throw new TypeError("fetch failed");
  }), TypeError);
});

test("rejects malformed or out-of-range analysis before saving", async () => {
  for (const payload of [
    { ...analysis, summary: "Invalid\u0000text" },
    { ...analysis, summary: "Visit https://example.invalid" },
    { ...analysis, draft_response: "Contact demo@example.test" },
    { ...analysis, score: 101 },
    { ...analysis, priority: "urgent" },
    { ...analysis, draft_response: "" },
  ]) {
    await assert.rejects(requestN8nAnalysis(webhook, "sample-token", request, async () => {
      return Response.json(payload);
    }), { message: "N8N_INVALID_RESPONSE" });
  }
});
