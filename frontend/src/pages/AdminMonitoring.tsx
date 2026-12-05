import { useCallback } from 'react'
import { ArrowUpRight, RefreshCw } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useAdmin } from '../app/adminContext'
import { AdminLoading, AdminNotice, AdminTime } from '../components/adminUi'
import { useAdminMonitoring } from '../features/useAdminMonitoring'
import type { AdminMonitoring as MonitoringData, AdminRun } from '../services/adminApi'
import '../styles/monitoring.css'

const statuses = [
  { key: 'queued', label: 'В очереди' },
  { key: 'running', label: 'В работе' },
  { key: 'succeeded', label: 'Успешно' },
  { key: 'failed', label: 'Ошибка' },
  { key: 'cancelled', label: 'Отменено' },
] as const

const metrics = [
  { key: 'total', label: 'Всего заданий' },
  { key: 'queued', label: 'В очереди' },
  { key: 'running', label: 'В работе' },
  { key: 'succeeded', label: 'Успешно' },
  { key: 'retrying', label: 'Ждут повтора' },
  { key: 'staleRunning', label: 'Зависшие' },
  { key: 'withErrors', label: 'С ошибками' },
] as const

const staleAfterMs = 3 * 60 * 1_000
const clock = new Intl.DateTimeFormat('ru-RU', { timeStyle: 'medium' })

function StatusDistribution({ summary }: { summary: MonitoringData['summary'] }) {
  return <section className="admin-surface admin-detail-panel" aria-labelledby="monitoring-distribution">
    <h2 id="monitoring-distribution">Распределение по статусам</h2>
    {summary.total === 0 ? <p className="admin-muted monitoring-empty-chart">Пока нет заданий для диаграммы.</p>
      : <ul className="monitoring-distribution">{statuses.map(({ key, label }) => (
        <li key={key}>
          <span>{label}</span>
          <span className="monitoring-track" aria-hidden="true"><span data-status={key} style={{ width: `${100 * summary[key] / summary.total}%` }} /></span>
          <strong>{summary[key]}</strong>
        </li>
      ))}</ul>}
  </section>
}

function RunError({ run }: { run: AdminRun }) {
  if (!run.error_code && !run.error_message) return '—'
  const source = [run.error_code, run.error_message]
    .map(value => value?.match(/(?:^|[^a-z0-9])(n8n|gemini)(?=$|[^a-z0-9])/i)?.[1].toLowerCase())
    .find(Boolean)

  return <div className="monitoring-run-error">
    {source && <span className="monitoring-state" data-status="failed">{source === 'n8n' ? 'n8n' : 'Gemini'}</span>}
    {run.error_code && <code>{run.error_code}</code>}
    {run.error_message && <details className="admin-summary"><summary>Текст ошибки</summary><p>{run.error_message}</p></details>}
  </div>
}

function RunTimes({ run }: { run: AdminRun }) {
  return <dl className="monitoring-run-times">
    <div><dt>Создано</dt><dd>{run.created_at ? <AdminTime value={run.created_at} /> : '—'}</dd></div>
    {run.started_at && <div><dt>Запущено</dt><dd><AdminTime value={run.started_at} /></dd></div>}
    {run.completed_at && <div><dt>Завершено</dt><dd><AdminTime value={run.completed_at} /></dd></div>}
  </dl>
}

