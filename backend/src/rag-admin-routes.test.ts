import assert from "node:assert/strict";
import { test } from "node:test";
import { buildApp } from "./app.js";
import { createRequireAdmin } from "./admin-auth.js";

const adminId = "a19daeed-397e-4ab8-9d7c-68cf69ba4062";
const docId = "a1000000-0000-4000-8000-000000000002";
const base = "/api/admin/knowledge/documents";
const headers = { authorization: "Bearer fixture.eyJzdWIiOiJhMTlkYWVlZC0zOTdlLTRhYjgtOWQ3Yy02OGNmNjliYTQwNjIiLCJhYWwiOiJhYWwyIn0.fixture" };
const auth = createRequireAdmin({
  url: "https://supabase.example.test", key: "sb_publishable_test_key",
  adminUserIds: adminId,
  fetcher: async (_input, init) => Response.json({
    id: new Headers(init?.headers).get("authorization") === "Bearer fake.nonadmin.token"
      ? "bb23258f-a0ff-45ed-84c0-ec00ebf8a84a" : adminId,
  }),
});
const noDb = { query: async () => { throw new Error("PRIVATE_DB_ERROR"); },
  connect: async () => { throw new Error("UNEXPECTED_CONNECTION"); } };

test("knowledge routes are disabled by default", async t => {
  const app = await buildApp({pool: noDb, requireAdmin: auth, logger: false});
  t.after(() => app.close());
  assert.equal((await app.inject({url: base, headers})).statusCode, 404);
});

test("knowledge routes reject unauthenticated and non-admin callers", async t => {
  const app = await buildApp({pool: noDb, requireAdmin: auth, logger: false, knowledgeAdminEnabled: true});
  t.after(() => app.close());
  for (const url of [base, base + "/" + docId]) {
    assert.equal((await app.inject({url})).statusCode, 401);
    assert.equal((await app.inject({url, headers: {authorization: "Bearer fake.nonadmin.token"}})).statusCode, 403);
  }
});

test("list uses bounded parameterized RPC and returns no-store", async t => {
  const calls: unknown[][] = [];
  const pool = {
    connect: noDb.connect,
    query: async (sql: string, values: unknown[]) => {
      calls.push([sql, values]);
      return { rows: [{ id: docId, title: "Тестовый документ", status: "ready" }] };
    },
  } as unknown as Parameters<typeof buildApp>[0]["pool"];
  const app = await buildApp({pool, requireAdmin: auth, logger: false, knowledgeAdminEnabled: true});
  t.after(() => app.close());
  const r = await app.inject({url: base + "?limit=10&offset=2", headers});
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers["cache-control"], "no-store");
  assert.deepEqual(calls, [["SELECT * FROM leadflow_knowledge.list_admin_documents($1::integer,$2::integer)", [10,2]]]);
  assert.equal(r.json().items[0].id, docId);
});

test("invalid inputs do not reach the database", async t => {
  const app = await buildApp({pool: noDb, requireAdmin: auth, logger: false, knowledgeAdminEnabled: true});
  t.after(() => app.close());
  for (const url of [base + "?limit=51", base + "?offset=-1", base + "?unknown=1", base + "/invalid"]) {
    assert.equal((await app.inject({url, headers})).statusCode, 400);
  }
});

test("document lookup returns 404 for absent rows and a safe database error", async t => {
  const pool = {connect: noDb.connect, query: async (sql: string, values: unknown[]) => {
    assert.match(sql, /get_admin_document\(\$1::uuid\)/);
    assert.deepEqual(values, [docId]);
    return { rows: [{document: null}] };
  }} as unknown as Parameters<typeof buildApp>[0]["pool"];
  const app = await buildApp({pool, requireAdmin: auth, logger: false, knowledgeAdminEnabled: true});
  t.after(() => app.close());
  assert.equal((await app.inject({url: base + "/" + docId, headers})).statusCode, 404);
  const failed = await buildApp({pool: noDb, requireAdmin: auth, logger: false, knowledgeAdminEnabled: true});
  t.after(() => failed.close());
  const r = await failed.inject({url: base, headers});
  assert.equal(r.statusCode, 500);
  assert.equal(r.json().code, "KNOWLEDGE_UNAVAILABLE");
  assert.doesNotMatch(r.body, /PRIVATE_DB_ERROR/);
});
