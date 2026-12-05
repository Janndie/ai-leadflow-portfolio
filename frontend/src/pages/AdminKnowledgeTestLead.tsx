import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, ArrowUpRight, FlaskConical, LoaderCircle, MessageSquare, ShieldCheck } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import { useAdmin } from '../app/adminContext'
import { AdminApiError, isAccessDenied } from '../services/adminApi'
import { knowledgeCategoryLabel, type ReviewRecord, type TestLeadResult, type TestLeadScenario } from '../services/knowledgeSchemas'
import '../styles/knowledge.css'

const scenarios: Record<TestLeadScenario,{title:string;description:string}> = {
  consultation:{title:'AI-консультация',description:'Стоимость и продолжительность новой демонстрационной услуги.'},
  crm:{title:'Интеграция Bitrix24',description:'Запрос базовой стоимости внедрения CRM.'},
  unknown:{title:'Вопрос о НДС',description:'Сценарий отсутствия подтверждённых сведений.'},
}
const statusLabel={supported:'Подтверждён источниками',insufficient:'Недостаточно информации',unavailable:'Проверка недоступна'}
const priorityLabel={low:'Низкий',medium:'Средний',high:'Высокий'}
const deliveryLabel={not_requested:'Не отправлено',queued:'В очереди',sending:'Отправляется',sent:'Доставлено',uncertain:'Доставка не подтверждена'}
const decisionLabel={pending:'Ожидает решения',approved:'Одобрено',rejected:'Отклонено'}
function PersistedReview({id}:{id:string}){
  const {api,token,onAccessDenied}=useAdmin()
  const [review,setReview]=useState<ReviewRecord|null>(null)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [reload,setReload]=useState(0)
  const mutation=useRef<AbortController|null>(null)
  useEffect(()=>()=>mutation.current?.abort(),[])
  useEffect(()=>{
    const controller=new AbortController()
    let timer:number|undefined
    async function poll(){
      try{
        const data=await api.getTestLeadReview(token,id,controller.signal)
        if(!controller.signal.aborted){setReview(data);setError('')}
        if(!controller.signal.aborted&&(data.decision==='pending'||data.crm?.status==='pending'||data.crm?.status==='syncing'))timer=window.setTimeout(poll,5000)
      }catch(failure){
        if(controller.signal.aborted)return
        if(failure instanceof AdminApiError&&isAccessDenied(failure))onAccessDenied(failure)
        else setError(failure instanceof AdminApiError?failure.message:'Не удалось прочитать решение.')
      }
    }
    void poll()
    return()=>{controller.abort();if(timer!==undefined)window.clearTimeout(timer)}
  },[api,token,id,onAccessDenied,reload])
  const canNotify=review?.decision==='pending'&&(review.delivery==='not_requested'||review.delivery==='queued')
  async function notify(){
    if(mutation.current||!review||!canNotify)return
    const controller=new AbortController()
    mutation.current=controller;setBusy(true);setError('')
    try{
      await api.queueTestLeadNotification(token,id,controller.signal)
      if(!controller.signal.aborted)setReload(n=>n+1)
    }catch(failure){
      if(controller.signal.aborted)return
      if(failure instanceof AdminApiError&&isAccessDenied(failure))onAccessDenied(failure)
      else setError(failure instanceof AdminApiError?failure.message:'Не удалось поставить уведомление в очередь.')
    }finally{
      if(mutation.current===controller)mutation.current=null
      if(!controller.signal.aborted)setBusy(false)
    }
  }
  return <div className="playground-section">
    <h3>Сохранённая заявка и решение менеджера</h3>
    {review?<><dl className="playground-metrics"><div><dt>Доставка</dt><dd>{deliveryLabel[review.delivery]}</dd></div><div><dt>Решение</dt><dd>{decisionLabel[review.decision]}</dd></div><div><dt>Версия</dt><dd>{review.version}</dd></div></dl>
    {review.crm&&<div className="playground-answer"><h3>Тестовая сделка Bitrix24</h3><p>{({pending:'Ожидает синхронизации',syncing:'Синхронизация',synced:'Синхронизировано',blocked:'Требуется проверка'})[review.crm.status]} · Версия CRM: {review.crm.synced_version} / {review.version}</p>{review.crm.deal_url&&<a href={review.crm.deal_url} target="_blank" rel="noopener noreferrer">Открыть в CRM <ArrowUpRight size={14} aria-hidden="true"/></a>}{review.crm.status==='blocked'&&<small>Автоматический повтор заблокирован. Требуется сверка сделки.</small>}</div>}
    <div className="playground-answer"><h3>Актуальный черновик</h3><p>{review.draft}</p>{review.version>1&&<small>Решения и правки менеджера сохранены. Исходные AI-источники относятся к первоначальному ответу.</small>}</div>
    <div className="knowledge-actions"><button type="button" className="button button-primary" disabled={busy||!canNotify} onClick={()=>void notify()}>{review.delivery==='queued'?'Повторить запуск отправки':'Отправить в Telegram'}</button><button type="button" className="button button-outline" disabled={busy} onClick={()=>setReload(n=>n+1)}>Обновить</button></div>
    {review.delivery==='queued'&&<p className="admin-muted">Уведомление сохранено в очереди. Если доставка не началась, можно повторить запуск без повторной обработки заявки.</p>}
    {review.delivery==='uncertain'&&<p className="knowledge-note">Отправка могла состояться. Автоматический повтор отключён во избежание дублирования.</p>}
    <p className="admin-muted">При включённой автоматической доставке уведомление запускается сразу после сохранения заявки. Решения поступают из отдельного тестового бота. Автоотправка клиенту отключена. CRM обрабатывает только тестовую очередь.</p>
    </>:<p>Загрузка сохранённого состояния…</p>}
    {error&&<><p role="alert" className="admin-inline-error">{error}</p><button type="button" className="button button-outline" onClick={()=>setReload(n=>n+1)}>Повторить чтение</button></>}
  </div>
}

