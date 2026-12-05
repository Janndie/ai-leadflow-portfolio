import assert from "node:assert/strict";
import { test } from "node:test";
import { buildApp } from "./app.js";
import { createRequireAdmin } from "./admin-auth.js";
import { runPlayground, PLAYGROUND_SQL, type PlaygroundDependencies } from "./rag-playground.js";

const actor="a19daeed-397e-4ab8-9d7c-68cf69ba4062";
const doc="11111111-1111-4111-8111-111111111111";
const chunk="22222222-2222-4222-8222-222222222222";
const content="Демонстрационная консультация стоит 3000 рублей.";
const row={document_id:doc,chunk_id:chunk,document_title:"Консультация",category:"test",chunk_index:0,content,similarity:0.87,lexical_match:true,semantic_match:true,rrf_score:0.03};
const deps:PlaygroundDependencies={
  embed:async()=>Array(768).fill(1),
  search:async(sql,values)=>{
    assert.equal(sql,PLAYGROUND_SQL);
    assert.equal(values[2],0.60);
    assert.equal(JSON.parse(values[1]).length,768);
    return [row];
  },
  judge:async()=>({status:"supported",evidence:[{source:1,quote:content}]}),
};
test("playground returns only verified extractive text and safe candidate metadata",async()=>{
  const result=await runPlayground("Сколько стоит консультация?",deps);
  assert.equal(result.status,"supported");
  assert.equal(result.answer,content);
  assert.equal(result.evidence[0]?.document_id,doc);
  assert.equal(result.candidates[0]?.similarity,0.87);
  assert.equal(Object.hasOwn(result.candidates[0]!,"content"),false);
  assert.equal(result.requires_review,true);
});
test("unsupported and fabricated quotes cannot produce a draft",async()=>{
  for(const [judge,status] of [
    [async()=>({status:"insufficient",evidence:[]}),"insufficient"],
    [async()=>({status:"supported",evidence:[{source:1,quote:"Стоимость 5000 рублей."}]}),"unavailable"],
  ] as const){
    const result=await runPlayground("Сколько стоит консультация?",{...deps,judge});
    assert.equal(result.status,status);assert.equal(result.answer,null);assert.deepEqual(result.evidence,[]);
  }
});
test("invalid retrieval and provider failure fail closed",async()=>{
  for(const options of [{...deps,search:async()=>[row,row]},{...deps,embed:async()=>{throw new Error("private secret");}}]){
    const result=await runPlayground("Тестовый вопрос",options);
    assert.equal(result.status,"unavailable");assert.equal(result.answer,null);
    assert.doesNotMatch(JSON.stringify(result),/private secret/);
  }
});
const auth=createRequireAdmin({
  url:"https://supabase.example.test",key:"sb_publishable_test_key",adminUserIds:actor,
  fetcher:async(_input,init)=>Response.json({id:new Headers(init?.headers).get("authorization")==="Bearer fake.nonadmin.token"?"bb23258f-a0ff-45ed-84c0-ec00ebf8a84a":actor}),
});
const pool={query:async()=>{throw Error("unexpected db");},connect:async()=>{throw Error("unexpected connection");}};
const url="/api/admin/knowledge/playground",headers={authorization:"Bearer fixture.eyJzdWIiOiJhMTlkYWVlZC0zOTdlLTRhYjgtOWQ3Yy02OGNmNjliYTQwNjIiLCJhYWwiOiJhYWwyIn0.fixture"};
const payload={question:"Сколько стоит консультация?",syntheticApproved:true};
test("playground is disabled by default and requires verified administrator",async t=>{
  const off=await buildApp({pool,requireAdmin:auth,logger:false,knowledgeAdminEnabled:true});
  t.after(()=>off.close());
  assert.equal((await off.inject({method:"POST",url,headers,payload})).statusCode,503);
  const app=await buildApp({pool,requireAdmin:auth,logger:false,knowledgeAdminEnabled:true,knowledgePlayground:deps});
  t.after(()=>app.close());
  assert.equal((await app.inject({method:"POST",url,payload})).statusCode,401);
  assert.equal((await app.inject({method:"POST",url,payload,headers:{authorization:"Bearer fake.nonadmin.token"}})).statusCode,403);
  const ok=await app.inject({method:"POST",url,payload,headers});
  assert.equal(ok.statusCode,200);assert.equal(ok.headers["cache-control"],"no-store");assert.equal(ok.json().answer,content);
});
test("rejects unapproved, sensitive or extra input before embedding",async t=>{
  let calls=0;
  const app=await buildApp({pool,requireAdmin:auth,logger:false,knowledgeAdminEnabled:true,knowledgePlayground:{...deps,embed:async()=>{calls++;return Array(768).fill(1);}}});
  t.after(()=>app.close());
  for(const p of [{...payload,syntheticApproved:false},{...payload,question:"Почта example@example.test"},{...payload,extra:"x"}]){
    assert.equal((await app.inject({method:"POST",url,headers,payload:p})).statusCode,400);
  }
  assert.equal(calls,0);
});

test("sensitive query or retrieved source never reaches the corresponding external model", async()=>{
  let embedded=0, judged=0;
  const guarded:PlaygroundDependencies={...deps,embed:async()=>{embedded++;return Array(768).fill(1);},search:async()=>[{...row,content:"Контакт demo@example.test"}],judge:async()=>{judged++;return null;}};
  assert.equal((await runPlayground("Контакт demo@example.test",guarded)).status,"unavailable");
  assert.equal(embedded,0);
  assert.equal((await runPlayground("Цена?",guarded)).status,"unavailable");
  assert.equal(embedded,1);
  assert.equal(judged,0);
});
