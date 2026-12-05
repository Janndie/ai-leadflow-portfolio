import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { authenticatedUserId } from "./admin-auth.js";
import { embedText, normalizeEmbedding } from "./rag-embedding.js";
import { checkGrounding, type GroundingJudge } from "./rag-grounding.js";
import { containsObviousSensitiveData } from "./rag-sensitive.js";
import { createGeminiJudge } from "./rag-grounding-gemini.js";

export const PLAYGROUND_SQL = "SELECT * FROM leadflow_knowledge.hybrid_playground_search($1::text,$2::jsonb,5,$3::double precision) WITH ORDINALITY AS h ORDER BY h.ordinality";
const requestSchema = z.strictObject({
  question: z.string().trim().min(3).max(1200).refine(s => !s.includes("\0")),
  syntheticApproved: z.literal(true),
});
const candidate = z.object({
  document_id: z.uuid(), chunk_id: z.uuid(), document_title: z.string().min(1).max(250),
  category: z.string().max(100), chunk_index: z.number().int().nonnegative(),
  content: z.string().min(1).max(10000), similarity: z.number().min(-1.000001).max(1.000001),
  lexical_match: z.boolean(), semantic_match: z.boolean(),
  rrf_score: z.number().finite().nonnegative(),
});
export type PlaygroundDependencies = {
  embed: (question: string) => Promise<number[]>;
  search: (sql: string, values: [string, string, number]) => Promise<unknown>;
  judge: GroundingJudge;
};

export function createPlaygroundDependencies(pool: Pick<Pool, "query">, apiKey: string): PlaygroundDependencies {
  if (!apiKey.trim()) throw new Error("PLAYGROUND_CONFIGURATION_ERROR");
  return {
    embed: q => embedText(apiKey, q, "RETRIEVAL_QUERY"),
    search: async (sql, values) => (await pool.query(sql,values)).rows,
    judge: createGeminiJudge(apiKey),
  };
}

export async function runPlayground(question: string, deps: PlaygroundDependencies) {
  const started = performance.now();
  const elapsed = () => Math.max(0, Math.round(performance.now()-started));
  const timing = {embedding_ms:0,search_ms:0,grounding_ms:0,total_ms:0};
  const empty = () => ({status:"unavailable" as const, answer:null, evidence:[], candidates:[], requires_review:true as const, timing:{...timing,total_ms:elapsed()}});
  if (containsObviousSensitiveData(question)) return empty();
  try {
    let mark = performance.now();
    const vector = normalizeEmbedding(await deps.embed(question));
    timing.embedding_ms=Math.round(performance.now()-mark);
    mark=performance.now();
    const rows=z.array(candidate).max(5).parse(await deps.search(PLAYGROUND_SQL,[question,JSON.stringify(vector),0.60]));
    timing.search_ms=Math.round(performance.now()-mark);
    if (new Set(rows.map(r=>r.chunk_id)).size!==rows.length ||
        rows.some(r => [r.content, r.document_title, r.category].some(containsObviousSensitiveData))) return empty();
    mark=performance.now();
    const result=await checkGrounding(question,rows,deps.judge);
    timing.grounding_ms=Math.round(performance.now()-mark);
    timing.total_ms=elapsed();
    // Never return unverified model prose. The answer is an extractive draft.
    const candidates=rows.map(({content: _content,...rest})=>rest);
    const evidence=result.evidence.map(e=>({...e,document_title:rows.find(r=>r.chunk_id===e.chunk_id)!.document_title}));
    return {
      status:result.status,
      answer:result.status==="supported" ? [...new Set(evidence.map(e=>e.quote))].join("\n\n") : null,
      candidates,evidence,requires_review:true as const,timing,
    };
  } catch {
    return empty();
  }
}

export function registerPlaygroundRoutes(app: FastifyInstance, deps?: PlaygroundDependencies) {
  let running=false;
  app.post("/knowledge/playground", {bodyLimit:8192,config:{rateLimit:{max:3,timeWindow:"1 minute"}}}, async (request,reply)=>{
    if (!authenticatedUserId(request)) return reply.code(401).send({code:"UNAUTHORIZED"});
    if (!deps) return reply.code(503).send({code:"PLAYGROUND_DISABLED"});
    const parsed=requestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({code:"INVALID_PLAYGROUND_REQUEST"});
    if (containsObviousSensitiveData(parsed.data.question)) return reply.code(400).send({code:"SENSITIVE_QUERY"});
    if (running) return reply.code(429).send({code:"PLAYGROUND_BUSY"});
    running=true;
    try {
      return await runPlayground(parsed.data.question,deps);
    } finally { running=false; }
  });
}
