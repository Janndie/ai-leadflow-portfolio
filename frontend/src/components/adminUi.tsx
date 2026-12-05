import { Activity, CircleAlert, Inbox, LoaderCircle } from 'lucide-react'
import type { ReactNode } from 'react'
import { PriorityBadge, StatusBadge } from './ui'
import { priorities, statuses } from '../features/leads'

const dateTimeFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' })

export function AdminTime({ value }: { value: string }) {
  return <time dateTime={value}>{dateTimeFormat.format(new Date(value))}</time>
}

export function AdminStatus({ value }: { value: string }) {
  const status = statuses.find(item => item === value)
  return status ? <StatusBadge status={status} /> : <span className="admin-plain-status">{value}</span>
}

export function AdminPriority({ value }: { value: string | null }) {
  const priority = priorities.find(item => item === value)
  return priority ? <PriorityBadge priority={priority} /> : value || '—'
}

export function AdminScore({ value, large = false }: { value: number | null; large?: boolean }) {
  if (value === null) return <span className="admin-muted">—</span>
  return <div className={large ? 'admin-score is-large' : 'admin-score'}>
    <span><strong>{value}</strong><span>{large ? ' / 100' : <span className="sr-only"> из 100</span>}</span></span>
    <progress value={value} max={100} aria-hidden="true" />
  </div>
}

export function AdminLoading({ label }: { label: string }) {
  return <p className="admin-loading" role="status"><LoaderCircle size={18} className="spin" aria-hidden="true" />{label}</p>
}

export function AdminNotice({ title, detail, kind = 'empty', children }: {
  title: string
  detail: string
  kind?: 'empty' | 'waiting' | 'error'
  children?: ReactNode
}) {
  const Icon = kind === 'error' ? CircleAlert : kind === 'waiting' ? Activity : Inbox
  return <div className={`admin-notice admin-notice-${kind}`}>
    <span className="admin-notice-icon"><Icon size={21} aria-hidden="true" /></span>
    <div role={kind === 'error' ? 'alert' : undefined}><h2>{title}</h2><p>{detail}</p></div>
    {children && <div className="admin-notice-actions">{children}</div>}
  </div>
}
