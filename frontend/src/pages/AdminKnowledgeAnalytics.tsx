import { useEffect, useState } from 'react'
import { ArrowLeft, RefreshCw } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useAdmin } from '../app/adminContext'
import { AdminLoading, AdminNotice, AdminTime } from '../components/adminUi'
import { AdminApiError, isAccessDenied } from '../services/adminApi'
import type { RagAnalytics } from '../services/ragAnalyticsSchema'
import '../styles/knowledge.css'

const BASE='/admin/knowledge'
const seconds=(ms:number|null)=>ms===null?'—':(ms/1000).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2})+' с'
const rate=(n:number,total:number)=>total?Math.round(n/total*100)+'%':'—'
const scenarios={consultation:'AI-консультация',crm:'Интеграция Bitrix24',unknown:'Неизвестный ответ'}
const decisions={pending:'Ожидает решения',approved:'Одобрено',rejected:'Отклонено'}
const ragStatus={supported:'Подтверждён',insufficient:'Недостаточно данных',unavailable:'Недоступен'}
const delivery={sent:'Доставлено',queued:'В очереди',sending:'Отправляется',uncertain:'Требуется проверка',not_requested:'Не запрошено'}
const crm={synced:'Синхронизировано',pending:'В очереди',syncing:'Синхронизация',blocked:'Требуется проверка',not_configured:'Нет записи CRM'}

type Metric={label:string;value:number;tone?:'success'|'warning'|'error'|'neutral'}
function Breakdown({title,values,total,note}:{title:string;values:Metric[];total:number;note?:string}){
 return <section className="admin-surface rag-analytics-card">
  <h2>{title}</h2>
  {note&&<p>{note}</p>}
  {values.map(m=><div className="rag-analytics-bar-row" key={m.label}>
   <div><span>{m.label}</span><strong>{m.value} · {rate(m.value,total)}</strong></div>
   <div className="rag-analytics-track" aria-hidden="true"><div className={'rag-tone-'+(m.tone??'neutral')} style={{width:(total?100*m.value/total:0)+'%'}}/></div>
  </div>)}
 </section>
}

const fmt=(n:number|null|undefined)=>n==null?'—':n.toLocaleString('ru-RU')
const stageNames={classification:'Классификация',embedding:'Векторизация',grounding:'Проверка источников'}
function Telemetry({data:d}:{data:RagAnalytics}){
 const o=d.observability
 const days=d.daily??[]
 const maxRuns=Math.max(1,...days.map(x=>x.runs))
 const maxTime=Math.max(1,...days.map(x=>x.avg_ms??0))
 return <>
  <section className="admin-surface rag-analytics-card rag-observability">
   <h2>AI Observability</h2>
   <p>Только тестовые заявки. Данные API, без ключей, текстов запросов и ответов в телеметрии.</p>
   <dl className="rag-telemetry-kpis">
    <div><dt>Запросы к моделям</dt><dd>{fmt(o?.requests)}</dd><small>Включая повторы: {fmt(o?.retries)}</small></div>
    <div><dt>Токены с известным расходом</dt><dd>{fmt(o?.total_tokens)}</dd><small>Измерено {o?.measured??0} из {o?.requests??0} запросов</small></div>
    <div><dt>Ошибки HTTP / сети</dt><dd>{fmt(o?.errors)}</dd><small>HTTP 429: {fmt(o?.quota_errors)} · Сеть: {fmt(o?.network_errors)}</small></div>
    <div><dt>Запуски с телеметрией</dt><dd>{o?.instrumented_runs??0} / {d.total}</dd><small>Исторические значения не восстанавливаются</small></div>
   </dl>
   <dl className="rag-telemetry-token-split">
    <div><dt>Входные</dt><dd>{fmt(o?.prompt_tokens)}</dd></div>
    <div><dt>Выходные</dt><dd>{fmt(o?.output_tokens)}</dd></div>
    <div><dt>Рассуждения</dt><dd>{fmt(o?.thinking_tokens)}</dd></div>
   </dl>
   {!o?.requests?<p>Создайте новую тестовую заявку для сбора метрик. «—» означает отсутствие данных, а не нулевой расход.</p>:<div className="knowledge-table-scroll"><table className="knowledge-table" aria-label="Метрики моделей">
    <thead><tr>{['Модель и этап','Вызовы','Ошибки','HTTP 429','Измерено токенов','Токены','HTTP-задержка'].map(s=><th key={s}>{s}</th>)}</tr></thead>
    <tbody>{o.models.map(m=><tr key={m.stage}><td><strong>{stageNames[m.stage]}</strong><small className="rag-model-name">{m.model}</small></td><td>{m.requests}</td><td>{m.errors}</td><td>{m.quota_errors}</td><td>{m.measured} / {m.requests}</td><td>{fmt(m.total_tokens)}</td><td>{seconds(m.avg_http_ms)}</td></tr>)}</tbody>
   </table></div>}
   <p>HTTP-задержка — время до получения заголовков ответа. Токены учитываются по метаданным провайдера; суммы могут быть неполными и не равны счёту за API.</p>
  </section>
  <section className="admin-surface rag-analytics-card rag-observability">
   <h2>Динамика по дням</h2><p>Дни с заявками за выбранный период, UTC. Нажатие «Обновить» не вызывает Gemini.</p>
   {days.length?<div className="rag-trend-scroll"><div className="rag-trend-grid" style={{gridTemplateColumns:'repeat('+days.length+', minmax(52px,1fr))'}}>
    {days.map(x=><div key={x.day} className="rag-trend-day">
     <strong>{x.runs}</strong><div className="rag-trend-column" title={x.day+': '+x.runs+' заявок'}><i style={{height:100*x.runs/maxRuns+'%'}}/></div>
     <small>{x.day.slice(5)}</small>
    </div>)}
   </div></div>:<p>Нет заявок за период.</p>}
   {days.length>0&&<div className="knowledge-table-scroll"><table className="knowledge-table" aria-label="Динамика обработки по дням">
    <thead><tr>{['Дата UTC','Заявки','Подтверждено RAG','Среднее время','Запросы AI','Токены'].map(s=><th key={s}>{s}</th>)}</tr></thead>
    <tbody>{[...days].reverse().map(x=><tr key={x.day}><td>{x.day}</td><td>{x.runs}</td><td>{x.supported}</td><td><div className="rag-mini-time"><span>{seconds(x.avg_ms)}</span><div className="rag-analytics-track"><div style={{width:100*(x.avg_ms??0)/maxTime+'%'}}/></div></div></td><td>{x.requests}</td><td>{fmt(x.total_tokens)}</td></tr>)}</tbody>
   </table></div>}
  </section>
 </>
}

