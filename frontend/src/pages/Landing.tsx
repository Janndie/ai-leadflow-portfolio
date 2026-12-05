import { isDemoMode } from '../services/config'
import { useEffect, useRef, useState } from 'react'
import { ArrowRight, ArrowUpRight, Building2, Check, FileText, Layers3, Menu, Moon, ScanEye, Sparkles, ChevronDown, Sun, X } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import { LeadForm } from '../components/LeadForm'
import { Brand } from '../components/ui'
import { integrations } from '../data/integrations'
import { SiteFooter } from '../privacy/LegalPages'
import { useTheme, type Theme } from '../app/ThemeContext'

const navigation = [
  { id: 'features', text: 'Возможности' },
  { id: 'workflow', text: 'Как работает' },
  { id: 'integrations', text: 'Интеграции' },
  { id: 'faq', text: 'FAQ' },
]

const capabilities = [
  { icon: Layers3, title: 'Все заявки в одном списке', description: 'Откройте обращение и посмотрите статус, исходный текст и историю обработки.' },
  { icon: Sparkles, title: 'Понятный порядок разбора', description: 'Gemini предлагает категорию и приоритет, чтобы команда видела, с каких обращений начать.' },
  { icon: ScanEye, title: 'Контроль ответа у команды', description: 'RAG находит сведения в базе знаний. Менеджер проверяет источники, редактирует и согласует ответ.' },
]

const workflow = [
  { icon: FileText, title: 'Клиент оставляет заявку', description: 'Обращение с сайта попадает в очередь на обработку.' },
  { icon: Sparkles, title: 'AI разбирает запрос', description: 'Gemini классифицирует заявку. Гибридный поиск находит источники для черновика ответа.' },
  { icon: ScanEye, title: 'Менеджер принимает решение', description: 'Менеджер проверяет черновик и при необходимости вносит правки.' },
  { icon: Layers3, title: 'Команда видит результат', description: 'Решение сохраняется в истории, а тестовая сделка синхронизируется с CRM.' },
]

const questions = [
  { question: 'Нужен ли аккаунт, чтобы открыть демопанель?', answer: 'Демопанель открывается без входа. В ней можно посмотреть карточки, отфильтровать заявки и попробовать ручную проверку на вымышленных примерах.' },
  { question: 'Что можно проверить в сценарии автоматизации?', answer: 'В демопанели можно запустить пошаговую симуляцию обработки, в том числе сценарий со сбоем. Внешние сервисы в этой симуляции не вызываются.' },
  { question: 'Кто принимает решение по ответу?', answer: 'Черновик формируется из подтверждённых источников базы знаний. При недостатке сведений запрашивается уточнение. Решение принимает менеджер.' },
  { question: 'Какие данные вводить в тестовую форму?', answer: 'Используйте вымышленные имя, контакты, компанию и описание. В локальном режиме готовый пример можно подставить кнопкой в форме.' },
]

const integrationExamples = {
  gemini: { title: 'Квалифицирует обращение', example: [['Категория', 'Интеграция CRM'], ['Оценка', '91 / 100'], ['Приоритет', 'Высокий']] },
  n8n: { title: 'Запускает обработку', example: [['Событие', 'Новая заявка'], ['Этап', 'Квалификация'], ['Результат', 'Анализ сохранён']] },
  bitrix: { title: 'Передаёт заявку в CRM', example: [['Компания', 'Вектор'], ['История', 'Запрос с сайта'], ['Результат', 'Сделка создана']] },
  telegram: { title: 'Согласует ответ с менеджером', example: [['Событие', 'Черновик готов'], ['Действие', 'Правка подтверждена'], ['Решение', 'Одобрено']] },
}
const landingIntegrations = integrations.flatMap(integration => {
  const { id } = integration
  if (id === 'supabase' || id === 'resend') return []
  return [{ ...integration, ...integrationExamples[id] }]
})

