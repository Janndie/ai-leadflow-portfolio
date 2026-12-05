import assert from "node:assert/strict";
import { test } from "node:test";
import { createCrmClient,crmFields,ORIGINATOR,TEST_FUNNEL,CrmError,type CrmJob } from "./rag-crm-client.js";
const id="11111111-1111-4111-8111-111111111111";
const token="22222222-2222-4222-8222-222222222222";
const host="fixture.bitrix24.ru",url="https://"+host+"/rest/1/testsecret123/";
const job:CrmJob={id,token,version:1,deal_id:null,category_id:9,decision:"pending",message:"Synthetic inquiry",
 classification:{category:"crm",score:60,priority:"medium"},rag_status:"supported",draft:"Synthetic answer",
 evidence:[{document_id:id,chunk_id:token,document_title:"Synthetic source",quote:"Test evidence"}]};
const identity={ID:"42",CATEGORY_ID:"9",ORIGINATOR_ID:ORIGINATOR,ORIGIN_ID:id,TITLE:"[RAG TEST] "+id};
const category={categories:[{id:9,name:TEST_FUNNEL}]};
type FixtureBody = {
    id?: string;
    filter: {
        FIELD_NAME: string;
        ENTITY_ID?: string;
        "=ORIGIN_ID"?: string;
        "=ORIGINATOR_ID"?: string;
    };
    fields: Record<string, unknown> & {
        COMMENTS: string;
        FIELD_NAME: string;
    };
};
function transport(handler:(method:string,body:FixtureBody)=>unknown){
 return async(input:RequestInfo|URL,init?:RequestInit)=>{
  const u=new URL(String(input));assert.equal(u.hostname,host);
  assert.equal(init?.redirect,"error");assert.equal(init?.method,"POST");
  const method=u.pathname.split("/").pop()!.replace(/\.json$/,"");
  return Response.json({result:handler(method,JSON.parse(String(init?.body)))});
 };
}
test("CRM requires HTTPS, expected portal and dedicated non-default test funnel",async()=>{
 for(const bad of [url.replace("https:","http:"),url.replace(host,"evil.test"),url+"?x=1",url+"crm.deal.add.json"]){
   assert.throws(()=>createCrmClient(bad,host));
 }
 const c=createCrmClient(url,host,transport(()=>({categories:[{id:0,name:TEST_FUNNEL}]})));
 await assert.rejects(c.preflight(),{code:"CRM_CONFLICT"});
});
test("CRM creation uses external run identity and does not create contacts or client messages",async()=>{
 const calls:string[]=[];
 const c=createCrmClient(url,host,transport((method,body)=>{
  calls.push(method);
  if(method==="crm.category.list")return category;
  if(method==="crm.deal.list"){assert.equal(body.filter["=ORIGIN_ID"],id);assert.equal(body.filter["=ORIGINATOR_ID"],ORIGINATOR);return [];}
  if(method==="crm.deal.add"){assert.equal(body.fields.CATEGORY_ID,9);assert.equal(body.fields.ORIGIN_ID,id);assert.equal(body.fields.OPENED,"N");assert.equal(body.fields.CONTACT_ID,undefined);return 42;}
  if(method==="crm.deal.get")return identity;
  throw Error("unexpected method");
 }));
 assert.equal(await c.sync(job),"42");
 assert.deepEqual(calls,["crm.category.list","crm.deal.list","crm.deal.add","crm.deal.get"]);
});
test("CRM revisions update only an identity-verified deal",async()=>{
 const calls:string[]=[];
 const c=createCrmClient(url,host,transport((method,body)=>{
  calls.push(method);
  if(method==="crm.category.list")return category;
  if(method==="crm.deal.list")return [identity];
  if(method==="crm.deal.get")return identity;
  if(method==="crm.deal.update"){assert.equal(body.id,"42");assert.deepEqual(Object.keys(body.fields),["COMMENTS"]);assert.match(body.fields.COMMENTS,/Одобрено/);assert.match(body.fields.COMMENTS,/Версия: 3/);return true;}
  throw Error("unexpected method");
 }));
 assert.equal(await c.sync({...job,deal_id:"42",version:3,decision:"approved"}),"42");
 assert.deepEqual(calls,["crm.category.list","crm.deal.list","crm.deal.get","crm.deal.update","crm.deal.get"]);
});
test("conflicting IDs, duplicate deals, wrong funnel or missing linked deal prevent writes",async()=>{
 for(const rows of [[{...identity,CATEGORY_ID:"10"}],[identity,identity],[]]){
  const calls:string[]=[];
  const c=createCrmClient(url,host,transport(method=>{calls.push(method);return method==="crm.category.list"?category:rows;}));
  await assert.rejects(c.sync({...job,deal_id:"42"}),{code:"CRM_CONFLICT"});
  assert.deepEqual(calls,["crm.category.list","crm.deal.list"]);
 }
});
test("ambiguous create is never retried by the CRM client",async()=>{
 let adds=0;
 const c=createCrmClient(url,host,transport(method=>{
  if(method==="crm.category.list")return category;
  if(method==="crm.deal.list")return [];
  if(method==="crm.deal.add"){adds++;throw Error("transport lost");}
  throw Error("unexpected");
 }));
 await assert.rejects(c.sync(job),(e:unknown)=>e instanceof CrmError&&e.code==="CRM_UNCERTAIN");
 assert.equal(adds,1);
});
test("CRM keeps AI evidence and current draft distinct",()=>{
 const f=crmFields({...job,draft:"Edited [url]test[/url]",version:2});
 assert.match(f.COMMENTS,/Источники исходного ответа/);
 assert.match(f.COMMENTS,/Test evidence/);
 assert.doesNotMatch(f.COMMENTS,/\[url\]/);
});

