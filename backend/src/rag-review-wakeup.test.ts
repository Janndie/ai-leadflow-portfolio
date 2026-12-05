import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pool } from "pg";
import { createReviewWakeup } from "./rag-review-wakeup.js";
import { createReviewStore } from "./rag-review.js";

const id="11111111-1111-4111-8111-111111111111",actor="22222222-2222-4222-8222-222222222222";
const token="a".repeat(64),url="https://test.app.n8n.cloud/webhook/leadflow-rag-review-v4";
test("wakeup sends only an ID to the fixed authenticated production webhook",async()=>{
 let calls=0;
 const wake=createReviewWakeup(url,token,async(input,init)=>{
   calls++;assert.equal(String(input),url);
   assert.equal(init?.method,"POST");assert.equal(init?.redirect,"error");
   assert.equal(new Headers(init?.headers).get("X-LeadFlow-RAG-Dispatch"),token);
   assert.deepEqual(JSON.parse(String(init?.body)),{run_id:id});
   return new Response("accepted",{status:200});
 });
 assert.equal(await wake(id),true);
 assert.equal(await wake("invalid"),false);assert.equal(calls,1);
});
test("rejects insecure, unexpected or test URLs and weak tokens",()=>{
 for(const bad of ["http://test.app.n8n.cloud/webhook/leadflow-rag-review-v4","https://test.app.n8n.cloud/webhook-test/leadflow-rag-review-v4","https://test.app.n8n.cloud.evil.test/webhook/leadflow-rag-review-v4",url+"?token=x",url+"#x","https://user@test.app.n8n.cloud/webhook/leadflow-rag-review-v4"]){
  assert.throws(()=>createReviewWakeup(bad,token));
 }
 assert.throws(()=>createReviewWakeup(url,"weak"));
});
test("provider failure is reported without throwing or leaking credentials",async()=>{
 assert.equal(await createReviewWakeup(url,token,async()=>new Response("",{status:401}))(id),false);
 assert.equal(await createReviewWakeup(url,token,async()=>{throw Error("secret");})(id),false);
});
test("queue persists before wakeup; sent or uncertain records are not retriggered",async()=>{
 let status="queued",calls=0;const sequence:string[]=[];
 const pool={query:async(sql:string,params:unknown[])=>{
  assert.deepEqual(params,[actor,id]);
  if(sql.includes(".queue_notification(")){sequence.push("queue");return {rows:[{result:{outcome:"accepted",id}}]};}
  sequence.push("read");
  return {rows:[{result:{id,snapshot:{run_id:id,mode:"synthetic-lead-v1",auto_send:false,requires_review:true},draft:"Fixture",version:1,decision:"pending",delivery:status,updated_at:"2026-12-05T00:00:00Z"}}]};
 }} as unknown as Pick<Pool,"query">;
 const store=createReviewStore(pool,async target=>{sequence.push("wake");assert.equal(target,id);calls++;return true;});
 assert.equal(store.autoNotify,true);
 assert.deepEqual(await store.queue(actor,id),{outcome:"accepted",id,dispatched:true});
 assert.deepEqual(sequence,["queue","read","wake"]);
 for(const s of ["sending","sent","uncertain"]){status=s;assert.deepEqual(await store.queue(actor,id),{outcome:"accepted",id,dispatched:false});}
 assert.equal(calls,1);
});

test("CRM refresh sends only the event and ID to the existing protected webhook",async()=>{
 let calls=0;
 const wake=createReviewWakeup(url,token,async(input,init)=>{
  calls++;assert.equal(String(input),url);
  assert.equal(init?.method,"POST");
  assert.equal(init?.redirect,"error");
  assert.equal(new Headers(init?.headers).get("X-LeadFlow-RAG-Dispatch"),token);
  assert.deepEqual(JSON.parse(String(init?.body)),{run_id:id,event:"crm-card-refresh"});
  return new Response("accepted",{status:200});
 },"crm-card-refresh");
 assert.equal(await wake(id),true);
 assert.equal(await wake("invalid"),false);
 assert.equal(calls,1);
});
