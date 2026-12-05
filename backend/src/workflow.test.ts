import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const workflow = JSON.parse(readFileSync(new URL("../../workflows/01.json", import.meta.url), "utf8")) as {
  nodes: Array<{ name: string; parameters: { jsCode?: string } }>;
  connections: Record<string, { main: Array<Array<{ node: string }>> }>;
};
const parser = workflow.nodes.find(node => node.name === "Проверка и разбор ответа Gemini")!.parameters.jsCode!;
const valid = {
  score: 85, priority: "high", needs_review: true, category: "CRM", tags: ["Sales"],
  draft_response: "Уточните используемую систему.", summary: "Запрос интеграции", recommended_action: "Уточнить поля",
};

function parse(fields: object) {
  const part = { text: JSON.stringify({ ...valid, ...fields }) };
  const input = { first: () => ({ json: { content: { parts: [part] } } }) };
  const webhook = { first: () => ({ json: { body: { leadId: "test", workflowRunId: "run" } } }) };
  return runInNewContext(`(() => { ${parser} })()`, { $input: input, $: () => webhook }, { timeout: 500 });
}

test("workflow rejects invalid analysis before CRM and Telegram", () => {
  assert.equal(parse({})[0].json.score, 85);
  for (const fields of [
    { category: "x".repeat(201) }, { summary: "x".repeat(5001) }, { tags: [""] },
    { tags: Array(31).fill("tag") }, { recommended_action: "bad\0text" },
    { draft_response: "x".repeat(1501) }, { summary: "user@example.test" },
    { recommended_action: "https://example.invalid" },
  ]) assert.throws(() => parse(fields));
});

test("separates model analysis, stored publication and CRM updates", () => {
  const parents = (name: string) => Object.entries(workflow.connections)
    .filter(([, edges]) => edges.main.flat().some(edge => edge.node === name)).map(([node]) => node);
  assert.deepEqual(parents("Ответ серверу — результат анализа"), ["Проверить сохранённый анализ"]);
  assert.deepEqual(parents("Gemini — анализ заявки"), ["Анализ зарезервирован?"]);
  assert.deepEqual(parents("Telegram — уведомление менеджеру"), ["Разрешён резерв — отправка в Telegram"]);
  assert.deepEqual(parents("Bitrix24 — поиск сделки"), ["Разрешено — поиск сделки"]);
  assert.deepEqual(parents("CRM — применить снимок"), ["Разрешено — запись решения в CRM"]);
  const nodeNames = new Set(workflow.nodes.map(node => node.name));
  for (const [source, edges] of Object.entries(workflow.connections)) {
    assert.ok(nodeNames.has(source), source);
    for (const { node } of edges.main.flat()) assert.ok(nodeNames.has(node), node);
  }
});
