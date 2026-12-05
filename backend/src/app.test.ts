import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { buildApp } from "./app.js";
import { createRequireAdmin } from "./admin-auth.js";

const adminId = "a19daeed-397e-4ab8-9d7c-68cf69ba4062";
const adminToken = (aal: "aal1" | "aal2") =>
  `fixture.${Buffer.from(JSON.stringify({ sub: adminId, aal })).toString("base64url")}.fixture`;
const leadId = "11111111-1111-4111-8111-111111111111";
const managerId = "1001";
const telegramToken = "test-telegram-credential-placeholder";
const lead = {
  fullName: "Example Customer",
  email: "customer@example.test",
  message: "Synthetic request for the test suite",
  source: "website",
  consent: true,
};

const noDatabase = {
  query: async () => { throw new Error("Unexpected database access"); },
  connect: async () => { throw new Error("Unexpected database access"); },
};

function adminAuth(fetcher: typeof fetch = async () => Response.json({ id: "a19daeed-397e-4ab8-9d7c-68cf69ba4062" })) {
  return createRequireAdmin({
    url: "https://supabase.example.test",
    key: "sb_publishable_test_key",
    adminUserIds: "a19daeed-397e-4ab8-9d7c-68cf69ba4062",
    fetcher,
  });
}

describe("HTTP security boundaries", () => {
  test("requires verified admin access on every administrative route", async (t) => {
    const calls: string[] = [];
    const requireAdmin = adminAuth(async (input, init) => {
      assert.equal(String(input), "https://supabase.example.test/auth/v1/user");
      assert.equal(init?.redirect, "error");
      assert.ok(init?.signal);
      const token = new Headers(init?.headers).get("authorization") ?? "";
      calls.push(token);
      if (token === "Bearer fake.expired.token") return Response.json({}, { status: 401 });
      if (token === "Bearer fake.nonadmin.token") return Response.json({ id: "bb23258f-a0ff-45ed-84c0-ec00ebf8a84a" });
      return Response.json({ id: "a19daeed-397e-4ab8-9d7c-68cf69ba4062" });
    });
    const app = await buildApp({ pool: noDatabase, requireAdmin, logger: false });
    t.after(() => app.close());

    for (const url of ["/api/admin/me", "/api/admin/leads", "/api/admin/monitoring", `/api/admin/leads/${leadId}`]) {
      for (const [authorization, status] of [
        [undefined, 401], ["Bearer malformed", 401], ["Bearer fake.expired.token", 401], ["Bearer fake.nonadmin.token", 403],
      ] as const) {
        const response = await app.inject({ url, headers: authorization ? { authorization } : undefined });
        assert.equal(response.statusCode, status);
        assert.equal(response.headers["cache-control"], "no-store");
      }
    }
    const adminHeaders = { authorization: `Bearer ${adminToken("aal2")}` };
    const insufficient = await app.inject({ url: "/api/admin/me", headers: { authorization: `Bearer ${adminToken("aal1")}` } });
    assert.equal(insufficient.statusCode, 403);
    assert.equal(insufficient.json().code, "MFA_REQUIRED");
    const accepted = await app.inject({ url: "/api/admin/me", headers: adminHeaders });
    assert.deepEqual(accepted.json(), { authenticated: true, role: "admin" });
    assert.equal(accepted.headers["x-content-type-options"], "nosniff");
    assert.equal((await app.inject({ url: "/api/admin/leads/invalid", headers: adminHeaders })).statusCode, 400);
    assert.equal((await app.inject({ url: "/api/admin/leads?offset=2147483648", headers: adminHeaders })).statusCode, 400);
    assert.equal(calls.length, 12);
  });

  test("fails closed when the authentication provider is unavailable", async (t) => {
    const app = await buildApp({
      pool: noDatabase, logger: false,
      requireAdmin: adminAuth(async () => Response.json({ message: "Upstream detail" }, { status: 503 })),
    });
    t.after(() => app.close());
    const response = await app.inject({ url: "/api/admin/me", headers: { authorization: `Bearer ${adminToken("aal2")}` } });
    assert.equal(response.statusCode, 503);
    assert.equal(response.json().code, "AUTH_UNAVAILABLE");
    assert.doesNotMatch(response.body, /Upstream detail/);
  });

  test("keeps database errors private on authenticated admin routes", async (t) => {
    const app = await buildApp({ pool: noDatabase, requireAdmin: adminAuth(), logger: false });
    t.after(() => app.close());

    for (const url of ["/api/admin/leads", `/api/admin/leads/${leadId}`, "/api/admin/monitoring"]) {
      const response = await app.inject({ url, headers: { authorization: `Bearer ${adminToken("aal2")}` } });
      assert.equal(response.statusCode, 500);
      assert.equal(response.json().code, "DATABASE_ERROR");
      assert.doesNotMatch(response.body, /Unexpected database access/);
    }
  });

  test("rate limits intake and returns safe parser errors", async (t) => {
    const app = await buildApp({ pool: noDatabase, requireAdmin: adminAuth(), logger: false, leadIntakeEnabled: true, syntheticIntakeOnly: false });
    t.after(() => app.close());
    const submit = (payload: string | Record<string, unknown>, headers: Record<string, string> = { "content-type": "application/json" }) =>
      app.inject({ method: "POST", url: "/api/leads", payload, headers });

    const badJson = await submit('{"customer":"synthetic contact"');
    assert.equal(badJson.statusCode, 400);
    assert.doesNotMatch(badJson.body, /synthetic contact/);
    const oversized = await submit({ ...lead, message: "a".repeat(17_000) });
    assert.equal(oversized.statusCode, 413);
    assert.equal((await submit({ ...lead, consent: false })).statusCode, 400);
    assert.equal((await submit(lead, { "content-type": "application/json", "idempotency-key": "invalid" })).statusCode, 400);
    assert.equal((await submit({ ...lead, message: "Synthetic text\0 with a control character" })).statusCode, 400);
    const limited = await submit(lead, { "content-type": "application/json", "x-forwarded-for": "192.0.2.1" });
    assert.equal(limited.statusCode, 429);
    assert.ok(limited.headers["retry-after"]);
  });

  test("disables intake by default and accepts only published fixture data when enabled", async (t) => {
    const defaults = await buildApp({ pool: noDatabase, requireAdmin: adminAuth(), logger: false });
    const connected = await buildApp({ pool: noDatabase, requireAdmin: adminAuth(), logger: false, leadIntakeEnabled: true });
    t.after(() => Promise.all([defaults.close(), connected.close()]));
    assert.equal((await defaults.inject({ method: "POST", url: "/api/leads", payload: lead })).json().code, "INTAKE_DISABLED");
    assert.equal((await connected.inject({ method: "POST", url: "/api/leads", payload: lead })).json().code, "SYNTHETIC_DATA_REQUIRED");
    const synthetic = { fullName: "Тестовый клиент", email: "lead@example.test",
      message: "Настроить автоматизацию входящих заявок", source: "website", consent: true };
    assert.equal((await connected.inject({ method: "POST", url: "/api/leads", payload: synthetic })).json().code, "IDEMPOTENCY_KEY_REQUIRED");
    assert.equal((await connected.inject({ method: "POST", url: "/api/leads",
      payload: { ...synthetic, extra: "example" } })).json().code, "VALIDATION_ERROR");
  });

  test("limits opt-in CORS to public intake and supports disabling intake", async (t) => {
    const origin = "https://demo.example.test";
    const app = await buildApp({
      pool: noDatabase, requireAdmin: adminAuth(), logger: false,
      allowedOrigins: [origin], leadIntakeEnabled: false,
    });
    t.after(() => app.close());

    const options = await app.inject({
      method: "OPTIONS", url: "/api/leads", headers: {
        origin, "access-control-request-method": "POST",
        "access-control-request-headers": "content-type,idempotency-key",
      },
    });
    assert.equal(options.statusCode, 204);
    assert.equal(options.headers["access-control-allow-origin"], origin);
    const closed = await app.inject({ method: "POST", url: "/api/leads", payload: lead, headers: { origin } });
    assert.equal(closed.statusCode, 503);
    assert.equal(closed.json().code, "INTAKE_DISABLED");
    assert.equal(closed.headers["access-control-allow-origin"], origin);
    const foreign = await app.inject({ method: "POST", url: "/api/leads", payload: lead, headers: { origin: "https://foreign.example.test" } });
    assert.equal(foreign.headers["access-control-allow-origin"], undefined);
    const restricted = await app.inject({ url: "/api/admin/me", headers: { origin } });
    assert.equal(restricted.headers["access-control-allow-origin"], undefined);
  });


  test("preserves the original Telegram card context through the edit API", async (t) => {
    const sessionId = "22222222-2222-4222-8222-222222222222";
    const sourceMessageText = "Карточка заявки: исходный текст";
    const calls: Array<{ sql: string; values?: unknown[] }> = [];
    const pool = {
      connect: async () => { throw new Error("Unexpected database connection"); },
      query: async (sql: string, values?: unknown[]) => {
        calls.push({ sql, values });
        if (sql.includes("start_telegram_edit_with_context")) {
          return { rows: [{
            outcome: "started",
            edit_session_id: sessionId,
            edit_expires_at: new Date("2026-12-02T10:00:00.000Z"),
          }] };
        }
        if (sql.includes("stage_telegram_edit_with_context")) {
          return { rows: [{
            outcome: "staged",
            edited_lead_id: leadId,
            edited_session_id: sessionId,
            edited_text: "Исправленный ответ",
            source_message_id: 77,
            source_message_text: sourceMessageText,
          }] };
        }
        if (sql.includes("finish_telegram_edit_callback_with_context")) {
          return { rows: [{
            outcome: "confirmed",
            edited_lead_id: leadId,
            edited_text: "Исправленный ответ",
            source_message_id: 77,
            source_message_text: sourceMessageText,
          }] };
        }
        throw new Error("Unexpected SQL query");
      },
    } as unknown as Parameters<typeof buildApp>[0]["pool"];
    const app = await buildApp({
      pool, requireAdmin: async () => {}, logger: false,
      telegramToken, requireTelegramCard: false, telegramApprovers: [managerId],
    });
    t.after(() => app.close());
    const headers = { "x-leadflow-telegram-token": telegramToken };

    const started = await app.inject({
      method: "POST",
      url: "/api/integrations/telegram/edits/start",
      headers,
      payload: {
        leadId, telegramUserId: managerId, chatId: managerId,
        callbackQueryId: "start-callback",
        sourceMessageId: 77,
        sourceMessageText,
      },
    });
    assert.equal(started.statusCode, 200);
    assert.deepEqual(started.json(), {
      outcome: "started",
      leadId,
      sessionId,
      expiresAt: "2026-12-02T10:00:00.000Z",
      sourceMessageId: 77,
      sourceMessageText,
    });
    assert.ok(calls[0].sql.includes("start_telegram_edit_with_context"));
    assert.deepEqual(calls[0].values?.slice(4), [77, sourceMessageText]);

    const staged = await app.inject({
      method: "POST",
      url: "/api/integrations/telegram/edits/message",
      headers,
      payload: {
        sessionId, telegramUserId: managerId, chatId: managerId,
        text: "Исправленный ответ",
        replyToMessageText: `ID сеанса: ${sessionId}`,
        replyFromBot: true,
      },
    });
    assert.equal(staged.statusCode, 200);
    assert.deepEqual(staged.json(), {
      outcome: "staged",
      leadId,
      sessionId,
      proposedResponse: "Исправленный ответ",
      sourceMessageId: 77,
      sourceMessageText,
    });
    assert.ok(calls[1].sql.includes("stage_telegram_edit_with_context"));

    const finished = await app.inject({
      method: "POST",
      url: "/api/integrations/telegram/edits/finish",
      headers,
      payload: {
        sessionId, telegramUserId: managerId,
        action: "confirm", callbackQueryId: "finish-callback",
      },
    });
    assert.equal(finished.statusCode, 200);
    assert.deepEqual(finished.json(), {
      outcome: "confirmed",
      leadId,
      editedResponse: "Исправленный ответ",
      sourceMessageId: 77,
      sourceMessageText,
    });
    assert.ok(calls[2].sql.includes("finish_telegram_edit_callback_with_context"));

    const incompleteContext = await app.inject({
      method: "POST",
      url: "/api/integrations/telegram/edits/start",
      headers,
      payload: {
        leadId, telegramUserId: managerId, chatId: managerId,
        callbackQueryId: "incomplete-context",
        sourceMessageId: 77,
      },
    });
    assert.equal(incompleteContext.statusCode, 400);
    assert.equal(calls.length, 3);
  });


  test("binds a Force Reply message ID to a Telegram edit without exposing the session ID in the prompt", async (t) => {
    const sessionId = "22222222-2222-4222-8222-222222222222";
    const sourceMessageText = "Карточка заявки: исходный текст";
    const calls: Array<{ sql: string; values?: unknown[] }> = [];
    const pool = {
      connect: async () => { throw new Error("Unexpected database connection"); },
      query: async (sql: string, values?: unknown[]) => {
        calls.push({ sql, values });
        if (sql.includes("attach_telegram_edit_prompt_message")) {
          return { rows: [{ outcome: "attached" }] };
        }
        if (sql.includes("stage_telegram_edit_by_prompt_message")) {
          if (values?.[0] === 902) {
            return { rows: [{
              outcome: "not_found",
              edited_lead_id: null,
              edited_session_id: null,
              edited_text: null,
              source_message_id: null,
              source_message_text: null,
            }] };
          }
          return { rows: [{
            outcome: "staged",
            edited_lead_id: leadId,
            edited_session_id: sessionId,
            edited_text: "Исправленный ответ",
            source_message_id: 77,
            source_message_text: sourceMessageText,
          }] };
        }
        throw new Error("Unexpected SQL query");
      },
    } as unknown as Parameters<typeof buildApp>[0]["pool"];
    const app = await buildApp({
      pool, requireAdmin: async () => {}, logger: false,
      telegramToken, requireTelegramCard: false, telegramApprovers: [managerId],
    });
    t.after(() => app.close());
    const headers = { "x-leadflow-telegram-token": telegramToken };

    const attached = await app.inject({
      method: "POST",
      url: "/api/integrations/telegram/edits/prompt",
      headers,
      payload: {
        sessionId, telegramUserId: managerId, chatId: managerId,
        promptMessageId: 901,
      },
    });
    assert.equal(attached.statusCode, 200);
    assert.deepEqual(attached.json(), {
      outcome: "attached", sessionId, promptMessageId: 901,
    });
    assert.ok(calls[0].sql.includes("attach_telegram_edit_prompt_message"));
    assert.deepEqual(calls[0].values, [sessionId, managerId, managerId, 901]);

    const staged = await app.inject({
      method: "POST",
      url: "/api/integrations/telegram/edits/message",
      headers,
      payload: {
        telegramUserId: managerId,
        chatId: managerId,
        text: "Исправленный ответ",
        replyToMessageId: 901,
        replyFromBot: true,
      },
    });
    assert.equal(staged.statusCode, 200);
    assert.deepEqual(staged.json(), {
      outcome: "staged",
      leadId,
      sessionId,
      proposedResponse: "Исправленный ответ",
      sourceMessageId: 77,
      sourceMessageText,
    });
    assert.ok(calls[1].sql.includes("stage_telegram_edit_by_prompt_message"));
    assert.deepEqual(calls[1].values, [901, managerId, managerId, "Исправленный ответ"]);

    const unknownReply = await app.inject({
      method: "POST",
      url: "/api/integrations/telegram/edits/message",
      headers,
      payload: {
        telegramUserId: managerId,
        chatId: managerId,
        text: "Ответ на другое сообщение",
        replyToMessageId: 902,
        replyFromBot: true,
      },
    });
    assert.equal(unknownReply.statusCode, 404);
    assert.equal(unknownReply.json().code, "EDIT_SESSION_NOT_FOUND");

    const nonReply = await app.inject({
      method: "POST",
      url: "/api/integrations/telegram/edits/message",
      headers,
      payload: {
        telegramUserId: managerId,
        chatId: managerId,
        text: "Обычное сообщение",
        replyFromBot: true,
      },
    });
    assert.equal(nonReply.statusCode, 400);

    const groupReply = await app.inject({
      method: "POST",
      url: "/api/integrations/telegram/edits/message",
      headers,
      payload: {
        telegramUserId: managerId,
        chatId: "1002",
        text: "Ответ из группы",
        replyToMessageId: 901,
        replyFromBot: true,
      },
    });
    assert.equal(groupReply.statusCode, 400);
    assert.equal(calls.length, 3);
  });

  test("rejects unauthorized Telegram requests before database queries", async (t) => {
    const app = await buildApp({
      pool: noDatabase, requireAdmin: adminAuth(), logger: false, telegramToken, requireTelegramCard: false, telegramApprovers: [managerId],
    });
    t.after(() => app.close());
    const routes = {
      decisions: { leadId, action: "approve" },
      "edits/start": { leadId, chatId: "1002" },
      "edits/prompt": { sessionId: leadId, chatId: "1002", promptMessageId: 901 },
      "edits/message": { sessionId: leadId, chatId: managerId, text: "Draft", replyToMessageText: "Other message", replyFromBot: true },
      "edits/finish": { sessionId: leadId, action: "confirm" },
    };
    for (const [route, body] of Object.entries(routes)) {
      const url = `/api/integrations/telegram/${route}`;
      const needsCallback = route === "decisions" || route === "edits/start" || route === "edits/finish";
      const payload = { telegramUserId: "12345", ...(needsCallback ? { callbackQueryId: "test-callback" } : {}), ...body };
      assert.equal((await app.inject({ method: "POST", url, payload })).statusCode, 401);
      const headers = { "x-leadflow-telegram-token": telegramToken };
      assert.equal((await app.inject({ method: "POST", url, payload, headers })).statusCode, 403);
      const invalid = await app.inject({ method: "POST", url, payload: { ...payload, telegramUserId: "9223372036854775808" }, headers });
      assert.equal(invalid.statusCode, 400);
      if (route === "edits/start" || route === "edits/prompt" || route === "edits/message") {
        assert.equal((await app.inject({ method: "POST", url, payload: { ...payload, telegramUserId: managerId }, headers })).statusCode, 400);
      }
    }
  });
});

