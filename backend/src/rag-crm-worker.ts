import "dotenv/config";
import {setTimeout as sleep} from "node:timers/promises";
import pg from "pg";
import {createReviewWakeup} from "./rag-review-wakeup.js";
import {windowsCurlFetch} from "./rag-crm-curl.js";
import {crmJobSchema,createCrmClient,CrmError} from "./rag-crm-client.js";

async function main(){
 if(process.env.RAG_CRM_ENABLED!=="true"||process.env.RAG_SYNTHETIC_DATA_ONLY!=="true"){
  console.log("RAG CRM disabled");return;
 }
 const user=process.env.RAG_CRM_DB_USER,password=process.env.RAG_CRM_DB_PASSWORD;
 const webhook=process.env.RAG_CRM_WEBHOOK_URL,host=process.env.RAG_CRM_PORTAL_HOST;
 if(!webhook||!host)throw new CrmError("CRM_UNAVAILABLE");
 const transport=process.env.RAG_CRM_TRANSPORT??"fetch";
 if(transport!=="fetch"&&transport!=="curl")throw new CrmError("CRM_UNAVAILABLE");
 const enhanced=process.env.RAG_CRM_ENHANCED==="true";
 const rawFetch=transport==="curl"?windowsCurlFetch:fetch;
 // Keep this worker below two requests per second, including metadata/preflight calls.
 let lastStart=0;
 const pacedFetch:typeof fetch=async(...args)=>{
  const delay=650-(performance.now()-lastStart);
  if(lastStart&&delay>0)await sleep(delay);
  lastStart=performance.now();
  return rawFetch(...args);
 };
 const crm=createCrmClient(webhook,host,pacedFetch,enhanced,{});
 if(process.argv.includes("--setup-fields")){
  const category=await crm.setupFields();
  console.log("RAG CRM FIELDS READY; test funnel ID:",category);
  return;
 }
 const category=await crm.preflight();
 console.log("RAG CRM PREFLIGHT PASS; test funnel ID:",category);
 if(process.argv.includes("--preflight"))return;
 if(!user||!/^ai_leadflow_rag_bot(?:\.[a-z0-9]+)?$/.test(user)||!password||!process.env.DB_HOST||!process.env.DB_NAME)
  throw new CrmError("CRM_UNAVAILABLE");
 const ca=process.env.DB_CA_CERT?.trim().replace(/\\n/g,"\n");
 const pool=new pg.Pool({host:process.env.DB_HOST,port:Number(process.env.DB_PORT??5432),database:process.env.DB_NAME,user,password,
  ssl:{rejectUnauthorized:true,...(ca?{ca}:{})},max:1,connectionTimeoutMillis:10000,query_timeout:15000});
 const refreshEnabled=process.env.RAG_CARD_REFRESH_ENABLED==="true";
 const refresh=refreshEnabled?createReviewWakeup(process.env.RAG_REVIEW_WEBHOOK_URL??"",process.env.RAG_REVIEW_WEBHOOK_TOKEN??"",fetch,"crm-card-refresh"):null;
 let nextRefreshCheck=0;
 async function dispatchCard(){
  if(!refresh||performance.now()<nextRefreshCheck)return;
  nextRefreshCheck=performance.now()+5000;
  try{
   const r=await pool.query<{id:string|null}>("SELECT leadflow_rag_review.next_card_refresh_dispatch() AS id");
   const id=r.rows[0]?.id;
   if(id)console.log("RAG CARD REFRESH:",await refresh(id)?"dispatched":"not confirmed",id);
  }catch{console.error("RAG CARD REFRESH CHECK FAILED");}
 }
 let stopping=false;
 const stop=()=>{stopping=true;};
 process.once("SIGINT",stop);process.once("SIGTERM",stop);
 pool.on("error",()=>{stopping=true;process.exitCode=1;console.error("RAG_CRM_DB_CONNECTION_ERROR");});
 try{
  const identity=await pool.query<{role:string}>("SELECT current_user AS role");
  if(identity.rows[0]?.role!=="ai_leadflow_rag_bot")throw new CrmError("CRM_UNAVAILABLE");
  console.log("RAG CRM WORKER READY");
  if(refresh)console.log("RAG CARD REFRESH ENABLED");
  const once=process.argv.includes("--once");
  while(!stopping){
   await dispatchCard();
   if(stopping)break;
   const result=await pool.query<{result:unknown}>("SELECT leadflow_rag_review.claim_crm_sync_v2($1::text,$2::integer) AS result",[crm.host,category]);
   const raw=result.rows[0]?.result;
   if(raw==null){if(once){console.log("RAG CRM: idle");break;}await sleep(5000);continue;}
   const j=crmJobSchema.parse(raw);
   let deal:string|null=null,code:string|null=null;
   try{deal=await crm.sync(j);}catch(error){
    code=error instanceof CrmError?error.code:"CRM_UNCERTAIN";
    if(error instanceof CrmError&&error.diagnostic)console.error("RAG CRM DETAIL:",error.diagnostic);
   }
   const finish=await pool.query<{accepted:boolean}>("SELECT leadflow_rag_review.finish_crm_sync($1::uuid,$2::uuid,$3::integer,$4::bigint,$5::text) AS accepted",[j.id,j.token,j.version,deal,code]);
   if(finish.rows[0]?.accepted!==true)throw new CrmError("CRM_UNCERTAIN");
   console.log("RAG CRM:",code??"synced",j.id,"version",j.version,deal?"deal "+deal:"");
   // Stop on ambiguous or conflicting mutations rather than draining more jobs.
   if(code){if(refresh&&!stopping){await sleep(5100);if(!stopping)await dispatchCard();}process.exitCode=1;break;}
   if(once)break;
   await sleep(1000);
  }
 }finally{process.removeListener("SIGINT",stop);process.removeListener("SIGTERM",stop);await pool.end();}
}
main().catch(error=>{console.error("RAG CRM FAILED:",error instanceof CrmError?error.code:"CRM_UNAVAILABLE",error instanceof CrmError?error.diagnostic??"":"");process.exitCode=1;});
