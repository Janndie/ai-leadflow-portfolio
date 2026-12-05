import type { FastifyInstance, preHandlerAsyncHookHandler } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { authenticatedUserId } from "./admin-auth.js";
import { caseSchema,runTestLead,type TestLeadDependencies } from "./rag-test-lead.js";
import type { ReviewWakeup } from "./rag-review-wakeup.js";

const input=z.strictObject({scenario:caseSchema,consent:z.literal(true)});
const receipt=z.object({outcome:z.literal("accepted"),id:z.uuid(),status:z.literal("received"),createdAt:z.iso.datetime({offset:true})});
const claimed=z.object({id:z.uuid(),actor:z.uuid(),token:z.uuid(),scenario:caseSchema});
const statusSchema=z.object({id:z.uuid(),scenario:caseSchema,status:z.enum(["queued","processing","completed","failed"]),attempts:z.number().int().min(0).max(3),createdAt:z.iso.datetime({offset:true}),review_ready:z.boolean(),delivery:z.enum(["not_requested","queued","sending","sent","uncertain"]).nullable(),decision:z.enum(["pending","approved","rejected"]).nullable(),crm:z.object({status:z.enum(["pending","syncing","synced","blocked"]),deal_id:z.string().regex(/^[1-9]\d{0,14}$/).nullable(),deal_url:z.string().regex(/^https:\/\/[a-z0-9-]+\.bitrix24\.ru\/crm\/deal\/details\/[1-9]\d{0,14}\/$/).nullable(),synced_version:z.number().int().nonnegative()}).nullable()});
type Query=Pick<Pool,"query">;
export type WebsiteIntake={accept(actor:string,key:string,scenario:z.infer<typeof caseSchema>):Promise<unknown>;get(actor:string,id:string):Promise<unknown>};
export function createWebsiteIntake(pool:Query):WebsiteIntake{
 return {
  async accept(actor,key,scenario){return (await pool.query<{result:unknown}>("SELECT leadflow_rag_review.accept_website_intake($1::uuid,$2::uuid,$3::text) AS result",[actor,key,scenario])).rows[0]?.result;},
  async get(actor,id){return (await pool.query<{result:unknown}>("SELECT leadflow_rag_review.get_website_intake($1::uuid,$2::uuid) AS result",[actor,id])).rows[0]?.result;}
 };
}
export function registerWebsiteIntake(app:FastifyInstance,store:WebsiteIntake,requireAdmin:preHandlerAsyncHookHandler){
 // Isolated local endpoint; normal /api/leads and public mock never use this path.
 app.post("/api/local/rag/leads",{preHandler:requireAdmin,bodyLimit:1024,config:{rateLimit:{max:5,timeWindow:"1 minute"}}},async(req,reply)=>{
  const actor=authenticatedUserId(req),body=input.safeParse(req.body),key=z.uuid().safeParse(req.headers["idempotency-key"]);
  if(!actor)return reply.code(401).send({code:"UNAUTHORIZED"});
  if(!body.success||!key.success)return reply.code(400).send({code:"INVALID_SYNTHETIC_LEAD"});
  try{
   const result=await store.accept(actor,key.data,body.data.scenario);
   if(z.object({outcome:z.literal("conflict")}).safeParse(result).success)return reply.code(409).send({code:"IDEMPOTENCY_CONFLICT"});
   if(z.object({outcome:z.literal("busy")}).safeParse(result).success)return reply.code(429).send({code:"QUEUE_BUSY"});
   const r=receipt.parse(result);
   return reply.code(202).send({id:r.id,status:r.status,createdAt:r.createdAt});
  }catch{return reply.code(503).send({code:"WEBSITE_INTAKE_UNAVAILABLE"});}
 });
 app.get("/api/local/rag/leads/:id",{preHandler:requireAdmin,config:{rateLimit:{max:30,timeWindow:"1 minute"}}},async(req,reply)=>{
  const actor=authenticatedUserId(req),p=z.object({id:z.uuid()}).safeParse(req.params);
  if(!actor)return reply.code(401).send({code:"UNAUTHORIZED"});
  if(!p.success)return reply.code(400).send({code:"INVALID_ID"});
  try{
   const result=await store.get(actor,p.data.id);
   if(result==null)return reply.code(404).send({code:"NOT_FOUND"});
   const r=statusSchema.parse(result);
   if(r.id!==p.data.id.toLowerCase())throw Error("INVALID_RECEIPT");
   return r;
  }catch{return reply.code(503).send({code:"WEBSITE_INTAKE_UNAVAILABLE"});}
 });
}
export async function processWebsiteIntakeOnce(pool:Query,deps:TestLeadDependencies){
 const raw=(await pool.query<{result:unknown}>("SELECT leadflow_rag_review.claim_website_intake() AS result")).rows[0]?.result;
 if(raw==null)return false;
 const job=claimed.parse(raw);
 let snapshot:unknown=null;
 try{
  const result=await runTestLead(job.scenario,deps);
  snapshot={...result,run_id:job.id,source:"website"};
 }catch{console.error("RAG WEBSITE ANALYSIS FAILED");}
 const done=await pool.query<{accepted:boolean}>("SELECT leadflow_rag_review.finish_website_intake($1::uuid,$2::uuid,$3::jsonb) AS accepted",[job.id,job.token,snapshot===null?null:JSON.stringify(snapshot)]);
 if(done.rows[0]?.accepted!==true)throw Error("WEBSITE_LEASE_LOST");
 console.log("RAG WEBSITE:",snapshot===null?"failed":"processed",job.id);
 return true;
}
export function startWebsiteIntake(pool:Query,deps:TestLeadDependencies,wakeup:ReviewWakeup){
 let stopped=false,timer:ReturnType<typeof setTimeout>|undefined,active:Promise<void>|undefined;
 async function tick(){
  try{
   const r=await pool.query<{id:string|null}>("SELECT leadflow_rag_review.next_website_notification() AS id");
   if(r.rows[0]?.id)console.log("RAG WEBSITE TELEGRAM:",await wakeup(r.rows[0].id)?"dispatched":"not confirmed",r.rows[0].id);
   if(!stopped)await processWebsiteIntakeOnce(pool,deps);
  }catch{console.error("RAG WEBSITE WORKER CHECK FAILED");}
 }
 function schedule(){
  if(stopped)return;
  timer=setTimeout(()=>{active=tick().finally(()=>{active=undefined;schedule();});},2000);
 }
 schedule();
 return async()=>{stopped=true;if(timer)clearTimeout(timer);await active;};
}
