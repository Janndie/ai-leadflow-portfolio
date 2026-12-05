import { ArrowDownToLine, CalendarDays, CheckCheck, CircleAlert, ClipboardList, Flag, ScanEye } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useDemo } from '../app/DemoLayout'
import { Breakdown, ChartValues, PriorityChart, TrendChart } from '../components/Charts'
import { LeadTable } from '../components/LeadTable'
import { PageHeading, Panel } from '../components/ui'
import { categoryStats, countLabel, dailyStats, dateLabel, getMetrics, priorityStats, statusLabel, statusStats } from '../features/leads'

const metricCards = [
  { key: 'total', label: 'Всего заявок', detail: 'Все источники', icon: ArrowDownToLine },
  { key: 'high', label: 'Высокий приоритет', detail: 'Оценка от 80', icon: Flag },
  { key: 'review', label: 'На проверке', detail: 'Требуют решения', icon: ScanEye },
  { key: 'success', label: 'Обработано', detail: 'Квалифицированы или в CRM', icon: CheckCheck },
  { key: 'errors', label: 'Ошибки', detail: 'Сбой при обработке', icon: CircleAlert },
] as const

export default function Overview() {
  const { leads } = useDemo()
  const metrics = getMetrics(leads)
  const trend = dailyStats(leads)
  const dateRange = leads.length ? `${dateLabel(leads[leads.length - 1].createdAt)} — ${dateLabel(leads[0].createdAt)}` : 'Нет заявок'
  return <>
    <PageHeading title="Обзор заявок" description="Следите за поступлением, AI-квалификацией и статусами заявок.">
      <span className="period-chip"><CalendarDays size={16} aria-hidden="true" />{dateRange}</span>
      <Link to="/demo/leads" className="button button-primary"><ClipboardList size={17} aria-hidden="true" />Список заявок</Link>
    </PageHeading>
    <div className="metrics-grid">{metricCards.map(({ key, label, detail, icon: Icon }) => (
      <section className="metric-card" key={key}>
        <h2><Icon size={15} strokeWidth={2} aria-hidden="true" />{label}</h2><strong>{countLabel(metrics[key])}</strong><p>{detail}</p>
      </section>
    ))}</div>
    <div className="analytics-row">
      <Panel title="Динамика заявок" description="Количество входящих обращений по дням"
        actions={<span className="chart-key"><i aria-hidden="true" />Заявки</span>}>
        <TrendChart data={trend} /><ChartValues data={trend} />
      </Panel>
      <Panel title="Приоритеты" description="Распределение заявок с AI-оценкой">
        <PriorityChart stats={priorityStats(leads)} />
      </Panel>
    </div>
    <Panel title="Последние заявки" description="Пять последних обращений по времени поступления" className="table-panel"
      actions={<Link to="/demo/leads" className="button button-outline">Все заявки</Link>}>
      <LeadTable leads={leads.slice(0, 5)} compact />
    </Panel>
    <div className="equal-row">
      <Panel title="Категории обращений" description="Заявки, для которых доступен AI-анализ">
        <Breakdown rows={categoryStats(leads).map(item => ({ label: item.key, count: item.count }))} />
      </Panel>
      <Panel title="Статусы обработки" description="Текущий этап каждой заявки">
        <Breakdown rows={statusStats(leads).map(item => ({ label: statusLabel[item.key], count: item.count }))} />
      </Panel>
    </div>
  </>
}