function Benchmark({data:d}:{data:RagAnalytics}){
 const b=d.benchmark
 const percent=(n:number)=>Math.round(n*1000)/10+'%'
 return <section className="admin-surface rag-analytics-card rag-observability">
  <h2>Контрольный тест поисковой системы</h2>
  {!b?<p>Нет сохранённого замера. Запустите контрольную оценку на фиксированных 24 вопросах. Метрики появятся после полного завершения теста.</p>:<>
   <p>Замер: <AdminTime value={b.measured_at}/> · {b.queries} вопросов ({b.positive_queries} с ответом, {b.negative_queries} без ответа) · 10 синтетических документов · порог {b.threshold.toLocaleString('ru-RU')} · {b.model}.</p>
   <div className="knowledge-table-scroll"><table className="knowledge-table" aria-label="Сравнение поисковых методов">
    <thead><tr><th>Метрика</th><th>Векторный поиск</th><th>Гибридный поиск</th></tr></thead>
    <tbody>
     <tr><td>Recall@5 — полнота</td><td>{percent(b.semantic.recall_at_5)}</td><td>{percent(b.hybrid.recall_at_5)}</td></tr>
     <tr><td>MRR@5 — позиция первого релевантного документа</td><td>{b.semantic.mrr_at_5.toFixed(3)}</td><td>{b.hybrid.mrr_at_5.toFixed(3)}</td></tr>
     <tr><td>Hit@3 — хотя бы одно совпадение</td><td>{percent(b.semantic.hit_rate_at_3)}</td><td>{percent(b.hybrid.hit_rate_at_3)}</td></tr>
     <tr><td>Без результатов на отрицательных вопросах</td><td>{percent(b.semantic.rejection_rate)}</td><td>{percent(b.hybrid.rejection_rate)}</td></tr>
     <tr><td>Среднее время поиска</td><td>{Math.round(b.semantic.mean_search_latency_ms)} мс</td><td>{Math.round(b.hybrid.mean_search_latency_ms)} мс</td></tr>
    </tbody>
   </table></div>
  </>}
  <p>Последний общий замер на фиксированном синтетическом корпусе, независимо от периода заявок. Эти показатели оценивают поиск документов, не достоверность ответов. Набор вопросов ранее использовался для контроля качества.</p>
 </section>
}

