import { Activity, Circle, ListFilter, SearchX } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { priorityLabel, statusLabel, type Priority, type Status } from '../features/leads'

export function Brand({ inverse = false }: { inverse?: boolean }) {
  return <Link className={`brand${inverse ? ' brand-inverse' : ''}`} to="/" aria-label="AI LeadFlow — главная">
    <span className="brand-icon"><ListFilter size={21} strokeWidth={2.2} aria-hidden="true" /></span>
    <span>AI LeadFlow</span>
  </Link>
}

export function PageHeading({ reference, title, description, children }: { reference?: string; title: string; description: string; children?: ReactNode }) {
  return <header className="page-heading">
    <div>{reference && <p className="page-reference">{reference}</p>}<h1>{title}</h1><p>{description}</p></div>
    {children && <div className="page-actions">{children}</div>}
  </header>
}

export function Panel({ title, description, actions, children, className = '' }: { title: string; description?: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  return <section className={`panel ${className}`}>
    <header className="panel-heading"><div><h2>{title}</h2>{description && <p>{description}</p>}</div>{actions}</header>
    {children}
  </section>
}

export function StatusBadge({ status }: { status: Status }) {
  return <span className={`status-badge status-${status}`}><Circle aria-hidden="true" size={7} fill="currentColor" />{statusLabel[status]}</span>
}

export function PriorityBadge({ priority }: { priority: Priority }) {
  return <span className={`priority priority-${priority}`}><Activity size={14} aria-hidden="true" />{priorityLabel[priority]}</span>
}

export function EmptyState({ title, description, children }: { title: string; description: string; children?: ReactNode }) {
  return <div className="empty-state"><span className="icon-tile"><SearchX size={21} aria-hidden="true" /></span><h2>{title}</h2><p>{description}</p>{children}</div>
}
