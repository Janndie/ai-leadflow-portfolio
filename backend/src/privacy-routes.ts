import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from "fastify";
import { z } from "zod";
import { authenticatedUserId } from "./admin-auth.js";
import { consentDocument, cookiePolicyVersion } from "./privacy-config.js";
import {
  createRequest, getAdminRequest, useGuestAccess, listAdminRequests, listConsents,
  listSubjectRequests, requestTypes, statuses, updateRequest, withdrawConsent,
  type PrivacyPool, type Subject,
} from "./privacy-store.js";

const guestCredentials = /^Privacy ([0-9a-f-]{36})\.([0-9a-f]{64})$/;
const uuid = z.uuid();
const description = (limit: number) => z.string().trim().min(1).max(limit).refine(value => !value.includes("\0"));
const pagination = {
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
};
const page = z.strictObject(pagination);
const requestQuery = z.strictObject({ ...pagination, status: z.enum(statuses).optional(), type: z.enum(requestTypes).optional() });
const idParam = z.strictObject({ id: uuid });
const cookieSchema = z.strictObject({
  policyVersion: z.literal(cookiePolicyVersion),
  functional: z.boolean(),
  analytics: z.boolean(),
  marketing: z.boolean(),
});
const newRequest = z.strictObject({
  type: z.enum(["access", "correction", "restriction", "erasure"]),
  details: description(2000).optional(),
  clientRequestId: uuid,
}).refine(value => value.type !== "correction" || Boolean(value.details));
const withdrawal = z.strictObject({ reason: description(500).optional() });
const modification = z.strictObject({
  revision: z.number().int().min(0).max(2_000_000_000),
  status: z.enum(statuses),
  assignedTo: uuid.nullable().optional(),
  response: description(4000).nullable().optional(),
  rejectionReason: description(1000).optional(),
  verifyIdentity: z.literal(true).optional(),
}).refine(value => value.status === "rejected" || value.rejectionReason === undefined);

const readLimit = { config: { rateLimit: { max: 90, timeWindow: "1 minute" } } };
const writeLimit = { config: { rateLimit: { max: 12, timeWindow: "1 minute" } } };

function error(reply: FastifyReply, status: number, code: string, message: string) {
  return reply.code(status).send({ code, message });
}

const invalid = (reply: FastifyReply) => error(reply, 400, "VALIDATION_ERROR", "Проверьте поля и параметры запроса.");
const missing = (reply: FastifyReply) => error(reply, 404, "NOT_FOUND", "Запись не найдена.");

const preferenceFields = 'policy_version AS "policyVersion", functional, analytics, marketing, updated_at AS "updatedAt"';

