import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { authenticatedUserId } from "./admin-auth.js";
import type { ReviewWakeup } from "./rag-review-wakeup.js";

export interface ReviewStore {
  autoNotify?: boolean;
  save(actor:string,snapshot:unknown):Promise<boolean>;
  get(actor:string,id:string):Promise<unknown>;
  queue(actor:string,id:string):Promise<unknown>;
}
export function createReviewStore(pool:Pick<Pool,"query">,wakeup?:ReviewWakeup):ReviewStore {
  const invoke=async(sql:string,values:unknown[]) => (await pool.query<{result:unknown}>(sql,values)).rows[0]?.result;
  return {
    autoNotify:Boolean(wakeup),
    async save(actor,snapshot){
      const r=z.object({id:z.uuid(),saved:z.literal(true)}).safeParse(await invoke("SELECT leadflow_rag_review.save_run($1::uuid,$2::jsonb) AS result",[actor,JSON.stringify(snapshot)]));
      return r.success && r.data.id === (snapshot as {run_id?:unknown}).run_id;
    },
    get:(actor,id)=>invoke("SELECT leadflow_rag_review.get_run($1::uuid,$2::uuid) AS result",[actor,id]),
    async queue(actor,id){
      const result=await invoke("SELECT leadflow_rag_review.queue_notification($1::uuid,$2::uuid) AS result",[actor,id]);
      const parsed=queue.safeParse(result);
      if(!wakeup||!parsed.success||parsed.data.outcome!=="accepted"||parsed.data.id!==id)return result;
      let dispatched=false;
      try {
        const current=record.safeParse(await invoke("SELECT leadflow_rag_review.get_run($1::uuid,$2::uuid) AS result",[actor,id]));
        if(current.success&&current.data.id===id&&current.data.delivery==="queued"&&current.data.decision==="pending")
          dispatched=await wakeup(id);
      }catch { /* Keep the persisted notification state. */ }
      return {...parsed.data,dispatched};
    },
  };
}
const params=z.strictObject({id:z.uuid().transform(v=>v.toLowerCase())});
const queue=z.object({outcome:z.enum(["accepted","not_found","not_configured","decided"]),id:z.uuid().optional(),dispatched:z.boolean().optional()});
const record=z.object({
  id:z.uuid(),snapshot:z.object({run_id:z.uuid(),mode:z.literal("synthetic-lead-v1"),auto_send:z.literal(false),requires_review:z.literal(true)}).passthrough(),
  draft:z.string().min(1).max(10100),version:z.number().int().positive(),
  decision:z.enum(["pending","approved","rejected"]),
  delivery:z.enum(["not_requested","queued","sending","sent","uncertain"]),updated_at:z.string(),
  crm:z.object({status:z.enum(["pending","syncing","synced","blocked"]),deal_id:z.string().regex(/^[1-9]\d{0,14}$/).nullable(),synced_version:z.number().int().nonnegative(),deal_url:z.string().regex(/^https:\/\/[a-z0-9-]+\.bitrix24\.ru\/crm\/deal\/details\/[1-9]\d{0,14}\/$/).nullable(),last_error:z.enum(["CRM_UNCERTAIN","CRM_CONFLICT","CRM_UNAVAILABLE"]).nullable()}).nullable().optional(),
});
export function registerReviewRoutes(app:FastifyInstance,store?:ReviewStore){
  const path="/knowledge/test-lead/:id";
  app.get(path,{config:{rateLimit:{max:30,timeWindow:"1 minute"}}},async(request,reply)=>{
    const actor=authenticatedUserId(request);
    if(!actor)return reply.code(401).send({code:"UNAUTHORIZED"});
    if(!store)return reply.code(503).send({code:"REVIEW_DISABLED"});
    const p=params.safeParse(request.params);
    if(!p.success)return reply.code(400).send({code:"INVALID_TEST_LEAD"});
    try{
      const result=await store.get(actor,p.data.id);
      if(result==null)return reply.code(404).send({code:"TEST_RUN_NOT_FOUND"});
      const row=record.parse(result);
      if(row.id!==p.data.id||row.snapshot.run_id!==row.id)throw Error("INVALID_REVIEW_RECORD");
      return {review:row};
    }catch{return reply.code(500).send({code:"REVIEW_UNAVAILABLE"});}
  });
  app.post(path+"/notify",{bodyLimit:1024,config:{rateLimit:{max:5,timeWindow:"1 minute"}}},async(request,reply)=>{
    const actor=authenticatedUserId(request);
    if(!actor)return reply.code(401).send({code:"UNAUTHORIZED"});
    if(!store)return reply.code(503).send({code:"REVIEW_DISABLED"});
    const p=params.safeParse(request.params);
    if(!p.success||!z.strictObject({}).safeParse(request.body).success)return reply.code(400).send({code:"INVALID_TEST_LEAD"});
    try{
      const r=queue.parse(await store.queue(actor,p.data.id));
      if(r.outcome==="not_found")return reply.code(404).send({code:"TEST_RUN_NOT_FOUND"});
      if(r.outcome==="not_configured")return reply.code(503).send({code:"TELEGRAM_NOT_CONFIGURED"});
      if(r.outcome==="decided")return reply.code(409).send({code:"TEST_RUN_DECIDED"});
      if(r.id!==p.data.id)throw Error("INVALID_REVIEW_RECORD");
      return reply.code(202).send({id:r.id,accepted:true,dispatched:r.dispatched??false});
    }catch{return reply.code(500).send({code:"REVIEW_UNAVAILABLE"});}
  });
}
