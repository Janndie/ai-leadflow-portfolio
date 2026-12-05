import { prepareDemoContext, type ContextResult, type DemoCase } from "./rag-context.js";
import type { GroundingSource } from "./rag-grounding.js";

const approved = {
  pricing: [
    { id: "a1000000-0000-4000-8000-000000000002", pattern: /Базовая стоимость —\s+от 15000 рублей\./u },
    { id: "a1000000-0000-4000-8000-000000000001", pattern: /Интеграция Bitrix24 — от 15000 рублей\./u },
  ],
  support: [
    { id: "a1000000-0000-4000-8000-000000000006", pattern: /После внедрения предоставляется 14 календарных дней\s+бесплатной технической поддержки\./u },
  ],
} as const;

export async function prepareDemoReplyContext(
  demoCase: DemoCase,
  config: Parameters<typeof prepareDemoContext>[1],
  deps: Parameters<typeof prepareDemoContext>[2],
): Promise<ContextResult> {
  let sources: GroundingSource[] = [];
  const result = await prepareDemoContext(demoCase, config, {
    ...deps,
    search: async (sql, values) => {
      sources = await deps.search(sql, values);
      return sources;
    },
  });
  if (result.status !== "supported") return result;
  // A positive judgment is not enough. For the fixed demo, require a
  // complete approved fact in the same retrieved source as its valid quote.
  if (demoCase !== "unknown") {
    for (const rule of approved[demoCase]) {
      for (const e of result.evidence) {
        if (e.document_id !== rule.id) continue;
        const source = sources.find(s => s.document_id === e.document_id && s.chunk_id === e.chunk_id);
        const passage = source?.content.match(rule.pattern)?.[0];
        if (passage && passage.includes(e.quote)) {
          return { ...result, evidence: [{ ...e, quote: passage }] };
        }
      }
    }
  }
  return { version: 1, status: "unavailable", requires_review: true, evidence: [] };
}

export function composeDemoReply(demoCase: DemoCase, context: ContextResult): string | null {
  if (context.status === "insufficient" && demoCase === "unknown") {
    return "Здравствуйте! Информацию о применимой ставке НДС необходимо уточнить у менеджера.";
  }
  if (context.status !== "supported" || demoCase === "unknown" || context.evidence.length !== 1) return null;
  const e = context.evidence[0]!;
  // Only the frozen demo facts can be rendered by these templates.
  if (!approved[demoCase].some(rule => rule.id === e.document_id && e.quote.match(rule.pattern)?.[0] === e.quote)) return null;
  if (demoCase === "pricing") return "Здравствуйте! Базовая стоимость интеграции Bitrix24 — от 15 000 рублей.";
  return "Здравствуйте! После внедрения предоставляется 14 календарных дней бесплатной технической поддержки.";
}