export async function registerPrivacyRoutes(
  app: FastifyInstance,
  pool: PrivacyPool,
  requireUser: preHandlerAsyncHookHandler,
) {
  const subjects = new WeakMap<FastifyRequest, Subject>();

  async function requireSubject(request: FastifyRequest, reply: FastifyReply) {
    const authorization = request.headers.authorization;
    if (authorization?.startsWith("Privacy ")) {
      const match = guestCredentials.exec(authorization);
      if (match && uuid.safeParse(match[1]).success
        && await useGuestAccess(pool, match[1], createHash("sha256").update(match[2]).digest("hex"))) {
        subjects.set(request, { userId: null, leadId: match[1] });
        return;
      }
      return error(reply, 401, "INVALID_CREDENTIALS", "Проверьте номер заявки и код доступа.");
    }
    await requireUser.call(app, request, reply);
    if (reply.sent) return;
    const userId = authenticatedUserId(request);
    if (!userId) return error(reply, 401, "UNAUTHORIZED", "Требуется авторизация.");
    subjects.set(request, { userId, leadId: null });
  }

  app.get("/documents/lead-consent", readLimit, async () => consentDocument);

  app.post("/guest-code/rotation", writeLimit, async (request, reply) => {
    const match = guestCredentials.exec(request.headers.authorization ?? "");
    if (!match || !uuid.safeParse(match[1]).success) {
      return error(reply, 401, "INVALID_CREDENTIALS", "Проверьте номер заявки и код доступа.");
    }
    const body = z.strictObject({ replacement: z.string().regex(/^[0-9a-f]{64}$/) }).safeParse(request.body);
    if (!body.success) return invalid(reply);
    const digest = (value: string) => createHash("sha256").update(value).digest("hex");
    if (!await useGuestAccess(pool, match[1], digest(match[2]), digest(body.data.replacement))) {
      return error(reply, 401, "INVALID_CREDENTIALS", "Проверьте номер заявки и код доступа.");
    }
    return { rotated: true };
  });

  await app.register(async scope => {
    scope.addHook("preHandler", requireSubject);

    scope.get("/consents", readLimit, async (request, reply) => {
      const args = page.safeParse(request.query);
      if (!args.success) return invalid(reply);
      const { limit, offset } = args.data;
      return { items: await listConsents(pool, subjects.get(request)!, limit, offset) };
    });

    scope.post("/consents/:id/withdrawal", writeLimit, async (request, reply) => {
      const params = idParam.safeParse(request.params);
      const body = withdrawal.safeParse(request.body);
      if (!params.success || !body.success) return invalid(reply);
      const outcome = await withdrawConsent(pool, subjects.get(request)!, params.data.id, body.data.reason ?? null);
      if (outcome === "not_found") return missing(reply);
      return { status: "withdrawn" };
    });

    scope.get("/requests", readLimit, async (request, reply) => {
      const args = page.safeParse(request.query);
      if (!args.success) return invalid(reply);
      const { limit, offset } = args.data;
      return { items: await listSubjectRequests(pool, subjects.get(request)!, limit, offset) };
    });

    scope.post("/requests", writeLimit, async (request, reply) => {
      const body = newRequest.safeParse(request.body);
      if (!body.success) return invalid(reply);
      const { type, details, clientRequestId } = body.data;
      const item = await createRequest(pool, subjects.get(request)!, type, details ?? null, clientRequestId);
      if (!item) return error(reply, 409, "REQUEST_CONFLICT", "Номер отправки уже использован для другого обращения.");
      return reply.code(201).send(item);
    });

    scope.get("/cookie-preferences", readLimit, async (request, reply) => {
      const userId = subjects.get(request)!.userId;
      if (!userId) return error(reply, 403, "ACCOUNT_REQUIRED", "Эта настройка доступна в аккаунте.");
      const result = await pool.query(
        `SELECT ${preferenceFields} FROM leadflow_privacy.cookie_preferences WHERE user_id = $1`, [userId],
      );
      return { preference: result.rows[0] ?? null };
    });

    scope.put("/cookie-preferences", writeLimit, async (request, reply) => {
      const userId = subjects.get(request)!.userId;
      if (!userId) return error(reply, 403, "ACCOUNT_REQUIRED", "Эта настройка доступна в аккаунте.");
      const args = cookieSchema.safeParse(request.body);
      if (!args.success) return invalid(reply);
      const { policyVersion, functional, analytics, marketing } = args.data;
      const result = await pool.query(
        `INSERT INTO leadflow_privacy.cookie_preferences (user_id, policy_version, functional, analytics, marketing)
          VALUES ($1, $2, $3, $4, $5)
          ON CONFLICT (user_id) DO UPDATE SET policy_version = EXCLUDED.policy_version,
            functional = EXCLUDED.functional, analytics = EXCLUDED.analytics,
            marketing = EXCLUDED.marketing, updated_at = now()
          RETURNING ${preferenceFields}`,
        [userId, policyVersion, functional, analytics, marketing],
      );
      return { preference: result.rows[0] };
    });
  });
}

export function registerAdminPrivacyRoutes(app: FastifyInstance, pool: PrivacyPool, admins: ReadonlySet<string>) {
  app.get("/privacy/assignees", readLimit, async request => ({
    items: [...admins].filter(id => uuid.safeParse(id).success).map(id => ({
      id, current: authenticatedUserId(request) === id,
    })),
  }));

  app.get("/privacy/requests", readLimit, async (request, reply) => {
    const args = requestQuery.safeParse(request.query);
    if (!args.success) return invalid(reply);
    const { status, type, limit, offset } = args.data;
    return { items: await listAdminRequests(pool, status ?? null, type ?? null, limit, offset) };
  });

  app.get("/privacy/requests/:id", readLimit, async (request, reply) => {
    const args = idParam.safeParse(request.params);
    if (!args.success) return invalid(reply);
    const data = await getAdminRequest(pool, args.data.id);
    return data ?? missing(reply);
  });

  app.patch("/privacy/requests/:id", writeLimit, async (request, reply) => {
    const args = idParam.safeParse(request.params);
    const body = modification.safeParse(request.body);
    if (!args.success || !body.success) return invalid(reply);
    const actor = authenticatedUserId(request);
    if (!actor) return error(reply, 403, "FORBIDDEN", "Недостаточно прав.");
    if (body.data.assignedTo && !admins.has(body.data.assignedTo)) return invalid(reply);
    const outcome = await updateRequest(pool, args.data.id, actor, body.data);
    switch (outcome) {
      case "not_found": return missing(reply);
      case "conflict": return error(reply, 409, "REVISION_CONFLICT", "Обращение уже изменилось. Обновите карточку.");
      case "transition": return error(reply, 409, "INVALID_TRANSITION", "Этот переход между статусами недоступен.");
      case "verification": return error(reply, 409, "VERIFICATION_REQUIRED", "Добавьте ответ. Для статуса «Выполнен» также подтвердите проверку личности.");
      case "reason": return error(reply, 400, "REASON_REQUIRED", "Укажите основание отказа.");
      default: return { status: outcome };
    }
  });
}
