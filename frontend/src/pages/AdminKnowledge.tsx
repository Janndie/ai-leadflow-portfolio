import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Archive, ArrowLeft, Activity, ChevronLeft, ChevronRight, FileText, FlaskConical, Plus, RefreshCw, Search } from 'lucide-react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useAdmin } from '../app/adminContext'
import { AdminLoading, AdminNotice, AdminTime } from '../components/adminUi'
import { useAdminResource } from '../features/useAdminResource'
import { AdminApiError, isAccessDenied } from '../services/adminApi'
import { isFrozenKnowledge, isKnowledgeBusy, knowledgeFields, knowledgeLabel, knowledgeCategoryLabel, type KnowledgeDetail, type KnowledgeDocument, type KnowledgeFields } from '../services/knowledgeSchemas'
import '../styles/knowledge.css'

const BASE = '/admin/knowledge'
const LIMIT = 20
const INDEX_ENABLED = import.meta.env.VITE_RAG_INDEXING_ENABLED === 'true'

function useBusyRefresh(active: boolean, retry: () => void) {
  useEffect(() => {
    if (!active) return
    const timer = window.setTimeout(retry, 5000)
    return () => window.clearTimeout(timer)
  }, [active, retry])
}

function Status({ doc }: { doc: KnowledgeDocument }) {
  const tone = doc.status === 'ready' && !isKnowledgeBusy(doc) ? 'ready' : doc.status === 'failed' && !isKnowledgeBusy(doc) ? 'failed' : isKnowledgeBusy(doc) ? 'busy' : 'neutral'
  return <span className={`status-badge knowledge-status-${tone}`}>{knowledgeLabel(doc)}</span>
}

export default function AdminKnowledge() {
  const { api, token, onAccessDenied } = useAdmin()
  const [offset, setOffset] = useState(0)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('')
  const load = useCallback((signal: AbortSignal) => api.getKnowledge(token, LIMIT, offset, signal), [api, token, offset])
  const { result, retry } = useAdminResource(load, onAccessDenied)
  const page = result instanceof AdminApiError ? null : result
  const processing = page?.items.some(isKnowledgeBusy) ?? false
  useBusyRefresh(processing, retry)
  const visible = page?.items.filter(doc =>
    (doc.title + ' ' + doc.category + ' ' + knowledgeCategoryLabel(doc.category)).toLocaleLowerCase('ru').includes(query.trim().toLocaleLowerCase('ru')) &&
    (!filter || knowledgeLabel(doc) === filter)) ?? []
  return <>
    <header className="admin-page-heading knowledge-heading">
      <div><h1>База знаний</h1><p>Документы, на которых основаны ответы AI LeadFlow.</p></div>
      <div className="knowledge-actions">
        <Link to={BASE + '/analytics'} className="button button-outline"><Activity size={18} aria-hidden="true" />Аналитика RAG</Link>
        <Link to={BASE + '/test-lead'} className="button button-outline"><FlaskConical size={18} aria-hidden="true" />Тестовая заявка</Link>
        <Link to={BASE + '/playground'} className="button button-outline"><FlaskConical size={18} aria-hidden="true" />Тестирование RAG</Link>
        <Link to={BASE + '/new'} className="button button-primary"><Plus size={18} aria-hidden="true" />Добавить документ</Link>
      </div>
    </header>
    {page && <dl className="admin-page-metrics" aria-label="Показатели текущей страницы">
      <div><dt>Документов на странице</dt><dd>{page.items.length}</dd></div>
      <div><dt>Готовы к поиску</dt><dd>{page.items.filter(d => d.status === 'ready' && !isKnowledgeBusy(d)).length}</dd></div>
      <div><dt>В обработке</dt><dd>{page.items.filter(isKnowledgeBusy).length}</dd></div>
    </dl>}
    <section className="admin-surface admin-registry">
      <header className="admin-registry-header">
        <div className="admin-registry-title"><h2>Документы</h2><button className="button button-outline" type="button" onClick={retry}><RefreshCw size={16} aria-hidden="true" />Обновить</button></div>
        <p>Поиск и фильтры действуют на текущей странице.{processing && ' Статусы обработки обновляются автоматически.'}</p>
        <div className="admin-filters">
          <div className="admin-search"><Search size={18} aria-hidden="true" /><input type="search" aria-label="Поиск по документам на странице" placeholder="Название или категория" value={query} onChange={e => setQuery(e.target.value)} /></div>
          <select aria-label="Статус документа" value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="">Все статусы</option>
            {['Черновик','В очереди','Индексация','Ожидает повтора','Готов','Ошибка','В архиве'].map(s => <option key={s}>{s}</option>)}
          </select>
        </div>
      </header>
      {!result ? <AdminLoading label="Загрузка базы знаний…" /> : result instanceof AdminApiError ?
        <AdminNotice title="Не удалось загрузить документы" detail={result.message} kind="error"><button className="button button-outline" onClick={retry}>Повторить</button></AdminNotice> :
        visible.length ? <div className="knowledge-table-scroll"><table className="knowledge-table" aria-label="Документы базы знаний">
          <thead><tr>{['Документ','Статус','Версия','Фрагментов','Изменён'].map(s => <th key={s} scope="col">{s}</th>)}</tr></thead>
          <tbody>{visible.map(doc => <tr key={doc.id}>
            <td><Link className="knowledge-doc-link" to={BASE + '/' + doc.id}><FileText size={18} aria-hidden="true" /><span><strong>{doc.title}</strong><small>{knowledgeCategoryLabel(doc.category)}{isFrozenKnowledge(doc.id) ? ' · Эталон' : ''}</small></span></Link></td>
            <td><Status doc={doc} /></td><td>{doc.version}</td><td>{doc.chunk_count}</td><td><AdminTime value={doc.updated_at} /></td>
          </tr>)}</tbody>
        </table></div> : <AdminNotice title={page?.items.length ? 'Нет совпадений' : 'Документов на странице нет'} detail="Измените фильтры или откройте другую страницу." />}
      <nav className="admin-pagination" aria-label="Страницы документов"><span>Страница {offset / LIMIT + 1}</span><div>
        <button className="button button-outline" disabled={offset === 0} onClick={() => setOffset(v => Math.max(0, v - LIMIT))}><ChevronLeft size={16} />Назад</button>
        <button className="button button-outline" disabled={page?.items.length !== LIMIT || offset >= 10000} onClick={() => setOffset(v => v + LIMIT)}>Далее<ChevronRight size={16} /></button>
      </div></nav>
    </section>
  </>
}

