import { z } from "zod";

export function dbErrorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error &&
      typeof error.code === "string" && /^[A-Z0-9]{5}$/.test(error.code)) {
    return error.code;
  }
  return "UNKNOWN";
}

export const pgText = (min: number, max: number) => z.string().trim().min(min).max(max)
  .refine((value) => !value.includes("\0"), "Недопустимый символ");
