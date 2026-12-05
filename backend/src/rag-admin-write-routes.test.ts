import assert from "node:assert/strict";
import { test } from "node:test";
import { buildApp } from "./app.js";
import { createRequireAdmin } from "./admin-auth.js";

const actor = "a19daeed-397e-4ab8-9d7c-68cf69ba4062";
const id = "11111111-1111-4111-8111-111111111111";
const job = "22222222-2222-4222-8222-222222222222";
const base = "/api/admin/knowledge/documents";
const headers = { authorization: "Bearer fixture.eyJzdWIiOiJhMTlkYWVlZC0zOTdlLTRhYjgtOWQ3Yy02OGNmNjliYTQwNjIiLCJhYWwiOiJhYWwyIn0.fixture" };
const auth = createRequireAdmin({
  url: "https://supabase.example.test", key: "sb_publishable_test_key", adminUserIds: actor,
  fetcher: async (_input, init) => Response.json({
    id: new Headers(init?.headers).get("authorization") === "Bearer fake.nonadmin.token"
      ? "bb23258f-a0ff-45ed-84c0-ec00ebf8a84a" : actor,
  }),
});
const fields = {title: "Демо", content: "Синтетический текст", category: "test"};
const create = {id, ...fields};
const index = {expectedVersion: 1, requestId: job, syntheticApproved: true};
function mockDb(result?: unknown) {
  const calls: {sql: string; values: unknown[]}[] = [];
  const pool = {
    connect: async () => { throw new Error("UNEXPECTED_CONNECTION"); },
    query: async (sql: string, values: unknown[]) => {
      calls.push({sql, values});
      if (result === undefined) throw new Error("PRIVATE_DB_ERROR");
      return {rows: [{result}]};
    },
  } as unknown as Parameters<typeof buildApp>[0]["pool"];
  return {pool, calls};
}
const operations = [
  {method: "POST" as const, url: base, payload: create},
  {method: "PATCH" as const, url: base+"/"+id, payload: {expectedVersion: 1,...fields}},
  {method: "POST" as const, url: base+"/"+id+"/archive", payload: {expectedVersion: 1}},
  {method: "POST" as const, url: base+"/"+id+"/index", payload: index},
];

test("all write routes require verified admin and are disabled by default", async t => {
  const {pool,calls} = mockDb();
  const off = await buildApp({pool,requireAdmin:auth,logger:false});
  t.after(() => off.close());
  const app = await buildApp({pool,requireAdmin:auth,logger:false,knowledgeAdminEnabled:true,knowledgeIndexingEnabled:true});
  t.after(() => app.close());
  for (const op of operations) {
    assert.equal((await off.inject({...op,headers})).statusCode,404);
    assert.equal((await app.inject(op)).statusCode,401);
    assert.equal((await app.inject({...op,headers:{authorization:"Bearer fake.nonadmin.token"}})).statusCode,403);
  }
  assert.equal(calls.length,0);
});

test("creates a draft through a parameterized RPC without scheduling indexing", async t => {
  const {pool,calls}=mockDb({outcome:"created",id,version:1,status:"draft"});
  const app=await buildApp({pool,requireAdmin:auth,logger:false,knowledgeAdminEnabled:true});
  t.after(()=>app.close());
  const response=await app.inject({...operations[0]!,headers});
  assert.equal(response.statusCode,201);
  assert.equal(response.headers["cache-control"],"no-store");
  assert.deepEqual(calls,[{sql:"SELECT leadflow_knowledge.create_admin_draft($1::uuid,$2::text,$3::text,$4::text) AS result",values:[id,fields.title,fields.content,fields.category]}]);
});

test("edit and archive pass expected version and safe arguments", async t => {
  for (const [op,status,values] of [
    [operations[1]!,"draft",[id,1,"edit",fields.title,fields.content,fields.category]],
    [operations[2]!,"archived",[id,1,"archive",null,null,null]],
  ] as const) {
    const {pool,calls}=mockDb({outcome:"updated",id,version:2,status});
    const app=await buildApp({pool,requireAdmin:auth,logger:false,knowledgeAdminEnabled:true});
    t.after(()=>app.close());
    const r=await app.inject({...op,headers});
    assert.equal(r.statusCode,200);
    assert.equal(r.json().version,2);
    assert.deepEqual(calls[0]?.values,values);
    assert.match(calls[0]!.sql,/change_admin_draft/);
  }
});

