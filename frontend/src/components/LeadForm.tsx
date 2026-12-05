import { lazy, Suspense, useRef, useState, type FormEvent } from 'react'
import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import { CheckCircle2, CircleAlert, FlaskConical, LoaderCircle, Send } from 'lucide-react'
import { Link } from 'react-router-dom'
import { emptyForm, leadFormFields, leadFormSchema, sampleForm, toLeadRequest, type LeadFormValues } from '../features/leadForm'
import { getLeadApi, isMockMode } from '../services/config'
import { ApiError, type LeadReceipt } from '../services/leadApi'
import { consentDocument, legalLinks } from '../privacy/legalConfig'
import { mockScenarios, type MockScenario } from '../services/mockLeadApi'

const connectedSample: LeadFormValues = {
  ...emptyForm,
  fullName: 'Тестовый клиент',
  email: 'lead@example.test',
  company: 'Демо-компания',
  message: 'Настроить автоматизацию входящих заявок',
}

const fields = [
  { name: 'fullName', label: 'Имя', type: 'text', maxLength: 100, required: true },
  { name: 'email', label: 'Email', type: 'email', maxLength: 254, required: true },
  { name: 'phone', label: 'Телефон', type: 'tel', maxLength: 30, required: false },
  { name: 'company', label: 'Компания', type: 'text', maxLength: 120, required: false },
] as const

const LocalRagLeadForm = import.meta.env.MODE === 'connected' ? lazy(() => import('./LocalRagLeadForm').then(module => ({ default: module.LocalRagLeadForm }))) : null

export function LeadForm(props: { labelledBy: string }) {
  const localRag = import.meta.env.MODE === 'connected' && import.meta.env.DEV && import.meta.env.VITE_RAG_WEBSITE_INTAKE === 'true' && ['127.0.0.1', 'localhost'].includes(window.location.hostname)
  return localRag && LocalRagLeadForm ? <Suspense fallback={<p role="status">Загрузка формы…</p>}><LocalRagLeadForm {...props} /></Suspense> : <StandardLeadForm {...props} />
}

