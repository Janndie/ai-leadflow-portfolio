// Standalone Chromium smoke using Node's built-in CDP WebSocket; no third-party packages.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,sep,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
const root=fileURLToPath(new URL('../frontend/dist/',import.meta.url));
const config=JSON.parse(await readFile(new URL('../frontend/vercel.json',import.meta.url),'utf8'));
const headers=Object.fromEntries(config.headers.find(h=>h.source==='/(.*)').headers.map(h=>[h.key,h.value]));
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.woff':'font/woff','.ico':'image/x-icon','.webp':'image/webp'};
const server=createServer(async(req,res)=>{
  try{
    const path=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname);
    let target=resolve(root,'.'+path);
    if(target!==resolve(root)&&!target.startsWith(resolve(root)+sep))throw Error('path');
    if(!(await stat(target).catch(()=>null))?.isFile()){
      if(path.startsWith('/assets/')||path.startsWith('/api/')){res.writeHead(404);res.end();return;}
      target=join(root,'index.html');
    }
    res.writeHead(200,{...headers,'Content-Type':types[extname(target)]??'application/octet-stream'});
    res.end(await readFile(target));
  }catch{res.writeHead(404);res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base=`http://127.0.0.1:${server.address().port}`;
const profile=await mkdtemp(join(tmpdir(),'leadflow-chrome-'));
const browser=spawn(process.env.CHROME_BIN??'google-chrome',['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--no-first-run','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],{stdio:'ignore'});
let spawnFailure;
browser.on('error',error=>{spawnFailure=error;});
let socket;
try{
  let port;
  for(let i=0;i<100&&!port;i++){
    if(spawnFailure)throw spawnFailure;
    if(browser.exitCode!==null)throw Error('Chromium exited before CDP startup');
    port=(await readFile(join(profile,'DevToolsActivePort'),'utf8').catch(()=>'' )).split('\n')[0];
    if(!port)await delay(100);
  }
  assert.ok(port,'CDP port missing');
  const pages=await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);
  await new Promise((ok,no)=>{socket.addEventListener('open',ok,{once:true});socket.addEventListener('error',no,{once:true});});
  let serial=0;
  const pending=new Map(),violations=[],errors=[];
  function send(method,params={}){
    const id=++serial;
    return new Promise((ok,no)=>{
      const timer=setTimeout(()=>{pending.delete(id);no(Error(`CDP timeout: ${method}`));},10000);
      pending.set(id,{ok,no,timer});socket.send(JSON.stringify({id,method,params}));
    });
  }
  socket.addEventListener('message',e=>{
    const msg=JSON.parse(e.data);
    if(msg.id&&pending.has(msg.id)){
      const {ok,no,timer}=pending.get(msg.id);pending.delete(msg.id);clearTimeout(timer);msg.error?no(Error(msg.error.message)):ok(msg.result);return;
    }
    if(msg.method==='Network.requestWillBeSent'){
      const {request,type}=msg.params;
      if((!request.url.startsWith(base+'/')&&!request.url.startsWith('data:'))||['Fetch','XHR','WebSocket','EventSource'].includes(type)||request.url.startsWith(base+'/api/'))violations.push(`${type}: ${request.url}`);
    }
    if(msg.method==='Runtime.exceptionThrown')errors.push(msg.params.exceptionDetails.text);
    if(msg.method==='Fetch.requestPaused'){
      const {requestId,request}=msg.params;
      const allowed=request.url.startsWith(base+'/')&&!request.url.startsWith(base+'/api/');
      void send(allowed?'Fetch.continueRequest':'Fetch.failRequest',allowed?{requestId}:{requestId,errorReason:'BlockedByClient'}).catch(error=>errors.push(String(error)));
    }
  });
  await send('Page.enable');await send('Network.enable');await send('Runtime.enable');await send('Fetch.enable',{patterns:[{urlPattern:'http*'}]});
  async function evaluate(expression){const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result.value;}
  async function wait(expression){for(let i=0;i<100;i++){try{if(await evaluate(expression))return;}catch{}await delay(100);}throw Error(`Missing expected UI: ${expression}`);}
  const bodyHas=text=>`document.body?.innerText.includes(${JSON.stringify(text)})`;
  async function navigate(path,text){await send('Page.navigate',{url:base+path});await wait(`location.pathname===${JSON.stringify(path)} && ${bodyHas(text)}`); }
  async function click(text){await wait(`Array.from(document.querySelectorAll('button')).some(x=>x.textContent.trim()===${JSON.stringify(text)}&&!x.disabled)`);await evaluate(`Array.from(document.querySelectorAll('button')).find(x=>x.textContent.trim()===${JSON.stringify(text)}&&!x.disabled).click()`);}
  await navigate('/','Подставить пример');
  await click('Отклонить необязательные');await click('Подставить пример');
  await evaluate("document.querySelector('.lead-form input[name=consent]').click()");await click('Отправить тестовую заявку');
  await wait(bodyHas('Тестовая заявка принята локально.'));
  await navigate('/demo/knowledge','Демонстрационная база знаний');
  const cases=await evaluate("Array.from(document.querySelectorAll('select option')).map(x=>x.value)");assert.equal(cases.length,12);
  for(const key of cases){
    await evaluate(`(()=>{const s=document.querySelector('select');s.value=${JSON.stringify(key)};s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await click('Запустить сценарий');
    const label=key==='unknown'?'Недостаточно информации':key==='unavailable'?'Проверка недоступна':'Подтверждён источниками';
    await wait(bodyHas(label));
    if(key==='unavailable')await wait("Array.from(document.querySelectorAll('button')).some(x=>x.textContent.trim()==='Одобрить'&&x.disabled)");
    else{await click('Одобрить');await wait(bodyHas('Автоматической отправки клиенту нет.'));}
    await click('Сбросить');
  }
  await navigate('/admin','Страница не найдена');await navigate('/admin/knowledge','Страница не найдена');
  await delay(300);
  assert.deepEqual(violations,[],'Unexpected network requests');assert.deepEqual(errors,[],'Browser exceptions');
  console.log('PASS form, all 12 offline RAG scenarios, approval controls, admin isolation and zero page API/external requests');
}finally{
  socket?.close();browser.kill();server.close();await delay(200);await rm(profile,{recursive:true,force:true}).catch(()=>{});
}
