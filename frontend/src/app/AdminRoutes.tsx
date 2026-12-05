import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Activity, ArrowUpRight, BookOpen, GalleryVerticalEnd, Inbox, LogOut, ShieldCheck } from 'lucide-react'
import { Link, Navigate, NavLink, Outlet, Route, Routes, useLocation } from 'react-router-dom'
import { AdminLoading, AdminNotice } from '../components/adminUi'
import { WorkspaceShell } from '../components/WorkspaceShell'
import AdminLeadDetail from '../pages/AdminLeadDetail'
import AdminLogin from '../pages/AdminLogin'
import AdminMonitoring from '../pages/AdminMonitoring'
import AdminPanel from '../pages/AdminPanel'
import AdminKnowledge, { AdminKnowledgeNew, AdminKnowledgeDetail } from '../pages/AdminKnowledge'
import AdminKnowledgePlayground from '../pages/AdminKnowledgePlayground'
import AdminKnowledgeTestLead from '../pages/AdminKnowledgeTestLead'
import AdminKnowledgeAnalytics from '../pages/AdminKnowledgeAnalytics'
import { AdminPrivacy, AdminPrivacyDetail } from '../privacy/AdminPrivacy'
import { createAdminApi, isAccessDenied, type AdminApiError } from '../services/adminApi'
import { supabaseAuth } from '../services/supabaseAuth'
import { initialAdminListControls, type AdminContext } from './adminContext'
import '../styles/admin.css'

const adminApi = createAdminApi(async () => {
  if (!supabaseAuth) return null
  const { data, error } = await supabaseAuth.getSession()
  if (error) throw error
  return data.session?.access_token ?? null
})

function AdminMfa({ logout }: { logout: () => void }) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabaseAuth || pending) return
    const code = String(new FormData(event.currentTarget).get('code') ?? '')
    setPending(true)
    setError('')
    try {
      const { data, error: factorError } = await supabaseAuth.mfa.listFactors()
      if (factorError) throw factorError
      const factor = data.totp[0]
      if (!factor) {
        setError('Для администратора нужно настроить подтверждённый TOTP-фактор в закрытом контуре.')
        return
      }
      const { error: verifyError } = await supabaseAuth.mfa.challengeAndVerify({ factorId: factor.id, code })
      if (verifyError) setError('Код не принят. Проверьте код в приложении и попробуйте ещё раз.')
    } catch {
      setError('Не удалось проверить второй фактор. Повторите попытку.')
    } finally {
      setPending(false)
    }
  }

  return <main className="admin-centered">
    <AdminNotice title="Подтвердите вход" detail="Введите шестизначный код из приложения-аутентификатора.">
      <form className="admin-login-form" onSubmit={verify}>
        <label htmlFor="admin-totp">Одноразовый код</label>
        <input id="admin-totp" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required />
        {error && <p role="alert">{error}</p>}
        <button className="button button-primary" disabled={pending}>Подтвердить</button>
        <button className="button button-outline" type="button" onClick={logout}>Выйти</button>
      </form>
    </AdminNotice>
  </main>
}

