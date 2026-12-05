import "dotenv/config";
import { createAuthHandlers } from "./admin-auth.js";
import { buildApp } from "./app.js";
import { createRuntimePool } from "./db.js";

function list(value: string | undefined) {
  return (value ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
}

try {
  if (process.env.LEADFLOW_RUNTIME !== "connected") {
    throw new Error("Connected API runtime requires explicit opt-in");
  }
  const pool = createRuntimePool("api");
  const allowedOrigins = list(process.env.LEAD_ALLOWED_ORIGINS);
  for (const origin of allowedOrigins) {
    const url = new URL(origin);
    const localHttp = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (origin !== url.origin || (url.protocol !== "https:" && !localHttp)) {
      throw new Error("Invalid lead origin configuration");
    }
  }

  const { requireUser, requireAdmin, admins } = createAuthHandlers();
  const app = await buildApp({
    pool,
    requireAdmin,
    requireUser,
    adminUserIds: admins,
    requireVersionedLeadConsent: true,
    leadIntakeEnabled: process.env.LEAD_INTAKE_ENABLED === "true",
    allowedOrigins,
    trustProxy: list(process.env.TRUSTED_PROXY_CIDRS),
    telegramToken: process.env.TELEGRAM_APPROVAL_TOKEN,
    telegramEditToken: process.env.TELEGRAM_EDIT_TOKEN,
    telegramApprovers: list(process.env.TELEGRAM_APPROVER_IDS),
  });

  await app.listen({ port: Number(process.env.PORT ?? 3001), host: process.env.LEADFLOW_BIND_HOST ?? "127.0.0.1" });
} catch {
  console.error("Could not start API. Check LEADFLOW_RUNTIME, authentication, networking and port configuration.");
  process.exitCode = 1;
}