function Dashboard({data:d}:{data:RagAnalytics}){
 const timings=[
  {label:'Классификация',value:d.timing.classification_ms},
  {label:'Векторизация',value:d.timing.embedding_ms},
  {label:'Поиск',value:d.timing.search_ms},
  {label:'Проверка по источникам',value:d.timing.grounding_ms}
 ]
 const max=Math.max(1,...timings.map(t=>t.value??0))
 return <>
  {d.truncated&&<p className="knowledge-note">Лимит выборки: показаны последние {d.sample_limit} запусков за выбранный период.</p>}
  {d.total===0&&<AdminNotice title="Пока нет тестовых заявок" detail="Запустите тестовую заявку для получения фактических показателей."><Link className="button button-outline" to={BASE+'/test-lead'}>Запустить тест</Link></AdminNotice>}
  <dl className="admin-page-metrics rag-analytics-kpis">
   <div><dt>Тестовых заявок</dt><dd>{d.total}</dd></div>
   <div><dt>RAG: есть подтверждение</dt><dd>{rate(d.rag.supported,d.total)}</dd><small>{d.rag.supported} из {d.total}</small></div>
   <div><dt>Среднее время AI-обработки</dt><dd>{seconds(d.timing.avg_ms)}</dd><small>Измерений: {d.timing.measured}</small></div>
   <div><dt>Одобрено менеджером</dt><dd>{d.decisions.approved}</dd><small>С правками: {d.decisions.edited}</small></div>
  </dl>
  <div className="rag-analytics-grid">
   <Breakdown title="Результат RAG" total={d.total} values={[{label:'Подтверждено',tone:'success',value:d.rag.supported},{label:'Недостаточно сведений',tone:'warning',value:d.rag.insufficient},{label:'Недоступно',tone:'error',value:d.rag.unavailable}]}/>
   <Breakdown title="Решения менеджера" total={d.total} values={[{label:'Одобрено',tone:'success',value:d.decisions.approved},{label:'Отклонено',tone:'error',value:d.decisions.rejected},{label:'Ожидает решения',tone:'warning',value:d.decisions.pending}]}/>
   <Breakdown title="Доставка Telegram" total={d.total} values={[{label:'Доставлено',tone:'success',value:d.telegram.sent},{label:'В процессе',tone:'warning',value:d.telegram.waiting},{label:'Не подтверждено',tone:'error',value:d.telegram.uncertain},{label:'Не запрошено',tone:'neutral',value:d.telegram.not_requested}]}/>
   <Breakdown title="Синхронизация CRM" total={d.total-d.crm.not_configured} note={d.crm.synced+' из '+(d.total-d.crm.not_configured)+' заявок с CRM-записью. Без записи CRM: '+d.crm.not_configured} values={[{label:'Синхронизировано',tone:'success',value:d.crm.synced},{label:'В процессе',tone:'warning',value:d.crm.waiting},{label:'Требуется проверка',tone:'error',value:d.crm.blocked}]}/>
   <section className="admin-surface rag-analytics-card">
    <h2>Время AI-обработки</h2>
    <p>95-й перцентиль: <strong>{seconds(d.timing.p95_ms)}</strong></p>
    {timings.map(t=><div className="rag-analytics-bar-row" key={t.label}>
     <div><span>{t.label}</span><strong>{seconds(t.value)}</strong></div>
     <div className="rag-analytics-track" aria-hidden="true"><div style={{width:100*(t.value??0)/max+'%'}}/></div>
    </div>)}
   </section>
   <section className="admin-surface rag-analytics-card">
    <h2>Контроль качества</h2>
    <dl className="rag-analytics-quality">
     <div><dt>Средняя AI-оценка квалификации</dt><dd>{d.classification.avg_score===null?'—':d.classification.avg_score+' / 100'}</dd></div>
     <div><dt>Заявки с ручными правками</dt><dd>{d.decisions.edited} · {rate(d.decisions.edited,d.total)}</dd></div>
     <div><dt>Охват телеметрии</dt><dd>{d.observability?.instrumented_runs??0} из {d.total}</dd></div>
    </dl>
    <p>Доля подтверждённых ответов не является измерением точности модели. Время этапов не включает согласование менеджером и доставку в CRM.</p>
   </section>
  </div>
  <Telemetry data={d}/>
  <Benchmark data={d}/>
  <section className="admin-surface admin-registry rag-analytics-recent">
   <header className="admin-registry-header"><h2>Последние тестовые заявки</h2><p>До 20 последних записей за выбранный период.</p></header>
   {d.recent.length>0?<div className="knowledge-table-scroll"><table className="knowledge-table" aria-label="Последние тестовые заявки">
    <thead><tr>{['Сценарий','Создано','RAG','Решение','Telegram','CRM','Время'].map(x=><th key={x} scope="col">{x}</th>)}</tr></thead>
    <tbody>{d.recent.map(r=><tr key={r.id}>
     <td><Link className="knowledge-doc-link" to={BASE+'/test-lead?run='+r.id}><span><strong>{scenarios[r.scenario]}</strong><small>Версия {r.version}{r.edited?' · С правками':''}</small></span></Link></td>
     <td><AdminTime value={r.created_at}/></td><td>{ragStatus[r.rag_status]}</td><td>{decisions[r.decision]}</td><td>{delivery[r.delivery]}</td><td>{crm[r.crm_status]}</td><td>{seconds(r.total_ms)}</td>
    </tr>)}</tbody>
   </table></div>:<p className="rag-analytics-empty">Нет записей за выбранный период.</p>}
  </section>
 </>
}

