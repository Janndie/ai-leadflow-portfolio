import { normalizeEmbedding } from "./rag-embedding.js";
import { checkGrounding, type GroundingJudge, type GroundingSource, type Evidence } from "./rag-grounding.js";

export const RAG_CONTEXT_VERSION = 1;
export const RAG_CANDIDATE_THRESHOLD = 0.60;
export const RAG_CANDIDATE_LIMIT = 5;
export const HYBRID_SQL =
  "SELECT document_id, chunk_id, content FROM leadflow_knowledge.hybrid_demo_search($1::text,$2::jsonb,$3::integer,$4::double precision) WITH ORDINALITY AS h ORDER BY h.ordinality";

export const DEMO_QUERIES = Object.freeze({
  pricing: "Сколько стоит интеграция Bitrix24?",
  support: "Сколько дней длится бесплатная поддержка?",
  unknown: "Какую ставку НДС применяет компания?",
});

export type DemoCase = keyof typeof DEMO_QUERIES;
export type ContextResult =
  | { version: 1; status: "supported"; requires_review: true; evidence: Evidence[] }
  | { version: 1; status: "disabled" | "insufficient" | "unavailable"; requires_review: true; evidence: [] };

type Dependencies = {
  embed: (query: string) => Promise<number[]>;
  search: (sql: string, values: [string, string, number, number]) => Promise<GroundingSource[]>;
  judge: GroundingJudge;
};

export function isDemoDocument(id: string): boolean {
  return /^a1000000-0000-4000-8000-0000000000(?:0[1-9]|10)$/.test(id);
}

export async function prepareDemoContext(
  demoCase: string,
  config: { enabled?: boolean; syntheticOnly?: boolean },
  deps: Dependencies,
): Promise<ContextResult> {
  const empty = (status: "disabled" | "insufficient" | "unavailable"): ContextResult =>
    ({ version: RAG_CONTEXT_VERSION, status, requires_review: true, evidence: [] });
  if (config.enabled !== true) return empty("disabled");
  if (config.syntheticOnly !== true || !Object.hasOwn(DEMO_QUERIES, demoCase)) return empty("unavailable");

  // Fixed fixture input only. Never accept a raw lead or arbitrary text here.
  const query = DEMO_QUERIES[demoCase as DemoCase];
  try {
    const vector = normalizeEmbedding(await deps.embed(query));
    const sources = await deps.search(HYBRID_SQL, [
      query, JSON.stringify(vector), RAG_CANDIDATE_LIMIT, RAG_CANDIDATE_THRESHOLD,
    ]);
    if (!Array.isArray(sources) || sources.length > RAG_CANDIDATE_LIMIT ||
        sources.some(s => !s || !isDemoDocument(s.document_id) ||
          typeof s.chunk_id !== "string" || typeof s.content !== "string" ||
          !s.content.trim() || s.content.length > 10000)) return empty("unavailable");
    const result = await checkGrounding(query, sources, deps.judge);
    if (result.status !== "supported") return empty(result.status);
    return { version: RAG_CONTEXT_VERSION, status: "supported", requires_review: true, evidence: result.evidence };
  } catch {
    return empty("unavailable");
  }
}
