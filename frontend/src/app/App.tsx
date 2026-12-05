import { lazy, Suspense, useEffect, useRef } from 'react'
import { LoaderCircle } from 'lucide-react'
import { Route, Routes, useLocation } from 'react-router-dom'
import { NotFound } from '../pages/InfoPages'
import { CookieConsentProvider } from '../privacy/CookieConsent'
import { LegalPage } from '../privacy/LegalPages'
import { legalLinks, type LegalDocument } from '../privacy/legalConfig'
import { ThemeProvider } from './ThemeContext'
import '../styles/privacy.css'

const PrivacyCenter = lazy(() => import('../privacy/PrivacyCenter'))

const Landing = lazy(() => import('../pages/Landing'))
const AdminRoutes = import.meta.env.MODE === 'connected' ? lazy(() => import('./AdminRoutes')) : null
const DemoLayout = lazy(() => import('./DemoLayout'))
const Overview = lazy(() => import('../pages/Overview'))
const Leads = lazy(() => import('../pages/Leads'))
const LeadDetail = lazy(() => import('../pages/LeadDetail'))
const DemoKnowledge = lazy(() => import('../pages/DemoKnowledge'))
const Analytics = lazy(() => import('../pages/Analytics'))
const Automation = lazy(() => import('../pages/Automation'))
const Integrations = lazy(() => import('../pages/Integrations'))
const Settings = lazy(() => import('../pages/Settings'))

function RouteEffects() {
  const { pathname, hash } = useLocation()
  const previous = useRef(pathname)
  useEffect(() => {
    const section = pathname.split('/')[2]
    const sectionTitle: Record<string, string> = {
      knowledge: 'База знаний и RAG', leads: 'Заявки', analytics: 'AI-аналитика', automation: 'Автоматизация',
      integrations: 'Интеграции', settings: 'Настройки',
    }
    const legalPage = Object.values(legalLinks).find(link => link.path === pathname)
    const label = pathname === '/' ? '' : pathname === '/privacy' ? 'Центр приватности'
      : legalPage ? legalPage.label
      : pathname.startsWith('/admin/privacy') ? 'Обращения о приватности'
      : /^\/admin\/login\/?$/.test(pathname) ? 'Вход для администратора'
      : /^\/admin\/?$/.test(pathname) ? 'Заявки · Администрирование'
      : /^\/admin\/leads\/[^/]+\/?$/.test(pathname) ? 'Карточка заявки'
      : /^\/admin\/monitoring\/?$/i.test(pathname) ? 'Мониторинг · Администрирование'
      : pathname.startsWith('/demo') ? sectionTitle[section] ?? 'Демопанель' : 'Страница не найдена'
    document.title = label ? `${label} · AI LeadFlow` : 'AI LeadFlow — квалификация заявок'
    if (previous.current !== pathname) {
      previous.current = pathname
      if (!hash) window.scrollTo(0, 0)
    }
  }, [pathname, hash])
  return null
}

export default function App() {
  return <CookieConsentProvider>
    <ThemeProvider>
      <RouteEffects />
      <Suspense fallback={<div className="route-loading" role="status"><LoaderCircle size={23} className="spin" aria-hidden="true" /><span>Загрузка страницы…</span></div>}>
        <Routes>
        <Route index element={<Landing />} />
        <Route path="privacy" element={<PrivacyCenter />} />
        {(Object.keys(legalLinks) as LegalDocument[]).map(name => (
          <Route key={name} path={legalLinks[name].path} element={<LegalPage document={name} />} />
        ))}
        <Route path="admin/*" element={AdminRoutes ? <AdminRoutes /> : <NotFound />} />
        <Route path="demo" element={<DemoLayout />}>
          <Route index element={<Overview />} />
          <Route path="leads" element={<Leads />} />
          <Route path="leads/:leadId" element={<LeadDetail />} />
          <Route path="analytics" element={<Analytics />} />
          <Route path="knowledge" element={<DemoKnowledge />} />
          <Route path="automation" element={<Automation />} />
          <Route path="integrations" element={<Integrations />} />
          <Route path="settings" element={<Settings />} />
          <Route path="*" element={<NotFound demo />} />
        </Route>
        <Route path="*" element={<NotFound />} />
        </Routes>
      </Suspense>
    </ThemeProvider>
  </CookieConsentProvider>
}