export default function AdminKnowledgeAnalytics(){
 const {api,token,onAccessDenied}=useAdmin()
 const [days,setDays]=useState<7|30|90>(30)
 const [auto,setAuto]=useState(true)
 const [attempt,setAttempt]=useState(0)
 const [snapshot,setSnapshot]=useState<{token:string;days:7|30|90;data:RagAnalytics|null;error:AdminApiError|null;updated:number|null}>()
 const retry=()=>setAttempt(v=>v+1)
 const current=snapshot?.token===token&&snapshot.days===days?snapshot:null
 const result=current?.data??current?.error??null
 useEffect(()=>{
  const controller=new AbortController()
  let timer:number|undefined
  let busy=false
  const load=async()=>{
   if(controller.signal.aborted||busy)return
   if(timer!==undefined)window.clearTimeout(timer)
   busy=true
   try{
    const data=await api.getRagAnalytics(token,days,controller.signal)
    if(!controller.signal.aborted)setSnapshot({token,days,data,error:null,updated:Date.now()})
   }catch(error){
    if(controller.signal.aborted)return
    const failure=error instanceof AdminApiError?error:new AdminApiError('Не удалось загрузить аналитику.')
    if(isAccessDenied(failure)){
     setSnapshot({token,days,data:null,error:failure,updated:null})
     onAccessDenied(failure)
    }else{
     setSnapshot(prev=>prev?.token===token&&prev.days===days?{...prev,error:failure}:{token,days,data:null,error:failure,updated:null})
    }
   }finally{
    busy=false
    if(!controller.signal.aborted&&auto)timer=window.setTimeout(tick,30000)
   }
  }
  function tick(){if(!document.hidden){void load()}else if(auto&&!controller.signal.aborted){timer=window.setTimeout(tick,30000)}}
  const visible=()=>{if(auto&&!document.hidden)void load()}
  void load()
  document.addEventListener('visibilitychange',visible)
  return ()=>{controller.abort();if(timer!==undefined)window.clearTimeout(timer);document.removeEventListener('visibilitychange',visible)}
 },[api,token,days,auto,attempt,onAccessDenied])
 return <>
  <Link to={BASE} className="button button-outline"><ArrowLeft size={16}/>К базе знаний</Link>
  <header className="admin-page-heading knowledge-heading">
   <div><h1>Аналитика RAG</h1><p>Синтетические заявки текущего администратора. Фактические данные из PostgreSQL.</p></div>
   <div className="knowledge-actions">
    <select aria-label="Период аналитики" value={days} onChange={e=>setDays(Number(e.target.value) as 7|30|90)}><option value={7}>7 дней</option><option value={30}>30 дней</option><option value={90}>90 дней</option></select>
    <label className="rag-auto-refresh"><input type="checkbox" checked={auto} onChange={e=>setAuto(e.target.checked)}/>Автообновление</label>
    <button className="button button-outline" onClick={retry}><RefreshCw size={16}/>Обновить</button>
   </div>
  </header>
  {current?.updated!=null&&<p className="rag-analytics-updated">Обновлено: {new Date(current.updated).toLocaleTimeString('ru-RU')}{auto?' · Автообновление раз в 30 секунд':''}</p>}
  {current?.data&&current.error&&<AdminNotice title="Показаны последние полученные данные" detail={current.error.message} kind="error"><button className="button button-outline" onClick={retry}>Повторить</button></AdminNotice>}
  {!result?<AdminLoading label="Загрузка аналитики…"/>:result instanceof AdminApiError?<AdminNotice title="Не удалось загрузить аналитику" detail={result.message} kind="error"><button className="button button-outline" onClick={retry}>Повторить</button></AdminNotice>:<Dashboard data={result}/>}
 </>
}