test("indexing requires independent opt-in and explicit true approval", async t => {
  const {pool,calls}=mockDb();
  const off=await buildApp({pool,requireAdmin:auth,logger:false,knowledgeAdminEnabled:true});
  t.after(()=>off.close());
  assert.equal((await off.inject({...operations[3]!,headers})).json().code,"INDEXING_DISABLED");
  const app=await buildApp({pool,requireAdmin:auth,logger:false,knowledgeAdminEnabled:true,knowledgeIndexingEnabled:true});
  t.after(()=>app.close());
  for(const payload of [{...index,syntheticApproved:false},{...index,syntheticApproved:"true"},{...index,adminId:actor},{expectedVersion:1,requestId:job}]) {
    assert.equal((await app.inject({...operations[3]!,headers,payload})).statusCode,400);
  }
  assert.equal(calls.length,0);
});

test("indexing derives the actor from verified auth and returns a job identifier", async t => {
  const {pool,calls}=mockDb({outcome:"queued",id,version:1,job_id:job,job_status:"pending"});
  const app=await buildApp({pool,requireAdmin:auth,logger:false,knowledgeAdminEnabled:true,knowledgeIndexingEnabled:true});
  t.after(()=>app.close());
  const r=await app.inject({...operations[3]!,headers});
  assert.equal(r.statusCode,202);
  assert.equal(r.json().job_id,job);
  assert.deepEqual(calls,[{sql:"SELECT leadflow_knowledge.queue_admin_ingestion($1::uuid,$2::integer,$3::uuid,$4::uuid,$5::boolean) AS result",values:[id,1,job,actor,true]}]);
});

test("invalid inputs do not reach the database", async t => {
  const {pool,calls}=mockDb();
  const app=await buildApp({pool,requireAdmin:auth,logger:false,knowledgeAdminEnabled:true});
  t.after(()=>app.close());
  for(const payload of [{...create,content:""},{...create,content:"x".repeat(20001)},{...create,content:"a\0b"},{...create,extra:true}]) {
    assert.equal((await app.inject({...operations[0]!,headers,payload})).statusCode,400);
  }
  assert.equal((await app.inject({...operations[1]!,headers,payload:{...fields,expectedVersion:0}})).statusCode,400);
  assert.equal(calls.length,0);
});

test("conflicts and database errors are mapped without exposing private details", async t => {
  for(const [result,status,code] of [
    [{outcome:"version_conflict",version:2},409,"VERSION_CONFLICT"],
    [{outcome:"protected"},403,"DOCUMENT_PROTECTED"],
    [{outcome:"not_found"},404,"DOCUMENT_NOT_FOUND"],
    [undefined,500,"KNOWLEDGE_UNAVAILABLE"],
    [{outcome:"updated",id:job,version:2,status:"draft"},500,"KNOWLEDGE_UNAVAILABLE"],
  ] as const) {
    const {pool}=mockDb(result);
    const app=await buildApp({pool,requireAdmin:auth,logger:false,knowledgeAdminEnabled:true});
    t.after(()=>app.close());
    const r=await app.inject({...operations[1]!,headers});
    assert.equal(r.statusCode,status);
    assert.equal(r.json().code,code);
    assert.doesNotMatch(r.body,/PRIVATE_DB_ERROR/);
  }
});

test("obvious sensitive data is rejected before saving a draft",async t=>{
  const {pool,calls}=mockDb();
  const app=await buildApp({pool,requireAdmin:auth,logger:false,knowledgeAdminEnabled:true});
  t.after(()=>app.close());
  for(const op of [operations[0]!,operations[1]!]) {
    const response=await app.inject({...op,headers,payload:{...op.payload,content:"Контакт demo@example.test"}});
    assert.equal(response.statusCode,400);
    assert.equal(response.json().code,"SENSITIVE_DOCUMENT");
  }
  assert.equal(calls.length,0);
});
