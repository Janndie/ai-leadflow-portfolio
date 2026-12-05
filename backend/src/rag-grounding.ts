import { containsObviousSensitiveData } from "./rag-sensitive.js";

export type GroundingSource = { document_id: string; chunk_id: string; content: string };
export type Evidence = { document_id: string; chunk_id: string; quote: string };
export type GroundingResult =
  | { status: "supported"; evidence: Evidence[] }
  | { status: "insufficient" | "unavailable"; evidence: [] };

export type GroundingJudge = (query: string, sources: readonly { source: number; text: string }[]) => Promise<unknown>;

export async function checkGrounding(
  query: string, sources: readonly GroundingSource[], judge: GroundingJudge,
): Promise<GroundingResult> {
  const unavailable = { status: "unavailable", evidence: [] } as const;
  if (!query.trim() || Array.from(query).length > 1200 || sources.length > 5 ||
      containsObviousSensitiveData(query) ||
      sources.some(s => !s.content.trim() || s.content.length > 10000 || containsObviousSensitiveData(s.content))) {
    return { ...unavailable, evidence: [] };
  }
  if (!sources.length) return { status: "insufficient", evidence: [] };
  try {
    const raw = await judge(query, sources.map((s, i) => ({ source: i + 1, text: s.content })));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error();
    const result = raw as { status?: unknown; evidence?: unknown };
    if (result.status === "insufficient" && Array.isArray(result.evidence) && !result.evidence.length) {
      return { status: "insufficient", evidence: [] };
    }
    if (result.status !== "supported" || !Array.isArray(result.evidence) ||
        result.evidence.length < 1 || result.evidence.length > 5) throw new Error();
    const evidence: Evidence[] = [];
    for (const entry of result.evidence) {
      if (!entry || !Number.isInteger(entry.source) || entry.source < 1 || entry.source > sources.length ||
          typeof entry.quote !== "string" || entry.quote.trim().length < 8 ||
          entry.quote.length > 2000) throw new Error();
      const source = sources[entry.source - 1]!;
      if (containsObviousSensitiveData(entry.quote) || !source.content.includes(entry.quote)) throw new Error();
      evidence.push({ document_id: source.document_id, chunk_id: source.chunk_id, quote: entry.quote });
    }
    return { status: "supported", evidence };
  } catch {
    // Invalid evidence and provider failure must not become a positive decision.
    return { status: "unavailable", evidence: [] };
  }
}
