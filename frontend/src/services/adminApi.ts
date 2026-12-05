import { z } from 'zod'

const timestamp = z.iso.datetime({ offset: true })

const adminLead = z.object({
  id: z.string().min(1),
  full_name: z.string(),
  company: z.string().nullable(),
  status: z.string(),
  created_at: timestamp,
  ai_score: z.number().nullable(),
  ai_priority: z.string().nullable(),
  ai_category: z.string().nullable(),
  ai_summary: z.string().nullable(),
})

const leadsPage = z.object({
  items: z.array(adminLead),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
})

const responseFields = {
  originalResponse: z.string().nullish(),
  editedResponse: z.string().nullish(),
  finalResponse: z.string().nullish(),
  editedAt: timestamp.nullish(),
}
const managerDecision = z.object({
  action: z.enum(['approve', 'reject']),
  decidedAt: timestamp,
})

const testEmailDelivery = z.object({
  status: z.enum(['queued', 'sending', 'sent', 'failed', 'uncertain', 'blocked']),
  sentAt: timestamp.nullable(),
})

const leadDetail = z.object({
  lead: adminLead.pick({ id: true, full_name: true, company: true, status: true, created_at: true }).extend({
    email: z.string(),
    phone: z.string().nullable(),
    message: z.string(),
    source: z.string(),
    updated_at: timestamp,
  }),
  analysis: z.object({
    model_name: z.string().nullable(),
    category: z.string().nullable(),
    score: z.number().min(0).max(100).nullable(),
    priority: z.string().nullable(),
    summary: z.string().nullable(),
    recommended_action: z.string().nullable(),
    needs_review: z.boolean().nullable(),
    tags: z.array(z.string()).nullable().transform(value => value ?? []),
    created_at: timestamp,
  }).nullable(),
  workflowRuns: z.array(z.record(z.string(), z.unknown())),
  events: z.array(z.record(z.string(), z.unknown())),
  ...responseFields,
  response: z.object(responseFields).nullish(),
  managerDecision: managerDecision.nullable().default(null),
  testEmailDelivery: testEmailDelivery.nullish(),
}).transform(({ lead, analysis, workflowRuns, events, response, managerDecision, testEmailDelivery, ...flatResponse }) => {
  const versions = response || Object.values(flatResponse).some(value => value != null)
    ? { ...flatResponse, ...response }
    : null
  const approved = managerDecision?.action === 'approve'
  if (versions?.finalResponse != null && !approved) versions.finalResponse = null
  return {
    lead, analysis, workflowRuns, events, response: versions, managerDecision,
    ...(approved && testEmailDelivery && { testEmailDelivery }),
  }
})

const runCount = z.number().int().nonnegative()
const monitoring = z.object({
  summary: z.object({
    total: runCount,
    queued: runCount,
    running: runCount,
    succeeded: runCount,
    failed: runCount,
    cancelled: runCount,
    retrying: runCount,
    staleRunning: runCount,
    withErrors: runCount,
  }),
  recentRuns: z.array(z.object({
    id: z.string().min(1),
    lead_id: z.string().min(1),
    full_name: z.string(),
    status: z.string().min(1),
    attempt: runCount,
    created_at: timestamp.nullable(),
    started_at: timestamp.nullable(),
    completed_at: timestamp.nullable(),
    next_attempt_at: timestamp.nullable(),
    error_code: z.string().nullable(),
    error_message: z.string().nullable(),
  })).max(25),
})

export type AdminMonitoring = z.infer<typeof monitoring>
export type AdminRun = AdminMonitoring['recentRuns'][number]
export type AdminLeadDetail = z.infer<typeof leadDetail>
export type AdminLead = z.infer<typeof adminLead>
export type AdminLeadsPage = z.infer<typeof leadsPage>

export class AdminApiError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly kind?: 'detail-unavailable' | 'lead-not-found' | 'mfa-required',
  ) {
    super(message)
    this.name = 'AdminApiError'
  }
}

export function isAccessDenied(error: AdminApiError) {
  return error.status === 401 || error.status === 403
}

