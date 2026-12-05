import { containsObviousSensitiveData } from "./rag-sensitive.js";
import { chunkDocument } from "./rag-chunking.js";
import { EMBEDDING_MODEL, EmbeddingError, normalizeEmbedding, type EmbeddingErrorCode } from "./rag-embedding.js";

export type IngestionJob = {
  job_id: string;
  document_id: string;
  document_version: number;
  content: string;
  claim_token: string;
};

export type IndexedChunk = { content: string; embedding: number[] };

export interface IngestionStore {
  claim(): Promise<IngestionJob | undefined>;
  renew(job: IngestionJob): Promise<boolean>;
  complete(job: IngestionJob, model: string, chunks: IndexedChunk[]): Promise<boolean>;
  fail(job: IngestionJob, code: EmbeddingErrorCode): Promise<boolean>;
}

export type IngestionResult = "idle" | "completed" | "failed" | "lease_lost" | "stopped";

export async function ingestNext(
  store: IngestionStore,
  embed: (text: string) => Promise<number[]>,
  stopping: () => boolean = () => false,
  now: () => number = Date.now,
): Promise<IngestionResult> {
  if (stopping()) return "stopped";
  const job = await store.claim();
  if (!job) return "idle";
  if (stopping()) return "stopped";

  let chunks;
  try {
    if (containsObviousSensitiveData(job.content)) throw new Error("SENSITIVE_DOCUMENT");
    chunks = chunkDocument(job.content);
  } catch {
    return await store.fail(job, "INVALID_DOCUMENT") ? "failed" : "lease_lost";
  }

  const indexed: IndexedChunk[] = [];
  let lastRenewed = now();
  for (const chunk of chunks) {
    if (stopping()) return "stopped";
    if (now() - lastRenewed >= 120_000) {
      if (!await store.renew(job)) return "lease_lost";
      lastRenewed = now();
    }
    try {
      const embedding = normalizeEmbedding(await embed(chunk.content));
      indexed.push({ content: chunk.content, embedding });
    } catch (error) {
      const code = error instanceof EmbeddingError ? error.code : "CONFIGURATION_ERROR";
      return await store.fail(job, code) ? "failed" : "lease_lost";
    }
  }

  if (stopping()) return "stopped";
  if (!await store.renew(job)) return "lease_lost";
  return await store.complete(job, EMBEDDING_MODEL, indexed) ? "completed" : "lease_lost";
}
