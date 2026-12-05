import Fastify, { LogController } from "fastify";
import cors from "@fastify/cors";
import { z } from "zod";
import { randomUUID, createHash } from "node:crypto";
import type { Pool } from "pg";
import type { preHandlerAsyncHookHandler } from "fastify";
import rateLimit from "@fastify/rate-limit";
import { authenticatedUserId } from "./admin-auth.js";
import { consentDocument } from "./privacy-config.js";
import { registerAdminPrivacyRoutes, registerPrivacyRoutes } from "./privacy-routes.js";
import { registerLeadConsent } from "./privacy-store.js";
import { registerTelegramRoutes } from "./telegram-routes.js";
import { dbErrorCode, pgText } from "./validation.js";

import { registerKnowledgeReadRoutes } from "./rag-admin-routes.js";
import { registerKnowledgeWriteRoutes } from "./rag-admin-write-routes.js";
import { registerPlaygroundRoutes, type PlaygroundDependencies } from "./rag-playground.js";
import { registerTestLeadRoutes, type TestLeadDependencies } from "./rag-test-lead.js";
import { registerReviewRoutes, type ReviewStore } from "./rag-review.js";
import { registerAnalyticsRoutes } from "./rag-analytics.js";

type AppOptions = {
  pool: Pick<Pool, "connect" | "query">;
  requireAdmin: preHandlerAsyncHookHandler;
  requireUser?: preHandlerAsyncHookHandler;
  adminUserIds?: ReadonlySet<string>;
  requireVersionedLeadConsent?: boolean;
  allowedOrigins?: string[];
  trustProxy?: string[];
  leadIntakeEnabled?: boolean;
  syntheticIntakeOnly?: boolean;
  enforceAdmissionLimits?: boolean;
  telegramToken?: string;
  telegramEditToken?: string;
  requireTelegramCard?: boolean;
  telegramApprovers?: string[];
  logger?: boolean;
  knowledgeAdminEnabled?: boolean;
  knowledgeIndexingEnabled?: boolean;
  knowledgePlayground?: PlaygroundDependencies;
  knowledgeTestLead?: TestLeadDependencies;
  knowledgeReview?: ReviewStore;
};

const safeRunError = /^(?:N8N_HTTP_[1-5]\d{2}|N8N_(?:EMPTY_RESPONSE|RESPONSE_TOO_LARGE|INVALID_RESPONSE|RESPONSE_ID_MISMATCH)|LEAD_DATA_UNAVAILABLE|DISPATCH_FAILED)$/;

function redactRunMessages(data: Record<string, unknown>, key: "workflowRuns" | "recentRuns") {
  const runs = data[key];
  if (!Array.isArray(runs)) return data;
  return { ...data, [key]: runs.map((run: unknown) => {
    if (typeof run !== "object" || run === null) return run;
    const { error, error_code, error_message, ...fields } = run as Record<string, unknown>;
    return {
      ...fields,
      ...(error !== undefined && { error: "Подробности ошибки скрыты" }),
      ...(error_code !== undefined && { error_code: error_code === null ? null :
        typeof error_code === "string" && safeRunError.test(error_code) ? error_code : "UNKNOWN" }),
      ...(error_message !== undefined && { error_message: error_message === null ? null :
        typeof error_message === "string" && safeRunError.test(error_message)
          ? error_message : "Подробности ошибки скрыты" }),
    };
  }) };
}

type AdminListRow = {
  id: string;
  full_name: string;
  company: string | null;
  status: string;
  created_at: Date;
  ai_score?: number | null;
  ai_priority?: string | null;
  ai_category?: string | null;
  ai_summary?: string | null;
};

const leadSchema = z.strictObject({
  fullName: pgText(2, 120),
  email: z.string().trim().max(254).pipe(z.email()),
  phone: pgText(0, 40).optional(),
  company: pgText(0, 200).optional(),
  message: pgText(10, 5000),
  source: z.literal("website"),
  consent: z.literal(true),
  privacy: z.strictObject({
    documentVersion: z.string().max(40),
    textVersion: z.string().max(40),
    accessDigest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  }).optional(),
});