function DocumentEditor({ document }: { document?: KnowledgeDetail }) {
  const { api, token, onAccessDenied } = useAdmin()
  const navigate = useNavigate()
  const [fields, setFields] = useState<KnowledgeFields>(() => document ? { title: document.title, content: document.content, category: document.category } : {title:'',content:'',category:'general'})
  const [newId] = useState(() => crypto.randomUUID())
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [archiveConfirm, setArchiveConfirm] = useState(false)
  const [indexConfirm, setIndexConfirm] = useState(false)
  const [indexRequestId] = useState(() => crypto.randomUUID())
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [token])
  const locked = Boolean(document && (isFrozenKnowledge(document.id) || isKnowledgeBusy(document) || document.status === 'archived'))
  const dirty = Boolean(document && (fields.title !== document.title || fields.category !== document.category || fields.content !== document.content))
  const update = (key: keyof KnowledgeFields, value: string) => {
    setIndexConfirm(false)
    setFields(previous => ({...previous,[key]:value}))
  }

  async function mutate(archive: boolean, indexing = false) {
    if (busy || request.current || locked) return
    const parsed = knowledgeFields.safeParse(fields)
    if (!archive && !indexing && !parsed.success) { setError('Заполните название, категорию и текст (до 20 000 символов).'); return }
    if (archive && (!document || !archiveConfirm)) return
    if (indexing && (!document || !INDEX_ENABLED || !indexConfirm || dirty)) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true); setError('')
    try {
      if (indexing && document) await api.indexKnowledgeDocument(token, document.id, document.version, indexRequestId, indexConfirm, controller.signal)
      else if (archive && document) await api.archiveKnowledgeDocument(token, document.id, document.version, controller.signal)
      else if (parsed.success && document) await api.editKnowledgeDocument(token, document.id, document.version, parsed.data, controller.signal)
      else if (parsed.success) await api.createKnowledgeDocument(token, newId, parsed.data, controller.signal)
      if (!controller.signal.aborted) navigate(BASE, { replace: true })
    } catch (failure) {
      if (controller.signal.aborted) return
      if (failure instanceof AdminApiError && isAccessDenied(failure)) onAccessDenied(failure)
      else setError(failure instanceof AdminApiError ? failure.message : 'Не удалось сохранить документ. Проверьте соединение.')
    } finally {
      if (request.current === controller) request.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return <>
    <Link to={BASE} className="admin-back-link"><ArrowLeft size={16} aria-hidden="true" />К базе знаний</Link>
    <header className="admin-page-heading knowledge-heading"><div><h1>{document ? 'Документ' : 'Новый документ'}</h1><p>{document ? 'Просмотр и управление содержимым.' : 'Сохранение черновика без отправки текста во внешний AI-сервис.'}</p></div>{document && <Status doc={document} />}</header>
    <section className="admin-surface admin-detail-panel knowledge-editor">
      {document && <dl className="admin-detail-fields"><div><dt>Версия</dt><dd>{document.version}</dd></div><div><dt>Фрагментов в хранилище</dt><dd>{document.chunk_count}</dd></div><div><dt>Изменён</dt><dd><AdminTime value={document.updated_at} /></dd></div><div><dt>Попыток индексации</dt><dd>{document.attempts ?? '—'}</dd></div></dl>}
      {document && isFrozenKnowledge(document.id) && <p className="knowledge-note">Эталонный документ защищён от редактирования.</p>}
      {document && isKnowledgeBusy(document) && <p className="knowledge-note">Дождитесь окончания обработки перед изменением.</p>}
      <p className="knowledge-note">Используйте только синтетические данные. Не добавляйте персональные данные, пароли и конфиденциальную информацию.</p>
      <form className="knowledge-form" onSubmit={(event: FormEvent<HTMLFormElement>) => {event.preventDefault(); void mutate(false)}}>
        <label>Название<input required maxLength={250} value={fields.title} onChange={e => update('title',e.target.value)} readOnly={locked || busy} /></label>
        <label>Категория<input required maxLength={100} value={fields.category} onChange={e => update('category',e.target.value)} readOnly={locked || busy} /></label>
        <label>Содержимое<textarea required rows={12} maxLength={20000} value={fields.content} onChange={e => update('content',e.target.value)} readOnly={locked || busy} /><small>{fields.content.length} / 20 000</small></label>
        {error && <p className="admin-inline-error" role="alert">{error}</p>}
        <div className="knowledge-actions">
          {!locked && <button className="button button-primary" disabled={busy} type="submit">{busy ? 'Сохранение…' : 'Сохранить черновик'}</button>}
          <Link className="button button-outline" to={BASE}>Закрыть</Link>
        </div>
      </form>
      {document && <div className="knowledge-index">
        <h2>Индексация</h2>
        {document.last_error_code && <p>Код последней ошибки: {document.last_error_code}</p>}
        {isFrozenKnowledge(document.id) ? <p>Эталонный документ уже подготовлен для независимой оценки качества.</p>
          : locked ? <p>{isKnowledgeBusy(document) ? 'Статус обновляется автоматически.' : 'Архивный документ не индексируется.'}</p>
          : !INDEX_ENABLED ? <p>Запуск индексации из интерфейса пока отключён.</p>
          : <>
            <p>Сохранённая версия будет передана Gemini для построения векторного представления. Используйте исключительно вымышленные данные.</p>
            {dirty && <p>Сначала сохраните изменения и заново откройте документ.</p>}
            <label className="knowledge-confirm"><input type="checkbox" checked={indexConfirm} disabled={busy || dirty} onChange={e => setIndexConfirm(e.target.checked)} />Подтверждаю, что эта сохранённая версия содержит только синтетические данные и может быть передана Gemini.</label>
            <button className="button button-outline" disabled={busy || dirty || !indexConfirm} type="button" onClick={() => void mutate(false, true)}>
              {document.status === 'ready' || document.status === 'failed' ? 'Повторить индексацию' : 'Запустить индексацию'}
            </button>
          </>}
      </div>}
      {document && !locked && <div className="knowledge-index"><h2>Архивирование</h2><p>Документ перестанет участвовать в поиске. Содержимое сохранится в архиве.</p><label className="knowledge-confirm"><input type="checkbox" checked={archiveConfirm} disabled={busy} onChange={e => setArchiveConfirm(e.target.checked)} />Подтверждаю архивирование этой версии.</label><button className="button button-outline" type="button" disabled={busy || !archiveConfirm} onClick={() => void mutate(true)}><Archive size={16} aria-hidden="true" />Архивировать</button></div>}
    </section>
  </>
}

export function AdminKnowledgeNew() {
  const {token} = useAdmin()
  return <DocumentEditor key={token} />
}

export function AdminKnowledgeDetail() {
  const { id = '' } = useParams()
  const { api, token, onAccessDenied } = useAdmin()
  const load = useCallback((signal: AbortSignal) => api.getKnowledgeDocument(token,id,signal),[api,token,id])
  const {result,retry} = useAdminResource(load,onAccessDenied)
  useBusyRefresh(Boolean(result && !(result instanceof AdminApiError) && isKnowledgeBusy(result)), retry)
  if (!result) return <AdminLoading label="Загрузка документа…" />
  if (result instanceof AdminApiError) return <AdminNotice title="Не удалось загрузить документ" detail={result.message} kind="error"><button className="button button-outline" onClick={retry}>Повторить</button> <Link className="button button-outline" to={BASE}>К списку</Link></AdminNotice>
  return <DocumentEditor key={token + ':' + result.id + ':' + result.version} document={result} />
}
