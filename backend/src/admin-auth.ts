import { createClient } from "@supabase/supabase-js";
import type { FastifyRequest, preHandlerAsyncHookHandler } from "fastify";
import { z } from "zod";

const identities = new WeakMap<FastifyRequest, string>();
const verifiedMfa = new WeakSet<FastifyRequest>();
const claimsSchema = z.object({ sub: z.uuid(), aal: z.literal("aal2") });

function hasVerifiedMfa(token: string, userId: string): boolean {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    const claims = claimsSchema.safeParse(payload);
    return claims.success && claims.data.sub === userId;
  } catch {
    return false;
  }
}
export const authenticatedUserId = (request: FastifyRequest) => identities.get(request);

export function createAuthHandlers({
  url = process.env.SUPABASE_URL,
  key = process.env.SUPABASE_PUBLISHABLE_KEY,
  adminUserIds = process.env.ADMIN_USER_IDS ?? "",
  fetcher = globalThis.fetch,
} = {}) {
  const admins = new Set(adminUserIds.split(",").map((id) => id.trim()).filter(Boolean));

  if (!url || !key || admins.size === 0) {
    throw new Error("Missing Supabase Auth configuration");
  }
  const authUrl = new URL(url);
  if (authUrl.protocol !== "https:" || authUrl.username || authUrl.password) {
    throw new Error("Supabase Auth requires HTTPS");
  }

  const supabase = createClient(url, key, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
    global: {
      fetch: (input, init) => {
        const deadline = AbortSignal.timeout(5_000);
        return fetcher(input, {
          ...init,
          redirect: "error",
          signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline,
        });
      },
    },
  });

  const requireUser: preHandlerAsyncHookHandler = async (request, reply) => {
    const authorization = request.headers.authorization;
    if (!authorization?.startsWith("Bearer ")) {
      return reply.code(401).send({ code: "UNAUTHORIZED", message: "Требуется авторизация" });
    }
    const token = authorization.slice(7).trim();
    if (!token) return reply.code(401).send({ code: "UNAUTHORIZED" });
    if (token.length > 8192 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) {
      return reply.code(401).send({ code: "INVALID_TOKEN" });
    }

    try {
      const { data, error } = await supabase.auth.getUser(token);
      if (error?.name === "AuthRetryableFetchError" || (error?.status ?? 0) >= 500) {
        throw new Error("Auth provider unavailable");
      }
      if (error || !data.user || data.user.is_anonymous || !z.uuid().safeParse(data.user.id).success) {
        return reply.code(401).send({ code: "INVALID_TOKEN" });
      }
      identities.set(request, data.user.id);
      // Читаем уровень MFA только из того JWT, который уже проверил Supabase Auth.
      if (hasVerifiedMfa(token, data.user.id)) verifiedMfa.add(request);
    } catch {
      return reply.code(503).send({ code: "AUTH_UNAVAILABLE", message: "Сервис авторизации недоступен" });
    }
  };

  const requireAdmin: preHandlerAsyncHookHandler = async (request, reply) => {
    await requireUser.call(request.server, request, reply);
    if (reply.sent) return;
    if (!admins.has(identities.get(request) ?? "")) {
      return reply.code(403).send({ code: "FORBIDDEN", message: "Недостаточно прав" });
    }
    if (!verifiedMfa.has(request)) {
      return reply.code(403).send({ code: "MFA_REQUIRED", message: "Подтвердите вход кодом двухфакторной аутентификации" });
    }
  };

  return { requireUser, requireAdmin, admins };
}

export function createRequireAdmin(options?: Parameters<typeof createAuthHandlers>[0]) {
  return createAuthHandlers(options).requireAdmin;
}