function StandardLeadForm({ labelledBy }: { labelledBy: string }) {
  const [scenario, setScenario] = useState<MockScenario>('success')
  const [receipt, setReceipt] = useState<LeadReceipt>()
  const pending = useRef(false)
  const { register, handleSubmit, reset, setError, clearErrors, formState: { errors, isSubmitting } } = useForm<LeadFormValues>({
    resolver: zodResolver(leadFormSchema), defaultValues: emptyForm,
  })

  async function submit(values: LeadFormValues) {
    try {
      const api = getLeadApi(scenario)
      const lead = toLeadRequest(values)
      let result: LeadReceipt
      if (isMockMode) {
        result = await api.submit(lead)
      } else {
        const { supabaseAuth } = await import('../services/supabaseAuth')
        const session = (await supabaseAuth?.getSession())?.data.session
        const { documentVersion, textVersion } = consentDocument
        result = await api.submit(lead, {
          documentVersion, textVersion,
          ...(session && { account: { id: session.user.id, token: session.access_token } }),
        })
      }
      reset(emptyForm)
      setReceipt(result)
    } catch (error) {
      if (error instanceof ApiError) {
        for (const [field, message] of Object.entries(error.fieldErrors)) {
          const parsed = leadFormFields.safeParse(field)
          if (parsed.success) setError(parsed.data, { type: 'server', message })
        }
      }
      setError('root', { message: error instanceof ApiError ? error.message : 'Не удалось отправить заявку. Повторите попытку.' })
    }
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current) return
    pending.current = true
    setReceipt(undefined)
    try {
      await handleSubmit(submit)(event)
    } catch {
      setError('root', { message: 'Не удалось отправить заявку. Повторите попытку.' })
    } finally {
      pending.current = false
    }
  }

  return (
    <form className="lead-form" aria-labelledby={labelledBy} noValidate onSubmit={onSubmit}>
      {(
        <div className="form-demo">
          <div className="flex items-start gap-3"><FlaskConical size={18} aria-hidden="true" /><p>{isMockMode ? 'Тестовый режим. Подставьте пример, чтобы проверить отправку в браузере.' : 'Подключённый стенд принимает только готовый тестовый пример.'}</p></div>
          <div className="form-demo-actions">
            <button type="button" className="button button-outline" disabled={isSubmitting} onClick={() => { reset({ ...(isMockMode ? sampleForm : connectedSample), consent: false }); setReceipt(undefined) }}>Подставить пример</button>
            {isMockMode && <label className="scenario-label">Сценарий проверки
              <select value={scenario} disabled={isSubmitting} onChange={event => {
                const next = mockScenarios.find(item => item.id === event.target.value)
                if (next) setScenario(next.id)
                clearErrors()
                setReceipt(undefined)
              }}>{mockScenarios.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
            </label>}
          </div>
        </div>
      )}
      <fieldset disabled={isSubmitting} className="form-fields">
        {fields.map(field => (
          <div className="form-field" key={field.name}>
            <label htmlFor={field.name}>{field.label}{field.required && <span aria-hidden="true"> *</span>}</label>
            <input id={field.name} type={field.type} autoComplete="off" maxLength={field.maxLength}
              readOnly required={field.required} aria-invalid={Boolean(errors[field.name])}
              aria-describedby={errors[field.name] ? `${field.name}-error` : undefined} {...register(field.name)} />
            {errors[field.name] && <small id={`${field.name}-error`}>{errors[field.name]?.message}</small>}
          </div>
        ))}
        <div className="form-field full">
          <label htmlFor="message">Описание задачи <span aria-hidden="true">*</span></label>
          <textarea id="message" rows={4} maxLength={2000} readOnly required aria-invalid={Boolean(errors.message)}
            aria-describedby={errors.message ? 'message-error' : undefined} {...register('message')} />
          {errors.message && <small id="message-error">{errors.message.message}</small>}
        </div>
        <div className="form-field full">
          <label className="consent"><input type="checkbox" required aria-invalid={Boolean(errors.consent)} aria-describedby={errors.consent ? 'consent-error' : undefined}
            {...register('consent')} />{isMockMode ? 'Подтверждаю отправку тестовых данных' : 'Я соглашаюсь на обработку данных тестовой заявки для её рассмотрения и подготовки ответа'}</label>
          {!isMockMode && <div className="privacy-actions">
            <Link to={legalLinks.consent.path} target="_blank" rel="noopener noreferrer">Текст согласия</Link>
            <Link to={legalLinks.policy.path} target="_blank" rel="noopener noreferrer">Политика обработки данных</Link>
          </div>}
          {errors.consent && <small id="consent-error">{errors.consent.message}</small>}
        </div>
      </fieldset>
      <button type="submit" className="button button-primary" disabled={isSubmitting}>
        {isSubmitting ? <LoaderCircle size={17} className="spin" aria-hidden="true" /> : <Send size={17} aria-hidden="true" />}
        {isSubmitting ? 'Отправляем…' : 'Отправить тестовую заявку'}
      </button>
      <div role="alert">{errors.root && <div className="feedback error">
        <CircleAlert size={18} aria-hidden="true" />{errors.root.message}
      </div>}</div>
      <div role="status">{receipt && <div className="feedback success">
        <CheckCircle2 size={18} aria-hidden="true" />
        <div>
          <p>{isMockMode ? 'Тестовая заявка принята локально.' : 'Тестовая заявка принята в обработку.'} Номер <code>{receipt.id}</code>.</p>
          {receipt.guestCode && <p>Сохраните номер и этот закрытый код для доступа к заявке в центре приватности.<br /><code>{receipt.guestCode}</code></p>}
          {!isMockMode && <Link to="/privacy">Перейти в центр приватности</Link>}
        </div>
      </div>}</div>
    </form>
  )
}
