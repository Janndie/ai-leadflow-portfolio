import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import { buildApp } from "./app.js";
import { createAuthHandlers } from "./admin-auth.js";
import { consentDocument } from "./privacy-config.js";
import { requestN8nAnalysis } from "./n8n-client.js";

const databaseUrl = process.env.LEADFLOW_TEST_DB_URL;
const leadId = "11111111-1111-4111-8111-111111111111";
const otherLeadId = "22222222-2222-4222-8222-222222222222";
const contextLeadId = "44444444-4444-4444-8444-444444444444";
const cancelLeadId = "55555555-5555-4555-8555-555555555555";
const manager = "1001";

describe("Security migrations and transactions on PostgreSQL", { skip: !databaseUrl }, () => {
  const url = new URL(databaseUrl!);
  assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && url.pathname === "/leadflow_test");
  assert.ok(!url.search);
  const owner = new pg.Pool({ connectionString: url.href });
  const worker = new pg.Pool({ connectionString: url.href, options: "--role=ai_leadflow_worker" });
  const api = new pg.Pool({ connectionString: url.href, options: "--role=ai_leadflow_api" });

  before(async () => {
    await owner.query(await readFile(new URL("../tests/fixtures/security-base.sql", import.meta.url), "utf8"));
    const dir = new URL("../migrations/", import.meta.url);
    for (const file of (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort()) {
      await owner.query(await readFile(new URL(file, dir), "utf8"));
    }
    await owner.query(
      `INSERT INTO public.leads(id, full_name, email, message, source, consent, status)
       SELECT id, 'Synthetic Name', 'customer@example.test', 'Example request', 'website', true, 'needs_review'
       FROM unnest($1::uuid[]) AS u(id)`,
      [[leadId, otherLeadId, contextLeadId, cancelLeadId]]
    );
    await owner.query(
      "INSERT INTO public.lead_ai_analyses (lead_id, draft_response) VALUES ($1, 'AI draft'), ($2, 'AI draft'), ($3, 'AI draft'), ($4, 'AI draft')",
      [leadId, otherLeadId, contextLeadId, cancelLeadId]
    );
  });

  after(async () => {
    await Promise.all([owner.end(), api.end(), worker.end()]);
  });

  test("leases analysis and persists it before reserving external publication", async () => {
    await owner.query(await readFile(new URL("../../workflows/delivery.sql", import.meta.url), "utf8"));
    const delivery = new pg.Pool({ connectionString: url.href, options: "--role=ai_leadflow_delivery" });
    try {
      const id = randomUUID();
      const run = randomUUID();
      await owner.query(
        `INSERT INTO public.leads(id, full_name, email, message, source, consent)
         VALUES ($1, 'Тестовый клиент', 'lead@example.test', 'Настроить автоматизацию входящих заявок', 'website', true)`, [id]);
      await owner.query(
        `INSERT INTO leadflow_privacy.privacy_consents
         (lead_id, access_digest, purpose, basis, document_version, text_version, source)
         VALUES ($1, $2, $3, $4, $5, $6, 'website')`,
        [id, "d".repeat(64), consentDocument.purpose, consentDocument.basis, consentDocument.documentVersion, consentDocument.textVersion]);
      await owner.query("INSERT INTO public.workflow_runs(id, lead_id) VALUES ($1, $2)", [run, id]);
      const claimSql = "SELECT * FROM leadflow_internal.claim_analysis()";
      const claims = await Promise.all([worker.query(claimSql), worker.query(claimSql)]);
      assert.equal(claims.flatMap(result => result.rows).length, 1);
      const job = claims.flatMap(result => result.rows)[0];
      assert.equal(job.run_id, run);
      assert.equal(job.scenario, "intake");
      const claimIntegration = () => worker.query("SELECT * FROM leadflow_internal.claim_integration()");
      assert.equal((await claimIntegration()).rowCount, 0);
      const reserve = () => delivery.query(
        "SELECT * FROM leadflow_delivery.reserve_model($1,$2,$3)", [run, id, job.lease_token]);
      const reservations = await Promise.all([reserve(), reserve()]);
      assert.deepEqual(reservations.map(result => result.rows[0].acquired).sort(), [false, true]);
      const analysis = { leadId: id, workflowRunId: run, score: 77, priority: "low", category: "CRM",
        summary: "Пример", recommended_action: "Уточнить", needs_review: false, tags: [], draft_response: "Уточните систему." };
      await delivery.query("SELECT leadflow_delivery.record_model($1,$2,$3,$4)",
        [run, id, job.lease_token, JSON.stringify(analysis)]);
      assert.deepEqual((await reserve()).rows[0], { acquired: false, analysis });
      const finish = (lease: string) => worker.query(
        "SELECT leadflow_internal.finish_analysis($1,$2,'test-gemini',$3,NULL) AS ok", [run, lease, JSON.stringify(analysis)]);
      assert.equal((await finish(randomUUID())).rows[0].ok, false);
      assert.equal((await finish(job.lease_token)).rows[0].ok, true);
      assert.equal((await finish(job.lease_token)).rows[0].ok, false);

      let publication = (await claimIntegration()).rows[0];
      assert.equal(publication.kind, "publish");
      assert.equal(publication.payload.analysis.needs_review, true);
      const beginEffect = (step: string) => delivery.query(`
          SELECT leadflow_delivery.begin_effect($1,$2,$3,$4) AS outcome`, [publication.id, id, publication.lease_token, step]);
      const recordEffect = (step: string, value: number, chat: number | null = null) => delivery.query(`
          SELECT leadflow_delivery.record_effect($1,$2,$3,$4,$5,$6) AS stored`,
        [publication.id, id, publication.lease_token, step, value, chat]);
      assert.equal((await beginEffect("contact")).rows[0].outcome, "acquired");
      await owner.query("UPDATE leadflow_internal.integration_outbox SET lease_until = now() - interval '1 second' WHERE id = $1", [publication.id]);
      const previousLease = publication.lease_token;
      publication = (await claimIntegration()).rows[0];
      assert.notEqual(publication.lease_token, previousLease);
      assert.equal((await beginEffect("contact")).rows[0].outcome, "reconcile");
      assert.equal((await recordEffect("contact", 7)).rows[0].stored, true);
      assert.equal((await beginEffect("contact")).rows[0].outcome, "confirmed");
      assert.equal((await recordEffect("contact", 8)).rows[0].stored, false);
      assert.equal((await beginEffect("telegram")).rows[0].outcome, "acquired");
      assert.equal((await beginEffect("telegram")).rows[0].outcome, "reconcile");
      assert.equal((await recordEffect("telegram", 9, Number(manager))).rows[0].stored, true);

      const decisionToken = "fixture-for-telegram-decisions-only";
      const editToken = "fixture-for-telegram-editor-only";
      const app = await buildApp({ pool: api, requireAdmin: async () => {}, logger: false,
        telegramToken: decisionToken, telegramEditToken: editToken, telegramApprovers: [manager] });
      try {
        const submit = (token: string, messageId: number) => app.inject({ method: "POST",
          url: "/api/integrations/telegram/decisions", headers: { "x-leadflow-telegram-token": token },
          payload: { leadId: id, action: "approve", telegramUserId: manager, chatId: manager, messageId,
            callbackQueryId: "test-verified-card" } });
        assert.equal((await submit(editToken, 9)).statusCode, 401);
        assert.equal((await submit(decisionToken, 8)).statusCode, 403);
        assert.equal((await submit(decisionToken, 9)).json().outcome, "recorded");
        assert.equal((await submit(decisionToken, 9)).json().outcome, "already_recorded");
      } finally { await app.close(); }

      const finishIntegration = (entry: typeof publication, status: string) => worker.query(
        "SELECT leadflow_internal.finish_integration($1,$2,$3) AS ok", [entry.id, entry.lease_token, status]);
      assert.equal((await claimIntegration()).rowCount, 0);
      assert.equal((await finishIntegration(publication, "sent")).rows[0].ok, true);
      const sync = (await claimIntegration()).rows[0];
      assert.equal(sync.kind, "crm_sync");
      assert.deepEqual(sync.payload, { action: "approve", response: analysis.draft_response });
      assert.equal((await finishIntegration(sync, "retry")).rows[0].ok, true);
      await owner.query("UPDATE leadflow_internal.integration_outbox SET retry_at = now() WHERE id = $1", [sync.id]);
      const retry = (await claimIntegration()).rows[0];
      assert.equal(retry.id, sync.id);
      assert.deepEqual(retry.payload, sync.payload);
      assert.equal((await finishIntegration(retry, "reconcile")).rows[0].ok, true);
      await assert.rejects(delivery.query("SELECT leadflow_delivery.resolve_integration($1, 'retry')", [retry.id]), { code: "42501" });
      const resolution = await owner.query("SELECT leadflow_delivery.resolve_integration($1, 'retry') AS resolved", [retry.id]);
      assert.equal(resolution.rows[0].resolved, true);
      const recovered = (await claimIntegration()).rows[0];
      assert.equal(recovered.id, retry.id);
      const stepAllowed = async () => (await delivery.query(
        "SELECT leadflow_internal.allow_integration_step($1,$2,$3) AS allowed", [recovered.id, id, recovered.lease_token])).rows[0].allowed;
      assert.equal(await stepAllowed(), true);
      await owner.query("UPDATE leadflow_privacy.privacy_consents SET withdrawn_at = now() WHERE lead_id = $1", [id]);
      assert.equal(await stepAllowed(), false);
      assert.equal((await owner.query("SELECT status FROM leadflow_privacy.external_cleanup WHERE lead_id = $1", [id])).rows[0].status, "pending");
      const checkpoints = await owner.query("SELECT recipient FROM leadflow_privacy.external_cleanup_checkpoints WHERE lead_id = $1 ORDER BY recipient", [id]);
      assert.deepEqual(checkpoints.rows.map(row => row.recipient), ["bitrix24", "gemini", "n8n", "resend", "telegram"]);
      await finishIntegration(recovered, "retry");
      await owner.query("DELETE FROM leadflow_internal.email_outbox WHERE lead_id = $1", [id]);
    } finally { await delivery.end(); }
  });

  test("enforces distributed intake and model quotas", async () => {
    const intake = () => api.query("SELECT leadflow_internal.reserve_intake(NULL) AS allowed");
    const results = await Promise.all(Array.from({ length: 22 }, intake));
    assert.equal(results.filter(result => result.rows[0].allowed).length, 20);
    await owner.query("DELETE FROM leadflow_internal.runtime_limits WHERE budget = 'intake'");
    await assert.rejects(api.query("SELECT leadflow_internal.claim_analysis()"), { code: "42501" });
    await assert.rejects(api.query("SELECT leadflow_internal.claim_next_email_test()"), { code: "42501" });
    await assert.rejects(worker.query("SELECT leadflow_internal.get_admin_monitoring()"), { code: "42501" });
    await assert.rejects(worker.query("SELECT count(*) FROM public.leads"), { code: "42501" });
    await assert.rejects(worker.query("SELECT leadflow_internal.reserve_intake(NULL)"), { code: "42501" });
    await assert.rejects(api.query("SELECT leadflow_internal.consume_budget('test', now(), 3)"), { code: "42501" });
    const id = randomUUID();
    const insert = await owner.query(
      "INSERT INTO public.leads(id, full_name, email, message, source, consent) VALUES ($1,'Тестовый клиент','lead@example.test','Подключить уведомления о новых заявках','website',true)", [id]);
    assert.equal(insert.rowCount, 1);
    await owner.query(
      `INSERT INTO leadflow_privacy.privacy_consents
       (lead_id, access_digest, purpose, basis, document_version, text_version, source)
       VALUES ($1, $2, $3, $4, $5, $6, 'website')`,
      [id, "e".repeat(64), consentDocument.purpose, consentDocument.basis, consentDocument.documentVersion, consentDocument.textVersion]);
    await owner.query("INSERT INTO public.workflow_runs(lead_id) VALUES ($1)", [id]);
    await owner.query("UPDATE leadflow_internal.runtime_limits SET used = 100 WHERE budget = 'gemini'");
    assert.equal((await worker.query("SELECT * FROM leadflow_internal.claim_analysis()")).rowCount, 0);
    const queued = (await owner.query("SELECT attempt, status FROM public.workflow_runs WHERE lead_id = $1", [id])).rows[0];
    assert.deepEqual(queued, { attempt: 0, status: "pending" });
    await owner.query("DELETE FROM public.workflow_runs WHERE lead_id = $1", [id]);
    await owner.query("DELETE FROM leadflow_internal.runtime_limits WHERE budget = 'gemini'");
    const check = await owner.query("SELECT rolconfig FROM pg_roles WHERE rolname IN ('ai_leadflow_api','ai_leadflow_worker') ORDER BY rolname");
    assert.deepEqual(check.rows.map(row => row.rolconfig), [["statement_timeout=12s"], ["statement_timeout=12s"]]);
  });

  test("removes browser role grants and keeps the API role's entry points", async () => {
    for (const role of ["anon", "authenticated", "ai_leadflow_api"]) {
      const result = await owner.query<{ schema_ok: boolean; details_ok: boolean; leads_ok: boolean }>(
        `SELECT has_schema_privilege($1, 'leadflow_internal', 'USAGE') AS schema_ok,
                has_function_privilege($1, 'leadflow_internal.get_admin_lead_details(uuid)', 'EXECUTE') AS details_ok,
                has_function_privilege($1, 'leadflow_internal.attach_telegram_edit_prompt_message(uuid,bigint,bigint,integer)', 'EXECUTE') AS attach_prompt_ok,
                has_function_privilege($1, 'leadflow_internal.stage_telegram_edit_by_prompt_message(integer,bigint,bigint,text)', 'EXECUTE') AS stage_prompt_ok,
                has_table_privilege($1, 'public.leads', 'SELECT') AS leads_ok`,
        [role]
      );
      assert.deepEqual(result.rows[0], {
        schema_ok: role === "ai_leadflow_api",
        details_ok: role === "ai_leadflow_api",
        attach_prompt_ok: role === "ai_leadflow_api",
        stage_prompt_ok: role === "ai_leadflow_api",
        leads_ok: false,
      });
    }
  });

  test("rotates a guest code once and rejects the previous and expired codes", async (t) => {
    const id = randomUUID();
    await owner.query(
      "INSERT INTO public.leads(id, full_name, email, message, source, consent) VALUES ($1,'Test','example@example.test','Example','website',true)", [id]);
    const old = "a".repeat(64);
    await owner.query(
      `INSERT INTO leadflow_privacy.privacy_consents
       (lead_id, access_digest, purpose, basis, document_version, text_version, source)
       VALUES ($1, $2, $3, $4, $5, $6, 'website')`,
      [id, createHash("sha256").update(old).digest("hex"), consentDocument.purpose, consentDocument.basis, consentDocument.documentVersion, consentDocument.textVersion]);
    const app = await buildApp({ pool: api, requireUser: async () => {}, requireAdmin: async () => {}, logger: false });
    t.after(() => app.close());
    const req = (code: string, replacement?: string) => app.inject({
      method: replacement ? "POST" : "GET",
      url: replacement ? "/api/privacy/guest-code/rotation" : "/api/privacy/consents",
      payload: replacement ? { replacement } : undefined,
      headers: { authorization: `Privacy ${id}.${code}` },
    });
    const replacements = ["b".repeat(64), "c".repeat(64)];
    const attempts = await Promise.all(replacements.map(code => req(old, code)));
    assert.deepEqual(attempts.map(r => r.statusCode).sort(), [200, 401]);
    const current = replacements[attempts.findIndex(r => r.statusCode === 200)];
    assert.equal((await req(old)).statusCode, 401);
    assert.equal((await req(current)).statusCode, 200);
    await owner.query("UPDATE leadflow_privacy.privacy_consents SET guest_expires_at = now() WHERE lead_id = $1", [id]);
    assert.equal((await req(current)).statusCode, 401);
  });

  test("limits effective INSERT rights to fields supplied by intake", async () => {
    const allowed = await api.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name IN ('leads', 'workflow_runs')
         AND has_column_privilege(current_user, format('%I.%I', table_schema, table_name), column_name, 'INSERT')
       ORDER BY table_name, column_name`
    );
    assert.deepEqual(allowed.rows.map(row => `${row.table_name}.${row.column_name}`), [
      "leads.company", "leads.consent", "leads.created_at", "leads.email", "leads.full_name",
      "leads.id", "leads.idempotency_key", "leads.message", "leads.phone",
      "leads.request_fingerprint", "leads.source", "workflow_runs.lead_id",
    ]);
  });

  test("queues exactly once across parallel retries and reports conflicts", async (t) => {
    const app = await buildApp({ pool: api, leadIntakeEnabled: true, syntheticIntakeOnly: false, requireAdmin: async () => {}, logger: false });
    t.after(() => app.close());
    await app.ready();
    const key = "99999999-9999-4999-8999-999999999999";
    const payload = {
      fullName: "Synthetic Contact", email: "intake@example.test",
      message: "Synthetic lead idempotency check", source: "website", consent: true,
    };
    const submit = (body: typeof payload) => app.inject({
      method: "POST", url: "/api/leads", payload: body, headers: { "idempotency-key": key },
    });
    const [first, second] = await Promise.all([submit(payload), submit(payload)]);
    assert.equal(first.statusCode, 202);
    assert.equal(second.statusCode, 202);
    assert.deepEqual(first.json(), second.json());
    const conflict = await submit({ ...payload, message: "A distinct synthetic request" });
    assert.equal(conflict.statusCode, 409);
    assert.equal(conflict.json().code, "IDEMPOTENCY_CONFLICT");
    const result = await owner.query("SELECT id FROM public.workflow_runs WHERE lead_id = $1", [first.json().id]);
    assert.equal(result.rowCount, 1);

    const premature = await api.query(
      "SELECT outcome FROM leadflow_internal.record_telegram_decision($1, 'approve', $2, 'early-decision')",
      [first.json().id, manager]
    );
    assert.equal(premature.rows[0].outcome, "invalid_state");
  });

  test("stores a validated synthetic analysis and displays the manager decision in the admin API", async (t) => {
    const telegramToken = "synthetic-approval-token-only-for-tests";
    const app = await buildApp({
      pool: api, leadIntakeEnabled: true, syntheticIntakeOnly: false, requireAdmin: async () => {}, logger: false,
      telegramToken, requireTelegramCard: false, telegramApprovers: [manager],
    });
    t.after(() => app.close());
    const contact = {
      fullName: "Synthetic Contact", email: "lifecycle@example.test",
      message: "We need an example of automated lead assignment", source: "website", consent: true,
    };
    const intake = await app.inject({ method: "POST", url: "/api/leads", payload: contact });
    assert.equal(intake.statusCode, 202);
    const id = intake.json().id;
    const run = await owner.query<{ id: string }>(
      "UPDATE public.workflow_runs SET status = 'running' WHERE lead_id = $1 RETURNING id", [id],
    );
    const runId = run.rows[0].id;
    const payload = {
      event: "lead.analyse" as const, leadId: id, workflowRunId: runId,
      leaseToken: randomUUID(), scenario: "intake" as const,
    };
    const result = await requestN8nAnalysis(new URL("https://n8n.example.test/webhook/synthetic"), "fixture",
      payload, async (_url, init) => {
        assert.equal(JSON.parse(String(init?.body)).scenario, "intake");
        assert.doesNotMatch(String(init?.body), /lifecycle@example\.test/);
        return Response.json({
          leadId: id, workflowRunId: runId, category: "Automation", score: 88, priority: "high",
          summary: "Synthetic inquiry", recommended_action: "Request sample inputs",
          needs_review: true, tags: ["routing"], draft_response: "Please describe your current intake process.",
        });
      });
    const { leadId: resultLeadId, workflowRunId, ...analysis } = result;

    // The test fixture lacks the original claimed wrapper and queue scheduler.
    await owner.query(
      "SELECT leadflow_internal.complete_ai_analysis($1, $2, $3, $4::jsonb)",
      [workflowRunId, resultLeadId, "fixture-model", JSON.stringify(analysis)],
    );
    const telegram = await app.inject({
      method: "POST", url: "/api/integrations/telegram/decisions",
      headers: { "x-leadflow-telegram-token": telegramToken },
      payload: { leadId: id, action: "approve", telegramUserId: manager, callbackQueryId: "lifecycle-synthetic" },
    });
    assert.equal(telegram.statusCode, 200);
    assert.equal(telegram.json().outcome, "recorded");
    assert.equal(telegram.json().finalResponse, analysis.draft_response);
    const detail = await app.inject({ url: `/api/admin/leads/${id}` });
    assert.equal(detail.statusCode, 200);
    assert.equal(detail.json().analysis.score, 88);
    assert.equal(detail.json().analysis.priority, "high");
    assert.equal(detail.json().managerDecision.action, "approve");
    assert.equal(detail.json().response.finalResponse, analysis.draft_response);
    assert.equal(detail.json().testEmailDelivery.status, "queued");

    await owner.query("DELETE FROM leadflow_internal.email_outbox WHERE lead_id = $1", [id]);
  });

  test("versions intake consents, scopes guest/account records and audits request processing", async (t) => {
    const user = randomUUID();
    const adminId = randomUUID();
    const adminToken = `fixture.${Buffer.from(JSON.stringify({ sub: adminId, aal: "aal2" })).toString("base64url")}.fixture`;
    const auth = createAuthHandlers({
      url: "https://supabase.example.test",
      key: "sb_publishable_test_key",
      adminUserIds: adminId,
      fetcher: async (_input, options) => {
        switch (new Headers(options?.headers).get("authorization")) {
          case "Bearer valid.user.token": return Response.json({ id: user });
          case `Bearer ${adminToken}`: return Response.json({ id: adminId });
          default: return Response.json({}, { status: 401 });
        }
      },
    });
    const app = await buildApp({
      pool: api, leadIntakeEnabled: true, syntheticIntakeOnly: false, requireAdmin: auth.requireAdmin, requireUser: auth.requireUser,
      adminUserIds: auth.admins, requireVersionedLeadConsent: true, logger: false,
    });
    t.after(() => app.close());
    const userHeaders = { authorization: "Bearer valid.user.token" };
    const adminHeaders = { authorization: `Bearer ${adminToken}` };
    const lead = {
      fullName: "Example Customer", email: "privacy@example.test",
      message: "Synthetic request for privacy integration", source: "website", consent: true,
    };
    const accessCode = "a".repeat(64);
    const accessDigest = createHash("sha256").update(accessCode).digest("hex");
    const { documentVersion, textVersion, text } = consentDocument;
    const versions = { documentVersion, textVersion };
    const key = randomUUID();
    const submit = (body: object, headers?: Record<string, string>) =>
      app.inject({ method: "POST", url: "/api/leads", payload: body, headers });
    assert.equal((await submit({ ...lead, consent: false })).statusCode, 400);
    assert.equal((await submit(lead)).json().code, "CONSENT_REQUIRED");
    assert.equal((await submit({ ...lead, privacy: { ...versions, textVersion: "older", accessDigest } })).json().code, "CONSENT_VERSION_CHANGED");
    const guestLead = await submit({ ...lead, privacy: { ...versions, accessDigest } }, { "idempotency-key": key });
    assert.equal(guestLead.statusCode, 202, guestLead.body);
    const guestLeadId = guestLead.json().id;
    const accountLead = await submit({ ...lead, privacy: versions }, userHeaders);
    assert.equal(accountLead.statusCode, 202, accountLead.body);
    const accountLeadId = accountLead.json().id;
    const stored = await owner.query(
      `SELECT c.document_version, c.text_version, c.access_digest, c.user_id, v.body
       FROM leadflow_privacy.privacy_consents c JOIN leadflow_privacy.privacy_consent_versions v
         USING (purpose, document_version, text_version) WHERE c.lead_id = $1`, [guestLeadId],
    );
    assert.deepEqual(stored.rows, [{ document_version: documentVersion, text_version: textVersion, access_digest: accessDigest, user_id: null, body: text }]);

    const guestHeaders = { authorization: `Privacy ${guestLeadId}.${accessCode}` };
    const get = (path: string, headers?: Record<string, string>) => app.inject({ url: path, headers });
    const consentsPath = "/api/privacy/consents";
    const requestsPath = "/api/privacy/requests";
    assert.equal((await get(consentsPath)).statusCode, 401);
    assert.equal((await get(consentsPath, { authorization: `Privacy ${guestLeadId}.${"b".repeat(64)}` })).statusCode, 401);
    const guestConsent = (await get(consentsPath, guestHeaders)).json().items[0];
    const accountConsent = (await get(consentsPath, userHeaders)).json().items[0];
    assert.equal(guestConsent.leadId, guestLeadId);
    assert.equal(guestConsent.publishedAt, consentDocument.publishedAt);
    assert.equal(guestConsent.text, text);
    assert.equal(accountConsent.leadId, accountLeadId);
    assert.equal((await get(`${consentsPath}?userId=${user}`, guestHeaders)).statusCode, 400);
    const withdraw = (id: string, headers: Record<string, string>) =>
      app.inject({ method: "POST", url: `${consentsPath}/${id}/withdrawal`, headers, payload: {} });
    assert.equal((await withdraw(guestConsent.id, userHeaders)).statusCode, 404);
    assert.equal((await withdraw(accountConsent.id, guestHeaders)).statusCode, 404);

    const create = (payload: object) => app.inject({ method: "POST", url: requestsPath, headers: guestHeaders, payload });
    const requestId = randomUUID();
    const body = { type: "erasure", details: "Синтетическое обращение", clientRequestId: requestId };
    assert.equal((await create({ ...body, userId: user })).statusCode, 400);
    const responses = await Promise.all([create(body), create(body)]);
    assert.deepEqual(responses.map(r => r.statusCode), [201, 201]);
    assert.deepEqual(responses[0].json(), responses[1].json());
    const request = responses[0].json();
    assert.equal((await create({ ...body, type: "access" })).statusCode, 409);
    assert.equal((await get(requestsPath, userHeaders)).json().items.length, 0);
    assert.equal((await get(requestsPath, guestHeaders)).json().items[0].id, request.id);
    assert.equal((await owner.query("SELECT 1 FROM public.leads WHERE id = $1", [guestLeadId])).rowCount, 1);

    const adminPath = `/api/admin/privacy/requests/${request.id}`;
    assert.equal((await get(adminPath, userHeaders)).statusCode, 403);
    assert.equal((await get(adminPath, guestHeaders)).statusCode, 401);
    const adminDetails = (await get(adminPath, adminHeaders)).json();
    assert.equal(adminDetails.consents[0].id, guestConsent.id);
    assert.equal(adminDetails.events[0].action, "created");
    const update = (payload: object) => app.inject({ method: "PATCH", url: adminPath, headers: adminHeaders, payload });
    assert.equal((await update({ revision: 0, status: "completed", response: "Готово", verifyIdentity: true })).statusCode, 409);
    assert.equal((await update({ revision: 0, status: "review", assignedTo: user })).statusCode, 400);
    assert.equal((await update({ revision: 0, status: "review", assignedTo: adminId })).statusCode, 200);
    assert.equal((await update({ revision: 0, status: "review" })).json().code, "REVISION_CONFLICT");
    assert.equal((await update({ revision: 1, status: "in_progress", response: "Промежуточный текст" })).statusCode, 200);
    assert.equal((await get(requestsPath, guestHeaders)).json().items[0].response, null);
    assert.equal((await update({ revision: 2, status: "completed", response: "Итоговый ответ" })).json().code, "VERIFICATION_REQUIRED");
    assert.equal((await update({ revision: 2, status: "completed", response: "Итоговый ответ", verifyIdentity: true })).statusCode, 200);
    const completed = (await get(requestsPath, guestHeaders)).json().items[0];
    assert.equal(completed.response, "Итоговый ответ");
    assert.ok(completed.completedAt);
    const queue = await get("/api/admin/privacy/requests?type=erasure&status=completed", adminHeaders);
    assert.deepEqual(queue.json().items.map((item: object) => Object.keys(item).sort()),
      [["assignedTo", "createdAt", "id", "status", "type"]]);
    const audit = (await get(adminPath, adminHeaders)).json().events;
    assert.equal(audit.length, 4);
    assert.equal(audit.at(-1).actorId, adminId);
    assert.equal(audit.at(-1).identityVerified, true);

    const run = (await owner.query("UPDATE public.workflow_runs SET status = 'running' WHERE lead_id = $1 RETURNING id", [guestLeadId])).rows[0];
    await owner.query(
      `INSERT INTO leadflow_internal.email_outbox (lead_id, recipient_email, response_text, status, next_attempt_at)
       VALUES ($1, 'delivered@resend.dev', 'Synthetic response', 'queued', now() + interval '1 day')`, [guestLeadId],
    );
    assert.equal((await owner.query("SELECT * FROM leadflow_internal.get_lead_for_processing_v2($1)", [run.id])).rowCount, 1);
    const withdrawn = await Promise.all([withdraw(guestConsent.id, guestHeaders), withdraw(guestConsent.id, guestHeaders)]);
    assert.deepEqual(withdrawn.map(r => r.statusCode), [200, 200]);
    assert.equal((await get(consentsPath, guestHeaders)).json().items[0].status, "withdrawn");
    assert.equal((await get(requestsPath, guestHeaders)).json().items.filter((r: { type: string }) => r.type === "withdrawal").length, 1);
    assert.equal((await owner.query("SELECT * FROM leadflow_internal.get_lead_for_processing_v2($1)", [run.id])).rowCount, 0);
    await owner.query("UPDATE leadflow_internal.email_outbox SET next_attempt_at = now() WHERE lead_id = $1", [guestLeadId]);
    const email = await worker.query("SELECT * FROM leadflow_internal.claim_next_email_test()");
    assert.ok(email.rows.every(row => row.claimed_lead_id !== guestLeadId));

    const cookies = "/api/privacy/cookie-preferences";
    assert.equal((await get(cookies, guestHeaders)).statusCode, 403);
    assert.equal((await get(cookies, userHeaders)).json().preference, null);
    const savePreference = (policyVersion: string) => app.inject({
      method: "PUT", url: cookies, headers: userHeaders, payload: { policyVersion, functional: true, analytics: false, marketing: false },
    });
    assert.equal((await savePreference("old")).statusCode, 400);
    assert.equal((await savePreference("1")).statusCode, 200);
    assert.equal((await get(cookies, userHeaders)).json().preference.functional, true);
    assert.equal((await get(cookies, adminHeaders)).json().preference, null);

    const acl = await owner.query(
      `SELECT has_schema_privilege('authenticated', 'leadflow_privacy', 'USAGE') AS visible,
              has_table_privilege('anon', 'leadflow_privacy.privacy_requests', 'SELECT') AS read,
              has_table_privilege('ai_leadflow_api', 'leadflow_privacy.privacy_consent_versions', 'UPDATE') AS update,
              has_table_privilege('ai_leadflow_api', 'leadflow_privacy.privacy_request_events', 'DELETE') AS delete`,
    );
    assert.deepEqual(acl.rows[0], { visible: false, read: false, update: false, delete: false });
    await owner.query("UPDATE public.workflow_runs SET status = 'failed' WHERE id = $1", [run.id]);
    await owner.query("DELETE FROM leadflow_internal.email_outbox WHERE lead_id = $1", [guestLeadId]);
  });

  test("redacts historical provider errors from administrative lead details", async (t) => {
    await owner.query(
      "INSERT INTO public.workflow_runs(lead_id, status, error_message) VALUES ($1, 'failed', $2)",
      [leadId, "Sensitive upstream diagnostic with customer@example.test"]
    );
    const app = await buildApp({ pool: api, leadIntakeEnabled: true, syntheticIntakeOnly: false, requireAdmin: async () => {}, logger: false });
    t.after(() => app.close());
    const response = await app.inject({ url: `/api/admin/leads/${leadId}` });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().workflowRuns[0].error_message, "Подробности ошибки скрыты");
    assert.doesNotMatch(response.body, /Sensitive upstream diagnostic/);
  });

  test("separates rejected, legacy approved and test delivery states in lead details", async (t) => {
    const id = "33333333-3333-4333-8333-333333333333";
    const app = await buildApp({ pool: api, leadIntakeEnabled: true, syntheticIntakeOnly: false, requireAdmin: async () => {}, logger: false });
    t.after(() => app.close());
    const getLead = () => app.inject({ url: `/api/admin/leads/${id}` });
    assert.equal((await getLead()).statusCode, 404);
    await owner.query(
      `INSERT INTO public.leads(id, full_name, email, message, source, consent, status)
       VALUES ($1, 'Synthetic Name', 'customer@example.test', 'Example request', 'website', true, 'needs_review')`, [id]
    );
    assert.equal((await getLead()).json().response, null);
    await owner.query(
      `INSERT INTO public.lead_ai_analyses(lead_id, draft_response, created_at)
       VALUES ($1, 'Original', now() - interval '1 minute')`, [id]
    );
    const pending = (await getLead()).json();
    assert.equal(pending.response.originalResponse, "Original");
    assert.equal(pending.response.finalResponse, null);
    assert.equal(pending.managerDecision, null);

    const decide = async (action: string) => {
      const result = await api.query(
        "SELECT outcome FROM leadflow_internal.record_telegram_decision($1, $2, $3, $4)",
        [id, action, manager, `fixture-${action}`]
      );
      assert.equal(result.rows[0].outcome, "recorded");
    };
    await decide("reject");
    const rejected = (await getLead()).json();
    assert.equal(rejected.managerDecision.action, "reject");
    assert.equal(rejected.response.finalResponse, null);
    assert.equal(rejected.testEmailDelivery, null);
    assert.equal((await owner.query("SELECT 1 FROM leadflow_internal.email_outbox WHERE lead_id = $1", [id])).rowCount, 0);

    // Independent historical fixture: approval from before the email outbox existed.
    await owner.query("DELETE FROM leadflow_internal.telegram_decisions WHERE lead_id = $1", [id]);
    await owner.query("UPDATE public.leads SET status = 'needs_review' WHERE id = $1", [id]);
    await decide("approve");
    const approved = (await getLead()).json();
    assert.equal(approved.response.finalResponse, "Original");
    assert.deepEqual(approved.testEmailDelivery, { status: "queued", sentAt: null });
    const claim = await worker.query("SELECT * FROM leadflow_internal.claim_next_email_test()");
    assert.equal(claim.rows[0].claimed_lead_id, id);
    const completion = await worker.query(
      "SELECT leadflow_internal.finish_email_test_claim($1, $2, true, 'fixture-email-id', false, NULL) AS accepted",
      [id, claim.rows[0].claimed_lease_token]
    );
    assert.equal(completion.rows[0].accepted, true);
    const sent = (await getLead()).json();
    assert.equal(sent.testEmailDelivery.status, "sent");
    assert.ok(sent.testEmailDelivery.sentAt);
    await owner.query(
      `INSERT INTO public.lead_ai_analyses(lead_id, draft_response, created_at)
       VALUES ($1, 'New draft', now() + interval '1 minute')`, [id]
    );
    const read = async () => (await getLead()).json();
    assert.equal((await read()).response.finalResponse, "Original");
    await owner.query("DELETE FROM leadflow_internal.email_outbox WHERE lead_id = $1", [id]);
    const historical = await read();
    assert.equal(historical.response.originalResponse, "New draft");
    assert.equal(historical.response.finalResponse, "Original");
    assert.equal(historical.testEmailDelivery, null);
  });

  test("reuses edit session IDs on delivery retries and binds callbacks to actions and leads", async () => {
    const start = () => api.query<{ outcome: string; edit_session_id: string }>(
      "SELECT * FROM leadflow_internal.start_telegram_edit($1, $2, $2, 'start-edit')", [leadId, manager]
    );
    const [first, duplicate] = await Promise.all([start(), start()]);
    assert.equal(first.rows[0].outcome, "started");
    assert.deepEqual(first.rows[0], duplicate.rows[0]);
    const edit = first.rows[0].edit_session_id;
    const staged = await api.query(
      "SELECT outcome FROM leadflow_internal.stage_telegram_edit($1, $2, $2, 'Manager revision')", [edit, manager]
    );
    assert.equal(staged.rows[0].outcome, "staged");
    assert.equal((await start()).rows[0].edit_session_id, edit);

    const finish = (action: string) => api.query(
      "SELECT outcome FROM leadflow_internal.finish_telegram_edit_callback($1, $2, $3, 'finish-edit')",
      [edit, manager, action]
    );
    assert.equal((await finish("confirm")).rows[0].outcome, "confirmed");
    const details = async () => (await api.query(
      "SELECT leadflow_internal.get_admin_lead_details($1) AS details", [leadId]
    )).rows[0].details;
    const pending = await details();
    assert.equal(pending.response.editedResponse, "Manager revision");
    assert.ok(pending.response.editedAt);
    assert.equal(pending.response.finalResponse, null);
    assert.equal((await finish("confirm")).rows[0].outcome, "already_confirmed");
    assert.equal((await finish("cancel")).rows[0].outcome, "callback_conflict");

    const decide = (id: string, callback: string) => api.query(
      "SELECT outcome FROM leadflow_internal.record_telegram_decision($1, 'approve', $2, $3)", [id, manager, callback]
    );
    assert.equal((await decide(leadId, "start-edit")).rows[0].outcome, "callback_conflict");
    const outcomes = await Promise.all([decide(leadId, "decision"), decide(leadId, "decision")]);
    assert.deepEqual(outcomes.map((result) => result.rows[0].outcome).sort(), ["already_recorded", "recorded"]);
    assert.equal((await decide(otherLeadId, "decision")).rows[0].outcome, "callback_conflict");
    const outbox = await owner.query(
      "SELECT recipient_email, response_text FROM leadflow_internal.email_outbox WHERE lead_id = $1", [leadId]
    );
    assert.deepEqual(outbox.rows, [{ recipient_email: "delivered@resend.dev", response_text: "Manager revision" }]);
    const approved = await details();
    assert.equal(approved.response.finalResponse, "Manager revision");
    assert.equal(approved.managerDecision.action, "approve");
    assert.deepEqual(approved.testEmailDelivery, { status: "queued", sentAt: null });
  });


  test("returns the original Telegram message context for confirm and cancel", async () => {
    const start = (id: string, callback: string, messageId: number, messageText: string) =>
      api.query(
        `SELECT * FROM leadflow_internal.start_telegram_edit_with_context(
          $1, $2, $2, $3, $4, $5
        )`,
        [id, manager, callback, messageId, messageText]
      );

    const started = await start(contextLeadId, "context-start", 123, "Исходная карточка заявки");
    assert.equal(started.rows[0].outcome, "started");
    const sessionId = started.rows[0].edit_session_id;

    const attached = await api.query(
      `SELECT * FROM leadflow_internal.attach_telegram_edit_prompt_message($1, $2, $2, $3)`,
      [sessionId, manager, 123]
    );
    assert.equal(attached.rows[0].outcome, "attached");
    const attachedAgain = await api.query(
      `SELECT * FROM leadflow_internal.attach_telegram_edit_prompt_message($1, $2, $2, $3)`,
      [sessionId, manager, 123]
    );
    assert.equal(attachedAgain.rows[0].outcome, "already_attached");
    const conflictingPrompt = await api.query(
      `SELECT * FROM leadflow_internal.attach_telegram_edit_prompt_message($1, $2, $2, $3)`,
      [sessionId, manager, 124]
    );
    assert.equal(conflictingPrompt.rows[0].outcome, "conflict");

    const staged = await api.query(
      `SELECT * FROM leadflow_internal.stage_telegram_edit_by_prompt_message($1, $2, $2, $3)`,
      [123, manager, "Исправленный ответ"]
    );
    assert.equal(staged.rows[0].outcome, "staged");
    assert.equal(staged.rows[0].edited_session_id, sessionId);
    assert.equal(staged.rows[0].source_message_id, 123);
    assert.equal(staged.rows[0].source_message_text, "Исходная карточка заявки");

    const unknownPrompt = await api.query(
      `SELECT * FROM leadflow_internal.stage_telegram_edit_by_prompt_message($1, $2, $2, $3)`,
      [999, manager, "Ответ на неизвестное сообщение"]
    );
    assert.equal(unknownPrompt.rows[0].outcome, "not_found");

    const finish = () => api.query(
      `SELECT * FROM leadflow_internal.finish_telegram_edit_callback_with_context(
        $1, $2, 'confirm', 'context-finish'
      )`,
      [sessionId, manager]
    );
    const confirmed = await finish();
    assert.equal(confirmed.rows[0].outcome, "confirmed");
    assert.equal(confirmed.rows[0].source_message_id, 123);
    assert.equal(confirmed.rows[0].source_message_text, "Исходная карточка заявки");

    const replay = await finish();
    assert.equal(replay.rows[0].outcome, "already_confirmed");
    assert.equal(replay.rows[0].source_message_id, 123);

    // Повторный запуск для того же менеджера создаёт новую сессию.
    // Триггер должен очистить старый prompt_message_id вместе с исходным контекстом.
    const cancelStart = await start(cancelLeadId, "cancel-context-start", 456, "Карточка для отмены");
    const cancelSessionId = cancelStart.rows[0].edit_session_id;
    const cancelPrompt = await api.query(
      `SELECT * FROM leadflow_internal.attach_telegram_edit_prompt_message($1, $2, $2, $3)`,
      [cancelSessionId, manager, 456]
    );
    assert.equal(cancelPrompt.rows[0].outcome, "attached");
    await api.query(
      `SELECT * FROM leadflow_internal.stage_telegram_edit_by_prompt_message($1, $2, $2, $3)`,
      [456, manager, "Текст, который не должен сохраниться"]
    );
    const cancelled = await api.query(
      `SELECT * FROM leadflow_internal.finish_telegram_edit_callback_with_context(
        $1, $2, 'cancel', 'cancel-context-finish'
      )`,
      [cancelSessionId, manager]
    );
    assert.equal(cancelled.rows[0].outcome, "cancelled");
    assert.equal(cancelled.rows[0].source_message_id, 456);
    assert.equal(cancelled.rows[0].source_message_text, "Карточка для отмены");
    const revision = await owner.query(
      "SELECT 1 FROM leadflow_internal.telegram_draft_revisions WHERE lead_id = $1",
      [cancelLeadId]
    );
    assert.equal(revision.rowCount, 0);
  });

  test("does not commit a draft edit after a concurrent decision", async () => {
    const started = await api.query(
      "SELECT edit_session_id FROM leadflow_internal.start_telegram_edit($1, $2, $2, 'another-start')",
      [otherLeadId, manager]
    );
    const editId = started.rows[0].edit_session_id;
    await api.query("SELECT * FROM leadflow_internal.stage_telegram_edit($1, $2, $2, 'Another revision')", [editId, manager]);
    const approver = await api.connect();
    try {
      await approver.query("BEGIN");
      const decision = await approver.query(
        "SELECT outcome FROM leadflow_internal.record_telegram_decision($1, 'approve', $2, 'another-decision')",
        [otherLeadId, manager]
      );
      assert.equal(decision.rows[0].outcome, "recorded");
      const finishing = api.query(
        "SELECT outcome FROM leadflow_internal.finish_telegram_edit_callback($1, $2, 'confirm', 'another-finish')",
        [editId, manager]
      );
      await approver.query("COMMIT");
      assert.equal((await finishing).rows[0].outcome, "already_decided");
      const stored = await owner.query(
        "SELECT response_text FROM leadflow_internal.email_outbox WHERE lead_id = $1", [otherLeadId]
      );
      assert.equal(stored.rows[0].response_text, "AI draft");
    } finally {
      await approver.query("ROLLBACK");
      approver.release();
    }
  });

  test("fixes the first email attempt deadline and rejects stale leases", async () => {
    const claimSql = "SELECT * FROM leadflow_internal.claim_next_email_test()";
    const [first, concurrent] = await Promise.all([worker.query(claimSql), worker.query(claimSql)]);
    assert.equal(first.rowCount, 1);
    assert.equal(concurrent.rowCount, 1);
    assert.notEqual(first.rows[0].claimed_lead_id, concurrent.rows[0].claimed_lead_id);
    const id = first.rows[0].claimed_lead_id;
    const deadlineSql = "SELECT retry_deadline_at FROM leadflow_internal.email_outbox WHERE lead_id = $1";
    const initial = await owner.query(deadlineSql, [id]);
    assert.ok(initial.rows[0].retry_deadline_at instanceof Date);
    await owner.query(
      "UPDATE leadflow_internal.email_outbox SET lease_expires_at = now() - interval '1 minute' WHERE lead_id = $1", [id]
    );
    const retry = await worker.query(claimSql);
    assert.equal(retry.rows[0].claimed_lead_id, id);
    assert.notEqual(retry.rows[0].claimed_lease_token, first.rows[0].claimed_lease_token);
    assert.deepEqual((await owner.query(deadlineSql, [id])).rows[0], initial.rows[0]);
    const stale = await worker.query(
      "SELECT leadflow_internal.finish_email_test_claim($1, $2, true, 'fake-id', false, NULL) AS accepted",
      [id, first.rows[0].claimed_lease_token]
    );
    assert.equal(stale.rows[0].accepted, false);
    await owner.query(
      `UPDATE leadflow_internal.email_outbox
       SET lease_expires_at = now() - interval '1 minute', retry_deadline_at = now() - interval '1 minute'
       WHERE lead_id = $1`, [id]
    );
    assert.equal((await worker.query(claimSql)).rowCount, 0);
    const order = await owner.query("SELECT status FROM leadflow_internal.email_outbox WHERE lead_id = $1", [id]);
    assert.equal(order.rows[0].status, "uncertain");
  });
});
