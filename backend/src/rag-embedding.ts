import { containsObviousSensitiveData } from "./rag-sensitive.js";
import { observedGeminiFetch, recordGeminiUsage } from "./rag-observability.js";
export const EMBEDDING_MODEL = "gemini-embedding-001";
export const EMBEDDING_DIMENSIONS = 768;

export type EmbeddingTask = "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY";

export type EmbeddingErrorCode =
  | "RATE_LIMIT"
  | "NETWORK_ERROR"
  | "PROVIDER_UNAVAILABLE"
  | "PROVIDER_TIMEOUT"
  | "INVALID_DOCUMENT"
  | "INVALID_EMBEDDING"
  | "AUTH_ERROR"
  | "CONFIGURATION_ERROR";

export class EmbeddingError extends Error {
  constructor(public readonly code: EmbeddingErrorCode) {
    super(code);
    this.name = "EmbeddingError";
  }
}

const endpoint =
  "https://generativelanguage.googleapis.com/v1beta/models/" +
  EMBEDDING_MODEL + ":embedContent";

export function normalizeEmbedding(value: unknown): number[] {
  if (!Array.isArray(value) || value.length !== EMBEDDING_DIMENSIONS ||
      !value.every((x: unknown) => typeof x === "number" && Number.isFinite(x))) {
    throw new EmbeddingError("INVALID_EMBEDDING");
  }
  const norm = Math.hypot(...value);
  if (!Number.isFinite(norm) || norm <= 0) {
    throw new EmbeddingError("INVALID_EMBEDDING");
  }
  return value.map((x: number) => x / norm);
}

async function readEmbedding(response: Response): Promise<number[]> {
  if (!response.body) throw new EmbeddingError("INVALID_EMBEDDING");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let json = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 128 * 1024) {
        await reader.cancel();
        throw new EmbeddingError("INVALID_EMBEDDING");
      }
      json += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
  try {
    const data = JSON.parse(json + decoder.decode());
    recordGeminiUsage(response,data);
    return normalizeEmbedding(data?.embedding?.values);
  } catch {
    throw new EmbeddingError("INVALID_EMBEDDING");
  }
}

function statusCode(status: number): EmbeddingErrorCode {
  if (status === 429) return "RATE_LIMIT";
  if (status === 401 || status === 403) return "AUTH_ERROR";
  if (status === 408 || status === 504) return "PROVIDER_TIMEOUT";
  if (status >= 500) return "PROVIDER_UNAVAILABLE";
  return "CONFIGURATION_ERROR";
}

/**
 * No hidden retries: the ingestion queue owns retry scheduling.
 * Send only approved knowledge content or sanitized search queries.
 */
export async function embedText(
  apiKey: string,
  text: string,
  taskType: EmbeddingTask,
  fetcher: typeof fetch = fetch,
): Promise<number[]> {
  if (!apiKey?.trim()) throw new EmbeddingError("CONFIGURATION_ERROR");
  if (typeof text !== "string" || !text.trim() || text.length > 10_000 || containsObviousSensitiveData(text)) {
    throw new EmbeddingError("INVALID_DOCUMENT");
  }
  if (taskType !== "RETRIEVAL_DOCUMENT" && taskType !== "RETRIEVAL_QUERY") {
    throw new EmbeddingError("CONFIGURATION_ERROR");
  }
  const signal = AbortSignal.timeout(30_000);
  try {
    const response = await observedGeminiFetch("embedding",EMBEDDING_MODEL,fetcher,endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey.trim(),
      },
      body: JSON.stringify({
        model: "models/" + EMBEDDING_MODEL,
        content: { parts: [{ text }] },
        taskType,
        outputDimensionality: EMBEDDING_DIMENSIONS,
      }),
      redirect: "error",
      signal,
    });
    if (!response.ok) {
      // Never expose provider response bodies, request content or credentials.
      await response.body?.cancel().catch(() => undefined);
      throw new EmbeddingError(statusCode(response.status));
    }
    return await readEmbedding(response);
  } catch (error) {
    if (error instanceof EmbeddingError) throw error;
    if (signal.aborted || (error instanceof Error && error.name === "TimeoutError")) {
      throw new EmbeddingError("PROVIDER_TIMEOUT");
    }
    throw new EmbeddingError("NETWORK_ERROR");
  }
}
