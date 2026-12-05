import assert from "node:assert/strict";
import {test} from "node:test";
import type {Pool} from "pg";
import {buildApp} from "./app.js";
import {createRequireAdmin} from "./admin-auth.js";
import {registerWebsiteIntake,processWebsiteIntakeOnce} from "./rag-website-intake.js";
import {TEST_LEADS,type TestLeadDependencies} from "./rag-test-lead.js";

const actor="11111111-1111-4111-8111-111111111111",id="22222222-2222-4222-8222-222222222222",key="33333333-3333-4333-8333-333333333333";
const auth=createRequireAdmin({url:"https://supabase.example.test",key:"sb_publishable_test_key",adminUserIds:actor,fetcher:async(_input,init)=>Response.json({id:new Headers(init?.headers).get("authorization")==="Bearer fake.nonadmin.token"?id:actor})});
const pool={query:async()=>{throw Error("unexpected db");},connect:async()=>{throw Error("unexpected connection");}};
const url="/api/local/rag/leads",headers={authorization:"Bearer fixture.eyJzdWIiOiIxMTExMTExMS0xMTExLTQxMTEtODExMS0xMTExMTExMTExMTEiLCJhYWwiOiJhYWwyIn0.fixture","idempotency-key":key};
test("local website route is absent from normal server and accepts only admin-selected synthetic fixtures",async t=>{
 const app=await buildApp({pool,requireAdmin:auth,logger:false,leadIntakeEnabled:false});
 t.after(()=>app.close());
 let calls=0;
 registerWebsiteIntake(app,{accept:async(a,k,s)=>{
  calls++;assert.equal(a,actor);assert.equal(k,key);assert.equal(s,"crm");
  return {outcome:"accepted",id,status:"received",createdAt:"2026-12-05T00:00:00+00:00"};
 },get:async()=>null},auth);
 const submit=(payload:unknown,extra:Record<string,string>,remoteAddress:string)=>app.inject({method:"POST",url,headers:extra,payload:payload as object,remoteAddress});
 assert.equal((await submit({scenario:"crm",consent:true},{},"192.0.2.1")).statusCode,401);
 assert.equal((await submit({scenario:"crm",consent:true},{...headers,authorization:"Bearer fake.aal1.token"},"192.0.2.6")).statusCode,403);
 assert.equal((await submit({scenario:"crm",consent:true},{...headers,authorization:"Bearer fake.nonadmin.token"},"192.0.2.2")).statusCode,403);
 for(const payload of [{scenario:"crm",consent:false},{scenario:"crm",consent:true,message:"arbitrary personal data"},{scenario:"invalid",consent:true}]){
  assert.equal((await submit(payload,headers,"192.0.2.3")).statusCode,400);
 }
 assert.equal((await submit({scenario:"crm",consent:true},{authorization:headers.authorization},"192.0.2.4")).statusCode,400);
 const r=await submit({scenario:"crm",consent:true},headers,"192.0.2.5");
 assert.equal(r.statusCode,202);assert.equal(r.json().id,id);assert.equal(calls,1);
 assert.equal((await app.inject({method:"GET",url:url+"/"+id,headers})).statusCode,404);
 assert.equal((await app.inject({method:"POST",url:"/api/leads",payload:{}})).statusCode,503);
 const normal=await buildApp({pool,requireAdmin:auth,logger:false});
 t.after(()=>normal.close());
 assert.equal((await normal.inject({method:"POST",url,headers,payload:{scenario:"crm",consent:true}})).statusCode,404);
});
test("website processing preserves the durable job ID and uses the existing safe RAG pipeline",async()=>{
 const deps:TestLeadDependencies={classify:async message=>{assert.equal(message,TEST_LEADS.crm);return {category:"crm",score:50,priority:"medium"};},rag:{embed:async()=>Array(768).fill(1),search:async()=>[],judge:async()=>({status:"insufficient",evidence:[]})}};
 let saved=false;
 const q={query:async(sql:string,params?:unknown[])=>{
  if(sql.includes("claim_website_intake"))return {rows:[{result:{id,actor,scenario:"crm",token:key}}]};
  assert.match(sql,/finish_website_intake/);assert.equal(params?.[0],id);assert.equal(params?.[1],key);
  const snapshot=JSON.parse(String(params?.[2]));
  assert.equal(snapshot.run_id,id);assert.equal(snapshot.source,"website");
  assert.equal(snapshot.auto_send,false);assert.equal(snapshot.requires_review,true);
  assert.equal(snapshot.message,TEST_LEADS.crm);assert.equal(snapshot.rag.status,"insufficient");
  assert.ok(snapshot.observability);saved=true;return {rows:[{accepted:true}]};
 }} as unknown as Pick<Pool,"query">;
 assert.equal(await processWebsiteIntakeOnce(q,deps),true);assert.equal(saved,true);
});
