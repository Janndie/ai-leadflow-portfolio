import { ChevronRight } from 'lucide-react'
import { Link } from 'react-router-dom'
import { dateLabel, type Lead } from '../features/leads'
import { PriorityBadge, StatusBadge } from './ui'

const headings = ['ID', 'Клиент', 'Компания', 'Источник', 'Дата', 'Категория', 'Оценка', 'Приоритет', 'Статус', 'Действия']
const compactHeadings = ['Клиент', 'Источник', 'Оценка', 'Статус', 'Действия']

export function LeadTable({ leads, compact = false }: { leads: Lead[]; compact?: boolean }) {
  return <div className="table-scroll" tabIndex={compact ? undefined : 0} role={compact ? undefined : 'region'}
    aria-label={compact ? undefined : 'Область таблицы заявок'}>
    <table className={`leads-table${compact ? ' compact-table' : ''}`} role="table" aria-label={compact ? 'Последние заявки' : 'Список заявок'}>
      <thead role="rowgroup"><tr role="row">{(compact ? compactHeadings : headings).map(heading => <th key={heading} scope="col" role="columnheader">{heading === 'Действия' ? <span className="sr-only">{heading}</span> : heading}</th>)}</tr></thead>
      <tbody role="rowgroup">{leads.map(lead => {
        const { id, name, company, analysis } = lead
        const shortName = name.split(' ').map(part => part[0]).slice(0, 2).join('')
        return <tr key={id} role="row">
          {!compact && <td role="cell" data-label="ID"><span className="mono">{id}</span></td>}
          <td role="cell" className="client-cell"><Link to={`/demo/leads/${id}`} className="client-link">
            {compact && <span className="initials" aria-hidden="true">{shortName}</span>}
            <span className="client-info"><strong>{name}</strong>{compact && <span>{company}</span>}</span>
          </Link></td>
          {!compact && <td role="cell" data-label="Компания">{company}</td>}
          <td role="cell" data-label="Источник">{lead.source}</td>
          {!compact && <td role="cell" data-label="Дата"><time dateTime={lead.createdAt}>{dateLabel(lead.createdAt)}</time></td>}
          {!compact && <td role="cell" data-label="Категория">{analysis?.category ?? '—'}</td>}
          <td role="cell" data-label="Оценка">{analysis ? <span className={`score score-${analysis.priority}`}>{analysis.score}</span> : '—'}</td>
          {!compact && <td role="cell" data-label="Приоритет">{analysis ? <PriorityBadge priority={analysis.priority} /> : '—'}</td>}
          <td role="cell" data-label="Статус"><StatusBadge status={lead.status} /></td>
          <td role="cell" className="table-action"><Link className="icon-button" to={`/demo/leads/${id}`} aria-label={`Открыть заявку ${id}`}><ChevronRight size={17} aria-hidden="true" /></Link></td>
        </tr>
      })}</tbody>
    </table>
  </div>
}
