import { setTimeout as sleep } from "node:timers/promises";
import { EmbeddingError } from "./rag-embedding.js";

export async function retryEvaluationEmbedding<T>(
  operation: () => Promise<T>,
  wait: (ms: number) => Promise<unknown> = sleep,
  onRetry: (code: string, nextAttempt: number) => void = () => {},
): Promise<T> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof EmbeddingError) ||
          !["NETWORK_ERROR", "PROVIDER_TIMEOUT", "PROVIDER_UNAVAILABLE"].includes(error.code) ||
          attempt === 3) throw error;
      onRetry(error.code, attempt + 1);
      await wait(2000 * 2 ** (attempt - 1));
    }
  }
  throw new Error("UNREACHABLE");
}
