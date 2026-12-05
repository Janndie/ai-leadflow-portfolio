import { useCallback } from 'react'
import { ArrowUpRight, ChevronLeft, ChevronRight, Search, X } from 'lucide-react'
import { Link } from 'react-router-dom'
import { initialAdminListControls, useAdmin } from '../app/adminContext'
import { AdminLoading, AdminNotice, AdminPriority, AdminScore, AdminStatus, AdminTime } from '../components/adminUi'
import { priorities, priorityLabel, statuses, statusLabel } from '../features/leads'
import { useAdminResource } from '../features/useAdminResource'
import { AdminApiError, type AdminLead } from '../services/adminApi'

const PAGE_SIZE = 20
const columns = ['Клиент', 'Статус', 'Оценка', 'Приоритет', 'Анализ Gemini', 'Получена']

function AdminLeadTable({ leads }: { leads: AdminLead[] }) {
  return <table className="admin-lead-table" role="table" aria-label="Список заявок">
    <colgroup><col className="admin-col-client" /><col className="admin-col-status" /><col className="admin-col-score" /><col className="admin-col-priority" /><col /><col className="admin-col-date" /></colgroup>
    <thead role="rowgroup"><tr role="row">{columns.map(column => <th key={column} scope="col" role="columnheader">{column}</th>)}</tr></thead>
    <tbody role="rowgroup">{leads.map(lead => {
      const url = `/admin/leads/${encodeURIComponent(lead.id)}`
      return <tr key={lead.id} role="row">
        <td role="cell" className="admin-client">
          <Link to={url}><strong>{lead.full_name}</strong><ArrowUpRight size={14} aria-hidden="true" /></Link>
          <span>{lead.company || '—'}</span>
        </td>
        <td role="cell" data-label="Статус"><AdminStatus value={lead.status} /></td>
        <td role="cell" data-label="Оценка"><AdminScore value={lead.ai_score} /></td>
        <td role="cell" data-label="Приоритет"><AdminPriority value={lead.ai_priority} /></td>
        <td role="cell" data-label="Анализ Gemini" className="admin-analysis-cell">
          <span>{lead.ai_category || '—'}</span>
          {lead.ai_summary && <details className="admin-summary"><summary>Резюме</summary><p>{lead.ai_summary}</p></details>}
        </td>
        <td role="cell" data-label="Получена"><AdminTime value={lead.created_at} /></td>
      </tr>
    })}</tbody>
  </table>
}

export default function AdminPanel() {
  const { api, token, controls, setControls, onAccessDenied } = useAdmin()
  const { offset, query, status, priority } = controls
  const load = useCallback((signal: AbortSignal) => api.getLeads(token, PAGE_SIZE, offset, signal), [api, token, offset])
  const { result, retry } = useAdminResource(load, onAccessDenied)
  const page = result instanceof AdminApiError ? null : result
  const normalized = query.trim().toLocaleLowerCase('ru')
  const visible = page?.items.filter(lead => {
    const text = [lead.full_name, lead.company, lead.ai_category].join(' ').toLocaleLowerCase('ru')
    return text.includes(normalized) && (!status || lead.status === status) && (!priority || lead.ai_priority === priority)
  }) ?? []

  function clearFilters() {
    setControls({ ...initialAdminListControls, offset })
  }

  return <>
    <header className="admin-page-heading">
      <h1>Входящие заявки</h1>
      <p>Обращения с сайта, статусы обработки и результаты Gemini.</p>
    </header>
    {page && <dl className="admin-page-metrics" aria-label="Показатели по текущей странице">
      <div><dt>Заявок на странице</dt><dd>{page.items.length}</dd></div>
      <div><dt>Высокий приоритет</dt><dd>{page.items.filter(lead => lead.ai_priority === 'high').length}</dd></div>
      <div><dt>С оценкой Gemini</dt><dd>{page.items.filter(lead => lead.ai_score !== null).length}</dd></div>
    </dl>}
    <section className="admin-surface admin-registry" aria-labelledby="admin-table-title">
      <header className="admin-registry-header">
        <div className="admin-registry-title">
          <h2 id="admin-table-title">Реестр заявок</h2>
          {page && <span className="admin-count" aria-live="polite">Показано {visible.length} из {page.items.length}</span>}
        </div>
        <p id="admin-filter-scope">Поиск и фильтры действуют на текущей странице.</p>
        <div className="admin-filters" role="group" aria-label="Фильтры заявок" aria-describedby="admin-filter-scope">
          <div className="admin-search">
            <Search size={18} aria-hidden="true" />
            <input type="search" aria-label="Поиск по текущей странице" value={query} placeholder="Имя, компания или категория"
              onChange={event => setControls(previous => ({ ...previous, query: event.target.value }))} />
          </div>
          <select aria-label="Статус заявки" value={status} onChange={event => setControls(previous => ({ ...previous, status: event.target.value }))}>
            <option value="">Все статусы</option>
            {statuses.map(value => <option value={value} key={value}>{statusLabel[value]}</option>)}
          </select>
          <select aria-label="Приоритет заявки" value={priority} onChange={event => setControls(previous => ({ ...previous, priority: event.target.value }))}>
            <option value="">Все приоритеты</option>
            {priorities.map(value => <option value={value} key={value}>{priorityLabel[value]}</option>)}
          </select>
          {(query || status || priority) && <button className="button button-outline admin-reset" type="button" onClick={clearFilters}><X size={16} aria-hidden="true" />Сбросить</button>}
        </div>
      </header>

      {!result ? <AdminLoading label="Загрузка заявок…" />
        : result instanceof AdminApiError ? <AdminNotice title="Не удалось загрузить заявки" detail={result.message} kind="error">
          <button type="button" className="button button-outline" onClick={retry}>Повторить</button>
        </AdminNotice>
        : visible.length ? <AdminLeadTable leads={visible} />
        : result.items.length ? <AdminNotice title="Нет совпадений на этой странице" detail="Измените поисковый запрос или сбросьте фильтры.">
          <button type="button" className="button button-outline" onClick={clearFilters}>Сбросить фильтры</button>
        </AdminNotice>
        : <AdminNotice title={offset ? 'На этой странице нет заявок' : 'Заявок пока нет'}
          detail={offset ? 'Вернитесь на предыдущую страницу.' : 'Здесь появятся обращения, принятые через форму на сайте.'} />}

      <nav className="admin-pagination" aria-label="Страницы заявок">
        <span aria-live="polite">Страница {offset / PAGE_SIZE + 1}</span>
        <div>
          <button type="button" className="button button-outline" disabled={offset === 0}
            onClick={() => setControls(previous => ({ ...previous, offset: offset - PAGE_SIZE }))}><ChevronLeft size={16} aria-hidden="true" />Назад</button>
          <button type="button" className="button button-outline" disabled={page?.items.length !== PAGE_SIZE || offset + PAGE_SIZE > 10_000}
            onClick={() => setControls(previous => ({ ...previous, offset: offset + PAGE_SIZE }))}>Далее<ChevronRight size={16} aria-hidden="true" /></button>
        </div>
      </nav>
    </section>
  </>
}
