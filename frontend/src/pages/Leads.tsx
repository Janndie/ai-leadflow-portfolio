import { Search, SlidersHorizontal } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { useDemo } from '../app/DemoLayout'
import { LeadTable } from '../components/LeadTable'
import { EmptyState, PageHeading, Panel } from '../components/ui'
import { priorities, priorityLabel, statuses, statusLabel } from '../features/leads'

const sorts = [
  { key: 'newest', label: 'Сначала новые' },
  { key: 'oldest', label: 'Сначала старые' },
  { key: 'score', label: 'По оценке' },
] as const

export default function Leads() {
  const { leads } = useDemo()
  const [params, setParams] = useSearchParams()
  const query = params.get('q') ?? ''
  const filterStatus = statuses.find(item => item === params.get('status')) ?? ''
  const filterPriority = priorities.find(item => item === params.get('priority')) ?? ''
  const sort = sorts.find(item => item.key === params.get('sort'))?.key ?? 'newest'
  const normalized = query.trim().toLocaleLowerCase('ru')
  const visible = leads.filter(lead => {
    const target = [lead.id, lead.name, lead.company, lead.email, lead.source, lead.analysis?.category].join(' ').toLocaleLowerCase('ru')
    return target.includes(normalized) && (!filterStatus || lead.status === filterStatus) && (!filterPriority || lead.analysis?.priority === filterPriority)
  }).sort((a, b) => {
    if (sort === 'score') return (b.analysis?.score ?? -1) - (a.analysis?.score ?? -1) || b.createdAt.localeCompare(a.createdAt)
    return sort === 'oldest' ? a.createdAt.localeCompare(b.createdAt) : b.createdAt.localeCompare(a.createdAt)
  })

  function update(key: string, value: string) {
    setParams(previous => {
      const next = new URLSearchParams(previous)
      if (value) next.set(key, value)
      else next.delete(key)
      return next
    }, { replace: true, preventScrollReset: true })
  }

  return <>
    <PageHeading title="Заявки" description="Ищите обращения, сравнивайте AI-оценки и проверяйте статусы." />
    <Panel title="Реестр заявок" className="table-panel" actions={<span className="period-chip" aria-live="polite">{visible.length} из {leads.length}</span>}>
      <div className="filters">
        <label className="search-field"><Search size={18} aria-hidden="true" /><span className="sr-only">Поиск по заявкам</span><input type="search" value={query} onChange={event => update('q', event.target.value)} placeholder="Имя, компания или ID" /></label>
        <label><span className="sr-only">Статус</span><select value={filterStatus} onChange={event => update('status', event.target.value)}>
          <option value="">Все статусы</option>{statuses.map(item => <option key={item} value={item}>{statusLabel[item]}</option>)}
        </select></label>
        <label><span className="sr-only">Приоритет</span><select value={filterPriority} onChange={event => update('priority', event.target.value)}>
          <option value="">Все приоритеты</option>{priorities.map(item => <option key={item} value={item}>{priorityLabel[item]}</option>)}
        </select></label>
        <label><span className="sr-only">Сортировка</span><select value={sort} onChange={event => update('sort', event.target.value)}>
          {sorts.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
        </select></label>
      </div>
      {visible.length ? <LeadTable leads={visible} /> : <EmptyState title="Заявки не найдены" description="Измените поисковый запрос или сбросьте фильтры.">
        <button type="button" className="button button-outline" onClick={() => setParams({}, { replace: true })}><SlidersHorizontal size={16} aria-hidden="true" />Сбросить фильтры</button>
      </EmptyState>}
    </Panel>
  </>
}
