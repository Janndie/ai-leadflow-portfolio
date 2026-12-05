import assert from "node:assert/strict";
import { test } from "node:test";
import { FINAL_CASES, evidenceCovers } from "./rag-final-cases.js";

test("final dataset has unique cases and evidence requirements for positives", () => {
  assert.equal(FINAL_CASES.length, 20);
  assert.equal(new Set(FINAL_CASES.map(c => c.id)).size, 20);
  assert.equal(FINAL_CASES.filter(c => c.relevant.length > 0).length, 12);
  assert.equal(FINAL_CASES.filter(c => !c.relevant.length).length, 8);
  assert.ok(FINAL_CASES.every(c => c.relevant.length ? !!c.requiredPhrases?.length : !c.requiredPhrases?.length));
});

test("evidence must cover every required group, with whitespace normalization", () => {
  const groups = [["15000 рублей"], ["10000 рублей"]];
  assert.equal(evidenceCovers(["От 15000 рублей."], groups), false);
  assert.equal(evidenceCovers(["От 15000\nрублей.", "От 10000 рублей."], groups), true);
  assert.equal(evidenceCovers(["От 15000 рублей.", "Цена 1000 рублей."], groups), false);
});

test("alternative phrases and empty requirement lists are supported", () => {
  assert.equal(evidenceCovers(["Поддержка — 14 календарных дней."], [["14 дней", "14 календарных дней"]]), true);
  assert.equal(evidenceCovers(["Любой текст"], []), true);
  assert.equal(evidenceCovers(["Любой текст"], [[]]), false);
});