function LeadResult({result}:{result:TestLeadResult}){
  const [decision,setDecision]=useState<'pending'|'approved'|'rejected'>('pending')
  const analysis=result.classification
  const grouped=new Map<string,{title:string;quotes:string[]}>()
  for(const e of result.rag.evidence){
    const group=grouped.get(e.document_id)??{title:e.document_title,quotes:[]}
    if(!group.quotes.includes(e.quote))group.quotes.push(e.quote)
    grouped.set(e.document_id,group)
  }
  return <section className="admin-surface admin-detail-panel playground-result" aria-live="polite">
    <div className="playground-result-heading"><h2>Результат тестовой заявки</h2><span className="status-badge knowledge-status-neutral">Изолированный сценарий</span></div>
    <div className="playground-section"><h3>Входящая заявка</h3><p className="lead-rag-text">{result.message}</p><small className="admin-muted">Тестовый запуск: {result.run_id}</small></div>
    <div className="playground-section"><h3>AI-классификация</h3>
      {analysis?<dl className="playground-metrics">
        <div><dt>Категория</dt><dd>{analysis.category==='other'?'Прочее':knowledgeCategoryLabel(analysis.category)}</dd></div>
        <div><dt>Оценка лида</dt><dd>{analysis.score}/100</dd></div>
        <div><dt>Приоритет</dt><dd>{priorityLabel[analysis.priority]}</dd></div>
        <div><dt>Время</dt><dd>{(result.classification_ms/1000).toFixed(2)} с</dd></div>
      </dl>:<p className="admin-inline-error">AI-классификация недоступна. Требуется ручная оценка.</p>}
      <p className="admin-muted">Оценка лида — модельная оценка, а не вероятность заключения сделки.</p>
    </div>
    <div className="playground-section"><h3>Проверка RAG</h3><p><span className={`status-badge knowledge-status-${result.rag.status==='supported'?'ready':result.rag.status==='insufficient'?'busy':'failed'}`}>{statusLabel[result.rag.status]}</span></p>
      <p className="admin-muted">Найдено фрагментов: {result.rag.candidates.length} · Цитат: {result.rag.evidence.length} · RAG: {(result.rag.timing.total_ms/1000).toFixed(2)} с</p>
      {result.rag.evidence.length>0&&<ol className="playground-evidence">{[...grouped].map(([id,g])=><li key={id}><Link to={'/admin/knowledge/'+id}>{g.title}<ArrowUpRight size={14} aria-hidden="true"/></Link>{g.quotes.map(q=><blockquote key={q}>{q}</blockquote>)}</li>)}</ol>}
    </div>
    <div className="playground-section"><h3>Предпросмотр уведомления менеджера (Telegram)</h3>
      <div className="playground-answer"><h3><MessageSquare size={18} aria-hidden="true"/> Новая тестовая заявка</h3>
        <p>Категория: {analysis?knowledgeCategoryLabel(analysis.category):'Не определена'} · AI-оценка: {analysis?analysis.score+'/100':'—'}</p>
        <p>RAG: {statusLabel[result.rag.status]}</p>
        <h3 className="lead-rag-subheading">Черновик ответа</h3><p>{result.draft_response}</p>
        <h3 className="lead-rag-subheading">Источники</h3>
        {result.rag.evidence.length?<ul className="lead-rag-source-list">{[...grouped].map(([id,g])=><li key={id}><strong>{g.title}</strong>{g.quotes.map(q=><p key={q}>{q}</p>)}</li>)}</ul>:<p>Нет подтверждённых источников.</p>}
        <small>Это предпросмотр карточки, а не отправленное сообщение.</small>
      </div>
      {result.review_saved?<PersistedReview id={result.run_id}/>:<>
      <h3>Решение менеджера (локальная демонстрация)</h3>
      <p className="admin-muted">Решение действует только на этой странице, не сохраняется и не запускает интеграции.</p>
      <div className="knowledge-actions">
        <button type="button" className="button button-primary" disabled={decision!=='pending'||!analysis||result.rag.status==='unavailable'} onClick={()=>setDecision('approved')}>Одобрить черновик</button>
        <button type="button" className="button button-outline" disabled={decision!=='pending'} onClick={()=>setDecision('rejected')}>Отклонить</button>
        <span role="status">{decision==='approved'?'Одобрено в предпросмотре':decision==='rejected'?'Отклонено в предпросмотре':'Ожидает решения'}</span>
      </div>
      </>}
    </div>
    <div className="knowledge-note"><ShieldCheck size={18} aria-hidden="true"/> Автоматическая отправка клиенту отключена. Рабочие заявки не изменяются. Синхронизация CRM ограничена отдельной тестовой воронкой.</div>
    <p className="admin-muted">Общее время обработки: {(result.total_ms/1000).toFixed(2)} с</p>
  </section>
}

