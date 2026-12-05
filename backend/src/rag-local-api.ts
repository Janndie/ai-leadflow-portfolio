// Explicit local-only synthetic stack entry point. Production server.ts is unchanged.
import "dotenv/config";
import { createAuthHandlers } from "./admin-auth.js";
import { buildApp } from "./app.js";
import { createRuntimePool } from "./db.js";

let pool: ReturnType<typeof createRuntimePool> | undefined;
import { createPlaygroundDependencies } from "./rag-playground.js";
import { createTestLeadDependencies } from "./rag-test-lead.js";
import { createReviewStore } from "./rag-review.js";
import { createWebsiteIntake,registerWebsiteIntake,startWebsiteIntake } from "./rag-website-intake.js";
import { createReviewWakeup } from "./rag-review-wakeup.js";

async function main(){
 if(process.env.LEADFLOW_RUNTIME!=="connected"||process.env.RAG_LOCAL_STACK!=="true"||process.env.RAG_SYNTHETIC_DATA_ONLY!=="true"||process.env.LEAD_INTAKE_ENABLED!=="false")
  throw Error("LOCAL_SYNTHETIC_CONFIGURATION_REQUIRED");
 const db=createRuntimePool("api");
 pool=db;
 const identity=await db.query<{role:string}>("SELECT current_user AS role");
 if(identity.rows[0]?.role!=="ai_leadflow_api")throw Error("LOCAL_API_ROLE_MISMATCH");
 const {requireAdmin,requireUser,admins}=createAuthHandlers();
 const key=process.env.RAG_GEMINI_API_KEY??"";
 const rag=createPlaygroundDependencies(db,key);
 const wakeup=createReviewWakeup(process.env.RAG_REVIEW_WEBHOOK_URL??"",process.env.RAG_REVIEW_WEBHOOK_TOKEN??"");
 const deps=createTestLeadDependencies(rag,key);
 const app=await buildApp({
  pool:db,requireAdmin,requireUser,adminUserIds:admins,
  knowledgeAdminEnabled:true,knowledgeIndexingEnabled:true,knowledgePlayground:rag,
  knowledgeTestLead:deps,knowledgeReview:createReviewStore(db,wakeup),
  leadIntakeEnabled:false,requireVersionedLeadConsent:true,allowedOrigins:[],trustProxy:[],
 });
 registerWebsiteIntake(app,createWebsiteIntake(db),requireAdmin);
 let stopWebsite: (()=>Promise<void>)|undefined;
 let stopping=false;
 const stop=async()=>{
  if(stopping)return;
  stopping=true;
  try{await app.close();await stopWebsite?.();await db.end();}
  catch{console.error("RAG_LOCAL_API_STOP_FAILED");process.exitCode=1;}
 };
 process.once("SIGINT",()=>{void stop();});
 process.once("SIGTERM",()=>{void stop();});
 try{
  await app.listen({host:"127.0.0.1",port:3001});
  stopWebsite=startWebsiteIntake(db,deps,wakeup);
  console.log("RAG LOCAL API READY; WEBSITE RAG INTAKE ENABLED");
 }catch{
  await stop();
  throw Error("RAG_LOCAL_API_LISTEN_FAILED");
 }
}
main().catch(async()=>{
 console.error("RAG LOCAL API FAILED");
 await pool?.end().catch(()=>undefined);
 process.exitCode=1;
});
