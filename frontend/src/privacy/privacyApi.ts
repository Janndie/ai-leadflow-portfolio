import { z } from 'zod'
import { AdminApiError } from '../services/adminApi'
import { isDemoMode } from '../services/config'
import { optionalCookies, type StoredPreference } from './cookiePreferences'

export const typeLabels = {
  access: 'Информация о данных',
  correction: 'Исправление данных',
  restriction: 'Прекращение обработки',
  erasure: 'Удаление данных',
  withdrawal: 'Отзыв согласия',
} as const
export const statusLabels = {
  new: 'Новый',
  review: 'На проверке',
  in_progress: 'В работе',
  awaiting_information: 'Ожидает информации',
  completed: 'Выполнен',
  rejected: 'Отклонён',
} as const

const timestamp = z.iso.datetime({ offset: true })
const id = z.uuid()

const requestStatus = z.enum(Object.keys(statusLabels) as [keyof typeof statusLabels, ...Array<keyof typeof statusLabels>])
const requestType = z.enum(Object.keys(typeLabels) as [keyof typeof typeLabels, ...Array<keyof typeof typeLabels>])
export type RequestStatus = keyof typeof statusLabels
export type RequestType = keyof typeof typeLabels
export type NewRequestType = Exclude<RequestType, 'withdrawal'>

const consent = z.object({
  id, leadId: id, purpose: z.literal('lead_intake'), basis: z.literal('consent'), source: z.literal('website'),
  documentVersion: z.string(), textVersion: z.string(), title: z.string(), text: z.string(),
  publishedAt: z.iso.date(), grantedAt: timestamp, withdrawnAt: timestamp.nullable(),
  withdrawalReason: z.string().nullable(), status: z.enum(['active', 'withdrawn']),
})
export type Consent = z.infer<typeof consent>
const privacyRequest = z.object({
  id, type: requestType, status: requestStatus, createdAt: timestamp, completedAt: timestamp.nullable(),
  response: z.string().nullable(), rejectionReason: z.string().nullable(),
})
export type PrivacyRequest = z.infer<typeof privacyRequest>
const adminListItem = privacyRequest.pick({ id: true, type: true, status: true, createdAt: true }).extend({ assignedTo: id.nullable() })
const adminDetail = z.object({
  request: privacyRequest.extend({
    assignedTo: id.nullable(), revision: z.number().int().nonnegative(), identityVerifiedAt: timestamp.nullable(),
    details: z.string().nullable(), draftResponse: z.string().nullable(), userId: id.nullable(), leadId: id.nullable(),
  }),
  consents: z.array(consent),
  events: z.array(z.object({
    id, actorId: id.nullable(), action: z.enum(['created', 'withdrawn', 'updated']),
    createdAt: timestamp, fromStatus: requestStatus.nullable(), toStatus: requestStatus,
    assignedTo: id.nullable(), responseUpdated: z.boolean(), identityVerified: z.boolean(),
  })),
})
export type AdminRequestDetail = z.infer<typeof adminDetail>
export type RequestUpdate = {
  revision: number
  status: RequestStatus
  assignedTo?: string | null
  response?: string | null
  rejectionReason?: string
  verifyIdentity?: true
}
const preferenceResponse = z.object({
  preference: optionalCookies.extend({ policyVersion: z.string(), updatedAt: timestamp }).nullable(),
})
const items = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item) })

export type Credentials = { token: string } | { leadId: string; code: string }

function authHeader(credentials: Credentials) {
  return 'token' in credentials ? `Bearer ${credentials.token}` : `Privacy ${credentials.leadId}.${credentials.code}`
}

async function request<T extends z.ZodType>(
  path: string, schema: T, credentials: Credentials, signal?: AbortSignal, method = 'GET', body?: unknown,
): Promise<z.output<T>> {
  if (isDemoMode) throw new AdminApiError('Сервис приватности отключён в демонстрационном режиме.')
  const timeout = AbortSignal.timeout(10_000)
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  try {
    const response = await fetch(path, {
      method, signal: requestSignal, cache: 'no-store', credentials: 'omit', redirect: 'error',
      headers: { Authorization: authHeader(credentials), ...(body !== undefined && { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const data: unknown = await response.json().catch(() => null)
    requestSignal.throwIfAborted()
    if (!response.ok) {
      const known = z.object({ message: z.string() }).safeParse(data)
      const sessionError = 'token' in credentials ? 'Войдите снова и повторите попытку.' : 'Проверьте номер заявки и код доступа.'
      const message = response.status === 401 ? sessionError : response.status === 429 ? 'Слишком много запросов. Повторите попытку позже.'
        : response.status < 500 && known.success ? known.data.message : 'Сервис приватности временно недоступен.'
      throw new AdminApiError(message, response.status)
    }
    const result = schema.safeParse(data)
    if (!result.success) throw new AdminApiError('Сервис приватности вернул неполные данные.')
    return result.data
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof AdminApiError) throw error
    throw new AdminApiError(timeout.aborted ? 'Сервис не ответил вовремя. Повторите попытку.' : 'Проверьте соединение и повторите попытку.')
  }
}

const pageSize = 20
export { pageSize }
const page = (offset: number) => `limit=${pageSize}&offset=${offset}`
export const guestInput = z.object({
  leadId: id, code: z.string().regex(/^[0-9a-f]{64}$/),
})

export const privacyApi = {
  consents: (credentials: Credentials, offset: number, signal?: AbortSignal) =>
    request(`/api/privacy/consents?${page(offset)}`, items(consent), credentials, signal),
  requests: (credentials: Credentials, offset: number, signal?: AbortSignal) =>
    request(`/api/privacy/requests?${page(offset)}`, items(privacyRequest), credentials, signal),
  create: (credentials: Credentials, type: NewRequestType, details: string, clientRequestId: string) =>
    request('/api/privacy/requests', privacyRequest, credentials, undefined, 'POST', { type, clientRequestId, ...(details && { details }) }),
  rotateGuestCode: (credentials: Extract<Credentials, { code: string }>, replacement: string) =>
    request('/api/privacy/guest-code/rotation', z.object({ rotated: z.literal(true) }), credentials, undefined, 'POST', { replacement }),
  withdraw: (credentials: Credentials, id: string) =>
    request(`/api/privacy/consents/${id}/withdrawal`, z.object({ status: z.literal('withdrawn') }), credentials, undefined, 'POST', {}),
  preference: (token: string, signal?: AbortSignal) =>
    request('/api/privacy/cookie-preferences', preferenceResponse, { token }, signal),
  savePreference: (token: string, value: StoredPreference) =>
    request('/api/privacy/cookie-preferences', preferenceResponse, { token }, undefined, 'PUT', value),
  adminRequests: (token: string, filters: { status: string; type: string }, offset: number, signal?: AbortSignal) => {
    const query = new URLSearchParams(page(offset))
    if (filters.status) query.set('status', filters.status)
    if (filters.type) query.set('type', filters.type)
    return request(`/api/admin/privacy/requests?${query}`, items(adminListItem), { token }, signal)
  },
  adminRequest: (token: string, id: string, signal?: AbortSignal) =>
    request(`/api/admin/privacy/requests/${id}`, adminDetail, { token }, signal),
  assignees: (token: string, signal?: AbortSignal) =>
    request('/api/admin/privacy/assignees', items(z.object({ id, current: z.boolean() })), { token }, signal),
  update: (token: string, id: string, data: RequestUpdate) =>
    request(`/api/admin/privacy/requests/${id}`, z.object({ status: z.enum(['updated', 'unchanged']) }), { token }, undefined, 'PATCH', data),
}
