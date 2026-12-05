import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { priorityColor, priorityLabel, type Priority } from '../features/leads'

type TimePoint = { label: string; count: number }
const tooltipStyle = { background: 'var(--surface)', borderColor: 'var(--line)', borderRadius: '9px', color: 'var(--ink)' }
const axis = { fill: 'var(--muted)', fontSize: 12 }

export function TrendChart({ data }: { data: TimePoint[] }) {
  return <div className="chart-box"><ResponsiveContainer width="100%" height="100%" minWidth={0}>
    <AreaChart data={data} margin={{ top: 10, left: 0, right: 12, bottom: 0 }}>
      <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="3 4" />
      <XAxis dataKey="label" axisLine={false} tickLine={false} tickMargin={10} tick={axis} minTickGap={18} />
      <YAxis allowDecimals={false} domain={[0, 'dataMax + 1']} width={24} axisLine={false} tickLine={false} tick={axis} />
      <Tooltip contentStyle={tooltipStyle} itemStyle={{ color: 'var(--ink)' }} />
      <Area type="monotone" dataKey="count" name="Заявки" stroke="var(--accent)" strokeWidth={2.5} fill="var(--tint)" fillOpacity={0.75} activeDot={{ r: 5 }} isAnimationActive={false} />
    </AreaChart>
  </ResponsiveContainer></div>
}

export function ScoreChart({ data }: { data: TimePoint[] }) {
  return <div className="chart-box"><ResponsiveContainer width="100%" height="100%" minWidth={0}>
    <BarChart data={data} margin={{ top: 10, left: 0, right: 8, bottom: 0 }}>
      <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="3 4" />
      <XAxis dataKey="label" axisLine={false} tickLine={false} tickMargin={8} tick={axis} />
      <YAxis allowDecimals={false} width={24} axisLine={false} tickLine={false} tick={axis} />
      <Tooltip contentStyle={tooltipStyle} itemStyle={{ color: 'var(--ink)' }} cursor={{ fill: 'var(--tint)' }} />
      <Bar dataKey="count" name="Заявки" fill="var(--accent)" radius={[5, 5, 0, 0]} maxBarSize={38} isAnimationActive={false} />
    </BarChart>
  </ResponsiveContainer></div>
}

export function PriorityChart({ stats }: { stats: { key: Priority; count: number }[] }) {
  const total = stats.reduce((sum, item) => sum + item.count, 0)
  return <>
    <div className="donut">
      <div className="donut-plot" aria-hidden="true"><ResponsiveContainer width="100%" height="100%" minWidth={0}>
        <PieChart accessibilityLayer={false}><Pie data={stats.filter(item => item.count > 0)} dataKey="count" nameKey="key" innerRadius="73%" outerRadius="96%" paddingAngle={4} startAngle={90} endAngle={-270} stroke="none" isAnimationActive={false} rootTabIndex={-1}>
          {stats.filter(item => item.count > 0).map(item => <Cell key={item.key} fill={priorityColor[item.key]} />)}
        </Pie></PieChart>
      </ResponsiveContainer></div>
      <div className="donut-label"><strong>{total}</strong><span>с оценкой</span></div>
    </div>
    <ul className="chart-legend">{stats.map(({ key, count }) => <li key={key}>
      <i aria-hidden="true" style={{ backgroundColor: priorityColor[key] }} />{priorityLabel[key]}<strong>{count}</strong>
      <span>{total ? new Intl.NumberFormat('ru-RU', { style: 'percent' }).format(count / total) : '0%'}</span>
    </li>)}</ul>
  </>
}

export function Breakdown({ rows }: { rows: { label: string; count: number }[] }) {
  const total = rows.reduce((sum, row) => sum + row.count, 0)
  return <ul className="breakdown">{rows.map(row => <li key={row.label}>
    <div><span>{row.label}</span><strong>{row.count}</strong></div>
    <span className="breakdown-track" aria-hidden="true"><span style={{ width: `${total ? row.count / total * 100 : 0}%` }} /></span>
  </li>)}</ul>
}

export function ChartValues({ data }: { data: TimePoint[] }) {
  return <details className="chart-values"><summary>Значения графика</summary><ul>
    {data.map(item => <li key={item.label}><span>{item.label}</span> <strong>{item.count}</strong></li>)}
  </ul></details>
}
