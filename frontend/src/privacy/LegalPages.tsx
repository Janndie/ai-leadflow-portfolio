import { ArrowLeft, ArrowUpRight, ShieldCheck } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Brand } from '../components/ui'
import { CookieSettingsButton } from './CookieConsent'
import { consentDocument, cookiePolicyVersion, legalEdition, legalLinks, operator, type LegalDocument } from './legalConfig'

export function SiteFooter() {
  return <footer className="lf-footer">
    <div className="site-container">
      <div className="lf-footer-brand">
        <Brand inverse />
        <p>Портфолио-демо обработки входящих заявок</p>
      </div>
      <nav aria-label="Продукт" className="lf-footer-product">
        <Link to="/demo">Демопанель <ArrowUpRight size={14} aria-hidden="true" /></Link>
        <Link to="/admin">Вход для команды <ArrowUpRight size={14} aria-hidden="true" /></Link>
      </nav>
      <nav aria-label="Приватность и документы" className="lf-footer-legal">
        <Link to="/privacy">Центр приватности</Link>
        <Link to={legalLinks.policy.path}>Политика обработки данных</Link>
        <Link to={legalLinks.consent.path}>Текст согласия</Link>
        <Link to={legalLinks.cookies.path}>Политика Cookie</Link>
        <Link to={legalLinks.terms.path}>{legalLinks.terms.label}</Link>
        <Link to={legalLinks.operator.path}>{legalLinks.operator.label}</Link>
        <CookieSettingsButton />
      </nav>
    </div>
  </footer>
}

export function PrivacyLayout({ children }: { children: ReactNode }) {
  return <div className="public-shell privacy-shell">
    <header className="privacy-bar"><div className="site-container"><Brand />
      <Link to="/" className="button button-outline"><ArrowLeft size={16} aria-hidden="true" />На главную</Link>
    </div></header>
    <main className="site-container privacy-main">{children}</main>
    <SiteFooter />
  </div>
}

function Policy() {
  return <>
    <h2>Оператор и область применения</h2>
    <p>Документ описывает портфолио-демо AI LeadFlow. Статус реквизитов и доступные способы связи указаны на странице <Link to={legalLinks.operator.path}>контактов оператора</Link>.</p>
    <h2>Какие данные обрабатываются</h2>
    <dl className="privacy-data">
      <div><dt>Тестовая заявка</dt><dd>В серверном режиме хранятся введённые имя, адрес электронной почты, телефон и компания, если указаны, описание, служебный номер заявки и отметка о согласии. Цель — проверить рассмотрение заявки и подготовку ответа. Для новой серверной формы отдельно фиксируется редакция согласия. В локальном режиме образцы остаются в браузере.</dd></div>
      <div><dt>Управление аккаунтом</dt><dd>Supabase Auth проверяет email и пароль при входе и выдаёт сессию. Сервер использует идентификатор аккаунта для проверки доступа. Правовое основание коммерческой обработки подлежит утверждению владельцем проекта.</dd></div>
      <div><dt>Настройки и обращения</dt><dd>В центре приватности учитываются выбор Cookie, обращения пользователя, решения ответственного и история изменений. Обращения обрабатываются для реализации прав субъекта. В браузере сохраняется выбор Cookie. Сохранение копии в аккаунте выполняется отдельно.</dd></div>
    </dl>
    <h2>Кому могут передаваться данные</h2>
    <p>В серверном сценарии PostgreSQL хранит заявки и поступившие обращения. n8n получает данные тестовой заявки для оркестрации. Сценарий использует Gemini для анализа, Bitrix24 для CRM, Telegram для согласования и Resend для тестовой отправки текста ответа. Эти интеграции относятся к заявкам, а обращения о приватности обрабатываются в административной панели.</p>
    <h2>Как защищаются данные</h2>
    <p>Доступ к обращениям ограничен конкретным аккаунтом или закрытым кодом заявки. Административные действия доступны сотрудникам с серверной ролью и фиксируются в журнале. Браузерные роли базы данных не имеют доступа к таблицам приватности. Передача данных в рабочем окружении использует HTTPS.</p>
    <h2>Хранение, изменение и удаление</h2>
    <p>{operator.retentionSchedule ?? 'Сроки хранения для коммерческого запуска ожидают согласования.'}</p>
    <p>В центре приватности можно запросить информацию о данных, исправление, прекращение обработки или удаление, а также отозвать согласие. Ответственный проверяет личность и основания перед выполнением обращения.</p>
    <p><Link to="/privacy">Открыть центр приватности</Link></p>
  </>
}

