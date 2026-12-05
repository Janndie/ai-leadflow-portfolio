import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { KeyRound, ShieldCheck } from 'lucide-react'
import { Link } from 'react-router-dom'
import { AdminLoading, AdminTime } from '../components/adminUi'
import { isDemoMode } from '../services/config'
import { supabaseAuth } from '../services/supabaseAuth'
import { CookieSettingsButton, useCookieConsent } from './CookieConsent'
import { categories, cookieCategories } from './cookiePreferences'
import { PrivacyLayout } from './LegalPages'
import { cookiePolicyVersion, legalLinks } from './legalConfig'
import {
  guestInput, pageSize, privacyApi, statusLabels, typeLabels, type Consent, type Credentials,
  type NewRequestType, type PrivacyRequest,
} from './privacyApi'

const requestActions: NewRequestType[] = ['access', 'correction', 'restriction', 'erasure']
const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Повторите попытку позже.'

export function PrivacyPagination({ offset, count, onChange }: { offset: number; count: number; onChange: (offset: number) => void }) {
  if (!offset && count < pageSize) return null
  return <div className="privacy-actions">
    <button className="button button-outline" type="button" disabled={!offset} onClick={() => onChange(offset - pageSize)}>Назад</button>
    <span>Страница {1 + offset / pageSize}</span>
    <button className="button button-outline" type="button" disabled={count < pageSize || offset >= 10_000} onClick={() => onChange(offset + pageSize)}>Далее</button>
  </div>
}

export function ConsentHistory({ items, action }: { items: Consent[]; action?: (item: Consent) => ReactNode }) {
  if (!items.length) return <p>Записей о согласиях пока нет.</p>
  return <ul className="privacy-list">{items.map(item => <li key={item.id}>
    <div className="privacy-heading">
      <strong>Рассмотрение тестовой заявки</strong>
      <span className={`status-badge ${item.status === 'active' ? 'status-qualified' : ''}`}>{item.status === 'active' ? 'Действует' : 'Отозвано'}</span>
    </div>
    <p>Получено <AdminTime value={item.grantedAt} />{item.withdrawnAt && <> · Отозвано <AdminTime value={item.withdrawnAt} /></>}</p>
    <p>Заявка <code>{item.leadId}</code></p>
    {item.withdrawalReason && <p className="privacy-response">{item.withdrawalReason}</p>}
    <details><summary>Текст согласия · документ {item.documentVersion}, текст {item.textVersion}</summary>
      <h3>{item.title}</h3><p>Дата редакции <time dateTime={item.publishedAt}>{item.publishedAt}</time></p><p>{item.text}</p>
    </details>
    {action?.(item)}
  </li>)}</ul>
}

function RequestHistory({ items }: { items: PrivacyRequest[] }) {
  if (!items.length) return <p>Вы пока не отправляли обращения.</p>
  return <ul className="privacy-list">{items.map(item => <li key={item.id}>
    <div className="privacy-heading"><strong>{typeLabels[item.type]}</strong><span className="status-badge">{statusLabels[item.status]}</span></div>
    <p>Номер <code>{item.id}</code></p>
    <p>Создано <AdminTime value={item.createdAt} />{item.completedAt && <> · Завершено <AdminTime value={item.completedAt} /></>}</p>
    {item.rejectionReason && <p className="privacy-response">Основание отказа — {item.rejectionReason}</p>}
    {item.response && <p className="privacy-response">Ответ сотрудника — {item.response}</p>}
  </li>)}</ul>
}

function RequestForm({ credentials, onCreated }: { credentials: Credentials; onCreated: () => void }) {
  const [type, setType] = useState<NewRequestType>('access')
  const [details, setDetails] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const attempt = useRef<{ body: string; id: string } | undefined>(undefined)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    setError('')
    setSuccess('')
    setPending(true)
    try {
      const body = JSON.stringify([type, details.trim()])
      if (attempt.current?.body !== body) attempt.current = { body, id: crypto.randomUUID() }
      const item = await privacyApi.create(credentials, type, details.trim(), attempt.current.id)
      attempt.current = undefined
      setSuccess(`Обращение принято. Номер ${item.id}.`)
      setDetails('')
      onCreated()
    } catch (error) {
      setError(errorMessage(error))
    } finally { setPending(false) }
  }

  return <section className="panel privacy-panel">
    <h2>Запрос о персональных данных</h2>
    <p>Ответственный сначала проверит личность и основания для выполнения запроса. Для теста используйте вымышленные сведения. Документы и пароли в эту форму отправлять не нужно.</p>
    <form className="privacy-form" onSubmit={submit}>
      <label className="form-field">Тип запроса
        <select value={type} onChange={event => setType(event.target.value as NewRequestType)} disabled={pending}>
          {requestActions.map(value => <option key={value} value={value}>{typeLabels[value]}</option>)}
        </select>
      </label>
      <label className="form-field">{type === 'correction' ? 'Что нужно исправить' : 'Дополнительная информация'}
        <textarea value={details} onChange={event => setDetails(event.target.value)} rows={3} maxLength={2000}
          readOnly={pending} required={type === 'correction'} />
      </label>
      <button className="button button-primary" disabled={pending} type="submit">{pending ? 'Отправляем…' : 'Отправить обращение'}</button>
    </form>
    {error && <p className="admin-inline-error" role="alert">{error}</p>}
    {success && <p role="status">{success}</p>}
  </section>
}