const stageFixture=[
 {ENTITY_ID:"DEAL_STAGE_9",STATUS_ID:"C9:NEW",SEMANTICS:null},
 {ENTITY_ID:"DEAL_STAGE_9",STATUS_ID:"C9:WON",SEMANTICS:"S"},
 {ENTITY_ID:"DEAL_STAGE_9",STATUS_ID:"C9:LOSE",SEMANTICS:"F"},
];
function enhancedTransport(handler:(method:string,body:FixtureBody)=>unknown){
 return transport((method,body)=>{
  if(method==="crm.category.list")return category;
  if(method==="crm.status.list"){assert.equal(body.filter.ENTITY_ID,"DEAL_STAGE_9");return stageFixture;}
  if(method==="crm.deal.userfield.list"){
   const name=body.filter.FIELD_NAME;
   return [{FIELD_NAME:name,USER_TYPE_ID:name.endsWith("_SCORE")?"integer":"string",MULTIPLE:"N",MANDATORY:"N"}];
  }
  return handler(method,body);
 });
}
test("enhanced CRM upgrades the existing legacy deal and verifies stage and AI fields",async()=>{
 let actual:Record<string,unknown>={...identity};
 let writes=0;
 const c=createCrmClient(url,host,enhancedTransport((method,body)=>{
  if(method==="crm.deal.list")return [actual];
  if(method==="crm.deal.get")return actual;
  if(method==="crm.deal.update"){
   writes++;
   assert.equal(body.id,"42");
   assert.equal(body.fields.STAGE_ID,"C9:WON");
   assert.equal(body.fields.TITLE,"[RAG TEST] Интеграция Bitrix24 · 11111111");
   assert.equal(body.fields.UF_CRM_RAGT_SCORE,60);
   assert.equal(body.fields.CATEGORY_ID,undefined);
   assert.equal(body.fields.CONTACT_ID,undefined);
   actual={...actual,...body.fields};
   return true;
  }
  throw Error("unexpected method");
 }),true);
 assert.equal(await c.sync({...job,deal_id:"42",version:2,decision:"approved"}),"42");
 assert.equal(writes,1);
});
test("enhanced CRM refuses incorrect test-funnel stage semantics before writes",async()=>{
 let mutations=0;
 const c=createCrmClient(url,host,transport(method=>{
  if(method==="crm.category.list")return category;
  if(method==="crm.status.list")return stageFixture.map(x=>({...x,SEMANTICS:"S"}));
  mutations++;throw Error("unexpected");
 }),true);
 await assert.rejects(c.sync(job),{code:"CRM_CONFLICT"});
 assert.equal(mutations,0);
});
test("explicit field setup creates missing optional fields only once",async()=>{
 const stored=new Map<string,Record<string,unknown>>();
 let adds=0;
 const c=createCrmClient(url,host,transport((method,body)=>{
  if(method==="crm.category.list")return category;
  if(method==="crm.status.list")return stageFixture;
  if(method==="crm.deal.userfield.list"){const value=stored.get(body.filter.FIELD_NAME);return value?[value]:[];}
  if(method==="crm.deal.userfield.add"){
   assert.equal(body.fields.MANDATORY,"N");
   assert.equal(body.fields.MULTIPLE,"N");
   const key="UF_CRM_"+body.fields.FIELD_NAME;
   stored.set(key,{...body.fields,FIELD_NAME:key});
   return ++adds;
  }
  throw Error("unexpected method");
 }),true);
 assert.equal(await c.setupFields(),9);
 assert.equal(await c.setupFields(),9);
 assert.equal(adds,4);
});
test("enhanced CRM refuses a stage or field value not persisted by provider",async()=>{
 let actual:Record<string,unknown>={...identity};
 const c=createCrmClient(url,host,enhancedTransport((method,body)=>{
  if(method==="crm.deal.list")return [actual];
  if(method==="crm.deal.get")return actual;
  if(method==="crm.deal.update"){actual={...actual,...body.fields,STAGE_ID:"C9:NEW"};return true;}
  throw Error("unexpected");
 }),true);
 await assert.rejects(c.sync({...job,deal_id:"42",decision:"rejected"}),{code:"CRM_UNCERTAIN"});
});

