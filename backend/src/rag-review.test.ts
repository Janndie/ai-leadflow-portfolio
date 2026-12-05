import assert from "node:assert/strict";
import { test } from "node:test";
import { buildApp } from "./app.js";
import { createRequireAdmin } from "./admin-auth.js";
import type { ReviewStore } from "./rag-review.js";
import type { TestLeadDependencies } from "./rag-test-lead.js";
const actor="a19daeed-397e-4ab8-9d7c-68cf69ba4062";
const auth=createRequireAdmin({url:"https://supabase.example.test",key:"sb_publishable_test_key",adminUserIds:actor,
 fetcher:async(_input,init)=>Response.json({id:new Headers(init?.headers).get("authorization")==="Bearer fake.nonadmin.token"?"bb23258f-a0ff-45ed-84c0-ec00ebf8a84a":actor})});
const pool={query:async()=>{throw Error("unexpected db");},connect:async()=>{throw Error("unexpected connection");}};
const deps:TestLeadDependencies={classify:async()=>({category:"ai",score:60,priority:"medium"}),rag:{embed:async()=>Array(768).fill(1),search:async()=>[],judge:async()=>{throw Error("unexpected judge");}}};
const headers={authorization:"Bearer fixture.eyJzdWIiOiJhMTlkYWVlZC0zOTdlLTRhYjgtOWQ3Yy02OGNmNjliYTQwNjIiLCJhYWwiOiJhYWwyIn0.fixture"},base="/api/admin/knowledge/test-lead";
test("test run is saved before return and review routes use verified actor",async t=>{
 const saved: { current: {run_id:string;draft_response:string}|null } = {current:null}; let queued=0;
 const store:ReviewStore={
   async save(a,s){assert.equal(a,actor);saved.current=s as {run_id:string;draft_response:string};return true;},
   async get(a,id){assert.equal(a,actor);return saved.current?.run_id===id?{id,snapshot:saved.current,draft:saved.current.draft_response,version:1,decision:"pending",delivery:"not_requested",updated_at:"2026-12-04T10:00:00Z"}:null;},
   async queue(a,id){assert.equal(a,actor);assert.equal(id,saved.current?.run_id);queued++;return {outcome:"accepted",id};}
 };
 const app=await buildApp({pool,requireAdmin:auth,logger:false,knowledgeAdminEnabled:true,knowledgeTestLead:deps,knowledgeReview:store});
 t.after(()=>app.close());
 const created=await app.inject({method:"POST",url:base,headers,payload:{scenario:"consultation"}});
 assert.equal(created.statusCode,200);
 assert.equal(created.json().review_saved,true);
 const id=created.json().run_id;
 assert.ok(saved.current);assert.equal(saved.current.run_id,id);
 const path=base+"/"+id;
 assert.equal((await app.inject({method:"GET",url:path})).statusCode,401);
 assert.equal((await app.inject({method:"GET",url:path,headers:{authorization:"Bearer fake.nonadmin.token"}})).statusCode,403);
 assert.equal((await app.inject({method:"GET",url:path,headers})).json().review.id,id);
 assert.equal((await app.inject({method:"POST",url:path+"/notify",headers,payload:{chat_id:"untrusted"}})).statusCode,400);
 assert.equal((await app.inject({method:"POST",url:path+"/notify",headers,payload:{}})).statusCode,202);
 assert.equal(queued,1);
});
test("persistence failure returns safe error, not false success",async t=>{
 const app=await buildApp({pool,requireAdmin:auth,logger:false,knowledgeAdminEnabled:true,knowledgeTestLead:deps,
 knowledgeReview:{save:async()=>{throw Error("secret");},get:async()=>null,queue:async()=>null}});
 t.after(()=>app.close());
 const r=await app.inject({method:"POST",url:base,headers,payload:{scenario:"crm"}});
 assert.equal(r.statusCode,500);assert.equal(r.json().code,"REVIEW_UNAVAILABLE");
 assert.doesNotMatch(r.body,/secret/);
});

test("auto notification happens after successful persistence; queue failure preserves the saved run",async t=>{
 let saved=false,queued=0;
 const store:ReviewStore={autoNotify:true,save:async()=>{saved=true;return true;},get:async()=>null,queue:async()=>{assert.equal(saved,true);queued++;throw Error("secret");}};
 const app=await buildApp({pool,requireAdmin:auth,logger:false,knowledgeAdminEnabled:true,knowledgeTestLead:deps,knowledgeReview:store});
 t.after(()=>app.close());
 const r=await app.inject({method:"POST",url:base,headers,payload:{scenario:"consultation"}});
 assert.equal(r.statusCode,200);assert.equal(r.json().review_saved,true);assert.equal(r.json().notification_requested,false);assert.equal(queued,1);assert.doesNotMatch(r.body,/secret/);
});
