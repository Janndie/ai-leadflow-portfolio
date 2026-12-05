import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, ArrowUpRight, FlaskConical, LoaderCircle, Search } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useAdmin } from '../app/adminContext'
import { AdminApiError, isAccessDenied } from '../services/adminApi'
import { knowledgeCategoryLabel, type PlaygroundResult } from '../services/knowledgeSchemas'
import '../styles/knowledge.css'

const examples = [
  'Сколько стоит демонстрационная AI-консультация и сколько она длится?',
  'Сколько стоит внедрение Bitrix24?',
  'Как долго действует бесплатная техническая поддержка?',
  'Какая ставка НДС применяется?',
]
const labels = {
  supported: 'Найдено подтверждение',
  insufficient: 'Недостаточно информации',
  unavailable: 'Проверка недоступна',
} as const
const seconds = (ms: number) => (ms / 1000).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' с'

function Result({ result }: { result: PlaygroundResult }) {
  const tone = result.status === 'supported' ? 'ready' : result.status === 'insufficient' ? 'busy' : 'failed'
  return <section className="admin-surface admin-detail-panel playground-result" aria-label="Результат проверки" aria-live="polite">
    <div className="playground-result-heading"><h2>Результат проверки</h2><span className={`status-badge knowledge-status-${tone}`}>{labels[result.status]}</span></div>
    <dl className="playground-metrics">
      <div><dt>Всего</dt><dd>{seconds(result.timing.total_ms)}</dd></div>
      <div><dt>Embeddings</dt><dd>{seconds(result.timing.embedding_ms)}</dd></div>
      <div><dt>Поиск</dt><dd>{seconds(result.timing.search_ms)}</dd></div>
      <div><dt>Grounding</dt><dd>{seconds(result.timing.grounding_ms)}</dd></div>
    </dl>
    <div className="playground-answer">
      <h3>Ответ на основе источников</h3>
      <p>{result.answer ?? (result.status === 'insufficient' ? 'В доступных документах нет достаточных подтверждений. Требуется уточнение менеджера.' : 'Не удалось надёжно проверить ответ. Повторите запрос позже.')}</p>
      <small>Ответ составлен из выбранных моделью дословных цитат. Требуется проверка менеджером. Автоматической отправки нет.</small>
    </div>
    <div className="playground-section">
      <h3>Подтверждающие источники · {result.evidence.length}</h3>
      {result.evidence.length ? <ol className="playground-evidence">{result.evidence.map((e,i)=><li key={e.chunk_id+':'+i}>
        <Link to={'/admin/knowledge/'+e.document_id}>{e.document_title}<ArrowUpRight size={14} aria-hidden="true"/></Link>
        <blockquote>{e.quote}</blockquote>
      </li>)}</ol> : <p className="admin-muted">Подтверждённых цитат нет.</p>}
    </div>
    <div className="playground-section">
      <h3>Кандидаты гибридного поиска · {result.candidates.length}</h3>
      <p className="admin-muted">Сходство векторов не является вероятностью правильного ответа.</p>
      {result.candidates.length ? <div className="knowledge-table-scroll"><table className="knowledge-table playground-table"><thead><tr>{['Документ','Сходство','Совпадение','RRF'].map(x=><th key={x} scope="col">{x}</th>)}</tr></thead><tbody>
        {result.candidates.map(c=><tr key={c.chunk_id}><td><Link to={'/admin/knowledge/'+c.document_id}>{c.document_title}</Link><small>{knowledgeCategoryLabel(c.category)} · Фрагмент {c.chunk_index+1}</small></td>
          <td>{c.similarity.toFixed(3)}</td><td>{[c.semantic_match?'Векторное':'',c.lexical_match?'Текстовое':''].filter(Boolean).join(' + ') || '—'}</td><td>{c.rrf_score.toFixed(4)}</td></tr>)}
      </tbody></table></div> : <p className="admin-muted">Подходящих фрагментов не найдено или поиск недоступен.</p>}
    </div>
  </section>
}

function Playground() {
  const {api,token,onAccessDenied}=useAdmin()
  const [question,setQuestion]=useState('')
  const [approved,setApproved]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [result,setResult]=useState<PlaygroundResult|null>(null)
  const request=useRef<AbortController|null>(null)
  useEffect(()=>()=>request.current?.abort(),[])
  const update=(value:string)=>{setQuestion(value);setApproved(false);setResult(null);setError('')}
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if(request.current || !approved || question.trim().length<3) return
    const controller=new AbortController()
    request.current=controller
    setBusy(true);setError('');setResult(null)
    try {
      const data=await api.testKnowledge(token,question,approved,controller.signal)
      if(!controller.signal.aborted) setResult(data)
    } catch(failure) {
      if(controller.signal.aborted)return
      if(failure instanceof AdminApiError && isAccessDenied(failure)) onAccessDenied(failure)
      else setError(failure instanceof AdminApiError?failure.message:'Не удалось выполнить проверку.')
    } finally {
      if(request.current===controller) request.current=null
      if(!controller.signal.aborted)setBusy(false)
    }
  }
  return <>
    <Link className="admin-back-link" to="/admin/knowledge"><ArrowLeft size={16} aria-hidden="true"/>К базе знаний</Link>
    <header className="admin-page-heading"><h1>Тестирование RAG</h1><p>Проверьте поиск, подтверждение ответа и источники на синтетических вопросах.</p></header>
    <section className="admin-surface admin-detail-panel playground-form">
      <h2><FlaskConical size={20} aria-hidden="true"/>Тестовый запрос</h2>
      <form className="knowledge-form" onSubmit={submit}>
        <label>Вопрос<textarea rows={4} value={question} maxLength={1200} required disabled={busy} onChange={e=>update(e.target.value)} placeholder="Например: сколько стоит интеграция Bitrix24?"/><small>{question.length} / 1 200</small></label>
        <div className="playground-examples"><span>Примеры вопросов</span>{examples.map(q=><button key={q} type="button" className="button button-outline" disabled={busy} onClick={()=>update(q)}>{q}</button>)}</div>
        <p className="knowledge-note">Вопрос и подходящие фрагменты будут переданы Gemini. Не используйте реальные заявки, персональные данные, пароли или конфиденциальную информацию.</p>
        <label className="playground-confirm"><input type="checkbox" checked={approved} disabled={busy} onChange={e=>setApproved(e.target.checked)}/>Подтверждаю, что вопрос содержит исключительно синтетические данные.</label>
        <div className="knowledge-actions"><button type="submit" className="button button-primary" disabled={busy||!approved||question.trim().length<3}>{busy?<LoaderCircle className="spin" size={17} aria-hidden="true"/>:<Search size={17} aria-hidden="true"/>}{busy?'Выполняется проверка…':'Проверить RAG'}</button></div>
        {busy&&<p role="status" className="admin-muted">Поиск и проверка источников. Возможны задержки ответа AI-провайдера.</p>}
        {error&&<p role="alert" className="admin-inline-error">{error}</p>}
      </form>
    </section>
    {result&&<Result result={result}/>}
  </>
}

export default function AdminKnowledgePlayground() {
  const {token}=useAdmin()
  return <Playground key={token}/>
}
