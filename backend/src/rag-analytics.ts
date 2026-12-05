import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { authenticatedUserId } from "./admin-auth.js";

const count=z.number().int().nonnegative().max(1000);
const duration=z.number().int().nonnegative().max(99999999).nullable();
const score=z.number().int().min(0).max(100).nullable();
const requestCount=z.number().int().nonnegative().max(5000);
const tokenTotal=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable();
const modelStats=z.object({
 model:z.enum(["gemini-3.5-flash-lite","gemini-embedding-001"]),
 stage:z.enum(["classification","embedding","grounding"]),
 requests:requestCount,errors:requestCount,quota_errors:requestCount,measured:requestCount,
 prompt_tokens:tokenTotal,output_tokens:tokenTotal,thinking_tokens:tokenTotal,total_tokens:tokenTotal,
 avg_http_ms:duration,
});
const telemetry=z.object({
 instrumented_runs:count,requests:requestCount,errors:requestCount,quota_errors:requestCount,
 network_errors:requestCount,retries:requestCount,measured:requestCount,
 prompt_tokens:tokenTotal,output_tokens:tokenTotal,thinking_tokens:tokenTotal,total_tokens:tokenTotal,
 models:z.array(modelStats).max(3),
});
const dailyStats=z.array(z.object({
 day:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),runs:count,supported:count,avg_ms:duration,
 requests:requestCount,total_tokens:tokenTotal
})).max(91);
const qualityMetric=z.number().finite().min(0).max(1);
const benchmarkMetrics=z.object({
 hit_rate_at_3:qualityMetric,recall_at_5:qualityMetric,mrr_at_5:qualityMetric,rejection_rate:qualityMetric,
 mean_search_latency_ms:z.number().finite().nonnegative().max(120000)
});
const retrievalBenchmark=z.object({
 corpus:z.literal("synthetic-10-documents"),split:z.literal("held-out-queries"),model:z.literal("gemini-embedding-001"),
 threshold:z.literal(0.60),limit:z.literal(5),queries:z.literal(24),positive_queries:z.literal(16),negative_queries:z.literal(8),
 measured_at:z.iso.datetime({offset:true}),semantic:benchmarkMetrics,hybrid:benchmarkMetrics
});
export const analyticsSchema=z.object({
 days:z.union([z.literal(7),z.literal(30),z.literal(90)]),sample_limit:z.literal(1000),truncated:z.boolean(),total:count,
 rag:z.object({supported:count,insufficient:count,unavailable:count}),
 decisions:z.object({pending:count,approved:count,rejected:count,edited:count}),
 telegram:z.object({sent:count,waiting:count,uncertain:count,not_requested:count}),
 crm:z.object({synced:count,waiting:count,blocked:count,not_configured:count}),
 timing:z.object({measured:count,avg_ms:duration,p95_ms:duration,classification_ms:duration,embedding_ms:duration,search_ms:duration,grounding_ms:duration}),
 classification:z.object({measured:count,avg_score:score}),
 observability:telemetry.optional(),daily:dailyStats.optional(),benchmark:retrievalBenchmark.nullable().optional(),
 recent:z.array(z.object({
  id:z.uuid(),created_at:z.iso.datetime({offset:true}),version:z.number().int().positive(),
  decision:z.enum(["pending","approved","rejected"]),
  delivery:z.enum(["not_requested","queued","sending","sent","uncertain"]),
  rag_status:z.enum(["supported","insufficient","unavailable"]),
  scenario:z.enum(["consultation","crm","unknown"]),score,total_ms:duration,edited:z.boolean(),
  crm_status:z.enum(["not_configured","pending","syncing","synced","blocked"]),
 })).max(20)
}).superRefine((d,ctx)=>{
 for(const group of [d.rag,{pending:d.decisions.pending,approved:d.decisions.approved,rejected:d.decisions.rejected},d.telegram,d.crm]){
  if(Object.values(group).reduce((a,b)=>a+b,0)!==d.total)ctx.addIssue({code:"custom",message:"Invalid aggregate"});
 }
 if(d.decisions.edited>d.total||d.timing.measured>d.total||d.classification.measured>d.total||d.recent.length>Math.min(20,d.total))ctx.addIssue({code:"custom",message:"Invalid count"});
});

export function registerAnalyticsRoutes(app:FastifyInstance,pool:Pick<Pool,"query">,enabled:boolean){
 app.get("/knowledge/analytics",{config:{rateLimit:{max:20,timeWindow:"1 minute"}}},async(request,reply)=>{
  const actor=authenticatedUserId(request);
  if(!actor)return reply.code(401).send({code:"UNAUTHORIZED"});
  if(!enabled)return reply.code(503).send({code:"REVIEW_DISABLED"});
  const parsed=z.strictObject({days:z.enum(["7","30","90"]).default("30")}).safeParse(request.query);
  if(!parsed.success)return reply.code(400).send({code:"INVALID_ANALYTICS_PERIOD"});
  const days=Number(parsed.data.days);
  try{
   const r=await pool.query<{result:unknown}>("SELECT leadflow_rag_review.admin_analytics($1::uuid,$2::integer) AS result",[actor,days]);
   const data=analyticsSchema.parse(r.rows[0]?.result);
   if(data.days!==days)throw Error("INVALID_PERIOD");
   return data;
  }catch{return reply.code(500).send({code:"ANALYTICS_UNAVAILABLE"});}
 });
}
