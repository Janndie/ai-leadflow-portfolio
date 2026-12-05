import { spawn } from "node:child_process";
import { win32 } from "node:path";

// Bitrix24 accepts nested PHP-style form fields. URL encoding also prevents
// quotes, line breaks and backslashes in data from becoming curl config syntax.
export function encodeCrmForm(value:unknown):string {
 const form=new URLSearchParams();
 function add(key:string,v:unknown){
  if(v===null||v===undefined)return;
  if(typeof v==="string"||typeof v==="number"||typeof v==="boolean"){form.append(key,String(v));return;}
  if(Array.isArray(v)){v.forEach((item,i)=>add(key+"["+i+"]",item));return;}
  if(typeof v==="object"){for(const [k,item] of Object.entries(v))add(key?key+"["+k+"]":k,item);return;}
  throw new Error("INVALID_CRM_FORM");
 }
 if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("INVALID_CRM_FORM");
 add("",value);
 return form.toString();
}

export function buildCurlConfig(input:URL,body:string):string {
 if(input.protocol!=="https:"||! /^[a-z0-9-]+\.bitrix24\.ru$/.test(input.hostname)||
    input.username||input.password||input.port||input.search||input.hash||
    !/^\/rest\/[1-9]\d*\/[A-Za-z0-9_-]{8,}\/crm\.(?:category\.list|status\.list|deal\.(?:list|get|add|update|userfield\.(?:list|add)))\.json$/.test(input.pathname))
   throw new Error("INVALID_CRM_URL");
 const form=encodeCrmForm(JSON.parse(body));
 // curl reads the secret URL and request body from stdin, not command-line arguments.
 return [
  'url = "'+input.href+'"',
  'request = "POST"',
  'header = "Content-Type: application/x-www-form-urlencoded"',
  'header = "Accept: application/json"',
  'data = "'+form+'"',
  'proto = "=https"',
  'connect-timeout = 15',
  'max-time = 30',
  'max-redirs = 0',
  'max-filesize = 262144',
  'silent',
  'show-error',
  'globoff',
  'write-out = "\\n%{http_code}"',
 ].join("\n")+"\n";
}

export const windowsCurlFetch:typeof fetch=async(input,init)=>{
 if(process.platform!=="win32"||!process.env.SystemRoot||init?.method!=="POST"||
    typeof init.body!=="string"||init.redirect!=="error")throw new Error("CRM_TRANSPORT_UNAVAILABLE");
 const url=input instanceof URL?input:typeof input==="string"?new URL(input):null;
 if(!url)throw new Error("INVALID_CRM_URL");
 const config=buildCurlConfig(url,init.body);
 const exe=win32.join(process.env.SystemRoot,"System32","curl.exe");
 const env={...process.env};
 // No application credentials are needed in the child process.
 for(const k of Object.keys(env)){
  if(/^(?:RAG_|DB_|SUPABASE_|GEMINI_|BITRIX_|TELEGRAM_)/i.test(k))delete env[k];
 }
 return new Promise<Response>((resolve,reject)=>{
  const signal=init.signal;
  if(signal?.aborted){reject(new Error("CRM_TRANSPORT_ABORTED"));return;}
  const child=spawn(exe,["--disable","--config","-"],{shell:false,windowsHide:true,stdio:["pipe","pipe","pipe"],env});
  let done=false,size=0;const chunks:Buffer[]=[];
  const onAbort=()=>fail();
  function cleanup(){signal?.removeEventListener("abort",onAbort);clearTimeout(timer);}
  function fail(){
   if(done)return;done=true;cleanup();
   child.kill();reject(new Error("CRM_TRANSPORT_FAILED"));
  }
  const timer=setTimeout(fail,35000);
  signal?.addEventListener("abort",onAbort,{once:true});
  child.on("error",fail);
  child.stdin.on("error",fail);
  child.stdout.on("error",fail);
  child.stderr.on("error",fail);
  // Never emit curl stderr: it can contain the webhook URL.
  child.stderr.resume();
  child.stdout.on("data",(chunk:Buffer)=>{
   if(done)return;
   size+=chunk.length;
   if(size>262152){fail();return;}
   chunks.push(chunk);
  });
  child.on("close",code=>{
   if(done)return;
   if(code!==0){fail();return;}
   const all=Buffer.concat(chunks);
   const trailer=all.subarray(-4).toString("ascii");
   if(!/^\n[1-5]\d\d$/.test(trailer)){fail();return;}
   const status=Number(trailer.slice(1));
   if(status<200||status>599||(status>=300&&status<400)){fail();return;}
   try{
    const body=[204,205,304].includes(status)?null:Uint8Array.from(all.subarray(0,-4));
    const response=new Response(body,{status,headers:{"Content-Type":"application/json"}});
    done=true;cleanup();resolve(response);
   }catch{fail();}
  });
  child.stdin.end(config,"utf8");
 });
};
