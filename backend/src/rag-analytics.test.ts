import assert from "node:assert/strict";
import { test } from "node:test";
import { buildApp } from "./app.js";
import { createRequireAdmin } from "./admin-auth.js";
import { analyticsSchema } from "./rag-analytics.js";
const actor="a19daeed-397e-4ab8-9d7c-68cf69ba4062";
const auth=createRequireAdmin({url:"https://supabase.example.test",key:"sb_publishable_test_key",adminUserIds:actor,
 fetcher:async(_input,init)=>Response.json({id:new Headers(init?.headers).get("authorization")==="Bearer fake.nonadmin.token"?"bb23258f-a0ff-45ed-84c0-ec00ebf8a84a":actor})});
const headers={authorization:"Bearer fixture.eyJzdWIiOiJhMTlkYWVlZC0zOTdlLTRhYjgtOWQ3Yy02OGNmNjliYTQwNjIiLCJhYWwiOiJhYWwyIn0.fixture"};
const url="/api/admin/knowledge/analytics";
const store={save:async()=>true,get:async()=>null,queue:async()=>null};
const empty={days:30,sample_limit:1000,truncated:false,total:0,
 rag:{supported:0,insufficient:0,unavailable:0},decisions:{pending:0,approved:0,rejected:0,edited:0},
 telegram:{sent:0,waiting:0,uncertain:0,not_requested:0},crm:{synced:0,waiting:0,blocked:0,not_configured:0},
 timing:{measured:0,avg_ms:null,p95_ms:null,classification_ms:null,embedding_ms:null,search_ms:null,grounding_ms:null},
 classification:{measured:0,avg_score:null},recent:[]};
test("analytics is owner-scoped, bounded, and requires verified administrator and review enablement",async t=>{
 let calls=0;
 const pool={query:async(sql:unknown,params:unknown)=>{calls++;assert.equal(sql,"SELECT leadflow_rag_review.admin_analytics($1::uuid,$2::integer) AS result");assert.deepEqual(params,[actor,30]);return {rows:[{result:empty}]};},connect:async()=>{throw Error("unexpected connection");}};
 const off=await buildApp({pool:pool as never,requireAdmin:auth,logger:false,knowledgeAdminEnabled:true});
 t.after(()=>off.close());
 assert.equal((await off.inject({method:"GET",url,headers})).statusCode,503);
 const app=await buildApp({pool:pool as never,requireAdmin:auth,logger:false,knowledgeAdminEnabled:true,knowledgeReview:store});
 t.after(()=>app.close());
 assert.equal((await app.inject({method:"GET",url})).statusCode,401);
 assert.equal((await app.inject({method:"GET",url,headers:{authorization:"Bearer fake.nonadmin.token"}})).statusCode,403);
 assert.equal((await app.inject({method:"GET",url:url+"?days=999",headers})).statusCode,400);
 assert.equal((await app.inject({method:"GET",url:url+"?actor=untrusted",headers})).statusCode,400);
 assert.equal(calls,0);
 const res=await app.inject({method:"GET",url,headers});
 assert.equal(res.statusCode,200);assert.deepEqual(res.json(),empty);assert.equal(res.headers["cache-control"],"no-store");assert.equal(calls,1);
});
test("analytics rejects inconsistent totals",()=>{
 assert.equal(analyticsSchema.safeParse(empty).success,true);
 assert.equal(analyticsSchema.safeParse({...empty,total:1}).success,false);
});
