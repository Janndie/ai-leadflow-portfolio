import { z } from "zod";

export type ReviewWakeup=(id:string)=>Promise<boolean>;
export const REVIEW_WEBHOOK_PATH="/webhook/leadflow-rag-review-v4";
export function createReviewWakeup(rawUrl:string,token:string,fetcher:typeof fetch=fetch,event?:"crm-card-refresh"):ReviewWakeup {
  const url=new URL(rawUrl);
  if(url.protocol!=="https:"||!/^[-a-z0-9]+\.app\.n8n\.cloud$/.test(url.hostname)||
     url.port||url.username||url.password||url.search||url.hash||url.pathname!==REVIEW_WEBHOOK_PATH||
     !/^[a-f0-9]{64}$/.test(token))throw new Error("REVIEW_WEBHOOK_CONFIGURATION_ERROR");
  return async id=>{
    if(!z.uuid().safeParse(id).success)return false;
    try{
      const response=await fetcher(url.href,{method:"POST",headers:{"Content-Type":"application/json","X-LeadFlow-RAG-Dispatch":token},
        body:JSON.stringify(event?{run_id:id,event}:{run_id:id}),redirect:"error",signal:AbortSignal.timeout(8000)});
      const accepted=response.ok;
      await response.body?.cancel().catch(()=>undefined);
      return accepted;
    }catch{return false;}
  };
}
