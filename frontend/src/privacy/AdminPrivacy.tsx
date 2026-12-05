import { useEffect, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useAdmin } from '../app/adminContext'
import { AdminLoading, AdminNotice, AdminTime } from '../components/adminUi'
import { AdminApiError, isAccessDenied } from '../services/adminApi'
import { ConsentHistory, PrivacyPagination } from './PrivacyCenter'
import { privacyApi, statusLabels, typeLabels, type AdminRequestDetail, type RequestStatus } from './privacyApi'

const statuses = Object.keys(statusLabels) as RequestStatus[]
const types = Object.keys(typeLabels) as Array<keyof typeof typeLabels>
const allowed: Record<RequestStatus, RequestStatus[]> = {
  new: ['review', 'awaiting_information'],
  review: ['in_progress', 'awaiting_information', 'rejected'],
  in_progress: ['awaiting_information', 'completed', 'rejected'],
  awaiting_information: ['review', 'in_progress', 'rejected'],
  completed: [],
  rejected: [],
}

export function AdminPrivacy() {
  const { token, onAccessDenied } = useAdmin()
  const [offset, setOffset] = useState(0)
  const [type, setType] = useState('')
  const [status, setStatus] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ key: string; items?: Awaited<ReturnType<typeof privacyApi.adminRequests>>['items']; error?: string }>()
  const key = JSON.stringify([type, status, offset, attempt, token])

  useEffect(() => {
    const controller = new AbortController()
    privacyApi.adminRequests(token, { type, status }, offset, controller.signal).then(result => {
      if (!controller.signal.aborted) setResult({ key, items: result.items })
    }).catch((error: AdminApiError) => {
      if (controller.signal.aborted) return
      if (isAccessDenied(error)) onAccessDenied(error)
      else setResult({ key, error: error.message })
    })
    return () => controller.abort()
  }, [key, token, type, status, offset, onAccessDenied])

  const current = result?.key === key ? result : undefined
  return <section className="privacy-stack">
    <div className="privacy-page-heading"><h1>Обращения о приватности</h1><p>Проверяйте личность, назначайте ответственных и отвечайте на запросы пользователей.</p></div>
    <div className="panel privacy-panel">
      <div className="privacy-actions">
        <label className="form-field">Тип запроса
          <select value={type} onChange={event => { setType(event.target.value); setOffset(0) }}>
            <option value="">Все типы</option>{types.map(value => <option key={value} value={value}>{typeLabels[value]}</option>)}
          </select>
        </label>
        <label className="form-field">Статус
          <select value={status} onChange={event => { setStatus(event.target.value); setOffset(0) }}>
            <option value="">Все статусы</option>{statuses.map(value => <option key={value} value={value}>{statusLabels[value]}</option>)}
          </select>
        </label>
      </div>
      {current?.error ? <AdminNotice kind="error" title="Не удалось загрузить список" detail={current.error}>
        <button type="button" className="button button-outline" onClick={() => setAttempt(value => value + 1)}>Повторить</button>
      </AdminNotice> : current?.items ? <>
        {current.items.length ? <ul className="privacy-list">{current.items.map(item => <li key={item.id}>
          <div className="privacy-heading">
            <Link to={`/admin/privacy/${item.id}`}><strong>{typeLabels[item.type]}</strong><span className="sr-only"> {item.id}</span></Link>
            <span className="status-badge">{statusLabels[item.status]}</span>
          </div>
          <p>Номер <code>{item.id}</code> · <AdminTime value={item.createdAt} /></p>
          <p>{item.assignedTo ? 'Ответственный назначен' : 'Ответственный не назначен'}</p>
        </li>)}</ul> : <p>По выбранным условиям обращений нет.</p>}
        <PrivacyPagination offset={offset} count={current.items.length} onChange={setOffset} />
      </> : <AdminLoading label="Обновление списка обращений…" />}
    </div>
  </section>
}

