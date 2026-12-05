import { z } from 'zod'
import type { toLeadRequest } from '../features/leadForm'
import { createLeadIdempotency, digestText } from './leadIdempotency'

const acceptedResponse = z.object({
  id: z.string().min(1),
  status: z.literal('received'),
  createdAt: z.iso.datetime({ offset: true }),
})
const serverError = z.object({
  code: z.string().optional(), message: z.string().optional(),
  fieldErrors: z.record(z.string(), z.string()).optional(),
})

export type LeadRequest = ReturnType<typeof toLeadRequest>
export type LeadReceipt = z.infer<typeof acceptedResponse> & { guestCode?: string }
type SubmissionConsent = {
  documentVersion: string
  textVersion: string
  account?: { id: string; token: string }
}
export interface LeadApi {
  submit(data: LeadRequest, consent?: SubmissionConsent): Promise<LeadReceipt>
}

export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly fieldErrors: Record<string, string> = {},
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export const errorByStatus: Record<number, { code: string; message: string }> = {
  400: { code: 'VALIDATION_ERROR', message: 'Проверьте данные заявки.' },
  409: { code: 'DUPLICATE', message: 'Похожая заявка уже принята.' },
  429: { code: 'RATE_LIMITED', message: 'Слишком много запросов. Повторите попытку позже.' },
  500: { code: 'SERVER_ERROR', message: 'Не удалось обработать заявку. Повторите попытку позже.' },
  503: { code: 'SERVICE_UNAVAILABLE', message: 'Сервис временно недоступен. Повторите попытку позже.' },
}

export function createHttpLeadApi(baseUrl: string, fetcher: typeof fetch = globalThis.fetch, timeout = 10_000): LeadApi {
  const idempotency = createLeadIdempotency()
  return {
    async submit(data, consent) {
      const { account, ...versions } = consent ?? {}
      const endpoint = `${baseUrl.replace(/\/+$/, '')}/api/leads`
      if (account && baseUrl && new URL(endpoint, location.href).origin !== location.origin) {
        throw new ApiError('UNTRUSTED_ORIGIN', 'Для отправки из аккаунта требуется API на домене сайта.')
      }
      const prepare = async () => {
        const input = consent ? JSON.stringify({ data, versions, userId: account?.id }) : JSON.stringify(data)
        const { key, guestCode } = await idempotency.prepare(input, Boolean(consent && !account))
        const body = JSON.stringify(consent ? {
          ...data, privacy: { ...versions, ...(guestCode && { accessDigest: await digestText(guestCode) }) },
        } : data)
        return { key, guestCode, body }
      }
      const { key, guestCode, body } = await prepare().catch(() => {
        throw new ApiError('IDEMPOTENCY_UNAVAILABLE', 'Не удалось подготовить отправку. Откройте сайт по HTTPS или через localhost и повторите попытку.')
      })
      const controller = new AbortController()
      const { signal } = controller
      const timer = setTimeout(() => controller.abort(), timeout)
      try {
        const response = await fetcher(endpoint, {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key, ...(account && { Authorization: `Bearer ${account.token}` }) },
          body, signal, credentials: 'omit', redirect: 'error', cache: 'no-store',
        })
        const raw: unknown = await response.json().catch((error: unknown) => {
          if (signal.aborted) throw error
          return null
        })
        if (response.status !== 202) {
          const fallback = errorByStatus[response.status] ?? { code: 'UNEXPECTED_RESPONSE', message: 'Получен неожиданный ответ сервера.' }
          const error = serverError.safeParse(raw).data
          if (response.status === 409 && error?.code === 'IDEMPOTENCY_CONFLICT') {
            throw new ApiError(error.code, 'Сервер обнаружил конфликт с предыдущей отправкой. Проверьте данные заявки. После их изменения можно отправить форму снова.')
          }
          if (error?.code === 'CONSENT_VERSION_CHANGED') {
            throw new ApiError(error.code, 'Редакция согласия обновилась. Скопируйте описание, обновите страницу и прочтите новый текст перед отправкой.')
          }
          if (response.status === 401 && account) throw new ApiError('SESSION_EXPIRED', 'Сеанс завершён. Войдите снова в центре приватности и повторите отправку.')
          const showValidation = response.status === 400
          throw new ApiError(error?.code || fallback.code, showValidation && error?.message ? error.message : fallback.message, showValidation ? error?.fieldErrors : undefined)
        }
        const accepted = acceptedResponse.safeParse(raw)
        if (!accepted.success) throw new ApiError('INVALID_RESPONSE', 'Сервер вернул неполное подтверждение приёма.')
        idempotency.clear(key)
        return guestCode ? { ...accepted.data, guestCode } : accepted.data
      } catch (error) {
        if (error instanceof ApiError) throw error
        if (signal.aborted) throw new ApiError('TIMEOUT', 'Сервер не ответил вовремя. Повторите попытку.')
        throw new ApiError('NETWORK_ERROR', 'Не удалось подключиться. Проверьте соединение и повторите попытку.')
      } finally {
        clearTimeout(timer)
      }
    },
  }
}