function AdminWorkspace({ token, logout }: { token: string; logout: () => void }) {
  const [access, setAccess] = useState<{ token: string; error: AdminApiError | null }>()
  const [attempt, setAttempt] = useState(0)
  const [controls, setControls] = useState(initialAdminListControls)
  const onAccessDenied = useCallback((error: AdminApiError) => setAccess({ token, error }), [token])
  const location = useLocation()

  const privacy = /^\/admin\/privacy(?:\/|$)/i.test(location.pathname)
  const knowledge = /^\/admin\/knowledge(?:\/|$)/i.test(location.pathname)
  const monitoring = /^\/admin\/monitoring\/?$/i.test(location.pathname)
  const details = /^\/admin\/leads\//i.test(location.pathname)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    adminApi.checkAccess(token, signal).then(() => {
      if (!signal.aborted) setAccess({ token, error: null })
    }).catch((error: AdminApiError) => {
      if (!signal.aborted) onAccessDenied(error)
    })
    return () => controller.abort()
  }, [token, attempt, onAccessDenied])

  const current = access?.token === token ? access : null
  const failure = current?.error
  if (failure?.kind === 'mfa-required') return <AdminMfa logout={logout} />
  const context: AdminContext = { api: adminApi, token, onAccessDenied, controls, setControls }

  function navigation(close?: () => void) {
    return <>
      <nav aria-label="Административная панель">
        <NavLink to="/admin" end onClick={close} aria-current={details ? 'location' : undefined} className={details ? 'admin-link-current' : undefined}>
          <Inbox size={18} aria-hidden="true" />Заявки
        </NavLink>
        <NavLink to="/admin/knowledge" onClick={close}><BookOpen size={18} aria-hidden="true" />База знаний</NavLink>
        <NavLink to="/admin/privacy" onClick={close}><ShieldCheck size={18} aria-hidden="true" />Приватность</NavLink>
        <NavLink to="/admin/monitoring" onClick={close}><Activity size={18} aria-hidden="true" />Мониторинг</NavLink>
      </nav>
      <div className="workspace-nav-footer">
        <Link to="/demo" onClick={close}><ArrowUpRight size={17} aria-hidden="true" />Демопанель</Link>
        <Link to="/" onClick={close}><GalleryVerticalEnd size={17} aria-hidden="true" />На главную</Link>
      </div>
    </>
  }

  return <WorkspaceShell contentId="admin-content" label="Администрирование" navigation={navigation}
    breadcrumb={<nav className="workspace-breadcrumb" aria-label="Путь к странице">
      {details ? <><Link to="/admin">Заявки</Link><span aria-hidden="true">/</span><strong aria-current="page">Карточка</strong></>
        : <strong aria-current="page">{knowledge ? 'База знаний' : privacy ? 'Приватность' : monitoring ? 'Мониторинг' : 'Заявки'}</strong>}
    </nav>}
    actions={<button className="button button-outline" type="button" onClick={logout}><LogOut size={16} aria-hidden="true" />Выйти</button>}>
    {!current ? <AdminLoading label="Проверка прав администратора…" />
      : failure ? <AdminNotice title={isAccessDenied(failure) ? 'Доступ к админке закрыт' : 'Не удалось проверить доступ'} detail={failure.message} kind="error">
        {isAccessDenied(failure)
          ? <button className="button button-outline" type="button" onClick={logout}>Выйти из аккаунта</button>
          : <button className="button button-outline" type="button" onClick={() => { setAccess(undefined); setAttempt(value => value + 1) }}>Повторить</button>}
      </AdminNotice>
      : <Outlet context={context} />}
  </WorkspaceShell>
}

const adminDestination = (value: unknown) => typeof value === 'string' && /^\/admin(?:\/(?:monitoring|knowledge(?:\/[^/?#]+)?|privacy(?:\/[^/?#]+)?|leads\/[^/?#]+))?\/?$/i.test(value) ? value : '/admin'

export default function AdminRoutes() {
  const [token, setToken] = useState<string | null | undefined>(supabaseAuth ? undefined : null)
  const [signOut, setSignOut] = useState<'pending' | 'failed' | null>(null)
  const location = useLocation()

  useEffect(() => {
    if (!supabaseAuth) return
    const { data: { subscription } } = supabaseAuth.onAuthStateChange((_event, session) => {
      setToken(session?.access_token ?? null)
    })
    return () => subscription.unsubscribe()
  }, [])

  async function logout() {
    if (!supabaseAuth || signOut === 'pending') return
    setSignOut('pending')
    try {
      const { error } = await supabaseAuth.signOut({ scope: 'local' })
      if (error) throw error
      setToken(null)
      setSignOut(null)
    } catch {
      setSignOut('failed')
    }
  }

  return <div className="admin-shell">
    {token === undefined || signOut === 'pending' ? <main className="admin-centered">
      <AdminLoading label={signOut ? 'Выход из аккаунта…' : 'Проверка сессии…'} />
    </main> : signOut === 'failed' ? <main className="admin-centered">
      <AdminNotice title="Не удалось выйти из аккаунта" detail="Проверьте соединение и повторите попытку." kind="error">
        <button className="button button-outline" type="button" onClick={logout}>Повторить выход</button>
      </AdminNotice>
    </main> : <Routes>
      <Route path="login" element={token ? <Navigate to={adminDestination(location.state?.from)} replace /> : <AdminLogin />} />
      <Route element={token ? <AdminWorkspace token={token} logout={logout} /> : <Navigate to="/admin/login" state={{ from: location.pathname }} replace />}>
        <Route index element={<AdminPanel />} />
        <Route path="leads/:id" element={<AdminLeadDetail />} />
        <Route path="knowledge" element={<AdminKnowledge />} />
        <Route path="knowledge/playground" element={<AdminKnowledgePlayground />} />
        <Route path="knowledge/test-lead" element={<AdminKnowledgeTestLead />} />
        <Route path="knowledge/analytics" element={<AdminKnowledgeAnalytics />} />
        <Route path="knowledge/new" element={<AdminKnowledgeNew />} />
        <Route path="knowledge/:id" element={<AdminKnowledgeDetail />} />
        <Route path="monitoring" element={<AdminMonitoring />} />
        <Route path="privacy" element={<AdminPrivacy />} />
        <Route path="privacy/:id" element={<AdminPrivacyDetail />} />
        <Route path="*" element={<AdminNotice title="Страница не найдена" detail="Проверьте адрес или вернитесь к списку заявок."><Link className="button button-outline" to="/admin">К заявкам</Link></AdminNotice>} />
      </Route>
    </Routes>}
  </div>
}
