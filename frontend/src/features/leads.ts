export const statuses = ['received', 'validating', 'analyzing', 'qualified', 'needs_review', 'synced', 'rejected', 'error'] as const
export const priorities = ['high', 'medium', 'low'] as const
export type Status = typeof statuses[number]
export type Priority = typeof priorities[number]

export const statusLabel: Record<Status, string> = {
  received: 'Получена', validating: 'Проверка данных', analyzing: 'AI-анализ',
  qualified: 'Квалифицирована', needs_review: 'На проверке', synced: 'В CRM',
  rejected: 'Отклонена', error: 'Ошибка',
}
export const priorityLabel: Record<Priority, string> = { high: 'Высокий', medium: 'Средний', low: 'Низкий' }
export const priorityColor: Record<Priority, string> = { high: 'var(--accent)', medium: 'var(--sky)', low: 'var(--chart-muted)' }

export interface Analysis {
  category: string
  score: number
  priority: Priority
  summary: string
  needs: string[]
  tags: string[]
  action: string
  confidence?: number
  draftResponse?: string
}

export interface Lead {
  id: string
  name: string
  email: string
  phone?: string
  company: string
  source: string
  createdAt: string
  message: string
  status: Status
  history: { status: Status; at: string }[]
  analysis?: Analysis
  reviewedDraft?: string
}

const trails: Record<Status, Status[]> = {
  received: ['received'],
  validating: ['received', 'validating'],
  analyzing: ['received', 'validating', 'analyzing'],
  qualified: ['received', 'validating', 'analyzing', 'qualified'],
  needs_review: ['received', 'validating', 'analyzing', 'needs_review'],
  synced: ['received', 'validating', 'analyzing', 'qualified', 'synced'],
  rejected: ['received', 'validating', 'analyzing', 'needs_review', 'rejected'],
  error: ['received', 'validating', 'analyzing', 'error'],
}

export function buildHistory(status: Status, createdAt: string): Lead['history'] {
  return trails[status].map((step, index) => ({
    status: step,
    at: new Date(Date.parse(createdAt) + index * 65_000).toISOString(),
  }))
}

export function editDemoDraft(lead: Lead, draft: string): Lead {
  const text = draft.trim()
  if (lead.status !== 'needs_review' || !lead.analysis?.draftResponse || !text || text.length > 2000) return lead
  return { ...lead, reviewedDraft: text }
}

export function reviewLead(lead: Lead, decision: 'qualified' | 'rejected', at: string): Lead {
  if (lead.status !== 'needs_review') return lead
  const lastEvent = lead.history.at(-1)?.at ?? lead.createdAt
  const eventTime = new Date(Math.max(Date.parse(at), Date.parse(lastEvent) + 1)).toISOString()
  return { ...lead, status: decision, history: [...lead.history, { status: decision, at: eventTime }] }
}

export const countLabel = (count: number) => new Intl.NumberFormat('ru-RU').format(count)
export const dateLabel = (iso: string) => new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(iso))
export const timeLabel = (iso: string) => new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }).format(new Date(iso))

export function getMetrics(leads: Lead[]) {
  return {
    total: leads.length,
    high: leads.filter(l => l.analysis?.priority === 'high').length,
    review: leads.filter(l => l.status === 'needs_review').length,
    success: leads.filter(l => l.status === 'qualified' || l.status === 'synced').length,
    errors: leads.filter(l => l.status === 'error').length,
    reviewed: leads.filter(l => l.history.some(event => event.status === 'needs_review')).length,
  }
}

function distribution<Key extends string>(keys: readonly Key[], keyOf: (lead: Lead) => Key | undefined, leads: Lead[]) {
  return keys.map(key => ({ key, count: leads.filter(lead => keyOf(lead) === key).length }))
}

export const priorityStats = (leads: Lead[]) => distribution(priorities, l => l.analysis?.priority, leads)
export const statusStats = (leads: Lead[]) => distribution(statuses, l => l.status, leads)
export function categoryStats(leads: Lead[]) {
  const categories = [...new Set(leads.flatMap(l => l.analysis ? [l.analysis.category] : []))]
  return distribution(categories, l => l.analysis?.category, leads).sort((a, b) => b.count - a.count)
}

export function scoreStats(leads: Lead[]) {
  return [[0, 19], [20, 39], [40, 59], [60, 79], [80, 100]].map(([from, to]) => ({
    label: `${from}–${to}`,
    count: leads.filter(l => l.analysis && l.analysis.score >= from && l.analysis.score <= to).length,
  }))
}

export function dailyStats(leads: Lead[]) {
  if (!leads.length) return []
  const days = new Map<string, number>()
  for (const { createdAt } of leads) {
    const day = createdAt.slice(0, 10)
    days.set(day, (days.get(day) ?? 0) + 1)
  }
  const ordered = [...days.keys()].sort()
  const dates = []
  for (let time = Date.parse(ordered[0]); time <= Date.parse(ordered[ordered.length - 1]); time += 86_400_000) {
    const day = new Date(time).toISOString()
    dates.push({ label: dateLabel(day), count: days.get(day.slice(0, 10)) ?? 0 })
  }
  return dates
}
