import { describe, expect, it, vi } from 'vitest'
import { createAdminApi } from './adminApi'

const token = 'test-token'
const createSignal = () => new AbortController().signal
const lead = {
  id: 'test-lead', full_name: 'Тестовый пользователь', company: null, status: 'received',
  created_at: '2026-11-28T12:00:00Z', ai_score: 0, ai_priority: null, ai_category: null, ai_summary: null,
}
const page = { items: [lead, { ...lead, id: 'second-lead', ai_score: null }], limit: 20, offset: 20 }

describe('Административный API', () => {
  it('передаёт действующий токен через относительный маршрут проверки доступа', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ authenticated: true, role: 'admin' }))
    await createAdminApi(async () => token, fetcher).checkAccess(token, createSignal())
    expect(fetcher).toHaveBeenCalledWith('/api/admin/me', expect.objectContaining({
      headers: { Authorization: 'Bearer test-token' }, cache: 'no-store', redirect: 'error',
    }))
  })

  it('читает страницу с нулевой оценкой и пустыми AI-полями через прокси', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(page))
    await expect(createAdminApi(async () => token, fetcher).getLeads(token, 20, 20, createSignal())).resolves.toEqual(page)
    expect(fetcher).toHaveBeenCalledWith('/api/admin/leads?limit=20&offset=20', expect.objectContaining({
      headers: { Authorization: 'Bearer test-token' },
    }))
  })

  it.each([null, 'rotated-token'])('не отправляет запрос, если активная сессия изменилась на %s', async sessionToken => {
    const fetcher = vi.fn<typeof fetch>()
    await expect(createAdminApi(async () => sessionToken, fetcher).checkAccess(token, createSignal())).rejects.toThrow()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each([401, 403])('отбрасывает данные при получении HTTP %s на любом маршруте', async status => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(page, { status }))
    const api = createAdminApi(async () => token, fetcher)
    await expect(api.checkAccess(token, createSignal())).rejects.toMatchObject({ status })
    await expect(api.getLeads(token, 20, 20, createSignal())).rejects.toMatchObject({ status })
  })

  it('отклоняет HTML вместо ответа о правах администратора', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html></html>', {
      headers: { 'Content-Type': 'text/html' },
    }))
    await expect(createAdminApi(async () => token, fetcher).checkAccess(token, createSignal())).rejects.toThrow('Сервис вернул неожиданный ответ')
  })

  it('прерывает ожидание сессии по общему таймауту запроса', async () => {
    vi.useFakeTimers()
    try {
      const fetcher = vi.fn<typeof fetch>()
      const api = createAdminApi(() => new Promise(() => {}), fetcher)
      const pending = expect(api.checkAccess(token, createSignal())).rejects.toThrow('не ответил вовремя')
      await vi.advanceTimersByTimeAsync(10_000)
      await pending
      expect(fetcher).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('требует явного подтверждения роли от сервера', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ authenticated: true, role: 'user' }))
    const api = createAdminApi(async () => token, fetcher)
    await expect(api.checkAccess(token, createSignal())).rejects.toThrow('не подтвердил права')
  })

  it('отбрасывает список со смещением, отличным от запрошенного', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(page))
    await expect(createAdminApi(async () => token, fetcher).getLeads(token, 20, 0, createSignal()))
      .rejects.toThrow('некорректный список заявок')
  })
})