function CookiePolicy() {
  return <>
    <h2>Необходимые данные на устройстве</h2>
    <dl className="privacy-data">
      <div><dt><code>sb-…-auth-token</code></dt><dd>Сессия Supabase Auth в sessionStorage. Используется для защищённого доступа. При недоступном хранилище SDK работает с памятью страницы.</dd></div>
      <div><dt><code>ai-leadflow:lead-submission</code></dt><dd>Временный ключ повторной отправки и отпечаток формы в sessionStorage. Для гостевой заявки запись также содержит закрытый код на период отправки. При получении квитанции запись очищается.</dd></div>
      <div><dt><code>ai-leadflow:cookie-preferences</code></dt><dd>Выбор категорий и версия политики в localStorage. Действует до обновления выбора, смены версии или очистки хранилища.</dd></div>
    </dl>
    <h2>Дополнительные категории</h2>
    <p>Функциональное хранение сохраняет выбранную тему демопанели в localStorage под ключом <code>leadflow-theme</code>. При отзыве ключ удаляется. Аналитические и маркетинговые инструменты сейчас не подключены.</p>
    <p>Технологии этого приложения используют хранилище браузера. Собственные HTTP Cookie код приложения не устанавливает. Настройки можно изменить здесь и в подвале сайта.</p>
    <CookieSettingsButton />
  </>
}

function Operator() {
  const fields = [
    ['Имя или наименование оператора', operator.legalName],
    ['Регистрационный номер при наличии', operator.registrationNumber],
    ['ИНН при наличии', operator.taxNumber],
    ['Адрес оператора', operator.address],
    ['Контакт для обращений о персональных данных', operator.privacyContact],
  ].filter(([, value]) => value)
  return <>
    {fields.length > 0 && <dl className="privacy-data">{fields.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>}
    <p>Обращения по тестовой заявке можно создать в <Link to="/privacy">центре приватности</Link> с номером заявки и выданным кодом доступа.</p>
  </>
}

const documentBody: Record<LegalDocument, ReactNode> = {
  policy: <Policy />,
  consent: <><h2>{consentDocument.title}</h2><p>{consentDocument.text}</p><p><Link to="/privacy">Управление согласием</Link></p></>,
  cookies: <CookiePolicy />,
  terms: <>
    <h2>Назначение сервиса</h2>
    <p>AI LeadFlow демонстрирует приём, анализ и согласование заявок. Для проверки используйте вымышленные данные. Демо доступно без заключения коммерческого договора.</p>
    <h2>Рабочие аккаунты</h2>
    <p>Доступ к рабочим разделам предоставляется владельцем проекта. Берегите учётные данные и закрытые коды заявок. Условия коммерческого использования и реквизиты стороны договора подлежат заполнению до запуска.</p>
    <h2>Обращения</h2>
    <p>Запросы о данных доступны в <Link to="/privacy">центре приватности</Link>. Контакт оператора публикуется на <Link to={legalLinks.operator.path}>странице реквизитов</Link>.</p>
  </>,
  operator: <Operator />,
}

const editionDate = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long', timeZone: 'UTC' })

export function LegalPage({ document: name }: { document: LegalDocument }) {
  const version = name === 'cookies' ? cookiePolicyVersion : name === 'consent' ? consentDocument.documentVersion : legalEdition.version
  const publishedAt = name === 'consent' ? consentDocument.publishedAt : legalEdition.publishedAt
  return <PrivacyLayout>
    <div className="privacy-page-heading">
      <div className="icon-tile"><ShieldCheck size={23} aria-hidden="true" /></div>
      <h1>{legalLinks[name].label}</h1>
      <p>Редакция {version} · <time dateTime={publishedAt}>{editionDate.format(new Date(publishedAt))}</time></p>
    </div>
    <div className="privacy-document-layout">
      <article className="panel privacy-panel">
        {documentBody[name]}
      </article>
      <nav className="panel privacy-panel privacy-document-nav" aria-label="Юридические документы">
        {Object.values(legalLinks).map(link => <Link key={link.path} to={link.path} aria-current={link.path === legalLinks[name].path ? 'page' : undefined}>{link.label}</Link>)}
        <Link to="/privacy">Центр приватности</Link>
      </nav>
    </div>
  </PrivacyLayout>
}