function RunsTable({ runs, observedAt }: { runs: AdminRun[]; observedAt: number }) {
  return <table className="admin-lead-table monitoring-table" role="table" aria-labelledby="monitoring-runs">
    <colgroup><col className="monitoring-client-col" /><col className="monitoring-status-col" /><col className="monitoring-attempt-col" /><col className="monitoring-dates-col" /><col /></colgroup>
    <thead role="rowgroup"><tr role="row">
      {['Клиент', 'Статус', 'Попытка', 'Даты', 'Ошибки'].map(title => <th key={title} scope="col" role="columnheader">{title}</th>)}
    </tr></thead>
    <tbody role="rowgroup">{runs.map(run => {
      const stale = run.status === 'running' && run.started_at !== null && Date.parse(run.started_at) < observedAt - staleAfterMs
      const retrying = run.status === 'queued' && run.attempt > 1
      const status = statuses.find(item => item.key === run.status)
      return <tr key={run.id} data-stale={stale || undefined} role="row">
        <td role="cell" className="admin-client">
          <Link to={`/admin/leads/${encodeURIComponent(run.lead_id)}`}><strong>{run.full_name || 'Открыть заявку'}</strong><ArrowUpRight size={14} aria-hidden="true" /></Link>
          <span><code>{run.id}</code></span>
        </td>
        <td role="cell" data-label="Статус">
          <span className="monitoring-state" data-status={stale ? 'stale' : retrying ? 'retrying' : status?.key}>
            {stale ? 'Зависло' : retrying ? 'Ждёт повтора' : status?.label ?? run.status}
          </span>
        </td>
        <td role="cell" data-label="Попытка">
          <strong className="monitoring-attempt">{run.attempt}</strong>
          {run.next_attempt_at && <span className="monitoring-next-attempt">Следующая <AdminTime value={run.next_attempt_at} /></span>}
        </td>
        <td role="cell" data-label="Даты"><RunTimes run={run} /></td>
        <td role="cell" data-label="Ошибки"><RunError run={run} /></td>
      </tr>
    })}</tbody>
  </table>
}

export default function AdminMonitoring() {
  const { api, token, onAccessDenied } = useAdmin()
  const load = useCallback((signal: AbortSignal) => api.getMonitoring(token, signal), [api, token])
  const { data, error, refreshing, updatedAt, refresh } = useAdminMonitoring(load, onAccessDenied)
  const checkedAt = updatedAt === undefined ? undefined : new Date(updatedAt)

  return <div className="admin-monitoring">
    <header className="admin-page-heading monitoring-heading">
      <div>
        <h1>Мониторинг автоматизации</h1>
        <p>Очередь обработки заявок и последние запуски.</p>
      </div>
      <div className="monitoring-refresh">
        <button type="button" className="button button-outline" disabled={refreshing} onClick={refresh}>
          <RefreshCw size={16} aria-hidden="true" className={refreshing ? 'spin' : undefined} />
          {refreshing ? 'Обновление…' : 'Обновить'}
        </button>
        <p>{checkedAt ? <>Обновлено <time dateTime={checkedAt.toISOString()}>{clock.format(checkedAt)}</time></> : 'Автообновление каждые 30 с'}</p>
      </div>
    </header>
    {error && <div className="admin-surface">
      <AdminNotice title={data ? 'Не удалось обновить данные' : 'Не удалось загрузить мониторинг'}
        detail={data ? `${error} Показаны данные последнего успешного запроса.` : error} kind="error" />
    </div>}
    {!data && !error && <AdminLoading label="Загружаем мониторинг…" />}
    {data && <>
      <dl className="monitoring-metrics" aria-label="Сводка заданий">
        {metrics.map(({ key, label }) => <div className="admin-surface monitoring-metric" key={key} data-metric={key} data-positive={data.summary[key] > 0}>
          <dt>{label}</dt><dd>{data.summary[key]}</dd>
        </div>)}
      </dl>
      <StatusDistribution summary={data.summary} />
      <section className="admin-surface admin-registry" aria-labelledby="monitoring-runs">
        <header className="admin-registry-header">
          <div className="admin-registry-title">
            <h2 id="monitoring-runs">Последние задания</h2>
            <span className="admin-count">Показано {data.recentRuns.length} · до 25</span>
          </div>
        </header>
        {data.recentRuns.length && updatedAt !== undefined
          ? <RunsTable runs={data.recentRuns} observedAt={updatedAt} />
          : <AdminNotice title="Пока нет заданий" detail="Запуски появятся здесь после постановки заявок в очередь." />}
      </section>
    </>}
  </div>
}