function PublicHeader({ theme, toggleTheme }: { theme: Theme; toggleTheme: () => void }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  return <header className="lf-header">
    <div className="site-container lf-nav" onKeyDown={event => {
      if (event.key === 'Escape' && open) {
        setOpen(false)
        trigger.current?.focus()
      }
    }}>
      <Brand />
      <nav id="lf-navigation" className={open ? 'lf-links is-open' : 'lf-links'} aria-label="Основная навигация">
        {navigation.map(item => <a key={item.id} href={`#${item.id}`} onClick={() => {
          if (open) document.getElementById(item.id)?.focus({ preventScroll: true })
          setOpen(false)
        }}>{item.text}</a>)}
        {!isDemoMode && <Link className="lf-nav-login button button-outline" to="/admin">Вход для команды <ArrowUpRight size={15} aria-hidden="true" /></Link>}
      </nav>
      <div className="lf-header-actions">
        <button className="icon-button lf-theme-toggle" type="button" onClick={toggleTheme}
          aria-label={theme === 'light' ? 'Включить тёмную тему' : 'Включить светлую тему'}
          title={theme === 'light' ? 'Включить тёмную тему' : 'Включить светлую тему'} aria-pressed={theme === 'dark'}>
          {theme === 'light' ? <Moon size={18} aria-hidden="true" /> : <Sun size={18} aria-hidden="true" />}
        </button>
        <button ref={trigger} className="icon-button lf-menu-toggle" type="button" aria-expanded={open} aria-controls="lf-navigation"
          aria-label={open ? 'Закрыть меню' : 'Открыть меню'} onClick={() => setOpen(value => !value)}>
          {open ? <X size={22} /> : <Menu size={22} />}
        </button>
      </div>
    </div>
  </header>
}

function HeroPreview() {
  return <div className="lf-preview-frame">
    <figure className="lf-process-preview">
      <figcaption><span>Карточка заявки</span><span className="lf-preview-caption">Пример из демо</span></figcaption>
      <div className="lf-preview-client">
        <span className="lf-preview-icon"><Building2 size={20} aria-hidden="true" /></span>
        <div><strong>Компания «Пик Вектор»</strong><span>Заявка из Telegram</span></div>
        <span className="lf-preview-status">На проверке</span>
      </div>
      <blockquote>«Нужно связать сайт и CRM. Какую часть настроек придётся менять у нас?»</blockquote>
      <div className="lf-preview-analysis">
        <div className="lf-preview-category">
          <span><Sparkles size={16} aria-hidden="true" /> Анализ Gemini</span>
          <strong>Интеграции</strong>
          <span className="lf-preview-priority">Средний приоритет</span>
        </div>
        <div className="lf-preview-result">
          <div className="lf-preview-score"><strong>78</strong><span> / 100</span></div>
          <div className="lf-preview-track" aria-hidden="true"><span /></div>
          <span>Оценка заявки</span>
        </div>
      </div>
      <div className="lf-preview-next"><Check size={17} aria-hidden="true" /><div><span>Следующий шаг</span><strong>Уточнить используемую CRM и список полей для синхронизации</strong></div></div>
    </figure>
  </div>
}