function PrivateHistory({ credentials, onExit }: { credentials: Credentials; onExit: () => void }) {
  const [attempt, setAttempt] = useState(0)
  const [requestOffset, setRequestOffset] = useState(0)
  const [consentOffset, setConsentOffset] = useState(0)
  const [consents, setConsents] = useState<Consent[]>()
  const [requests, setRequests] = useState<PrivacyRequest[]>()
  const [confirm, setConfirm] = useState<string>()
  const [checking, setChecking] = useState(false)
  const [actionError, setActionError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [requestError, setRequestError] = useState('')
  const refresh = () => setAttempt(value => value + 1)

  useEffect(() => {
    const controller = new AbortController()
    privacyApi.consents(credentials, consentOffset, controller.signal).then(result => {
      if (!controller.signal.aborted) { setConsents(result.items); setLoadError('') }
    }).catch(error => {
      if (!controller.signal.aborted) { setConsents(undefined); setLoadError(errorMessage(error)) }
    })
    return () => controller.abort()
  }, [credentials, consentOffset, attempt])

  useEffect(() => {
    const controller = new AbortController()
    privacyApi.requests(credentials, requestOffset, controller.signal).then(result => {
      if (!controller.signal.aborted) { setRequests(result.items); setRequestError('') }
    }).catch(error => {
      if (!controller.signal.aborted) { setRequests(undefined); setRequestError(errorMessage(error)) }
    })
    return () => controller.abort()
  }, [credentials, requestOffset, attempt])

  async function withdraw(id: string) {
    if (checking) return
    setChecking(true)
    setActionError('')
    try {
      await privacyApi.withdraw(credentials, id)
      setConfirm(undefined)
      setRequests(undefined)
      setRequestOffset(0)
      refresh()
    } catch (error) {
      setActionError(errorMessage(error))
    } finally { setChecking(false) }
  }

  return <>
    <div className="privacy-heading"><p>{'token' in credentials ? 'Вы вошли в аккаунт.' : <>Доступ по коду заявки <code>{credentials.leadId}</code>.</>}</p>
      <button className="button button-outline" type="button" onClick={onExit}>{'token' in credentials ? 'Выйти' : 'Закрыть доступ'}</button>
    </div>
    <section className="panel privacy-panel">
      <h2>Мои согласия</h2>
      {loadError ? <><p className="admin-inline-error" role="alert">{loadError}</p><button className="button button-outline" onClick={refresh}>Повторить</button></>
        : consents ? <>
          <ConsentHistory items={consents} action={item => item.status === 'active' && (confirm !== item.id
            ? <button className="button button-outline" type="button" disabled={checking} onClick={() => { setConfirm(item.id); setActionError('') }}>Отозвать согласие</button>
            : <div className="privacy-confirm">
              <p>Отзыв остановит новые отправки заявки на анализ и тестовую отправку ответа. Ответственный проверит, где ещё нужно прекратить обработку.</p>
              <div className="privacy-actions">
                <button className="button button-primary" type="button" disabled={checking} onClick={() => void withdraw(item.id)}>{checking ? 'Отзываем…' : 'Подтвердить отзыв'}</button>
                <button className="button button-outline" type="button" disabled={checking} onClick={() => setConfirm(undefined)}>Отмена</button>
              </div>
              {actionError && <p className="admin-inline-error" role="alert">{actionError}</p>}
            </div>)} />
          <PrivacyPagination offset={consentOffset} count={consents.length} onChange={value => { setConsents(undefined); setConsentOffset(value) }} />
        </> : <AdminLoading label="Загрузка согласий…" />}
    </section>
    {consents && <RequestForm credentials={credentials} onCreated={() => { setRequestOffset(0); refresh() }} />}
    <section className="panel privacy-panel">
      <h2>История обращений</h2>
      {requestError ? <><p className="admin-inline-error" role="alert">{requestError}</p><button className="button button-outline" onClick={refresh}>Повторить</button></>
        : requests ? <><RequestHistory items={requests} /><PrivacyPagination offset={requestOffset} count={requests.length} onChange={value => { setRequests(undefined); setRequestOffset(value) }} /></>
          : <AdminLoading label="Загрузка истории…" />}
    </section>
  </>
}

function CookieSection({ token }: { token: string | null }) {
  const { preference } = useCookieConsent()
  const [saved, setSaved] = useState<{ token: string; updatedAt?: string; policyVersion?: string }>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (!token) return
    const controller = new AbortController()
    privacyApi.preference(token, controller.signal).then(({ preference }) => {
      if (!controller.signal.aborted) setSaved({ token, updatedAt: preference?.updatedAt, policyVersion: preference?.policyVersion })
    }).catch(error => {
      if (!controller.signal.aborted) setError(errorMessage(error))
    })
    return () => controller.abort()
  }, [token])

  async function save() {
    if (!token || !preference || pending) return
    setError('')
    setNotice('')
    setPending(true)
    try {
      const result = await privacyApi.savePreference(token, preference)
      setSaved({ token, updatedAt: result.preference?.updatedAt, policyVersion: result.preference?.policyVersion })
      setNotice('Выбор сохранён в аккаунте.')
    } catch (error) { setError(errorMessage(error)) }
    finally { setPending(false) }
  }

  return <section className="panel privacy-panel">
    <h2>Настройки Cookie</h2>
    <p>{preference ? 'Настройки для этого браузера.' : 'Выбор ещё не сделан. Действуют только необходимые технологии.'}</p>
    <dl className="privacy-data privacy-cookie-state">
      <div><dt>Необходимые</dt><dd>Включены</dd></div>
      {categories.map(category => <div key={category}><dt>{cookieCategories[category].label}</dt><dd>{preference?.[category] ? 'Разрешены' : 'Выключены'}</dd></div>)}
    </dl>
    <div className="privacy-actions"><CookieSettingsButton /><Link to={legalLinks.cookies.path}>Политика Cookie</Link></div>
    {token && <div className="privacy-account-pref">
      <h3>Копия выбора в аккаунте</h3>
      <p>Копия сохраняется по вашему запросу. Каждый браузер использует собственные настройки.</p>
      {saved?.token === token && saved.updatedAt && <p>Последняя запись <AdminTime value={saved.updatedAt} />{saved.policyVersion !== cookiePolicyVersion && ' · Предыдущая редакция политики'}</p>}
      <button className="button button-outline" disabled={!preference || pending} onClick={() => void save()}>{pending ? 'Сохраняем…' : 'Сохранить текущий выбор в аккаунте'}</button>
      {notice && <p role="status">{notice}</p>}
      {error && <p className="admin-inline-error" role="alert">{error}</p>}
    </div>}
  </section>
}