export async function buildApp({
  pool, requireAdmin, requireUser, adminUserIds = new Set(), requireVersionedLeadConsent = false, allowedOrigins = [], trustProxy = [], leadIntakeEnabled = false, syntheticIntakeOnly = true, enforceAdmissionLimits = true,
  telegramToken, telegramEditToken, requireTelegramCard, telegramApprovers = [], logger = true, knowledgeAdminEnabled = false, knowledgeIndexingEnabled = false, knowledgePlayground, knowledgeTestLead, knowledgeReview,
}: AppOptions) {
  const app = Fastify({
    logger,
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 16 * 1024,
    requestTimeout: 15_000,
    trustProxy: trustProxy.length ? trustProxy : false,
  });

  app.addHook("onRequest", async (_request, reply) => {
    reply.header("Cache-Control", "no-store")
      .header("X-Content-Type-Options", "nosniff")
      .header("X-Frame-Options", "DENY")
      .header("Referrer-Policy", "no-referrer");
  });
  app.addHook("onResponse", async (request, reply) => {
    request.log.info({
      route: request.routeOptions.url,
      method: request.method,
      statusCode: reply.statusCode,
      responseTime: reply.elapsedTime,
    }, "Request completed");
  });
  app.setErrorHandler((error, request, reply) => {
    const status = typeof error === "object" && error !== null &&
      "statusCode" in error && typeof error.statusCode === "number"
      ? error.statusCode
      : 500;
    if (status === 429) {
      return reply.code(429).send({ code: "RATE_LIMITED", message: "Слишком много запросов" });
    }
    if (status === 413) return reply.code(413).send({ code: "BODY_TOO_LARGE" });
    if (status === 415) return reply.code(415).send({ code: "UNSUPPORTED_MEDIA_TYPE" });
    if (status >= 400 && status < 500) {
      return reply.code(status).send({ code: "INVALID_REQUEST" });
    }
    request.log.error("Unhandled request error");
    return reply.code(500).send({ code: "INTERNAL_ERROR" });
  });
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ code: "NOT_FOUND" }));

  await app.register(rateLimit, { global: false });

  app.get("/health", async () => ({
    status: "ok",
    service: "ai-leadflow-backend",
  }));


  if (requireUser) {
    await app.register(async privacy => {
      await registerPrivacyRoutes(privacy, pool, requireUser);
    }, { prefix: "/api/privacy" });
  }

  await app.register(async (intake) => {
    if (allowedOrigins.length) {
      await intake.register(cors, {
        origin: allowedOrigins,
        methods: ["POST"],
        allowedHeaders: ["Content-Type", "Idempotency-Key", "Authorization"],
        credentials: false,
        hideOptionsRoute: true,
      });
    }
    intake.post("/api/leads", {
      config: {
        rateLimit: {
          max: 5,
          timeWindow: "1 minute",
        },
      },
    }, async (request, reply) => {
      if (!leadIntakeEnabled) {
        return reply.code(503).send({ code: "INTAKE_DISABLED", message: "Приём заявок отключён" });
      }
      const result = leadSchema.safeParse(request.body);

      if (!result.success) {
        const errors = z.flattenError(result.error);

        const fieldErrors = Object.fromEntries(
          Object.entries(errors.fieldErrors).map(
            ([field, messages]) => [
              field,
              messages?.[0] ?? "Некорректное значение",
            ]
          )
        );

        return reply.code(400).send({
          code: "VALIDATION_ERROR",
          message: "Некорректные данные",
          fieldErrors,
        });
      }

      const lead = result.data;
      if (syntheticIntakeOnly && (lead.fullName !== "Тестовый клиент" ||
        lead.email !== "lead@example.test" || lead.phone ||
        (lead.company && lead.company !== "Демо-компания") ||
        !["Настроить автоматизацию входящих заявок", "Подключить уведомления о новых заявках"].includes(lead.message))) {
        return reply.code(422).send({ code: "SYNTHETIC_DATA_REQUIRED", message: "Подключённый стенд принимает только опубликованные тестовые примеры." });
      }
      const versioned = lead.privacy;
      let userId: string | null = null;
      if (requireVersionedLeadConsent && !versioned) {
        return reply.code(400).send({ code: "CONSENT_REQUIRED", message: "Подтвердите согласие на обработку данных тестовой заявки." });
      }
      if (versioned) {
        if (versioned.documentVersion !== consentDocument.documentVersion || versioned.textVersion !== consentDocument.textVersion) {
          return reply.code(409).send({ code: "CONSENT_VERSION_CHANGED", message: "Редакция согласия обновилась. Ознакомьтесь с новой версией." });
        }
        if (request.headers.authorization) {
          if (!requireUser) return reply.code(503).send({ code: "AUTH_UNAVAILABLE" });
          await requireUser.call(intake, request, reply);
          if (reply.sent) return;
          userId = authenticatedUserId(request) ?? null;
          if (!userId) return reply.code(401).send({ code: "UNAUTHORIZED" });
        }
        if (Boolean(userId) === Boolean(versioned.accessDigest)) {
          return reply.code(400).send({ code: "VALIDATION_ERROR", message: "Не удалось определить доступ к настройкам заявки." });
        }
      }

      const rawKey = request.headers["idempotency-key"];

      if (
        rawKey !== undefined &&
        (typeof rawKey !== "string" ||
          !z.uuid().safeParse(rawKey).success)
      ) {
        return reply.code(400).send({
          code: "INVALID_IDEMPOTENCY_KEY",
          message: "Idempotency-Key должен быть UUID",
        });
      }

      if (syntheticIntakeOnly && rawKey === undefined) {
        return reply.code(400).send({ code: "IDEMPOTENCY_KEY_REQUIRED", message: "Передайте ключ повторной отправки." });
      }

      const key = rawKey ?? null;
      const fingerprint = createHash("sha256")
        .update(JSON.stringify({
          fullName: lead.fullName,
          email: lead.email.toLowerCase(),
          phone: lead.phone || null,
          company: lead.company || null,
          message: lead.message,
          source: lead.source,
          consent: lead.consent,
          ...(versioned && { privacy: versioned, userId }),
        }))
        .digest("hex");

      const id = randomUUID();
      const createdAt = new Date().toISOString();

      try {
        const client = await pool.connect();

        let discard = false;
        try {
          await client.query("BEGIN");

          if (enforceAdmissionLimits) {
            const { rows } = await client.query<{ allowed: boolean }>(
              "SELECT leadflow_internal.reserve_intake($1) AS allowed",
              [key],
            );
            if (!rows[0]?.allowed) {
              await client.query("ROLLBACK");
              return reply.header("Retry-After", "60").code(429).send({ code: "INTAKE_CAPACITY_REACHED" });
            }
          }
          const inserted = await client.query(
            `INSERT INTO public.leads (
              id, full_name, email, phone, company,
              message, source, consent, created_at,
              idempotency_key, request_fingerprint
            )
            VALUES (
              $1, $2, $3, $4, $5,
              $6, $7, $8, $9, $10, $11
            )
            ON CONFLICT DO NOTHING`,
            [
              id,
              lead.fullName,
              lead.email,
              lead.phone || null,
              lead.company || null,
              lead.message,
              lead.source,
              lead.consent,
              createdAt,
              key,
              fingerprint,
            ]
          );

          if (inserted.rowCount === 1) {
            if (versioned) {
              await registerLeadConsent(client, id, userId, versioned.accessDigest ?? null);
            }
            await client.query(
              `INSERT INTO public.workflow_runs (lead_id)
               VALUES ($1)`,
              [id]
            );

            await client.query("COMMIT");

            return reply.code(202).send({
              id,
              status: "received",
              createdAt,
            });
          }

          const previous = await client.query<{
            id: string;
            created_at: Date;
            request_fingerprint: string | null;
          }>(
            `SELECT *
             FROM leadflow_internal.find_lead_by_idempotency_key($1)`,
            [key]
          );

          const existing = previous.rows[0];

          if (!existing) {
            throw new Error("Idempotency record not found");
          }

          if (existing.request_fingerprint !== fingerprint) {
            await client.query("ROLLBACK");

            return reply.code(409).send({
              code: "IDEMPOTENCY_CONFLICT",
              message: "Ключ уже использован для другой заявки",
            });
          }

          await client.query("COMMIT");

          return reply.code(202).send({
            id: existing.id,
            status: "received",
            createdAt: new Date(existing.created_at).toISOString(),
          });
        } catch (error) {
          try {
            await client.query("ROLLBACK");
          } catch {
            discard = true;
          }
          throw error;
        } finally {
          client.release(discard);
        }
      } catch (error) {
        request.log.error({ dbCode: dbErrorCode(error) }, "Failed to create lead");

        return reply.code(500).send({
          code: "DATABASE_ERROR",
          message: "Не удалось сохранить заявку",
        });
      }
    });

  });

  await app.register(async (admin) => {
    admin.addHook("preHandler", requireAdmin);
    if (knowledgeAdminEnabled) {
      registerKnowledgeReadRoutes(admin, pool);
      registerKnowledgeWriteRoutes(admin, pool, knowledgeIndexingEnabled);
      registerPlaygroundRoutes(admin, knowledgePlayground);
      registerTestLeadRoutes(admin, knowledgeTestLead, knowledgeReview);
      registerReviewRoutes(admin, knowledgeReview);
      registerAnalyticsRoutes(admin,pool,Boolean(knowledgeReview));
    }
    if (requireUser) registerAdminPrivacyRoutes(admin, pool, adminUserIds);
    const adminRateLimit = { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } };

    admin.get(
      "/me",
      adminRateLimit,
      async () => ({
        authenticated: true,
        role: "admin",
      })
    );


    admin.get(
      "/monitoring",
      adminRateLimit,
      async (request, reply) => {
        try {
          const result = await pool.query<{ monitoring: Record<string, unknown> | null }>(
            `SELECT leadflow_internal.get_admin_monitoring()
             AS monitoring`
          );

          const monitoring = result.rows[0]?.monitoring;

          if (!monitoring) {
            return reply.code(500).send({
              code: "MONITORING_UNAVAILABLE",
              message: "Данные мониторинга недоступны",
            });
          }

          return reply.send(redactRunMessages(monitoring, "recentRuns"));
        } catch (error) {
          request.log.error({ dbCode: dbErrorCode(error) }, "Monitoring query failed");

          return reply.code(500).send({
            code: "DATABASE_ERROR",
            message: "Не удалось получить статистику",
          });
        }
      }
    );

    const adminLeadsQuery = z.object({
      limit: z.coerce.number().int().min(1).max(50).default(20),
      offset: z.coerce.number().int().min(0).max(10_000).default(0),
    });

    admin.get(
      "/leads",
      adminRateLimit,
      async (request, reply) => {
        const parsed = adminLeadsQuery.safeParse(request.query);

        if (!parsed.success) {
          return reply.code(400).send({
            code: "INVALID_QUERY",
            message: "Некорректные параметры запроса",
          });
        }

        const { limit, offset } = parsed.data;

        try {
          const result = await pool.query<AdminListRow>(
            `SELECT *
             FROM leadflow_internal.list_admin_leads(
               $1::integer, $2::integer
             )`,
            [limit, offset]
          );

          return {
            items: result.rows.map(row => ({
              id: row.id,
              full_name: row.full_name,
              company: row.company,
              status: row.status,
              created_at: row.created_at,
              ai_score: row.ai_score ?? null,
              ai_priority: row.ai_priority ?? null,
              ai_category: row.ai_category ?? null,
              ai_summary: row.ai_summary ?? null,
            })),
            limit,
            offset,
          };
        } catch (error) {
          request.log.error({ dbCode: dbErrorCode(error) }, "Failed to fetch admin leads");

          return reply.code(500).send({
            code: "DATABASE_ERROR",
            message: "Не удалось получить заявки",
          });
        }
      }
    );

    admin.get(
      "/leads/:id",
      adminRateLimit,
      async (request, reply) => {
        const params = z.object({
          id: z.uuid(),
        }).safeParse(request.params);

        if (!params.success) {
          return reply.code(400).send({
            code: "INVALID_LEAD_ID",
            message: "Некорректный ID заявки",
          });
        }

        try {
          const result = await pool.query<{ details: Record<string, unknown> | null }>(
            `SELECT leadflow_internal.get_admin_lead_details(
              $1::uuid
            ) AS details`,
            [params.data.id]
          );

          const details = result.rows[0]?.details;

          if (!details) {
            return reply.code(404).send({
              code: "LEAD_NOT_FOUND",
              message: "Заявка не найдена",
            });
          }

          const safeDetails = redactRunMessages({ ...details }, "workflowRuns");
          const { response, managerDecision, events } = safeDetails;
          if (Array.isArray(events)) {
            safeDetails.events = events.map((event: unknown) => {
              if (typeof event !== "object" || event === null) return event;
              const { metadata, error, ...history } = event as Record<string, unknown>;
              return history;
            });
          }
          // Support deployments that still use the previous SQL function.
          if (typeof response === "object" && response !== null &&
              !(typeof managerDecision === "object" && managerDecision !== null &&
                "action" in managerDecision && managerDecision.action === "approve")) {
            safeDetails.response = { ...response, finalResponse: null };
          }
          return reply.send(safeDetails);
        } catch (error) {
          request.log.error({ dbCode: dbErrorCode(error) }, "Failed to get lead details");

          return reply.code(500).send({
            code: "DATABASE_ERROR",
            message: "Не удалось получить данные заявки",
          });
        }
      }
    );

  }, { prefix: "/api/admin" });

  await app.register(async telegram => {
    registerTelegramRoutes(telegram, { pool, telegramToken, telegramEditToken, requireTelegramCard, telegramApprovers });
  });

  return app;
}
