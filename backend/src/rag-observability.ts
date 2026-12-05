import { AsyncLocalStorage } from "node:async_hooks";

export type GeminiStage="classification"|"embedding"|"grounding";
type Attempt={
 stage:GeminiStage; model:string; status:number|null; outcome:"http_ok"|"http_error"|"network_error";
 latency_ms:number; prompt_tokens:number|null; output_tokens:number|null; thinking_tokens:number|null; total_tokens:number|null;
};
type Scope={attempts:Attempt[];responses:WeakMap<Response,Attempt>};
const scope=new AsyncLocalStorage<Scope>();
const tokenCount=(v:unknown)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0&&v<=100000000?v:null;
export async function collectGeminiUsage<T>(run:()=>Promise<T>){
 const state:Scope={attempts:[],responses:new WeakMap()};
 const value=await scope.run(state,run);
 return {value,observability:{version:1 as const,attempts:state.attempts}};
}
export async function observedGeminiFetch(stage:GeminiStage,model:string,fetcher:typeof fetch,...args:Parameters<typeof fetch>):Promise<Response>{
 const current=scope.getStore();
 if(!current)return fetcher(...args);
 const started=performance.now();
 const item:Attempt={stage,model,status:null,outcome:"network_error",latency_ms:0,prompt_tokens:null,output_tokens:null,thinking_tokens:null,total_tokens:null};
 if(current.attempts.length<5)current.attempts.push(item);
 try{
  const response=await fetcher(...args);
  item.status=response.status;item.outcome=response.ok?"http_ok":"http_error";
  current.responses.set(response,item);
  return response;
 }finally{item.latency_ms=Math.max(0,Math.round(performance.now()-started));}
}
export function recordGeminiUsage(response:Response,data:unknown){
 const item=scope.getStore()?.responses.get(response);
 if(!item||!data||typeof data!=="object")return;
 const usage=(data as {usageMetadata?:unknown}).usageMetadata;
 if(!usage||typeof usage!=="object")return;
 const u=usage as Record<string,unknown>;
 item.prompt_tokens=tokenCount(u.promptTokenCount);
 item.output_tokens=tokenCount(u.candidatesTokenCount);
 item.thinking_tokens=tokenCount(u.thoughtsTokenCount);
 // Embedding responses report input tokens only; there are no generated text tokens.
 item.total_tokens=tokenCount(u.totalTokenCount)??(item.stage==='embedding'?item.prompt_tokens:null);
}
