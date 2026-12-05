import assert from "node:assert/strict";
import { test } from "node:test";
import { buildApp } from "./app.js";
import { createRequireAdmin } from "./admin-auth.js";
import { runTestLead, TEST_LEADS, createTestLeadDependencies, type TestLeadDependencies } from "./rag-test-lead.js";

const actor="a19daeed-397e-4ab8-9d7c-68cf69ba4062";
const doc="11111111-1111-4111-8111-111111111111",chunk="22222222-2222-4222-8222-222222222222";
const content="Стоимость консультации составляет 3000 рублей.";
const row={document_id:doc,chunk_id:chunk,document_title:"Консультация",category:"test",chunk_index:0,content,similarity:0.87,lexical_match:true,semantic_match:true,rrf_score:0.03};
const deps:TestLeadDependencies={
  classify:async message=>{assert.equal(message,TEST_LEADS.consultation);return {category:"ai",score:70,priority:"medium"};},
  rag:{embed:async()=>Array(768).fill(1),search:async()=>[row],judge:async()=>({status:"supported",evidence:[{source:1,quote:content}]})},
};
test("synthetic lead contains validated AI classification and grounded draft, with no external actions",async()=>{
  const r=await runTestLead("consultation",deps);
  assert.equal(r.classification?.category,"ai");
  assert.equal(r.rag.status,"supported");
  assert.equal(r.draft_response,"Здравствуйте!\n\n"+content);
  assert.equal(r.rag.evidence[0]?.document_id,doc);
  assert.equal(r.requires_review,true);assert.equal(r.auto_send,false);assert.equal(r.delivery,"preview_only");
});
test("unknown or fabricated evidence yields only clarification draft",async()=>{
  for(const judge of [async()=>({status:"insufficient",evidence:[]}),async()=>({status:"supported",evidence:[{source:1,quote:"5000 рублей"}]})]){
    const r=await runTestLead("unknown",{...deps,classify:async()=>({category:"billing",score:15,priority:"low"}),rag:{...deps.rag,judge}});
    assert.equal(r.rag.answer,null);assert.deepEqual(r.rag.evidence,[]);assert.match(r.draft_response,/уточнить/);
  }
});
test("invalid AI score never becomes a trusted classification",async()=>{
  const r=await runTestLead("consultation",{...deps,classify:async()=>({category:"ai",score:150,priority:"high"})});
  assert.equal(r.classification,null);assert.equal(r.auto_send,false);
});
test("classification uses fixed Gemini endpoint and structured validated output",async()=>{
  const d=createTestLeadDependencies(deps.rag,"synthetic-key",async(url,init)=>{
    assert.match(String(url),/^https:\/\/generativelanguage.googleapis.com\/v1beta\/models\//);
    assert.equal(init?.redirect,"error");assert.equal(new Headers(init?.headers).get("x-goog-api-key"),"synthetic-key");
    const body=JSON.parse(String(init?.body));
    assert.equal(JSON.parse(body.contents[0].parts[0].text).message,TEST_LEADS.consultation);
    return Response.json({candidates:[{finishReason:"STOP",content:{parts:[{text:JSON.stringify({category:"ai",score:60,priority:"medium"})}]}}]});
  });
  assert.deepEqual(await d.classify(TEST_LEADS.consultation),{category:"ai",score:60,priority:"medium"});
});
const auth=createRequireAdmin({url:"https://supabase.example.test",key:"sb_publishable_test_key",adminUserIds:actor,
  fetcher:async(_input,init)=>Response.json({id:new Headers(init?.headers).get("authorization")==="Bearer fake.nonadmin.token"?"bb23258f-a0ff-45ed-84c0-ec00ebf8a84a":actor})});
const pool={query:async()=>{throw Error("unexpected db");},connect:async()=>{throw Error("unexpected connection");}};
const url="/api/admin/knowledge/test-lead",headers={authorization:"Bearer fixture.eyJzdWIiOiJhMTlkYWVlZC0zOTdlLTRhYjgtOWQ3Yy02OGNmNjliYTQwNjIiLCJhYWwiOiJhYWwyIn0.fixture"};
test("test-lead endpoint requires admin, explicit enablement and fixed server-owned fixture",async t=>{
  const off=await buildApp({pool,requireAdmin:auth,logger:false,knowledgeAdminEnabled:true});
  t.after(()=>off.close());
  assert.equal((await off.inject({method:"POST",url,headers,payload:{scenario:"consultation"}})).statusCode,503);
  const app=await buildApp({pool,requireAdmin:auth,logger:false,knowledgeAdminEnabled:true,knowledgeTestLead:deps});
  t.after(()=>app.close());
  assert.equal((await app.inject({method:"POST",url,remoteAddress:"192.0.2.1",payload:{scenario:"consultation"}})).statusCode,401);
  assert.equal((await app.inject({method:"POST",url,remoteAddress:"192.0.2.2",headers:{authorization:"Bearer fake.nonadmin.token"},payload:{scenario:"consultation"}})).statusCode,403);
  for(const payload of [{scenario:"arbitrary"},{scenario:"consultation",message:"raw lead data"}]){
    assert.equal((await app.inject({method:"POST",url,remoteAddress:"192.0.2.3",headers,payload})).statusCode,400);
  }
  const r=await app.inject({method:"POST",url,remoteAddress:"192.0.2.4",headers,payload:{scenario:"consultation"}});
  assert.equal(r.statusCode,200);assert.equal(r.json().auto_send,false);assert.equal(r.headers["cache-control"],"no-store");
  // Rate limiting is evaluated before authorization/validation. Use a single address for its own assertion.
  assert.equal((await app.inject({method:"POST",url,remoteAddress:"192.0.2.4",headers,payload:{scenario:"arbitrary"}})).statusCode,400);
  assert.equal((await app.inject({method:"POST",url,remoteAddress:"192.0.2.4",headers,payload:{scenario:"consultation"}})).statusCode,429);
});
