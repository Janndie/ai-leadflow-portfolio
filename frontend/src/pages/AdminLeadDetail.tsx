import { useCallback, type ReactNode } from 'react'
import { ArrowLeft, GitBranch, ListChecks, MessageSquare, Sparkles } from 'lucide-react'
import { Link, useParams } from 'react-router-dom'
import { useAdmin } from '../app/adminContext'
import { AdminLoading, AdminNotice, AdminPriority, AdminScore, AdminStatus, AdminTime } from '../components/adminUi'
import { buildAdminHistory } from '../features/adminHistory'
import { useAdminResource } from '../features/useAdminResource'
import { AdminApiError, type AdminLeadDetail as LeadDetail } from '../services/adminApi'

const durationFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })
const workflowStatusLabels: Partial<Record<string, string>> = {
  queued: 'В очереди', pending: 'Ожидает запуска', running: 'Выполняется', completed: 'Завершено',
  success: 'Завершено', succeeded: 'Завершено', failed: 'Ошибка', cancelled: 'Отменено',
}

function ContactLink({ value, type }: { value: string | null; type: 'email' | 'phone' }) {
  if (!value) return '—'
  const valid = type === 'email' ? /^[^\s@?&#<>]+@[^\s@?&#<>]+$/.test(value) : /^[+\d\s().-]+$/.test(value)
  if (!valid) return value
  const href = type === 'email'
    ? `mailto:${value.split('@').map(encodeURIComponent).join('@')}`
    : `tel:${value.replace(/[^\d+]/g, '')}`
  return <a href={href}>{value}</a>
}

function DetailField({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt>{label}</dt><dd>{children}</dd></div>
}

function Analysis({ analysis }: { analysis: LeadDetail['analysis'] }) {
  return <section className="admin-surface admin-detail-panel" aria-labelledby="admin-analysis-title">
    <h2 id="admin-analysis-title"><Sparkles size={19} aria-hidden="true" />Анализ Gemini</h2>
    {analysis ? <>
      <div className="admin-analysis-score">
        <div><p>Оценка заявки</p><AdminScore value={analysis.score} large /></div>
        <AdminPriority value={analysis.priority} />
      </div>
      <dl className="admin-detail-fields">
        <DetailField label="Категория">{analysis.category || '—'}</DetailField>
        <DetailField label="Модель">{analysis.model_name || '—'}</DetailField>
        <DetailField label="Ручная проверка"><span className={analysis.needs_review ? 'admin-review-required' : undefined}>
          {analysis.needs_review === null ? '—' : analysis.needs_review ? 'Требуется' : 'Не требуется'}
        </span></DetailField>
        <DetailField label="Анализ завершён"><AdminTime value={analysis.created_at} /></DetailField>
      </dl>
      <div className="admin-detail-text"><h3>Резюме</h3><p>{analysis.summary || '—'}</p></div>
      <div className="admin-detail-text admin-next-action"><h3>Рекомендуемое действие</h3><p>{analysis.recommended_action || '—'}</p></div>
      <div className="admin-detail-text"><h3>Теги</h3>{analysis.tags.length ? <ul className="admin-tags">{analysis.tags.map((tag, index) => <li key={`${index}-${tag}`}>{tag}</li>)}</ul> : <p>—</p>}</div>
    </> : <p className="admin-detail-empty">Результат Gemini появится после анализа заявки.</p>}
  </section>
}

const decisionLabels = { approve: 'Одобрено', reject: 'Отклонено' }

const testEmailLabels = {
  queued: 'В очереди', sending: 'В обработке',
  failed: 'Ошибка', uncertain: 'Результат неизвестен', blocked: 'Заблокировано',
}

function ClientResponse({ response, managerDecision, testEmailDelivery }: Pick<LeadDetail, 'response' | 'managerDecision' | 'testEmailDelivery'>) {
  const { originalResponse, editedResponse, finalResponse, editedAt } = response ?? {}
  const hasOriginal = Boolean(originalResponse?.trim())
  const hasEdit = Boolean(editedAt && editedResponse?.trim())
  const approved = managerDecision?.action === 'approve'
  const hasFinal = approved && Boolean(finalResponse?.trim())
  return <section className="admin-surface admin-detail-panel admin-client-response" aria-labelledby="admin-response-title">
    <h2 id="admin-response-title"><MessageSquare size={19} aria-hidden="true" />Ответ клиенту</h2>
    {hasOriginal && <div className="admin-detail-text">
      <h3>Исходный черновик Gemini</h3><p>{originalResponse}</p>
    </div>}
    {hasEdit && <div className="admin-detail-text">
      <h3>Подтверждённая правка менеджера</h3><p>{editedResponse}</p>
      {editedAt && <p className="admin-muted">Подтверждена <AdminTime value={editedAt} /></p>}
    </div>}
    {hasFinal && <div className="admin-detail-text admin-final-response">
      <h3>Согласованный ответ</h3><p>{finalResponse}</p>
    </div>}
    {!hasOriginal && !hasEdit && !hasFinal
      && <p className="admin-detail-empty">Черновик ответа пока отсутствует.</p>}
    <dl className="admin-detail-fields">
      <DetailField label="Решение менеджера">{managerDecision ? decisionLabels[managerDecision.action] : 'Ожидается'}</DetailField>
      {managerDecision && <DetailField label="Время принятия решения"><AdminTime value={managerDecision.decidedAt} /></DetailField>}
      {approved && <DetailField label="Тестовая отправка">
        {testEmailDelivery?.status === 'sent' && testEmailDelivery.sentAt
          ? <>Принято Resend <AdminTime value={testEmailDelivery.sentAt} /></>
          : testEmailDelivery && testEmailDelivery.status !== 'sent'
            ? testEmailLabels[testEmailDelivery.status] : 'Нет подтверждения'}
      </DetailField>}
    </dl>
  </section>
}

function History({ lead }: { lead: LeadDetail }) {
  const items = buildAdminHistory(lead.events, lead.workflowRuns)
  return <section className="admin-surface admin-detail-panel admin-history" aria-labelledby="admin-history-title">
    <h2 id="admin-history-title"><ListChecks size={19} aria-hidden="true" />История обработки</h2>
    {items.length ? <ol className="admin-timeline">{items.map(item => {
      const workflow = item.group === 'workflow'
      const workflowStatus = item.status && Object.hasOwn(workflowStatusLabels, item.status) ? workflowStatusLabels[item.status] : item.status
      return <li key={item.key}>
        <span className="admin-timeline-marker">{workflow ? <GitBranch size={16} aria-hidden="true" /> : <ListChecks size={16} aria-hidden="true" />}</span>
        <div className="admin-timeline-body">
          <div className="admin-timeline-title"><h3>{item.title}</h3>{item.time && <AdminTime value={item.time} />}</div>
          {item.from && item.to ? <p className="admin-timeline-status"><AdminStatus value={item.from} /><span aria-hidden="true">→</span><span className="sr-only">Новый статус</span><AdminStatus value={item.to} /></p>
            : (item.to || item.status || item.from) && <p className="admin-timeline-status">{workflow ? workflowStatus : <AdminStatus value={item.to ?? item.status ?? item.from ?? ''} />}</p>}
          {item.duration !== undefined && <p className="admin-muted">Длительность: {item.duration < 1000 ? `${durationFormat.format(item.duration)} мс` : `${durationFormat.format(item.duration / 1000)} с`}</p>}
          {item.error && <p className="admin-inline-error">{item.error}</p>}
        </div>
      </li>
    })}</ol> : <p className="admin-detail-empty">Для этой заявки ещё нет событий или запусков автоматизации.</p>}
  </section>
}

export default function AdminLeadDetail() {
  const { id = '' } = useParams()
  const { api, token, onAccessDenied } = useAdmin()
  const load = useCallback((signal: AbortSignal) => api.getLead(token, id, signal), [api, token, id])
  const { result, retry } = useAdminResource(load, onAccessDenied)

  return <>
    <Link className="admin-back-link" to="/admin"><ArrowLeft size={17} aria-hidden="true" />К списку заявок</Link>
    {!result ? <AdminLoading label="Загрузка карточки заявки…" />
      : result instanceof AdminApiError ? <AdminNotice
        title={result.kind === 'detail-unavailable' ? 'Подробная карточка пока недоступна' : result.kind === 'lead-not-found' ? 'Заявка не найдена' : 'Не удалось загрузить карточку'}
        detail={result.message} kind={result.kind === 'detail-unavailable' ? 'waiting' : 'error'}>
        {result.kind !== 'lead-not-found' && <button type="button" className="button button-outline" onClick={retry}>Повторить</button>}
      </AdminNotice>
      : <>
        <header className="admin-page-heading admin-detail-heading">
          <h1>{result.lead.full_name}</h1>
          <AdminStatus value={result.lead.status} />
          {result.lead.company && <p>{result.lead.company}</p>}
        </header>
        <div className="admin-detail-grid">
          <section className="admin-surface admin-detail-panel" aria-labelledby="admin-contact-title">
            <h2 id="admin-contact-title">Информация о клиенте</h2>
            <dl className="admin-detail-fields">
              <DetailField label="Имя">{result.lead.full_name}</DetailField>
              <DetailField label="Компания">{result.lead.company || '—'}</DetailField>
              <DetailField label="Email"><ContactLink value={result.lead.email} type="email" /></DetailField>
              <DetailField label="Телефон"><ContactLink value={result.lead.phone} type="phone" /></DetailField>
              <DetailField label="Источник">{result.lead.source === 'website' ? 'Сайт' : result.lead.source || '—'}</DetailField>
              <DetailField label="Получена"><AdminTime value={result.lead.created_at} /></DetailField>
              <DetailField label="Обновлена"><AdminTime value={result.lead.updated_at} /></DetailField>
            </dl>
            <div className="admin-detail-text"><h3>Исходное обращение</h3><p>{result.lead.message || '—'}</p></div>
          </section>
          <Analysis analysis={result.analysis} />
        </div>
        <ClientResponse response={result.response} managerDecision={result.managerDecision} testEmailDelivery={result.testEmailDelivery} />
        <History lead={result} />
      </>}
  </>
}
