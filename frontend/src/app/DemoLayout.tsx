import { createContext, use, useState } from 'react'
import { Activity, BarChart3, BookOpen, FlaskConical, GalleryVerticalEnd, Inbox, LayoutDashboard, Moon, Plug, Settings, Sun } from 'lucide-react'
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom'
import { WorkspaceShell } from '../components/WorkspaceShell'
import { CookieSettingsButton } from '../privacy/CookieConsent'
import { useTheme, type Theme } from './ThemeContext'
import { demoLeads } from '../data/demoLeads'
import { editDemoDraft, reviewLead, type Lead } from '../features/leads'

const nav = [
  { to: '/demo', end: true, label: 'Обзор', icon: LayoutDashboard },
  { to: '/demo/leads', label: 'Заявки', icon: Inbox },
  { to: '/demo/analytics', label: 'AI-аналитика', icon: BarChart3 },
  { to: '/demo/knowledge', label: 'База знаний и RAG', icon: BookOpen },
  { to: '/demo/automation', label: 'Автоматизация', icon: Activity },
  { to: '/demo/integrations', label: 'Интеграции', icon: Plug },
  { to: '/demo/settings', label: 'Настройки', icon: Settings },
]

interface DemoContextValue {
  leads: Lead[]
  theme: Theme
  toggleTheme: () => void
  editDraft: (id: string, text: string) => void
  review: (id: string, decision: 'qualified' | 'rejected') => void
}

const DemoContext = createContext<DemoContextValue | null>(null)

export function useDemo() {
  const value = use(DemoContext)
  if (!value) throw new Error('DemoLayout is required')
  return value
}

export default function DemoLayout() {
  const [leads, setLeads] = useState(demoLeads)
  const { theme, toggleTheme } = useTheme()
  const location = useLocation()
  const current = [...nav].reverse().find(item => location.pathname === item.to || (!item.end && location.pathname.startsWith(`${item.to}/`)))
  const sectionName = current?.label ?? 'Страница'
  const review = (id: string, decision: 'qualified' | 'rejected') => {
    const at = new Date().toISOString()
    setLeads(previous => previous.map(lead => lead.id === id ? reviewLead(lead, decision, at) : lead))
  }

  const editDraft = (id: string, text: string) => {
    setLeads(previous => previous.map(lead => lead.id === id ? editDemoDraft(lead, text) : lead))
  }

  function links(close?: () => void) {
    return <>
      <nav aria-label="Демонстрационная панель">
        {nav.map(({ to, end, label, icon: Icon }) => (
          <NavLink key={to} to={to} end={end} onClick={close}>
            <Icon size={18} strokeWidth={1.8} aria-hidden="true" />{label}
          </NavLink>
        ))}
      </nav>
      <div className="workspace-nav-footer"><Link to="/" onClick={close}><GalleryVerticalEnd size={17} aria-hidden="true" />На главную</Link></div>
    </>
  }

  return <DemoContext value={{ leads, review, editDraft, theme, toggleTheme }}>
    <div className="demo-shell" data-theme={theme}>
      <WorkspaceShell contentId="demo-content" label="Демопанель" navigation={links}
        breadcrumb={<nav className="workspace-breadcrumb" aria-label="Путь к странице"><strong aria-current="page">{sectionName}</strong></nav>}
        actions={<>
          <span className="workspace-mode"><FlaskConical size={15} aria-hidden="true" />Демо-режим</span>
          <button className="icon-button" type="button" onClick={toggleTheme}
            aria-label={theme === 'light' ? 'Включить тёмную тему' : 'Включить светлую тему'}>
            {theme === 'light' ? <Moon size={18} aria-hidden="true" /> : <Sun size={18} aria-hidden="true" />}
          </button>
        </>}
        footer={<footer className="demo-footer">
          <span>Синтетические данные</span><Link to="/privacy">Центр приватности</Link><CookieSettingsButton />
        </footer>}>
        <Outlet />
      </WorkspaceShell>
    </div>
  </DemoContext>
}