test("projects the admin register and removes opaque workflow diagnostics", async (t) => {
  const sensitive = "synthetic diagnostic that must stay private";
  const pool = {
    connect: noDatabase.connect,
    query: async (sql: string) => {
      if (sql.includes("list_admin_leads")) return { rows: [{
        id: leadId, full_name: "Synthetic Contact", company: null, status: "received",
        created_at: new Date("2026-11-29T10:00:00Z"), email: "private@example.test",
        request_fingerprint: sensitive, ai_score: 80,
      }] };
      return { rows: [{ details: {
        events: [{ event_type: "workflow.failed", metadata: { upstream: sensitive }, error: sensitive }],
        workflowRuns: [{ status: "failed", error_code: sensitive, error: { message: sensitive },
          error_message: "N8N_HTTP_429" }],
      } }] };
    },
  };
  const app = await buildApp({ pool: pool as unknown as Parameters<typeof buildApp>[0]["pool"], requireAdmin: adminAuth(), logger: false });
  t.after(() => app.close());
  const headers = { authorization: `Bearer ${adminToken("aal2")}` };
  const list = await app.inject({ url: "/api/admin/leads", headers });
  assert.equal(list.statusCode, 200);
  assert.deepEqual(list.json().items[0], {
    id: leadId, full_name: "Synthetic Contact", company: null, status: "received",
    created_at: "2026-11-29T10:00:00.000Z", ai_score: 80,
    ai_priority: null, ai_category: null, ai_summary: null,
  });
  const detail = await app.inject({ url: `/api/admin/leads/${leadId}`, headers });
  assert.equal(detail.statusCode, 200);
  assert.ok(!detail.body.includes(sensitive));
  assert.equal(detail.json().workflowRuns[0].error_message, "N8N_HTTP_429");
  assert.equal(detail.json().workflowRuns[0].error_code, "UNKNOWN");
  assert.deepEqual(detail.json().events, [{ event_type: "workflow.failed" }]);
});
