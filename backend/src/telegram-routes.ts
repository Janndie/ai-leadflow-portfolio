import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { dbErrorCode, pgText } from "./validation.js";

type TelegramOptions = {
  pool: Pick<Pool, "query">;
  telegramToken?: string;
  telegramEditToken?: string;
  requireTelegramCard?: boolean;
  telegramApprovers: string[];
};

export function registerTelegramRoutes(
  app: FastifyInstance, { pool, telegramToken, telegramEditToken, requireTelegramCard = true, telegramApprovers }: TelegramOptions,
) {
  // The backend verifies approvers independently of workflow configuration.
  const telegramApproverIds = new Set(
    telegramApprovers.filter((id) => /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n)
  );

  const digest = (token?: string) => token && token.length >= 32 ? createHash("sha256").update(token).digest() : null;
  const decisionDigest = digest(telegramToken);
  const editDigest = digest(telegramEditToken ?? (requireTelegramCard ? undefined : telegramToken));
  const distinctTokens = !requireTelegramCard || (decisionDigest && editDigest && !timingSafeEqual(decisionDigest, editDigest));
  const messageId = z.number().int().positive().max(2_147_483_647);
  const validCard = async (leadId: string, manager: string, chatId: string, id: number) => {
    const { rows } = await pool.query<{ allowed: boolean }>(
      "SELECT leadflow_internal.is_telegram_card($1, $2, $3, $4) AS allowed",
      [leadId, manager, chatId, id],
    );
    return rows[0]?.allowed === true;
  };
  const rateLimit = { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } };

  const telegramUserId = z.union([
    z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    z.string().regex(/^[1-9]\d{0,18}$/),
  ]).transform(String).refine((id) => BigInt(id) <= 9223372036854775807n);
  const callbackId = z.string().min(1).max(128).regex(/^[^\s\p{Cc}]+$/u);

  const telegramDecisionSchema = z.object({
    leadId: z.uuid(),
    action: z.enum(["approve", "reject"]),
    chatId: telegramUserId.optional(),
    messageId: messageId.optional(),
    telegramUserId,
    callbackQueryId: callbackId,
  }).strict();

  type TelegramDecision = {
    outcome: "recorded" | "already_recorded" | "conflict" | "not_found" | "invalid_state" | "callback_conflict";
    saved_action: "approve" | "reject" | null;
    decided_at: Date | null;
  };

  app.post("/api/integrations/telegram/decisions", rateLimit, async (request, reply) => {
    const authError = telegramAuthFailure(request.headers["x-leadflow-telegram-token"], decisionDigest);
    if (authError?.status === 503) {
      return reply.code(503).send({
        code: "APPROVAL_NOT_CONFIGURED",
        message: "Подтверждения Telegram пока не настроены",
      });
    }

    if (authError) return reply.code(authError.status).send({ code: authError.code });

    const parsed = telegramDecisionSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        code: "INVALID_DECISION",
        message: "Некорректная команда согласования",
      });
    }

    const { leadId, action, telegramUserId, callbackQueryId, chatId, messageId } = parsed.data;

    if (!telegramApproverIds.has(telegramUserId)) {
      return reply.code(403).send({
        code: "FORBIDDEN",
        message: "Менеджер не имеет права принимать решения",
      });
    }

    if (requireTelegramCard && (chatId === undefined || messageId === undefined)) {
      return reply.code(400).send({ code: "CARD_REQUIRED" });
    }
    try {
      if (requireTelegramCard && !await validCard(leadId, telegramUserId, chatId!, messageId!)) {
        return reply.code(403).send({ code: "CARD_MISMATCH_OR_EXPIRED" });
      }
      const result = await pool.query<TelegramDecision>(
        `SELECT * FROM leadflow_internal.record_telegram_decision(
          $1::uuid, $2::text, $3::bigint, $4::text
        )`,
        [leadId, action, telegramUserId, callbackQueryId]
      );

      const saved = result.rows[0];
      if (!saved) throw new Error("Пустой ответ функции согласования");

      if (saved.outcome === "not_found") {
        return reply.code(404).send({
          code: "LEAD_NOT_FOUND",
          message: "Заявка не найдена",
        });
      }

      if (saved.outcome === "callback_conflict" || saved.outcome === "invalid_state") {
        return reply.code(409).send({ code: saved.outcome.toUpperCase() });
      }

      if (saved.outcome === "conflict") {
        return reply.code(409).send({
          code: "DECISION_CONFLICT",
          message: "По заявке уже принято другое решение",
          action: saved.saved_action,
        });
      }

      let finalResponse: string | null = null;
      if (saved.saved_action === "approve") {
        const receipt = await pool.query<{ text: string | null }>(
          "SELECT leadflow_internal.get_admin_lead_details($1::uuid) #>> '{response,finalResponse}' AS text",
          [leadId],
        );
        finalResponse = receipt.rows[0]?.text ?? null;
      }

      return reply.send({
        outcome: saved.outcome,
        leadId,
        action: saved.saved_action,
        decidedAt: saved.decided_at,
        finalResponse,
      });
    } catch (error) {
      request.log.error({ dbCode: dbErrorCode(error) }, "Ошибка сохранения решения Telegram");
      return reply.code(500).send({
        code: "DATABASE_ERROR",
        message: "Не удалось сохранить решение",
      });
    }
  });

  function telegramAuthFailure(suppliedToken: unknown, tokenDigest: Buffer | null):
    { status: 401 | 503; code: string } | null {
    if (!distinctTokens || !tokenDigest || telegramApproverIds.size === 0) {
      return { status: 503, code: "APPROVAL_NOT_CONFIGURED" };
    }

    const actual = createHash("sha256")
      .update(typeof suppliedToken === "string" ? suppliedToken : "")
      .digest();

    return timingSafeEqual(tokenDigest, actual)
      ? null
      : { status: 401, code: "UNAUTHORIZED" };
  }

  const telegramEditStartSchema = z.object({
    leadId: z.uuid(),
    telegramUserId,
    chatId: telegramUserId,
    callbackQueryId: callbackId,
    sourceMessageId: z.number().int().positive().max(2_147_483_647).optional(),
    sourceMessageText: z.string().min(1).max(4096)
      .refine((value) => !value.includes("\0"), "Недопустимый символ").optional(),
  }).strict().superRefine((value, context) => {
    if ((value.sourceMessageId === undefined) !== (value.sourceMessageText === undefined)) {
      context.addIssue({
        code: "custom",
        path: ["sourceMessageId"],
        message: "sourceMessageId и sourceMessageText должны передаваться вместе",
      });
    }
  });

  const telegramEditPromptSchema = z.object({
    sessionId: z.uuid(),
    telegramUserId,
    chatId: telegramUserId,
    promptMessageId: z.number().int().positive().max(2_147_483_647),
  }).strict();

  const telegramEditMessageSchema = z.object({
    sessionId: z.uuid().optional(),
    replyToMessageId: z.number().int().positive().max(2_147_483_647).optional(),
    telegramUserId,
    chatId: telegramUserId,
    text: pgText(1, 5000),
    replyToMessageText: z.string().min(1).max(4096).optional(),
    replyFromBot: z.literal(true),
  }).strict().superRefine((value, context) => {
    const usesPromptMessageId =
      value.replyToMessageId !== undefined &&
      value.sessionId === undefined &&
      value.replyToMessageText === undefined;
    const usesLegacySessionId =
      value.replyToMessageId === undefined &&
      value.sessionId !== undefined &&
      value.replyToMessageText !== undefined;

    if (!usesPromptMessageId && !usesLegacySessionId) {
      context.addIssue({
        code: "custom",
        path: ["replyToMessageId"],
        message: "Передайте ID Force Reply или совместимую пару sessionId и replyToMessageText",
      });
    }
  });

  const telegramEditFinishSchema = z.object({
    sessionId: z.uuid(),
    telegramUserId,
    action: z.enum(["confirm", "cancel"]),
    callbackQueryId: callbackId,
  }).strict();

  type TelegramEditStart = {
    outcome: "started" | "not_found" | "already_decided" | "draft_missing" | "callback_conflict";
    edit_session_id: string | null;
    edit_expires_at: Date | null;
  };

  type TelegramEditPrompt = {
    outcome: "attached" | "already_attached" | "not_found" | "invalid_state" | "expired" | "already_decided" | "conflict";
  };

  type TelegramEditStage = {
    outcome: "staged" | "already_staged" | "not_found" | "invalid_state" | "expired" | "already_decided";
    edited_lead_id: string | null;
    edited_session_id: string | null;
    edited_text: string | null;
    source_message_id: number | null;
    source_message_text: string | null;
  };

  type TelegramEditFinish = {
    outcome: "confirmed" | "cancelled" | "already_confirmed" | "already_cancelled" | "invalid_state" | "expired" | "already_decided" | "not_found" | "callback_conflict";
    edited_lead_id: string | null;
    edited_text: string | null;
    source_message_id: number | null;
    source_message_text: string | null;
  };

  app.post("/api/integrations/telegram/edits/start", rateLimit, async (request, reply) => {
    const authError = telegramAuthFailure(request.headers["x-leadflow-telegram-token"], editDigest);
    if (authError) return reply.code(authError.status).send({ code: authError.code });

    const parsed = telegramEditStartSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_EDIT_REQUEST" });

    const { leadId, telegramUserId, chatId, callbackQueryId, sourceMessageId, sourceMessageText } = parsed.data;
    if (!telegramApproverIds.has(telegramUserId)) {
      return reply.code(403).send({ code: "FORBIDDEN" });
    }
    // Менеджер работает с ботом в приватном чате, не в группе.
    if (chatId !== telegramUserId) {
      return reply.code(400).send({ code: "PRIVATE_CHAT_REQUIRED" });
    }

    if (requireTelegramCard && sourceMessageId === undefined) {
      return reply.code(400).send({ code: "CARD_REQUIRED" });
    }
    try {
      if (requireTelegramCard && !await validCard(leadId, telegramUserId, chatId, sourceMessageId!)) {
        return reply.code(403).send({ code: "CARD_MISMATCH_OR_EXPIRED" });
      }
      const result = await pool.query<TelegramEditStart>(
        `SELECT * FROM leadflow_internal.start_telegram_edit_with_context(
          $1::uuid, $2::bigint, $3::bigint, $4::text, $5::integer, $6::text
        )`,
        [leadId, telegramUserId, chatId, callbackQueryId, sourceMessageId ?? null, sourceMessageText ?? null]
      );
      const started = result.rows[0];
      if (!started) throw new Error("Пустой ответ начала редактирования");
      if (started.outcome === "not_found") {
        return reply.code(404).send({ code: "LEAD_NOT_FOUND" });
      }
      if (started.outcome !== "started") {
        return reply.code(409).send({ code: started.outcome.toUpperCase() });
      }

      return reply.send({
        outcome: started.outcome,
        leadId,
        sessionId: started.edit_session_id,
        expiresAt: started.edit_expires_at,
        sourceMessageId: sourceMessageId ?? null,
        sourceMessageText: sourceMessageText ?? null,
      });
    } catch (error) {
      request.log.error({ dbCode: dbErrorCode(error) }, "Ошибка начала редактирования Telegram");
      return reply.code(500).send({ code: "DATABASE_ERROR" });
    }
  });

  // Привязывает реальное Force Reply-сообщение Telegram к активной сессии.
  // UUID остаётся внутри n8n и не должен выводиться в тексте сообщения менеджеру.
  app.post("/api/integrations/telegram/edits/prompt", rateLimit, async (request, reply) => {
    const authError = telegramAuthFailure(request.headers["x-leadflow-telegram-token"], editDigest);
    if (authError) return reply.code(authError.status).send({ code: authError.code });

    const parsed = telegramEditPromptSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_EDIT_PROMPT" });

    const { sessionId, telegramUserId, chatId, promptMessageId } = parsed.data;
    if (!telegramApproverIds.has(telegramUserId)) {
      return reply.code(403).send({ code: "FORBIDDEN" });
    }
    if (chatId !== telegramUserId) {
      return reply.code(400).send({ code: "PRIVATE_CHAT_REQUIRED" });
    }

    try {
      const result = await pool.query<TelegramEditPrompt>(
        `SELECT outcome FROM leadflow_internal.attach_telegram_edit_prompt_message(
          $1::uuid, $2::bigint, $3::bigint, $4::integer
        )`,
        [sessionId, telegramUserId, chatId, promptMessageId]
      );
      const attached = result.rows[0];
      if (!attached) throw new Error("Пустой ответ привязки Force Reply");
      if (attached.outcome === "not_found") {
        return reply.code(404).send({ code: "EDIT_SESSION_NOT_FOUND" });
      }
      if (attached.outcome !== "attached" && attached.outcome !== "already_attached") {
        return reply.code(409).send({ code: attached.outcome.toUpperCase() });
      }

      return reply.send({
        outcome: attached.outcome,
        sessionId,
        promptMessageId,
      });
    } catch (error) {
      request.log.error({ dbCode: dbErrorCode(error) }, "Ошибка привязки Force Reply Telegram");
      return reply.code(500).send({ code: "DATABASE_ERROR" });
    }
  });

  app.post("/api/integrations/telegram/edits/message", rateLimit, async (request, reply) => {
    const authError = telegramAuthFailure(request.headers["x-leadflow-telegram-token"], editDigest);
    if (authError) return reply.code(authError.status).send({ code: authError.code });

    const parsed = telegramEditMessageSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_EDIT_MESSAGE" });

    const { sessionId, replyToMessageId, telegramUserId, chatId, text, replyToMessageText } = parsed.data;
    if (!telegramApproverIds.has(telegramUserId)) {
      return reply.code(403).send({ code: "FORBIDDEN" });
    }
    if (chatId !== telegramUserId) {
      return reply.code(400).send({ code: "PRIVATE_CHAT_REQUIRED" });
    }
    if (replyToMessageId === undefined && (requireTelegramCard ||
        !sessionId || !replyToMessageText?.includes(sessionId))) {
      return reply.code(400).send({ code: "EDIT_REPLY_REQUIRED" });
    }

    try {
      const result = replyToMessageId !== undefined
        ? await pool.query<TelegramEditStage>(
            `SELECT * FROM leadflow_internal.stage_telegram_edit_by_prompt_message(
              $1::integer, $2::bigint, $3::bigint, $4::text
            )`,
            [replyToMessageId, telegramUserId, chatId, text]
          )
        : await pool.query<TelegramEditStage>(
            `SELECT * FROM leadflow_internal.stage_telegram_edit_with_context(
              $1::uuid, $2::bigint, $3::bigint, $4::text
            )`,
            [sessionId!, telegramUserId, chatId, text]
          );
      const staged = result.rows[0];
      if (!staged) throw new Error("Пустой ответ сохранения черновика");
      if (staged.outcome === "not_found") {
        return reply.code(404).send({ code: "EDIT_SESSION_NOT_FOUND" });
      }
      if (staged.outcome !== "staged" && staged.outcome !== "already_staged") {
        return reply.code(409).send({ code: staged.outcome.toUpperCase() });
      }

      return reply.send({
        outcome: staged.outcome,
        leadId: staged.edited_lead_id,
        sessionId: staged.edited_session_id,
        proposedResponse: staged.edited_text,
        sourceMessageId: staged.source_message_id,
        sourceMessageText: staged.source_message_text,
      });
    } catch (error) {
      request.log.error({ dbCode: dbErrorCode(error) }, "Ошибка сохранения исправленного текста Telegram");
      return reply.code(500).send({ code: "DATABASE_ERROR" });
    }
  });

  app.post("/api/integrations/telegram/edits/finish", rateLimit, async (request, reply) => {
    const authError = telegramAuthFailure(request.headers["x-leadflow-telegram-token"], editDigest);
    if (authError) return reply.code(authError.status).send({ code: authError.code });

    const parsed = telegramEditFinishSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_EDIT_ACTION" });

    const { sessionId, telegramUserId, action, callbackQueryId } = parsed.data;
    if (!telegramApproverIds.has(telegramUserId)) {
      return reply.code(403).send({ code: "FORBIDDEN" });
    }

    try {
      const result = await pool.query<TelegramEditFinish>(
        `SELECT * FROM leadflow_internal.finish_telegram_edit_callback_with_context(
          $1::uuid, $2::bigint, $3::text, $4::text
        )`,
        [sessionId, telegramUserId, action, callbackQueryId]
      );
      const finished = result.rows[0];
      if (!finished) throw new Error("Пустой ответ подтверждения черновика");
      if (finished.outcome === "not_found") {
        return reply.code(404).send({ code: "EDIT_SESSION_NOT_FOUND" });
      }
      if (!["confirmed", "cancelled", "already_confirmed", "already_cancelled"]
        .includes(finished.outcome)) {
        return reply.code(409).send({ code: finished.outcome.toUpperCase() });
      }

      return reply.send({
        outcome: finished.outcome,
        leadId: finished.edited_lead_id,
        editedResponse: finished.edited_text,
        sourceMessageId: finished.source_message_id,
        sourceMessageText: finished.source_message_text,
      });
    } catch (error) {
      request.log.error({ dbCode: dbErrorCode(error) }, "Ошибка подтверждения черновика Telegram");
      return reply.code(500).send({ code: "DATABASE_ERROR" });
    }
  });
}
