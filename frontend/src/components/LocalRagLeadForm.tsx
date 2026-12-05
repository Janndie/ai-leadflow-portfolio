import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { FlaskConical, Send, LoaderCircle } from 'lucide-react'
import { z } from 'zod'
import { supabaseAuth } from '../services/supabaseAuth'

const cases={
 consultation:{title:'AI-консультация',message:'Здравствуйте! Интересует демонстрационная AI-консультация. Сколько она стоит и сколько длится?'},
 crm:{title:'Интеграция Bitrix24',message:'Здравствуйте! Планируем подключить Bitrix24. Сколько стоит базовая интеграция?'},
 unknown:{title:'Вопрос о НДС',message:'Здравствуйте! Уточните, какую ставку НДС применяет ваша компания.'},
} as const
type Scenario=keyof typeof cases
const endpoint='/api/local/rag/leads'
const receiptSchema=z.object({id:z.uuid(),status:z.literal('received'),createdAt:z.iso.datetime({offset:true})})
const stateSchema=z.object({id:z.uuid(),status:z.enum(['queued','processing','completed','failed']),review_ready:z.boolean(),delivery:z.enum(['not_requested','queued','sending','sent','uncertain']).nullable(),decision:z.enum(['pending','approved','rejected']).nullable(),crm:z.object({status:z.enum(['pending','syncing','synced','blocked']),deal_url:z.string().regex(/^https:\/\/[a-z0-9-]+\.bitrix24\.ru\/crm\/deal\/details\/[1-9]\d{0,14}\/$/).nullable()}).nullable()})
type State=z.infer<typeof stateSchema>
const labels={queued:'Принята, ожидает обработки',processing:'AI обрабатывает заявку',completed:'AI-обработка завершена',failed:'Обработка не завершена'}
const deliveryLabels={not_requested:'Не запрошено',queued:'Ожидает отправки',sending:'Отправляется',sent:'Доставлено',uncertain:'Доставка не подтверждена'}
const decisionLabels={pending:'Ожидает решения',approved:'Одобрено',rejected:'Отклонено'}
const crmLabels={pending:'В очереди',syncing:'Синхронизация',synced:'Синхронизировано',blocked:'Требуется проверка'}
async function getSession(){
 const result=await supabaseAuth?.getSession()
 return result?.data.session??null
}
export function LocalRagLeadForm({labelledBy}:{labelledBy:string}){
 const [scenario,setScenario]=useState<Scenario>('consultation')
 const [consent,setConsent]=useState(false)
 const [busy,setBusy]=useState(false)
 const [error,setError]=useState('')
 const [pollError,setPollError]=useState('')
 const [receipt,setReceipt]=useState<z.infer<typeof receiptSchema>|null>(null)
 const [state,setState]=useState<State|null>(null)
 const pending=useRef(false)
 const request=useRef<AbortController|null>(null)
 useEffect(()=>()=>request.current?.abort(),[])
 const id=receipt?.id
 useEffect(()=>{
  if(!id)return
  const controller=new AbortController()
  let timer:number|undefined
  async function poll(){
   try{
    const session=await getSession()
    if(!session)throw Error('Для просмотра статуса войдите в административную панель.')
    const response=await fetch(endpoint+'/'+id,{headers:{Authorization:'Bearer '+session.access_token},cache:'no-store',credentials:'omit',redirect:'error',signal:controller.signal})
    if(!response.ok)throw Error('Не удалось получить состояние заявки.')
    const current=stateSchema.parse(await response.json())
    if(current.id!==id)throw Error('Не удалось подтвердить номер заявки.')
    if(controller.signal.aborted)return
    setState(current);setPollError('')
    if(current.status==='failed'||(current.status==='completed'&&current.decision!=='pending'&&current.crm?.status==='synced'))return
   }catch(e){if(!controller.signal.aborted)setPollError(e instanceof Error&&e.message.startsWith('Для просмотра')?e.message:'Статус временно недоступен. Повторяем чтение.')}
   if(!controller.signal.aborted)timer=window.setTimeout(poll,5000)
  }
  void poll()
  return()=>{controller.abort();if(timer!==undefined)window.clearTimeout(timer)}
 },[id])
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault()
  if(pending.current||!consent)return
  pending.current=true;setBusy(true);setError('');setPollError('')
  const controller=new AbortController();request.current=controller
  const timeout=window.setTimeout(()=>controller.abort(),15000)
  try{
   const session=await getSession()
   if(!session)throw Error('Сначала войдите в административную панель.')
   const storageKey='leadflow:local-website:'+session.user.id+':'+scenario
   let key=sessionStorage.getItem(storageKey)
   if(!key||!z.uuid().safeParse(key).success){key=crypto.randomUUID();sessionStorage.setItem(storageKey,key)}
   const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':key,Authorization:'Bearer '+session.access_token},body:JSON.stringify({scenario,consent:true}),signal:controller.signal,cache:'no-store',credentials:'omit',redirect:'error'})
   if(!response.ok)throw Error(response.status===401||response.status===403?'Нужна авторизация администратора.':response.status===429?'Очередь занята. Повторите отправку позже.':'Не удалось подтвердить приём. Повторная отправка использует тот же ключ.')
   const result=receiptSchema.parse(await response.json())
   sessionStorage.removeItem(storageKey)
   setState(null);setReceipt(result);setConsent(false)
  }catch(e){setError(controller.signal.aborted?'Сервер не подтвердил приём. Повторите отправку — ключ сохранён.':e instanceof Error&&/^(Сначала|Нужна|Очередь|Не удалось)/.test(e.message)?e.message:'Не удалось подтвердить приём. Повторите отправку.')}
  finally{window.clearTimeout(timeout);request.current=null;pending.current=false;setBusy(false)}
 }
 return <form className="lead-form" aria-labelledby={labelledBy} onSubmit={submit}>
  <div className="form-demo"><div className="flex items-start gap-3"><FlaskConical size={18} aria-hidden="true"/><p>Локальная сквозная проверка AI LeadFlow: заявка поступает в очередь RAG, Telegram и тестовую CRM. Только готовые вымышленные сценарии.</p></div><Link to="/admin/login">Войти в административную панель</Link></div>
  <fieldset className="form-fields" disabled={busy}>
   <div className="form-field"><label htmlFor="rag-name">Имя</label><input id="rag-name" value="Тестовый клиент" readOnly /></div>
   <div className="form-field"><label htmlFor="rag-email">Email</label><input id="rag-email" value="lead@example.test" readOnly /></div>
   <div className="form-field"><label htmlFor="rag-phone">Телефон</label><input id="rag-phone" value="" readOnly /></div>
   <div className="form-field"><label htmlFor="rag-company">Компания</label><input id="rag-company" value="Демо-компания" readOnly /></div>
   <div className="form-field full"><label htmlFor="local-rag-scenario">Сценарий заявки</label><select id="local-rag-scenario" value={scenario} onChange={e=>{const value=e.target.value;if(Object.hasOwn(cases,value)){setScenario(value as Scenario);setConsent(false);setError('')}}}>{Object.entries(cases).map(([key,item])=><option key={key} value={key}>{item.title}</option>)}</select></div>
   <div className="form-field full"><label htmlFor="local-rag-message">Описание задачи</label><textarea id="local-rag-message" rows={4} readOnly value={cases[scenario].message}/></div>
   <div className="form-field full"><label className="consent"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)} required/>Подтверждаю отправку синтетической заявки.</label></div>
  </fieldset>
  <button type="submit" className="button button-primary" disabled={busy||!consent}>{busy?<LoaderCircle size={17} className="spin"/>:<Send size={17}/>} {busy?'Принимаем заявку…':'Отправить тестовую заявку'}</button>
  {error&&<div role="alert" className="feedback error">{error}</div>}
  {receipt&&<div role="status" className="feedback success"><div><p>Заявка принята. Номер <code>{receipt.id}</code>.</p><p>{state?labels[state.status]:'Ожидаем состояние очереди…'}</p>{state?.delivery&&<p>Telegram: {deliveryLabels[state.delivery]}</p>}{state?.decision&&<p>Решение: {decisionLabels[state.decision]}</p>}{state?.crm&&<p>CRM: {crmLabels[state.crm.status]} {state.crm.deal_url&&<a href={state.crm.deal_url} target="_blank" rel="noopener noreferrer">Открыть сделку</a>}</p>}{state?.review_ready&&<Link to={'/admin/knowledge/test-lead?run='+receipt.id}>Открыть обработанную заявку</Link>}{pollError&&<p>{pollError}</p>}</div></div>}
 </form>
}
