import { setTimeout as sleep } from "node:timers/promises";

export function safeDbErrorCode(error: unknown): string {
  if (typeof error !== "object" || error === null) return "INTERNAL_ERROR";
  const e = error as { code?: unknown; message?: unknown };
  if (typeof e.code === "string" &&
      (/^[0-9A-Z]{5}$/.test(e.code) ||
        ["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EPIPE", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH"].includes(e.code))) {
    return e.code;
  }
  if (e.message === "Query read timeout") return "DB_QUERY_TIMEOUT";
  if (e.message === "Connection terminated unexpectedly" ||
      e.message === "Connection terminated") return "DB_CONNECTION_LOST";
  if (e.message === "timeout exceeded when trying to connect") return "DB_CONNECTION_TIMEOUT";
  return "INTERNAL_ERROR";
}

export async function retryEvaluationRead<T>(
  read: () => Promise<T>,
  wait: (ms: number) => Promise<unknown> = sleep,
  onRetry: (code: string, attempt: number) => void = () => {},
): Promise<T> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try { return await read(); }
    catch (error) {
      const code = safeDbErrorCode(error);
      const transient = /^08[0-9A-Z]{3}$/.test(code) ||
        ["57P01", "57P02", "57P03", "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EPIPE", "EAI_AGAIN",
          "DB_QUERY_TIMEOUT", "DB_CONNECTION_LOST", "DB_CONNECTION_TIMEOUT"].includes(code);
      if (!transient || attempt === 3) throw error;
      onRetry(code, attempt + 1);
      await wait(1000 * 2 ** (attempt - 1));
    }
  }
  throw new Error("UNREACHABLE");
}
