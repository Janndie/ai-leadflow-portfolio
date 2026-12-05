import { normalizeEmbedding } from "./rag-embedding.js";

export type KnowledgeMatch = {
  document_id: string;
  chunk_id: string;
  document_title: string;
  category: string;
  chunk_index: number;
  content: string;
  similarity: number;
};

export const SEARCH_SQL =
  "SELECT * FROM leadflow_knowledge.search_knowledge($1::jsonb, $2::integer, $3::double precision)";

export type SearchQuery = (sql: string, values: [string, number, number]) => Promise<KnowledgeMatch[]>;

export async function retrieveKnowledge(
  text: string,
  embed: (text: string) => Promise<number[]>,
  query: SearchQuery,
  options: { limit?: number; minSimilarity?: number } = {},
): Promise<KnowledgeMatch[]> {
  const limit = options.limit ?? 5;
  const minSimilarity = options.minSimilarity ?? 0.65;
  if (typeof text !== "string" || !text.trim() || Array.from(text).length > 1200) {
    throw new Error("INVALID_SEARCH_QUERY");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 10 ||
      !Number.isFinite(minSimilarity) || minSimilarity < -1 || minSimilarity > 1) {
    throw new Error("INVALID_SEARCH_OPTIONS");
  }
  const embedding = normalizeEmbedding(await embed(text.trim()));
  const matches = await query(SEARCH_SQL, [JSON.stringify(embedding), limit, minSimilarity]);
  if (!Array.isArray(matches) || matches.length > limit ||
      !matches.every(row => row && typeof row.document_id === "string" &&
        typeof row.chunk_id === "string" && typeof row.document_title === "string" &&
        typeof row.category === "string" && typeof row.content === "string" &&
        Number.isInteger(row.chunk_index) && row.chunk_index >= 0 &&
        Number.isFinite(row.similarity) && row.similarity >= minSimilarity - 1e-6 &&
        row.similarity <= 1 + 1e-6)) {
    throw new Error("INVALID_SEARCH_RESULT");
  }
  return matches;
}