export default function PrivacyCenter() {
  const [session, setSession] = useState<{ token: string; id: string } | null>(null)
  const [guest, setGuest] = useState<{ leadId: string; code: string }>()
  const [replacement, setReplacement] = useState<string>()
  const [rotating, setRotating] = useState(false)
  const [logError, setLogError] = useState('')
  const [signingIn, setSigningIn] = useState(false)
  const credentials = useMemo(() => guest ?? (session && { token: session.token }), [guest, session])

  useEffect(() => {
    if (!supabaseAuth) return
    const { data: { subscription } } = supabaseAuth.onAuthStateChange((_event, session) => {
      setSession(session ? { token: session.access_token, id: session.user.id } : null)
    })
    return () => subscription.unsubscribe()
  }, [])

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabaseAuth || signingIn) return
    const form = event.currentTarget
    const fields = new FormData(form)
    setLogError('')
    setSigningIn(true)
    try {
      const { data, error } = await supabaseAuth.signInWithPassword({
        email: String(fields.get('email') ?? '').trim(), password: String(fields.get('password') ?? ''),
      })
      if (error || !data.session) {
        setLogError(error?.status === 429 ? 'Слишком много попыток. Попробуйте позже.' : 'Войти не удалось. Проверьте email и пароль.')
      }
      form.reset()
    } catch { setLogError('Служба входа временно недоступна.') }
    finally { setSigningIn(false) }
  }

  function useGuest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const result = guestInput.safeParse({
      leadId: String(fields.get('leadId') ?? '').trim().toLowerCase(),
      code: String(fields.get('code') ?? '').trim().toLowerCase(),
    })
    if (!result.success) return setLogError('Укажите номер заявки и 64-символьный код из квитанции.')
    setLogError('')
    setGuest(result.data)
  }

  async function rotateGuestCode() {
    if (!guest || rotating) return
    const next = replacement ?? Array.from(crypto.getRandomValues(new Uint8Array(32)),
      value => value.toString(16).padStart(2, '0')).join('')
    setReplacement(next)
    setRotating(true)
    setLogError('')
    try {
      await privacyApi.rotateGuestCode(guest, next)
      setGuest({ leadId: guest.leadId, code: next })
    } catch {
      setLogError('Ответ о замене кода не получен. Сохраните новый код и проверьте его отдельным входом.')
    } finally {
      setRotating(false)
    }
  }

  async function exit() {
    if (guest) {
      setGuest(undefined)
      setReplacement(undefined)
      return
    }
    try {
      const result = await supabaseAuth?.signOut({ scope: 'local' })
      if (result?.error) throw result.error
      setSession(null)
    } catch { setLogError('Не удалось выйти из аккаунта. Попробуйте ещё раз.') }
  }

  return <PrivacyLayout>
    <div className="privacy-page-heading">
      <span className="icon-tile"><ShieldCheck size={23} aria-hidden="true" /></span>
      <h1>Центр приватности</h1>
      <p>Управляйте согласиями, отправляйте обращения о данных и меняйте настройки браузера.</p>
    </div>
    {logError && <p className="admin-inline-error" role="alert">{logError}</p>}
    <div className="privacy-center-grid">
      <div className="privacy-stack">
        {isDemoMode ? <section className="panel privacy-panel">
          <h2>Демонстрационный режим</h2>
          <p>Локально доступны настройки браузера. Доступ к заявкам и обращениям о данных отключён.</p>
        </section> : credentials ? <>
          {guest && <section className="panel privacy-panel">
            <h2>Код гостевого доступа</h2>
            <p>Код действует 30 дней. После замены доступ по прежнему коду закроется.</p>
            {replacement && <label className="form-field">
              Сохраните новый код
              <input value={replacement} readOnly autoComplete="off" />
            </label>}
            <button className="button button-outline" type="button" disabled={rotating || guest.code === replacement}
              onClick={() => void rotateGuestCode()}>Заменить код</button>
          </section>}
          <PrivateHistory key={guest ? `guest:${guest.leadId}` : session?.id} credentials={credentials} onExit={() => void exit()} />
        </>
          : <>
            <section className="panel privacy-panel">
              <div className="privacy-heading"><h2>Доступ по номеру заявки</h2><KeyRound aria-hidden="true" size={19} /></div>
              <p>Введите номер и закрытый код из квитанции тестовой заявки.</p>
              <form className="privacy-form" onSubmit={useGuest} method="post">
                <label className="form-field">Номер заявки<input name="leadId" required maxLength={36} autoComplete="off" /></label>
                <label className="form-field">Код доступа<input name="code" type="password" required minLength={64} maxLength={64} autoComplete="off" /></label>
                <button className="button button-primary" type="submit">Открыть доступ</button>
              </form>
              <p className="privacy-secondary">Для заявок без кода и официальных обращений смотрите <Link to={legalLinks.operator.path}>контакты оператора</Link>.</p>
            </section>
            {supabaseAuth && <section className="panel privacy-panel">
              <h2>Вход в существующий аккаунт</h2>
              <p>Используйте тот же аккаунт, с которым отправляли заявку. <Link to={legalLinks.policy.path} target="_blank" rel="noopener noreferrer">Политика обработки данных</Link>.</p>
              <form className="privacy-form" onSubmit={signIn} method="post">
                <label className="form-field">Email<input name="email" type="email" required autoComplete="username" /></label>
                <label className="form-field">Пароль<input name="password" type="password" required autoComplete="current-password" /></label>
                <button className="button button-outline" type="submit" disabled={signingIn}>{signingIn ? 'Входим…' : 'Войти'}</button>
              </form>
            </section>}
          </>}
      </div>
      <CookieSection key={session?.id ?? 'guest'} token={session?.token ?? null} />
    </div>
  </PrivacyLayout>
}
