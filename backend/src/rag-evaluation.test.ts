import assert from "node:assert/strict";
import { test } from "node:test";
import { EVALUATION_CASES, summarizeEvaluation } from "./rag-evaluation.js";

test("evaluation corpus has fixed unique cases and correct positive and negative counts", () => {
  assert.equal(EVALUATION_CASES.length, 24);
  assert.equal(new Set(EVALUATION_CASES.map(c => c.id)).size, 24);
  assert.equal(EVALUATION_CASES.filter(c => c.relevant.length > 0).length, 18);
  assert.equal(EVALUATION_CASES.filter(c => !c.relevant.length).length, 6);
});

test("metrics use unique documents, fixed precision denominator and positive-only ranking", () => {
  const metrics = summarizeEvaluation([
    { id: "a", relevant: ["A", "B"], ranked: ["X", "A", "A", "B"], latencyMs: 10 },
    { id: "b", relevant: ["C"], ranked: [], latencyMs: 20 },
    { id: "c", relevant: [], ranked: [], latencyMs: 30 },
    { id: "d", relevant: [], ranked: ["X"], latencyMs: 40 },
  ]);
  assert.equal(metrics.hit_rate_at_3, 0.5);
  assert.equal(metrics.precision_at_3, 1 / 3);
  assert.equal(metrics.precision_at_3_ceiling, 0.5);
  assert.equal(metrics.recall_at_5, 0.5);
  assert.equal(metrics.mrr_at_5, 0.25);
  assert.equal(metrics.rejection_rate, 0.5);
  assert.equal(metrics.mean_search_latency_ms, 25);
});

test("ranking metrics respect top-k cutoff", () => {
  const metrics = summarizeEvaluation([
    { id: "a", relevant: ["A"], ranked: ["X", "Y", "Z", "Q", "W", "A"], latencyMs: 1 },
  ]);
  assert.equal(metrics.hit_rate_at_3, 0);
  assert.equal(metrics.recall_at_5, 0);
  assert.equal(metrics.mrr_at_5, 0);
  assert.equal(metrics.rejection_rate, null);
});

test("empty or invalid measurements are rejected", () => {
  assert.throws(() => summarizeEvaluation([]), /EMPTY_EVALUATION/);
  assert.throws(() => summarizeEvaluation([
    { id: "a", relevant: [], ranked: [], latencyMs: NaN },
  ]), /INVALID_LATENCY/);
});