test("reconciliation does not repeat an already-applied stage transition",async()=>{
 const actual={...identity,TITLE:"[RAG TEST] Интеграция Bitrix24 · 11111111",STAGE_ID:"C9:WON",
 UF_CRM_RAGT_SCORE:"60",UF_CRM_RAGT_CATEGORY:"Интеграция Bitrix24",UF_CRM_RAGT_PRIORITY:"Средний",UF_CRM_RAGT_STATUS:"Подтверждён источниками",
 COMMENTS:crmFields({...job,deal_id:"42",version:2,decision:"approved"}).COMMENTS};
 let writes=0;
 const c=createCrmClient(url,host,enhancedTransport(method=>{
  if(method==="crm.deal.list")return [actual];
  if(method==="crm.deal.get")return actual;
  writes++;throw Error("unexpected write");
 }),true);
 assert.equal(await c.sync({...job,deal_id:"42",version:2,decision:"approved"}),"42");
 assert.equal(writes,0);
});
test("CRM rate-limit response exposes only an allowlisted diagnostic",async()=>{
 const c=createCrmClient(url,host,async()=>Response.json({error:"QUERY_LIMIT_EXCEEDED",error_description:"sensitive provider text"},{status:503}));
 await assert.rejects(c.preflight(),(error:unknown)=>error instanceof CrmError&&error.code==="CRM_UNCERTAIN"&&error.diagnostic==="crm.category.list:HTTP_503:QUERY_LIMIT_EXCEEDED");
});

test("enhanced CRM reuses checked field definitions across jobs but verifies funnel and stages",async()=>{
 const calls:string[]=[];
 let actual:Record<string,unknown>={...identity};
 const base=enhancedTransport((method,body)=>{
  if(method==="crm.deal.list")return [actual];
  if(method==="crm.deal.get")return actual;
  if(method==="crm.deal.update"){actual={...actual,...body.fields};return true;}
  throw Error("unexpected method");
 });
 const client=createCrmClient(url,host,async(input,init)=>{
  calls.push(new URL(String(input)).pathname.split("/").pop()!.replace(/\.json$/,""));
  return base(input,init);
 },true);
 await client.preflight();
 await client.sync({...job,deal_id:"42",version:2,decision:"rejected"});
 await client.sync({...job,deal_id:"42",version:2,decision:"rejected"});
 assert.equal(calls.filter(x=>x==="crm.deal.userfield.list").length,4);
 assert.equal(calls.filter(x=>x==="crm.category.list").length,3);
 assert.equal(calls.filter(x=>x==="crm.status.list").length,3);
 assert.equal(actual.STAGE_ID,"C9:LOSE");
 assert.equal(calls.filter(x=>x==="crm.deal.update").length,1);
});
test("transient read transport errors are retried once, with no write retry",async()=>{
 let reads=0,adds=0,waits=0;
 const client=createCrmClient(url,host,transport(method=>{
  if(method==="crm.category.list"){if(++reads===1)throw Error("network");return category;}
  if(method==="crm.deal.list")return [];
  if(method==="crm.deal.add"){adds++;throw Error("ambiguous create");}
  throw Error("unexpected");
 }),false,{wait:async()=>{waits++;}});
 await assert.rejects(client.sync(job),{code:"CRM_UNCERTAIN"});
 assert.equal(reads,2);assert.equal(adds,1);assert.equal(waits,1);
});
test("read retries are bounded and access denial is not retried",async()=>{
 let attempts=0;
 const failing=createCrmClient(url,host,async()=>{attempts++;throw Error("network");},false,{wait:async()=>{}});
 await assert.rejects(failing.preflight(),{code:"CRM_UNCERTAIN"});
 assert.equal(attempts,2);
 attempts=0;
 const denied=createCrmClient(url,host,async()=>{attempts++;return Response.json({error:"ACCESS_DENIED"},{status:503});},false,{wait:async()=>{}});
 await assert.rejects(denied.preflight(),{code:"CRM_UNCERTAIN"});
 assert.equal(attempts,1);
});
