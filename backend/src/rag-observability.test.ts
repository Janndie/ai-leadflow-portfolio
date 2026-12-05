import assert from "node:assert/strict";
import { test } from "node:test";
import { collectGeminiUsage, observedGeminiFetch, recordGeminiUsage } from "./rag-observability.js";

test("records provider token metadata, retry status and missing usage without storing payloads",async()=>{
 const r=await collectGeminiUsage(async()=>{
  const make=async(stage:"classification"|"embedding"|"grounding",status:number,body:unknown)=>{
   const response=await observedGeminiFetch(stage,stage==="embedding"?"gemini-embedding-001":"gemini-3.5-flash-lite",async()=>Response.json(body,{status}),"https://example.test",{body:"secret-request",method:"POST"});
   recordGeminiUsage(response,await response.json());
  };
  await make("classification",200,{usageMetadata:{promptTokenCount:80,candidatesTokenCount:20,thoughtsTokenCount:40,totalTokenCount:140},secret:"secret-response"});
  await make("embedding",200,{usageMetadata:{promptTokenCount:10}});
  await make("grounding",503,{error:"secret-error"});
  await make("grounding",429,{});
  return true;
 });
 assert.equal(r.value,true);
 const a=r.observability.attempts;
 assert.equal(a.length,4);assert.equal(a[0]?.total_tokens,140);assert.equal(a[1]?.total_tokens,10);assert.equal(a[2]?.outcome,"http_error");assert.equal(a[3]?.status,429);
 assert.equal(a[2]?.total_tokens,null);
 assert.doesNotMatch(JSON.stringify(r.observability),/secret|https/);
});
test("isolates concurrent runs and counts network errors without inventing token values",async()=>{
 const run=(n:number)=>collectGeminiUsage(async()=>{
  const response=await observedGeminiFetch("classification","gemini-3.5-flash-lite",async()=>Response.json({usageMetadata:{totalTokenCount:n}}),"https://example.test");
  recordGeminiUsage(response,await response.json());
  await assert.rejects(observedGeminiFetch("grounding","gemini-3.5-flash-lite",async()=>{throw Error("network");},"https://example.test"));
 });
 const [a,b]=await Promise.all([run(5),run(9)]);
 assert.equal(a.observability.attempts[0]?.total_tokens,5);assert.equal(b.observability.attempts[0]?.total_tokens,9);
 assert.equal(a.observability.attempts[1]?.outcome,"network_error");assert.equal(a.observability.attempts[1]?.total_tokens,null);
});
