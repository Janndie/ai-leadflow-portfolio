import { ScanEye, Sparkles } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useDemo } from '../app/DemoLayout'
import DemoRagMetrics from '../components/DemoRagMetrics'
import { Breakdown, ChartValues, PriorityChart, ScoreChart } from '../components/Charts'
import { PageHeading, Panel } from '../components/ui'
import { categoryStats, getMetrics, priorityStats, scoreStats } from '../features/leads'

export default function Analytics() {
  const { leads } = useDemo()
  const metrics = getMetrics(leads)
  const scores = scoreStats(leads)
  const analyzed = leads.filter(lead => lead.analysis)
  const examples = [...new Map(analyzed.map(lead => [lead.analysis?.category, lead])).values()].slice(0, 3)

  return <>
    <PageHeading title="AI-аналитика" description="Оценки, категории и рекомендации на синтетических заявках." />
    <div className="analytics-summary">
      <div><span className="icon-tile violet"><Sparkles size={19} aria-hidden="true" /></span><span><strong>{analyzed.length} из {leads.length}</strong><span>Заявки с AI-оценкой</span></span></div>
      <div><span className="icon-tile coral"><ScanEye size={19} aria-hidden="true" /></span><span><strong>{metrics.reviewed}</strong><span>Направлялись на ручную проверку</span></span></div>
    </div>
    <div className="analytics-row">
      <Panel title="Распределение оценок" description="Оценка перспективности от 0 до 100"><ScoreChart data={scores} /><ChartValues data={scores} /></Panel>
      <Panel title="Приоритеты" description="Доли среди заявок с AI-оценкой"><PriorityChart stats={priorityStats(leads)} /></Panel>
    </div>
    <div className="equal-row">
      <Panel title="Категории обращений" description="Тема запроса, определённая в примере AI-анализа">
        <Breakdown rows={categoryStats(leads).map(item => ({ label: item.key, count: item.count }))} />
      </Panel>
      <Panel title="Примеры рекомендаций" description="Возможные действия менеджера по синтетическим обращениям">
        <ul className="recommendations">{examples.map(lead => <li key={lead.id}>
          <Link to={`/demo/leads/${lead.id}`}>{lead.analysis?.category} <span>· {lead.id}</span></Link>
          <p>{lead.analysis?.action}</p>
        </li>)}</ul>
      </Panel>
    </div>
    <DemoRagMetrics />
  </>
}