export function createAdminApi(getAccessToken: () => Promise<string | null>, fetcher: typeof fetch = globalThis.fetch) {
  async function request(path: string, expectedToken: string, signal: AbortSignal, mode: 'access' | 'list' | 'detail' | 'monitoring'): Promise<unknown> {
    signal.throwIfAborted()
    const requestController = new AbortController()
    const requestSignal = requestController.signal
    const cancelRequest = () => requestController.abort(signal.reason)
    signal.addEventListener('abort', cancelRequest, { once: true })
    const timer = setTimeout(() => requestController.abort(), 10_000)

    let rejectSessionOnAbort: (() => void) | undefined
    try {
      const cancelled = new Promise<never>((_resolve, reject) => {
        rejectSessionOnAbort = () => reject(requestSignal.reason)
        requestSignal.addEventListener('abort', rejectSessionOnAbort, { once: true })
      })
      const token = await Promise.race([getAccessToken(), cancelled])
      requestSignal.throwIfAborted()
      if (!token) throw new AdminApiError('Сеанс завершён. Войдите снова.', 401)
      if (token !== expectedToken) throw new AdminApiError('Сессия обновилась. Повторите попытку.')

      const response = await fetcher(path, {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
        redirect: 'error',
        signal: requestSignal,
      })
      if (response.status === 401) throw new AdminApiError('Сеанс отклонён сервером. Войдите снова.', 401)
      if (response.status === 403) {
        const body = z.object({ code: z.string() }).safeParse(await response.json().catch(() => null))
        requestSignal.throwIfAborted()
        if (body.success && body.data.code === 'MFA_REQUIRED') {
          throw new AdminApiError('Требуется второй фактор.', 403, 'mfa-required')
        }
        throw new AdminApiError('У этого аккаунта нет прав администратора.', 403)
      }
      if (mode === 'detail' && response.status === 501) {
        throw new AdminApiError('Подробные данные заявки недоступны.', 501, 'detail-unavailable')
      }
      if (mode === 'detail' && response.status === 404) {
        const body = z.object({ message: z.string() }).safeParse(await response.json().catch(() => null))
        requestSignal.throwIfAborted()
        if (body.success && /^Route GET:\/api\/admin\/leads\/.* not found$/i.test(body.data.message)) {
          throw new AdminApiError('Подробные данные заявки недоступны.', 404, 'detail-unavailable')
        }
        if (response.headers.get('content-type')?.includes('text/html')) {
          throw new AdminApiError('Сервис вернул неожиданный ответ. Попробуйте позже.')
        }
        throw new AdminApiError('Заявка не найдена. Проверьте ссылку или вернитесь в реестр.', 404, 'lead-not-found')
      }
      if (!response.ok) throw new AdminApiError('Сервер не смог обработать запрос. Повторите попытку.', response.status)
      if (response.headers.get('content-type')?.includes('text/html')) {
        throw new AdminApiError('Сервис вернул неожиданный ответ. Попробуйте позже.')
      }
      return await response.json().catch(() => {
        requestSignal.throwIfAborted()
        return null
      })
    } catch (error) {
      signal.throwIfAborted()
      if (requestSignal.aborted) throw new AdminApiError('Сервер не ответил вовремя. Повторите попытку.')
      if (error instanceof AdminApiError) throw error
      throw new AdminApiError('Не удалось подключиться к сервису. Проверьте соединение и повторите попытку.')
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancelRequest)
      if (rejectSessionOnAbort) requestSignal.removeEventListener('abort', rejectSessionOnAbort)
    }
  }

  return {
    async checkAccess(token: string, signal: AbortSignal) {
      const raw = await request('/api/admin/me', token, signal, 'access')
      const access = z.object({ authenticated: z.literal(true), role: z.literal('admin') })
      if (!access.safeParse(raw).success) throw new AdminApiError('Сервер не подтвердил права администратора.')
    },
    async getLeads(token: string, limit: number, offset: number, signal: AbortSignal) {
      const query = new URLSearchParams({ limit: String(limit), offset: String(offset) })
      const raw = await request(`/api/admin/leads?${query}`, token, signal, 'list')
      const result = leadsPage.safeParse(raw)
      if (!result.success || result.data.limit !== limit || result.data.offset !== offset || result.data.items.length > limit) {
        throw new AdminApiError('Сервер вернул некорректный список заявок.')
      }
      return result.data
    },
    async getMonitoring(token: string, signal: AbortSignal) {
      const raw = await request('/api/admin/monitoring', token, signal, 'monitoring')
      const result = monitoring.safeParse(raw)
      if (!result.success) throw new AdminApiError('Сервер вернул некорректные данные мониторинга.')
      return result.data
    },
    async getLead(token: string, id: string, signal: AbortSignal) {
      if (!z.uuid().safeParse(id).success) {
        throw new AdminApiError('Проверьте ссылку на заявку.', 404, 'lead-not-found')
      }
      const leadId = id.toLowerCase()
      const raw = await request(`/api/admin/leads/${leadId}`, token, signal, 'detail')
      const result = leadDetail.safeParse(raw)
      if (!result.success || result.data.lead.id !== leadId) {
        throw new AdminApiError('Сервер вернул некорректные данные заявки.')
      }
      return result.data
    },
  }
}

export type AdminApi = ReturnType<typeof createAdminApi>