function Simulator(){
  const {api,token,onAccessDenied}=useAdmin()
  const [params,setParams]=useSearchParams()
  const savedId=params.get('run')
  const [scenario,setScenario]=useState<TestLeadScenario>('consultation')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [result,setResult]=useState<TestLeadResult|null>(null)
  const request=useRef<AbortController|null>(null)
  useEffect(()=>()=>request.current?.abort(),[])
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(request.current)return
    const controller=new AbortController()
    request.current=controller;setBusy(true);setError('');setResult(null)
    try{
      const data=await api.testLead(token,scenario,controller.signal)
      if(!controller.signal.aborted){setResult(data);if(data.review_saved)setParams({run:data.run_id},{replace:true})}
    }catch(failure){
      if(controller.signal.aborted)return
      if(failure instanceof AdminApiError&&isAccessDenied(failure))onAccessDenied(failure)
      else setError(failure instanceof AdminApiError?failure.message:'Не удалось обработать заявку.')
    }finally{
      if(request.current===controller)request.current=null
      if(!controller.signal.aborted)setBusy(false)
    }
  }
  return <>
    <Link className="admin-back-link" to="/admin/knowledge"><ArrowLeft size={16} aria-hidden="true"/>К базе знаний</Link>
    <header className="admin-page-heading"><h1>Тестовая заявка с RAG</h1><p>Классификация, поиск фактов и черновик ответа в одном изолированном сценарии.</p></header>
    <section className="admin-surface admin-detail-panel playground-form">
      <h2><FlaskConical size={20} aria-hidden="true"/>Сценарий</h2>
      <form className="knowledge-form" onSubmit={submit}>
        <label>Тестовая заявка<select disabled={busy} value={scenario} onChange={e=>{setScenario(e.target.value as TestLeadScenario);setResult(null);setError('');setParams({},{replace:true})}}>
          {Object.entries(scenarios).map(([id,item])=><option key={id} value={id}>{item.title}</option>)}
        </select></label>
        <p className="admin-muted">{scenarios[scenario].description}</p>
        <p className="knowledge-note">Используются только фиксированные синтетические заявки. Gemini получает тестовый текст и разрешённые документы. Реальные контакты не запрашиваются.</p>
        <div className="knowledge-actions"><button type="submit" className="button button-primary" disabled={busy}>{busy&&<LoaderCircle className="spin" size={17}/>} {busy?'Обрабатываем заявку…':'Запустить тестовую заявку'}</button></div>
        {error&&<p role="alert" className="admin-inline-error">{error}</p>}
      </form>
    </section>
    {result&&<LeadResult key={result.run_id} result={result}/>}
    {!result&&savedId&&/^[0-9a-f-]{36}$/i.test(savedId)&&!busy&&<section className="admin-surface admin-detail-panel"><PersistedReview key={savedId} id={savedId}/></section>}
  </>
}
export default function AdminKnowledgeTestLead(){
  const {token}=useAdmin()
  return <Simulator key={token}/>
}
