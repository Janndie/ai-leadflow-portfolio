import { z } from "zod";
import { setTimeout as sleep } from "node:timers/promises";

export const TEST_FUNNEL="AI LeadFlow RAG TEST";
export const ORIGINATOR="AI_LEADFLOW_RAG_TEST_V1";
const positiveId=z.union([z.string().regex(/^[1-9]\d{0,14}$/),z.number().int().positive().max(999999999999999)]).transform(String);
export const crmJobSchema=z.object({
 id:z.uuid(),token:z.uuid(),version:z.number().int().positive(),deal_id:positiveId.nullable(),
 category_id:z.number().int().positive(),decision:z.enum(["pending","approved","rejected"]),
 message:z.string().min(1).max(1200),classification:z.object({category:z.string().max(100),score:z.number().int().min(0).max(100),priority:z.enum(["low","medium","high"])}).nullable(),
 rag_status:z.enum(["supported","insufficient","unavailable"]),draft:z.string().min(1).max(10100),
 evidence:z.array(z.object({document_id:z.uuid(),chunk_id:z.uuid(),document_title:z.string().max(250),quote:z.string().max(2000)})).max(5)
});
export type CrmJob=z.infer<typeof crmJobSchema>;
export class CrmError extends Error {
 constructor(readonly code:"CRM_UNCERTAIN"|"CRM_CONFLICT"|"CRM_UNAVAILABLE",readonly diagnostic?:string){super(code);}
}
type Method="crm.status.list"|"crm.deal.userfield.list"|"crm.deal.userfield.add"|"crm.category.list"|"crm.deal.list"|"crm.deal.get"|"crm.deal.add"|"crm.deal.update";
const dealSchema=z.object({ID:positiveId,CATEGORY_ID:positiveId,ORIGINATOR_ID:z.string(),ORIGIN_ID:z.string(),TITLE:z.string()});
const categories:Record<string,string>={crm:"Интеграция Bitrix24",ai:"AI-консультация",telegram:"Telegram-бот",automation:"Автоматизация",support:"Поддержка",billing:"Оплата",other:"Другой запрос"};
const priorities={low:"Низкий",medium:"Средний",high:"Высокий"};
const ragLabels={supported:"Подтверждён источниками",insufficient:"Недостаточно данных",unavailable:"Недоступен"};
const fieldSpecs=[
 {key:"UF_CRM_RAGT_SCORE",suffix:"RAGT_SCORE",type:"integer",label:"RAG TEST — AI-оценка"},
 {key:"UF_CRM_RAGT_CATEGORY",suffix:"RAGT_CATEGORY",type:"string",label:"RAG TEST — категория"},
 {key:"UF_CRM_RAGT_PRIORITY",suffix:"RAGT_PRIORITY",type:"string",label:"RAG TEST — приоритет"},
 {key:"UF_CRM_RAGT_STATUS",suffix:"RAGT_STATUS",type:"string",label:"RAG TEST — источники"},
] as const;
type Stages=Record<CrmJob["decision"],string>;
export function readableCrmTitle(j:CrmJob){
 const category=j.classification?.category;
 const name=category&&Object.hasOwn(categories,category)?categories[category]:"Тестовая заявка";
 return "[RAG TEST] "+name+" · "+j.id.slice(0,8);
}
export function enhancedCrmFields(j:CrmJob,stages:Stages){
 const a=j.classification;
 return {TITLE:readableCrmTitle(j),STAGE_ID:stages[j.decision],COMMENTS:crmFields(j).COMMENTS,
  ...(a?{UF_CRM_RAGT_SCORE:a.score,UF_CRM_RAGT_CATEGORY:Object.hasOwn(categories,a.category)?categories[a.category]:"Другой запрос",UF_CRM_RAGT_PRIORITY:priorities[a.priority]}:{}),
  UF_CRM_RAGT_STATUS:ragLabels[j.rag_status]};
}
const label={pending:"Ожидает решения",approved:"Одобрено",rejected:"Отклонено"};
const clean=(s:string)=>Array.from(
    s.replaceAll("[","\uFF3B")
     .replaceAll("]","\uFF3D")
     .replace(/\r\n?/g,"\n")
).filter(c=>{
    const code=c.charCodeAt(0);
    return code>=32||code===9||code===10;
}).join("");
export function crmFields(j:CrmJob){
 const sources=new Map<string,{title:string;quotes:string[]}>();
 for(const e of j.evidence){
  const g=sources.get(e.document_id)??{title:e.document_title,quotes:[]};
  if(!g.quotes.includes(e.quote))g.quotes.push(e.quote);
  sources.set(e.document_id,g);
 }
 const evidence=[...sources].map(([id,g])=>g.title+" ("+id+")\n"+g.quotes.join("\n")).join("\n\n")||"Нет подтверждённых источников";
 const a=j.classification;
 const comments=[
  "СИНТЕТИЧЕСКАЯ ТЕСТОВАЯ СДЕЛКА. Клиенту не отправляется.",
  "Run ID: "+j.id,"Версия: "+j.version,"Решение: "+label[j.decision],
  "Запрос:\n"+j.message,
  "AI-анализ: "+(a?a.category+" / "+a.score+"/100 / "+a.priority:"недоступен"),
  "RAG: "+j.rag_status,
  "Актуальный ответ:\n"+j.draft,
  "Источники исходного ответа (не подтверждают ручные правки):\n"+evidence
 ].join("\n\n");
 return {TITLE:"[RAG TEST] "+j.id,CATEGORY_ID:j.category_id,ORIGINATOR_ID:ORIGINATOR,ORIGIN_ID:j.id,OPENED:"N",COMMENTS:clean(comments)};
}
export function createCrmClient(rawUrl:string,expectedHost:string,fetcher:typeof fetch=fetch,enhanced=false,readRetry?:{wait?:(ms:number)=>Promise<unknown>}){
 let base:URL;
 try{base=new URL(rawUrl.trim());}catch{throw new CrmError("CRM_UNAVAILABLE");}
 if(!/^[a-z0-9-]+\.bitrix24\.ru$/.test(expectedHost)||base.hostname!==expectedHost||base.protocol!=="https:"||base.username||base.password||base.port||base.search||base.hash||!/^\/rest\/[1-9]\d*\/[A-Za-z0-9_-]{8,}\/?$/.test(base.pathname))
  throw new CrmError("CRM_UNAVAILABLE");
 const path=base.pathname.replace(/\/?$/,"/");
 async function callOnce(method:Method,params:unknown):Promise<unknown>{
  let response:Response;
  try{
   response=await fetcher(new URL(path+method+".json",base.origin),{method:"POST",headers:{"Content-Type":"application/json","Accept":"application/json"},body:JSON.stringify(params),redirect:"error",signal:AbortSignal.timeout(20000)});
  }catch{throw new CrmError("CRM_UNCERTAIN",method+":TRANSPORT");}
  if(!response.body)throw new CrmError("CRM_UNCERTAIN",method+":HTTP_"+response.status);
  const reader=response.body.getReader(),decoder=new TextDecoder("utf-8",{fatal:true});let raw="",size=0;
  try{
   for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>262144){await reader.cancel();throw new CrmError("CRM_UNCERTAIN",method+":RESPONSE_TOO_LARGE");}raw+=decoder.decode(value,{stream:true});}
   const data=z.object({result:z.unknown().optional(),error:z.unknown().optional(),error_description:z.unknown().optional(),next:z.unknown().optional()}).parse(JSON.parse(raw+decoder.decode()));
   if(!response.ok||data.error!==undefined||data.result===undefined||data.next!==undefined){
    const known=["QUERY_LIMIT_EXCEEDED","OPERATION_TIME_LIMIT","ACCESS_DENIED","INVALID_CREDENTIALS","NO_AUTH_FOUND","insufficient_scope","ERROR_CORE","ERROR_NOT_FOUND","ERROR_REQUIRED_FIELDS","ERROR_ARGUMENT"];
    const desc=typeof data.error_description==="string"?data.error_description:"";
    const reason=typeof data.error==="string"&&known.includes(data.error)?data.error:/обязательн|required|mandatory/i.test(desc)?"REQUIRED_FIELDS":/доступ|permission|access denied/i.test(desc)?"ACCESS_DENIED":data.next!==undefined?"PAGINATION":"PROVIDER_ERROR";
    throw new CrmError("CRM_UNCERTAIN",method+":HTTP_"+response.status+":"+reason);
   }
   return data.result;
  }catch(error){if(error instanceof CrmError)throw error;throw new CrmError("CRM_UNCERTAIN",method+":HTTP_"+response.status+":INVALID_RESPONSE");}
  finally{reader.releaseLock();}
 }
 // Only read-only REST methods can be retried. Never retry add/update, including field creation.
 const reads=new Set<Method>(["crm.category.list","crm.status.list","crm.deal.userfield.list","crm.deal.list","crm.deal.get"]);
 async function call(method:Method,params:unknown):Promise<unknown>{
  try{return await callOnce(method,params);}
  catch(error){
   if(!readRetry||!reads.has(method)||!(error instanceof CrmError)||!error.diagnostic||
      !/:(?:TRANSPORT|HTTP_(?:429|502|503|504)(?::.*)?)$/.test(error.diagnostic))throw error;
   if(/:(?:ACCESS_DENIED|INVALID_CREDENTIALS|NO_AUTH_FOUND|insufficient_scope|OPERATION_TIME_LIMIT)$/.test(error.diagnostic))throw error;
   console.log("RAG CRM READ RETRY:",method);
   await (readRetry.wait??sleep)(2000);
   return callOnce(method,params);
  }
 }
 async function categoryId(){
  const raw=await call("crm.category.list",{entityTypeId:2});
  const data=z.object({categories:z.array(z.object({id:z.union([z.number(),z.string()]),name:z.string()}))}).parse(raw);
  const found=data.categories.filter(x=>x.name===TEST_FUNNEL);
  if(found.length!==1||!positiveId.safeParse(found[0].id).success||Number(found[0].id)>2147483647)throw new CrmError("CRM_CONFLICT");
  return Number(found[0].id);
 }

 async function stagesFor(category:number):Promise<Stages>{
  const entity="DEAL_STAGE_"+category;
  const raw=z.array(z.object({ENTITY_ID:z.string(),STATUS_ID:z.string(),SEMANTICS:z.string().nullish()})).parse(await call("crm.status.list",{filter:{ENTITY_ID:entity}}));
  const result={pending:"C"+category+":NEW",approved:"C"+category+":WON",rejected:"C"+category+":LOSE"};
  for(const [decision,status] of Object.entries(result)){
   const found=raw.filter(r=>r.ENTITY_ID===entity&&r.STATUS_ID===status);
   if(found.length!==1)throw new CrmError("CRM_CONFLICT");
   const semantics=found[0].SEMANTICS??"";
   if(decision==="approved"?semantics!=="S":decision==="rejected"?semantics!=="F":!["","P"].includes(semantics))throw new CrmError("CRM_CONFLICT");
  }
  return result;
 }
 async function ensureField(spec:typeof fieldSpecs[number],create:boolean){
  const read=async()=>z.array(z.object({FIELD_NAME:z.string(),USER_TYPE_ID:z.string(),MULTIPLE:z.string(),MANDATORY:z.string()})).parse(await call("crm.deal.userfield.list",{filter:{FIELD_NAME:spec.key}}));
  let found=await read();
  if(found.length===0&&create){
   const fields={FIELD_NAME:spec.suffix,LABEL:spec.label,USER_TYPE_ID:spec.type,MULTIPLE:"N",MANDATORY:"N",SHOW_FILTER:"N",SHOW_IN_LIST:"N",
    EDIT_FORM_LABEL:{ru:spec.label,en:spec.label},LIST_COLUMN_LABEL:{ru:spec.label,en:spec.label},SORT:900};
   positiveId.parse(await call("crm.deal.userfield.add",{fields}));
   found=await read();
  }
  if(found.length!==1||found[0].FIELD_NAME!==spec.key||found[0].USER_TYPE_ID!==spec.type||found[0].MULTIPLE!=="N"||found[0].MANDATORY!=="N")throw new CrmError("CRM_CONFLICT");
 }
 // Field definitions are portal-wide metadata. Reuse a successful verification briefly.
 // Funnel identity and stage semantics are still checked before every job.
 let verifiedFields:{category:number;until:number}|null=null;
 async function target(createFields=false){
  const category=await categoryId();
  if(!enhanced&&!createFields)return {category,stages:null};
  const stages=await stagesFor(category);
  if(createFields||verifiedFields?.category!==category||performance.now()>=verifiedFields.until){
   verifiedFields=null;
   for(const spec of fieldSpecs)await ensureField(spec,createFields);
   verifiedFields={category,until:performance.now()+10*60_000};
  }
  return {category,stages};
 }
 async function preflight(){return (await target()).category;}
 async function setupFields(){
  if(!enhanced)throw new CrmError("CRM_CONFLICT");
  return (await target(true)).category;
 }
 function assertIdentity(raw:unknown,j:CrmJob){
  const d=dealSchema.safeParse(raw);
  if(!d.success||d.data.CATEGORY_ID!==String(j.category_id)||d.data.ORIGINATOR_ID!==ORIGINATOR||d.data.ORIGIN_ID!==j.id||(d.data.TITLE!=="[RAG TEST] "+j.id&&(!enhanced||d.data.TITLE!==readableCrmTitle(j))))
    throw new CrmError("CRM_CONFLICT");
  return d.data.ID;
 }
 async function sync(j:CrmJob){
  // Validate target before every mutation; never fall back to the main funnel.
  const t=await target();
  if(t.category!==j.category_id)throw new CrmError("CRM_CONFLICT");
  const presentation=t.stages?enhancedCrmFields(j,t.stages):null;
  const fields={...crmFields(j),...presentation};
  const raw=await call("crm.deal.list",{filter:{"=ORIGINATOR_ID":ORIGINATOR,"=ORIGIN_ID":j.id},select:["ID","CATEGORY_ID","ORIGINATOR_ID","ORIGIN_ID","TITLE"]});
  if(!Array.isArray(raw)||raw.length>1)throw new CrmError("CRM_CONFLICT");
  let id:string;
  if(raw.length===1){
   id=assertIdentity(raw[0],j);
   if(j.deal_id&&j.deal_id!==id)throw new CrmError("CRM_CONFLICT");
   const current=await call("crm.deal.get",{id});
   if(assertIdentity(current,j)!==id)throw new CrmError("CRM_CONFLICT");
   // For a known linked enhanced deal, do not repeat already-applied fields or stage transitions.
   let changes:Record<string,unknown>={COMMENTS:fields.COMMENTS};
   if(presentation){
    const actual=z.record(z.string(),z.unknown()).parse(current);
    changes=Object.fromEntries(Object.entries(presentation).filter(([key,value])=>String(actual[key]??"").replace(/\r\n/g,"\n")!==String(value).replace(/\r\n/g,"\n")));
    if(!Object.keys(changes).length)return id;
   }
   if(await call("crm.deal.update",{id,fields:changes,params:{REGISTER_SONET_EVENT:"N",REGISTER_HISTORY_EVENT:"N"}})!==true)throw new CrmError("CRM_UNCERTAIN","crm.deal.update:RESULT_NOT_TRUE");
  }else{
   if(j.deal_id)throw new CrmError("CRM_CONFLICT");
   id=positiveId.parse(await call("crm.deal.add",{fields,params:{REGISTER_SONET_EVENT:"N"}}));
  }
  const verified=await call("crm.deal.get",{id});
  if(assertIdentity(verified,j)!==id)throw new CrmError("CRM_CONFLICT");
  if(presentation){
   const actual=z.record(z.string(),z.unknown()).parse(verified);
   for(const [key,value] of Object.entries(presentation)){
    // CRM can normalize the formatting of COMMENTS; the identity, stage and structured fields must match.
    if(key!=="COMMENTS"&&String(actual[key])!==String(value))throw new CrmError("CRM_UNCERTAIN","crm.deal.get:FIELD_MISMATCH:"+key);
   }
  }
  return id;
 }
 return {preflight,setupFields,sync,host:expectedHost};
}