function IntegrationExplorer() {
  const [active, setActive] = useState(0)
  const item = landingIntegrations[active]
  const tabs = useRef<Array<HTMLButtonElement | null>>([])

  return <div className="lf-integration-console">
    <div className="lf-tab-list" role="tablist" aria-label="Сервисы обработки" onKeyDown={event => {
      const next = event.key === 'ArrowRight' ? (active + 1) % landingIntegrations.length
        : event.key === 'ArrowLeft' ? (active + landingIntegrations.length - 1) % landingIntegrations.length
        : event.key === 'Home' ? 0 : event.key === 'End' ? landingIntegrations.length - 1 : null
      if (next === null) return
      event.preventDefault()
      setActive(next)
      tabs.current[next]?.focus()
    }}>
      {landingIntegrations.map(({ name, icon: Icon }, index) => <button key={name} type="button" id={`lf-tab-${index}`}
        ref={element => { tabs.current[index] = element }} role="tab" aria-selected={index === active} aria-controls={`lf-integration-${index}`}
        tabIndex={index === active ? 0 : -1} onClick={() => setActive(index)}>
        <Icon size={17} aria-hidden="true" />{name}
      </button>)}
    </div>
    {landingIntegrations.map(({ name }, index) => <div key={name} id={`lf-integration-${index}`} role="tabpanel" aria-labelledby={`lf-tab-${index}`} hidden={index !== active} tabIndex={0}>
      {index === active && <div className="lf-integration-detail">
        <div>
          <h3>{item.title}</h3>
          <p>{item.detail}</p>
        </div>
        <div className="lf-integration-output">
          <p>Условный пример</p>
          <dl>{item.example.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
        </div>
      </div>}
    </div>)}
  </div>
}

export default function Landing() {
  const { theme, toggleTheme } = useTheme()
  const { hash } = useLocation()
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView()
  }, [hash])

  return <div className="public-shell lf-landing" data-theme={theme}>
    <a className="skip-link" href="#site-content">К содержанию</a>
    <PublicHeader theme={theme} toggleTheme={toggleTheme} />
    <main id="site-content" tabIndex={-1}>
      <section className="lf-hero" aria-labelledby="lf-hero-title">
        <div className="site-container lf-hero-grid">
          <div className="lf-hero-intro">
            <p className="lf-eyebrow">Автоматизация входящих заявок</p>
            <h1 id="lf-hero-title">У каждой заявки есть <em>следующий шаг</em></h1>
            <p className="lf-hero-description">AI LeadFlow принимает заявки, оценивает их с помощью Gemini и готовит ответы на основании базы знаний (RAG). Итоговое решение остаётся за менеджером.</p>
            <div className="lf-hero-actions">
              <Link className="button button-primary" to="/demo">Открыть демопанель <ArrowUpRight size={17} aria-hidden="true" /></Link>
              <a className="lf-hero-link" href="#request">Попробовать форму <ArrowRight size={17} aria-hidden="true" /></a>
            </div>
            <p className="lf-demo-note">Доступ без регистрации · Синтетические данные</p>
            <Link className="lf-inline-link" to="/demo/knowledge">Посмотреть RAG в действии <ArrowUpRight size={17} aria-hidden="true" /></Link>
          </div>
          <HeroPreview />
        </div>
      </section>

      <section className="site-container lf-section lf-features" id="features" tabIndex={-1}>
        <div className="lf-section-intro">
          <h2>Что получает команда</h2>
          <Link className="lf-inline-link" to="/demo/leads/LF-114">Посмотреть пример заявки <ArrowUpRight size={17} aria-hidden="true" /></Link>
        </div>
        <div className="lf-capabilities">{capabilities.map(({ icon: Icon, title, description }) => <article key={title}>
          <Icon size={24} strokeWidth={1.7} aria-hidden="true" />
          <div><h3>{title}</h3><p>{description}</p></div>
        </article>)}</div>
      </section>

      <section className="lf-workflow" id="workflow" tabIndex={-1}><div className="site-container lf-section">
        <div className="lf-section-heading"><h2>От обращения до решения</h2><Link className="lf-inline-link" to="/demo/automation">Открыть симуляцию <ArrowUpRight size={17} aria-hidden="true" /></Link></div>
        <ol className="lf-workflow-steps">{workflow.map(({ icon: Icon, title, description }, index) => <li key={title}>
          <div className="lf-workflow-mark"><span>{index + 1}</span><Icon size={19} strokeWidth={1.7} aria-hidden="true" /></div>
          <h3>{title}</h3><p>{description}</p>
        </li>)}</ol>
      </div></section>

      <section className="site-container lf-section lf-integrations" id="integrations" tabIndex={-1}>
        <div className="lf-section-intro"><h2>Интеграции по этапам</h2><p>Посмотрите, какую задачу выполняет каждый сервис в рабочем сценарии.</p></div>
        <IntegrationExplorer />
      </section>

      <section className="lf-faq" id="faq" tabIndex={-1} aria-labelledby="faq-title">
        <div className="site-container lf-section lf-faq-grid">
          <h2 id="faq-title">Частые вопросы</h2>
          <div className="lf-faq-list">
            {questions.map(({ question, answer }) => <details key={question}>
              <summary>{question}<ChevronDown size={20} aria-hidden="true" /></summary>
              <p>{answer}</p>
            </details>)}
          </div>
        </div>
      </section>

      <section className="lf-request" id="request" aria-labelledby="request-title"><div className="site-container lf-section lf-request-grid">
        <div className="lf-section-intro"><h2 id="request-title">Проверьте приём заявки</h2><p>Используйте вымышленные данные и пройдите путь клиента от заполнения формы до получения номера заявки.</p></div>
        <LeadForm labelledBy="request-title" />
      </div></section>
    </main>
    <SiteFooter />
  </div>
}
