import { createContext, use, useEffect, useRef, useState, type ReactNode } from 'react'
import { Cookie, X } from 'lucide-react'
import { Link } from 'react-router-dom'
import {
  acceptOptional, categories, cookieCategories, cookieStorageKey, createCookieManager,
  readPreference, rejectOptional, savePreference, themeStorageKey,
  type OptionalCookies, type StoredPreference,
} from './cookiePreferences'
import { legalLinks } from './legalConfig'

type ConsentContext = {
  preference: StoredPreference | null
  openSettings: () => void
}

const CookieContext = createContext<ConsentContext | null>(null)
const applyIntegrations = createCookieManager()

export function useCookieConsent() {
  const context = use(CookieContext)
  if (!context) throw new Error('CookieConsentProvider is required')
  return context
}

function browserPreference() {
  try { return readPreference(window.localStorage) } catch { return null }
}

function applyPreference(preference: StoredPreference | null) {
  applyIntegrations(preference)
  if (!preference?.functional) {
    try { window.localStorage.removeItem(themeStorageKey) } catch { /* Consent remains available for the current page if storage is blocked. */ }
  }
}

export function CookieConsentProvider({ children }: { children: ReactNode }) {
  const [preference, setPreference] = useState(browserPreference)
  const [draft, setDraft] = useState<OptionalCookies>(rejectOptional)
  const [message, setMessage] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const banner = useRef<HTMLElement>(null)

  useEffect(() => {
    applyPreference(browserPreference())
    function onStorage(event: StorageEvent) {
      if (event.key !== cookieStorageKey && event.key !== null) return
      const value = browserPreference()
      applyPreference(value)
      setPreference(value)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  useEffect(() => {
    const element = banner.current
    if (!element) return
    const resize = new ResizeObserver(() => {
      document.documentElement.style.setProperty('--cookie-banner-height', `${element.offsetHeight + 20}px`)
    })
    resize.observe(element)
    return () => {
      resize.disconnect()
      document.documentElement.style.removeProperty('--cookie-banner-height')
    }
  }, [preference])

  function openSettings() {
    setDraft(preference ?? rejectOptional)
    dialog.current?.showModal()
  }

  function save(draft: OptionalCookies) {
    let saved: ReturnType<typeof savePreference>
    try { saved = savePreference(window.localStorage, draft) }
    catch { saved = savePreference({ setItem() { throw new Error() } }, draft) }
    applyPreference(saved.preference)
    setPreference(saved.preference)
    setMessage(saved.persisted ? 'Настройки Cookie сохранены.' : 'Настройки действуют до закрытия страницы. Хранилище браузера недоступно.')
    const active = document.activeElement
    const fromBanner = active instanceof HTMLElement && (Boolean(banner.current?.contains(active)) || Boolean(dialog.current?.open && banner.current))
    dialog.current?.close()
    if (fromBanner) requestAnimationFrame(() => document.getElementById('cookie-confirmation')?.focus())
  }

  return <CookieContext value={{ preference, openSettings }}>
    {children}
    {!preference && <section ref={banner} className="cookie-banner" aria-labelledby="cookie-banner-title">
      <span className="icon-tile"><Cookie size={21} aria-hidden="true" /></span>
      <div className="cookie-banner-copy">
        <h2 id="cookie-banner-title">Cookie и настройки браузера</h2>
        <p>Используем необходимые технологии для работы сервиса. Дополнительные включаются по вашему выбору. <Link to={legalLinks.cookies.path}>Политика Cookie</Link></p>
      </div>
      <div className="cookie-actions">
        <button type="button" className="button button-outline" onClick={() => save(acceptOptional)}>Принять все</button>
        <button type="button" className="button button-outline" onClick={() => save(rejectOptional)}>Отклонить необязательные</button>
        <button type="button" className="button button-outline" onClick={openSettings}>Настроить</button>
      </div>
    </section>}
    <dialog ref={dialog} className="privacy-dialog" aria-labelledby="cookie-title">
      <div className="privacy-heading">
        <h2 id="cookie-title">Настройки Cookie</h2>
        <button type="button" className="icon-button" autoFocus aria-label="Закрыть настройки Cookie" onClick={() => dialog.current?.close()}><X size={20} /></button>
      </div>
      <p>Выбор действует в этом браузере. Изменить его можно в любой момент.</p>
      <form onSubmit={event => { event.preventDefault(); save(draft) }}>
        <div className="cookie-options">
          <div className="cookie-option">
            <div><strong>Необходимые</strong><small>Защищают вход, предотвращают повторную отправку заявки и запоминают ваш выбор.</small></div>
            <span className="status-badge">Всегда активны</span>
          </div>
          {categories.map(category => <label className="cookie-option" key={category}>
            <span><strong>{cookieCategories[category].label}</strong><small>{cookieCategories[category].description}</small></span>
            <input type="checkbox" checked={draft[category]} onChange={event => setDraft({ ...draft, [category]: event.target.checked })} />
          </label>)}
        </div>
        <button className="button button-primary" type="submit">Сохранить выбор</button>
      </form>
    </dialog>
    <p id="cookie-confirmation" tabIndex={-1} role="status" className={message ? 'cookie-confirmation' : 'sr-only'} onBlur={() => setMessage('')}>{message}</p>
  </CookieContext>
}

export function CookieSettingsButton() {
  const { openSettings } = useCookieConsent()
  return <button className="privacy-text-button" type="button" onClick={openSettings}>Настройки Cookie</button>
}