describe('Карточка заявки', () => {
  const id = '11111111-1111-4111-8111-111111111111'
  const date = '2026-11-28T12:00:00Z'
  const detail = {
    lead: { id, full_name: 'Клиент', email: 'client@example.test', company: null, phone: null,
      source: 'website', status: 'received', message: 'Описание задачи', created_at: date, updated_at: date },
    analysis: null, workflowRuns: [], events: [],
  }
  const response = {
    originalResponse: 'Исходный текст Gemini',
    editedResponse: 'Текст после правок',
    finalResponse: 'Окончательный текст',
    editedAt: '2026-11-28T17:15:00+05:00',
  }
  const managerDecision = { action: 'approve', decidedAt: '2026-11-28T12:30:00Z' }

  it('читает карточку по UUID с незавершённым анализом', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(detail))
    const api = createAdminApi(async () => token, fetcher)

    await expect(api.getLead(token, id, createSignal())).resolves.toEqual({ ...detail, response: null, managerDecision: null })
    expect(fetcher).toHaveBeenCalledWith(`/api/admin/leads/${id}`, expect.objectContaining({
      headers: { Authorization: 'Bearer test-token' }, cache: 'no-store',
    }))
  })

  it('отклоняет невалидный идентификатор до отправки токена', async () => {
    const fetcher = vi.fn<typeof fetch>()
    const api = createAdminApi(async () => token, fetcher)
    await expect(api.getLead(token, 'lead#42', createSignal())).rejects.toMatchObject({ status: 404 })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('читает версии текста, дату правок и отдельное решение менеджера', async () => {
    const payload = { ...detail, response, managerDecision }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(payload))
    await expect(createAdminApi(async () => token, fetcher).getLead(token, id, createSignal())).resolves.toEqual(payload)
  })

  it('читает поля текста из корня ответа', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ...detail, ...response, managerDecision }))
    await expect(createAdminApi(async () => token, fetcher).getLead(token, id, createSignal()))
      .resolves.toEqual({ ...detail, response, managerDecision })
  })

  it('дополняет объект ответа полями из корня, сохраняя значения из объекта', async () => {
    const payload = { ...detail, ...response, response: { editedResponse: null } }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(payload))
    await expect(createAdminApi(async () => token, fetcher).getLead(token, id, createSignal()))
      .resolves.toEqual({ ...detail, response: { ...response, editedResponse: null, finalResponse: null }, managerDecision: null })
  })

  it('принимает исходный черновик с пустыми или отсутствующими правками и решением', async () => {
    const draft = { originalResponse: response.originalResponse, editedResponse: null, editedAt: null }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ...detail, response: draft }))
    await expect(createAdminApi(async () => token, fetcher).getLead(token, id, createSignal()))
      .resolves.toEqual({ ...detail, response: draft, managerDecision: null })
  })

  it('принимает отказ менеджера без черновика', async () => {
    const payload = { ...detail, response: null, managerDecision: { ...managerDecision, action: 'reject' } }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(payload))
    await expect(createAdminApi(async () => token, fetcher).getLead(token, id, createSignal())).resolves.toEqual(payload)
  })

  it.each([null, { ...managerDecision, action: 'reject' }])('скрывает старый итог без одобрения %j', async decision => {
    const payload = {
      ...detail, response, managerDecision: decision,
      testEmailDelivery: { status: 'sent', sentAt: managerDecision.decidedAt },
    }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(payload))
    await expect(createAdminApi(async () => token, fetcher).getLead(token, id, createSignal()))
      .resolves.toEqual({ ...detail, response: { ...response, finalResponse: null }, managerDecision: decision })
  })

  it('принимает частичный результат анализа и сведения о тестовой отправке', async () => {
    const analysis = {
      model_name: null, category: null, score: null, priority: null, summary: null,
      recommended_action: null, needs_review: null, tags: null, created_at: managerDecision.decidedAt,
    }
    const testEmailDelivery = { status: 'sent', sentAt: managerDecision.decidedAt }
    const payload = { ...detail, analysis, response, managerDecision, testEmailDelivery }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(payload))
    await expect(createAdminApi(async () => token, fetcher).getLead(token, id, createSignal()))
      .resolves.toEqual({ ...payload, analysis: { ...analysis, tags: [] } })
  })

  it.each([
    { response: 'текст вместо объекта' },
    { response: { originalResponse: 42 } },
    { response: { editedResponse: false } },
    { response: { finalResponse: [] } },
    { response: { editedAt: 'вчера' } },
    { finalResponse: 42 },
    { managerDecision: [] },
    { managerDecision: { ...managerDecision, action: 'pending' } },
    { managerDecision: { ...managerDecision, decidedAt: '2026-11-28' } },
    { managerDecision: { action: 'reject' } },
  ])('отклоняет некорректные поля ответа %j', async invalidFields => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ...detail, ...invalidFields }))
    await expect(createAdminApi(async () => token, fetcher).getLead(token, id, createSignal()))
      .rejects.toThrow('некорректные данные заявки')
  })

  it.each([
    [404, { message: 'Route GET:/api/admin/leads/lead%2342 not found' }, 'detail-unavailable'],
    [501, {}, 'detail-unavailable'],
    [404, { message: 'Заявка не найдена' }, 'lead-not-found'],
  ])('обрабатывает HTTP %s как %s', async (status, data, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(data, { status }))
    const api = createAdminApi(async () => token, fetcher)
    await expect(api.getLead(token, id, createSignal())).rejects.toMatchObject({ status, kind })
  })

  it.each([401, 403])('отбрасывает содержимое карточки при HTTP %s', async status => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(detail, { status }))
    await expect(createAdminApi(async () => token, fetcher).getLead(token, id, createSignal())).rejects.toMatchObject({ status })
  })

  it('отклоняет ответ для другого ID', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(detail))
    await expect(createAdminApi(async () => token, fetcher).getLead(token, '22222222-2222-4222-8222-222222222222', createSignal()))
      .rejects.toThrow('некорректные данные')
  })
})

describe('Мониторинг автоматизации', () => {
  const summary = {
    total: 1, queued: 1, running: 0, succeeded: 0, failed: 0,
    cancelled: 0, retrying: 1, staleRunning: 0, withErrors: 1,
  }
  const recentRun = {
    id: 'run-1', lead_id: 'lead-1', full_name: 'Клиент', status: 'queued', attempt: 2,
    created_at: '2026-11-28T12:00:00Z', started_at: null, completed_at: null,
    next_attempt_at: '2026-11-28T12:04:00+05:00', error_code: 'N8N_DELIVERY_ERROR', error_message: null,
  }

  it('получает сводку и задания через защищённый Fastify API', async () => {
    const report = { summary, recentRuns: [recentRun] }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(report))
    await expect(createAdminApi(async () => token, fetcher).getMonitoring(token, createSignal())).resolves.toEqual(report)
    expect(fetcher).toHaveBeenCalledWith('/api/admin/monitoring', expect.objectContaining({
      headers: { Authorization: 'Bearer test-token' }, cache: 'no-store',
    }))
  })

  it.each([401, 403, 500])('сохраняет HTTP %s для обработки состояния страницы', async status => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({}, { status }))
    await expect(createAdminApi(async () => token, fetcher).getMonitoring(token, createSignal())).rejects.toMatchObject({ status })
  })

  it('отклоняет некорректные даты и списки длиннее 25 заданий', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ summary, recentRuns: [{ ...recentRun, started_at: 'yesterday' }] }))
      .mockResolvedValueOnce(Response.json({ summary, recentRuns: Array.from({ length: 26 }, (_, i) => ({ ...recentRun, id: String(i) })) }))
    const api = createAdminApi(async () => token, fetcher)

    await expect(api.getMonitoring(token, createSignal())).rejects.toThrow('некорректные данные мониторинга')
    await expect(api.getMonitoring(token, createSignal())).rejects.toThrow('некорректные данные мониторинга')
  })
})