function RequestActions({ item, assignees, onSaved }: {
  item: AdminRequestDetail['request']
  assignees: Array<{ id: string; current: boolean }>
  onSaved: () => void
}) {
  const { token, onAccessDenied } = useAdmin()
  const [status, setStatus] = useState(item.status)
  const [assignedTo, setAssignedTo] = useState(item.assignedTo ?? '')
  const [response, setResponse] = useState(item.draftResponse ?? '')
  const [reason, setReason] = useState('')
  const [verifyIdentity, setVerifyIdentity] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const finalized = item.status === 'completed' || item.status === 'rejected'

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    setError('')
    setPending(true)
    try {
      await privacyApi.update(token, item.id, {
        revision: item.revision, status, ...((item.assignedTo ?? '') !== assignedTo && { assignedTo: assignedTo || null }),
        response: response.trim() || null,
        ...(status === 'rejected' && reason.trim() && { rejectionReason: reason.trim() }),
        ...(verifyIdentity && { verifyIdentity: true }),
      })
      onSaved()
    } catch (error) {
      if (error instanceof AdminApiError && isAccessDenied(error)) onAccessDenied(error)
      else setError(error instanceof Error ? error.message : 'Повторите попытку.')
    } finally { setPending(false) }
  }

  return <section className="panel privacy-panel">
    <h2>Работа с обращением</h2>
    <p>{item.identityVerifiedAt ? <>Проверка личности подтверждена <AdminTime value={item.identityVerifiedAt} />.</> : 'Личность заявителя ещё не подтверждена.'}</p>
    {finalized ? <>
      {item.rejectionReason && <p className="privacy-response">Основание отказа — {item.rejectionReason}</p>}
      <p className="privacy-response">Ответ пользователю — {item.draftResponse}</p>
    </> : <form className="privacy-form" onSubmit={submit}>
      <div className="privacy-actions">
        <label className="form-field">Статус
          <select value={status} disabled={pending} onChange={event => setStatus(event.target.value as RequestStatus)}>
            {[item.status, ...allowed[item.status]].map(value => <option key={value} value={value}>{statusLabels[value]}</option>)}
          </select>
        </label>
        <label className="form-field">Ответственный
          <select value={assignedTo} disabled={pending} onChange={event => setAssignedTo(event.target.value)}>
            <option value="">Не назначен</option>
            {item.assignedTo && !assignees.some(value => value.id === item.assignedTo) && <option value={item.assignedTo}>Прежний ответственный</option>}
            {assignees.map(value => <option key={value.id} value={value.id}>{value.current ? 'Назначить себя' : `Администратор ${value.id.slice(0, 8)}`}</option>)}
          </select>
        </label>
      </div>
      {!item.identityVerifiedAt && <label className="consent"><input type="checkbox" checked={verifyIdentity} disabled={pending} onChange={event => setVerifyIdentity(event.target.checked)} />
        Подтверждаю, что проверил личность заявителя согласованным способом
      </label>}
      <label className="form-field">Ответ пользователю
        <textarea value={response} readOnly={pending} rows={4} maxLength={4000} required={status === 'completed' || status === 'rejected'} onChange={event => setResponse(event.target.value)} />
      </label>
      <p className="privacy-secondary">Используйте утверждённый канал для передачи документов и выписок с персональными данными.</p>
      {status === 'rejected' && <label className="form-field">Основание отказа
        <textarea required value={reason} readOnly={pending} maxLength={1000} rows={3} onChange={event => setReason(event.target.value)} />
      </label>}
      <div className="privacy-actions">
        <button className="button button-primary" type="submit" disabled={pending}>{pending ? 'Сохраняем…' : 'Сохранить изменения'}</button>
        {error && <button className="button button-outline" type="button" onClick={onSaved}>Обновить карточку</button>}
      </div>
      {error && <p className="admin-inline-error" role="alert">{error}</p>}
    </form>}
  </section>
}

export function AdminPrivacyDetail() {
  const { token, onAccessDenied } = useAdmin()
  const { id = '' } = useParams()
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ key: string; detail?: AdminRequestDetail; assignees?: Array<{ id: string; current: boolean }>; error?: string }>()
  const key = JSON.stringify([token, id, attempt])
  useEffect(() => {
    const controller = new AbortController()
    Promise.all([privacyApi.adminRequest(token, id, controller.signal), privacyApi.assignees(token, controller.signal)]).then(([detail, assignees]) => {
      if (!controller.signal.aborted) setResult({ key, detail, assignees: assignees.items })
    }).catch((error: AdminApiError) => {
      if (controller.signal.aborted) return
      if (isAccessDenied(error)) onAccessDenied(error)
      else setResult({ key, error: error.message })
    })
    return () => controller.abort()
  }, [key, token, id, onAccessDenied])

  const current = result?.key === key ? result : undefined
  const refresh = () => setAttempt(value => value + 1)
  if (current?.error) return <AdminNotice kind="error" title="Не удалось открыть обращение" detail={current.error}>
    <button className="button button-outline" onClick={refresh}>Повторить</button><Link className="button button-outline" to="/admin/privacy">Все обращения</Link>
  </AdminNotice>
  if (!current?.detail || !current.assignees) return <AdminLoading label="Загрузка обращения…" />
  const { request, events, consents } = current.detail
  return <div className="privacy-stack">
    <div className="privacy-page-heading">
      <Link to="/admin/privacy">Все обращения</Link>
      <h1>{typeLabels[request.type]}</h1>
      <p><code>{request.id}</code> · <span className="status-badge">{statusLabels[request.status]}</span></p>
    </div>
    <section className="panel privacy-panel">
      <h2>Сведения об обращении</h2>
      <p>Создано <AdminTime value={request.createdAt} />{request.completedAt && <> · Завершено <AdminTime value={request.completedAt} /></>}</p>
      <p>{request.userId ? 'Аккаунт' : 'Заявка'} <code>{request.userId ?? request.leadId}</code></p>
      {request.details && <p className="privacy-response">{request.details}</p>}
    </section>
    <RequestActions key={request.revision} item={request} assignees={current.assignees} onSaved={refresh} />
    <section className="panel privacy-panel"><h2>Связанные согласия</h2><ConsentHistory items={consents} /></section>
    <section className="panel privacy-panel">
      <h2>История действий</h2>
      <ul className="privacy-list">{events.map(event => <li key={event.id}>
        <strong>{event.action === 'created' ? 'Обращение создано' : event.action === 'withdrawn' ? 'Согласие отозвано' : 'Карточка обновлена'}</strong>
        <p><AdminTime value={event.createdAt} /> · {event.fromStatus && <>{statusLabels[event.fromStatus]} → </>}{statusLabels[event.toStatus]}</p>
        {event.action === 'updated' && <p>Администратор <code>{event.actorId}</code>{event.assignedTo && <> · Ответственный <code>{event.assignedTo}</code></>}</p>}
        {event.responseUpdated && <p>Изменён ответ пользователю.</p>}
        {event.identityVerified && <p>Подтверждена проверка личности.</p>}
      </li>)}</ul>
    </section>
  </div>
}
