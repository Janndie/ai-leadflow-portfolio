import { afterEach, describe, expect, it, vi } from 'vitest'
import { sampleForm, toLeadRequest } from '../features/leadForm'
import { createHttpLeadApi, type LeadReceipt } from './leadApi'
import { createMockLeadApi, type MockScenario } from './mockLeadApi'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const request = toLeadRequest(sampleForm)
const receipt: LeadReceipt = { id: 'lead_123', status: 'received', createdAt: '2026-11-27T12:00:00Z' }

describe('Выбор API формы', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it.each([undefined, 'true'])('использует mock при VITE_USE_MOCK_API=%s', async flag => {
    vi.stubEnv('VITE_USE_MOCK_API', flag)
    const fetcher = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetcher)
    const { getLeadApi, isMockMode } = await import('./config')

    expect(isMockMode).toBe(true)
    await expect(getLeadApi('success').submit(request)).resolves.toMatchObject({ status: 'received' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('при false и пустом базовом URL отправляет POST на относительный путь', async () => {
    vi.stubEnv('MODE', 'connected')
    vi.stubEnv('VITE_USE_MOCK_API', 'false')
    vi.stubEnv('VITE_API_BASE_URL', '')
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(receipt, { status: 202 }))
    vi.stubGlobal('fetch', fetcher)
    const { getLeadApi, isMockMode } = await import('./config')

    expect(isMockMode).toBe(false)
    await expect(getLeadApi('success').submit(request)).resolves.toEqual(receipt)
    expect(fetcher).toHaveBeenCalledWith('/api/leads', expect.objectContaining({ method: 'POST' }))
  })
})

describe('Контракт POST /api/leads', () => {
  it('отправляет JSON и подтверждает приём корректного ответа 202', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(receipt, { status: 202 }))
    await expect(createHttpLeadApi('https://api.example/', fetcher).submit(request)).resolves.toEqual(receipt)
    expect(fetcher).toHaveBeenCalledWith('https://api.example/api/leads', expect.objectContaining({
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': expect.stringMatching(uuidPattern) },
      body: JSON.stringify(request), credentials: 'omit', redirect: 'error', cache: 'no-store',
    }))
  })

  it.each([
    [400, 'VALIDATION_ERROR'], [409, 'DUPLICATE'], [429, 'RATE_LIMITED'],
    [500, 'SERVER_ERROR'], [503, 'SERVICE_UNAVAILABLE'], [200, 'UNEXPECTED_RESPONSE'],
  ])('обрабатывает HTTP %s', async (status, code) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({}, { status }))
    await expect(createHttpLeadApi('', fetcher).submit(request)).rejects.toMatchObject({ code })
  })

  it('передаёт ошибки полей из ответа 400', async () => {
    const error = { code: 'VALIDATION_ERROR', message: 'Некорректные данные', fieldErrors: { email: 'Проверьте email' } }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(error, { status: 400 }))
    await expect(createHttpLeadApi('', fetcher).submit(request)).rejects.toMatchObject(error)
  })

  it('отклоняет неполное подтверждение и распознаёт ошибку сети', async () => {
    const invalid = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 'lead_123' }, { status: 202 }))
    const offline = vi.fn<typeof fetch>().mockRejectedValue(new TypeError())
    await expect(createHttpLeadApi('', invalid).submit(request)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    await expect(createHttpLeadApi('', offline).submit(request)).rejects.toMatchObject({ code: 'NETWORK_ERROR' })
  })

  it('отличает таймаут от сетевой ошибки', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
    }))
    await expect(createHttpLeadApi('', fetcher, 5).submit(request)).rejects.toMatchObject({ code: 'TIMEOUT' })
  })
})

describe('Локальные сценарии Mock API', () => {
  it('выдаёт синтетический номер принятой заявки', async () => {
    await expect(createMockLeadApi('success', 0).submit(request)).resolves.toMatchObject({
      id: expect.stringMatching(/^demo_/), status: 'received',
    })
  })

  const errors: [MockScenario, string][] = [
    ['invalid', 'VALIDATION_ERROR'], ['duplicate', 'DUPLICATE'], ['limit', 'RATE_LIMITED'],
    ['server', 'SERVER_ERROR'], ['unavailable', 'SERVICE_UNAVAILABLE'],
    ['network', 'NETWORK_ERROR'], ['timeout', 'TIMEOUT'],
  ]

  it.each(errors)('возвращает ожидаемую ошибку сценария %s', async (scenario, code) => {
    await expect(createMockLeadApi(scenario, 0).submit(request)).rejects.toMatchObject({ code })
  })
})

describe('Идемпотентность POST /api/leads', () => {
  afterEach(() => vi.unstubAllGlobals())

  function useSessionStorage() {
    const items = new Map<string, string>()
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => items.set(key, value),
      removeItem: (key: string) => items.delete(key),
    })
    return items
  }

  it('после сбоя переиспользует ключ даже после пересоздания клиента и очищает его после подтверждения', async () => {
    const stored = useSessionStorage()
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError()).mockImplementation(async () => Response.json(receipt, { status: 202 }))
    await expect(createHttpLeadApi('', fetcher).submit(request)).rejects.toMatchObject({ code: 'NETWORK_ERROR' })

    expect(stored.size).toBe(1)
    const [serialized] = stored.values()
    const attempt = JSON.parse(serialized)
    expect(attempt).toEqual({ key: expect.stringMatching(uuidPattern), fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) })
    expect(serialized).not.toContain(sampleForm.email)
    expect(serialized).not.toContain(sampleForm.message)

    const reloaded = createHttpLeadApi('', fetcher)
    await expect(reloaded.submit(request)).resolves.toEqual(receipt)
    expect(fetcher.mock.calls.slice(0, 2).map(([, init]) => new Headers(init?.headers).get('Idempotency-Key'))).toEqual([attempt.key, attempt.key])
    expect(stored.size).toBe(0)

    await reloaded.submit(request)
    const next = new Headers(fetcher.mock.calls[2][1]?.headers).get('Idempotency-Key')
    expect(next).toMatch(uuidPattern)
    expect(next).not.toBe(attempt.key)
  })

  it('после таймаута сохраняет тот же ключ для прежних данных и меняет его для изменённого тела', async () => {
    const stored = useSessionStorage()
    const fetcher = vi.fn<typeof fetch>()
      .mockImplementationOnce((_input, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      }))
      .mockImplementation(async () => Response.json({}, { status: 503 }))
    const api = createHttpLeadApi('', fetcher, 30)

    await expect(api.submit(request)).rejects.toMatchObject({ code: 'TIMEOUT' })
    const [previous] = stored.values()
    await expect(api.submit(request)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    expect([...stored.values()]).toEqual([previous])

    const edited = toLeadRequest({ ...sampleForm, company: 'Новая компания' })
    await expect(api.submit(edited)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    const [current] = stored.values()
    expect(JSON.parse(current).key).not.toBe(JSON.parse(previous).key)
    expect(JSON.parse(current).fingerprint).not.toBe(JSON.parse(previous).fingerprint)
    expect(fetcher.mock.calls[2][1]?.body).toBe(JSON.stringify(edited))
  })

  it('показывает конфликт, сохраняет ключ и выполняет ровно один запрос за попытку', async () => {
    const stored = useSessionStorage()
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ code: 'IDEMPOTENCY_CONFLICT', message: 'Internal message' }, { status: 409 }))
    await expect(createHttpLeadApi('', fetcher).submit(request)).rejects.toMatchObject({
      code: 'IDEMPOTENCY_CONFLICT', message: expect.stringContaining('конфликт с предыдущей отправкой'),
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(stored.size).toBe(1)
  })

  it('сохраняет ключ в памяти, когда sessionStorage заблокирован', async () => {
    const denied = () => { throw new DOMException('Storage unavailable', 'SecurityError') }
    vi.stubGlobal('sessionStorage', { getItem: denied, setItem: denied, removeItem: denied })
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError())
    const api = createHttpLeadApi('', fetcher)

    await expect(api.submit(request)).rejects.toMatchObject({ code: 'NETWORK_ERROR' })
    await expect(api.submit(request)).rejects.toMatchObject({ code: 'NETWORK_ERROR' })
    const keys = fetcher.mock.calls.map(([, init]) => new Headers(init?.headers).get('Idempotency-Key'))
    expect(keys).toEqual([expect.stringMatching(uuidPattern), keys[0]])
  })
})

describe('Версии согласия и гостевая квитанция', () => {
  it('передаёт только хеш гостевого кода и восстанавливает его при повторной отправке', async () => {
    const responses = [
      new Response(JSON.stringify({ code: 'SERVICE_UNAVAILABLE' }), { status: 503 }),
      new Response(JSON.stringify(receipt), { status: 202 }),
    ]
    const fetcher = vi.fn<typeof fetch>(async () => responses.shift()!)
    const api = createHttpLeadApi('', fetcher)
    const versions = { documentVersion: 'demo-1', textVersion: 'demo-1' }
    await expect(api.submit(request, versions)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    const success = await api.submit(request, versions)
    expect(success.guestCode).toMatch(/^[a-f0-9]{64}$/)
    const first = fetcher.mock.calls[0][1]
    const second = fetcher.mock.calls[1][1]
    expect(first?.body).toEqual(second?.body)
    expect(first?.headers).toEqual(second?.headers)
    const sent = JSON.parse(String(first?.body))
    expect(sent.privacy).toMatchObject({ ...versions, accessDigest: expect.stringMatching(/^[a-f0-9]{64}$/) })
    expect(String(first?.body)).not.toContain(success.guestCode)
  })
})

it('blocks cross-origin authenticated intake before preparing or sending data', async () => {
  vi.stubGlobal('location', new URL('https://site.example.test/'))
  try {
    const fetcher = vi.fn<typeof fetch>()
    await expect(createHttpLeadApi('//other.example.test', fetcher).submit(request, {
      documentVersion: 'demo-1', textVersion: 'demo-1', account: { id: 'fixture', token: 'fixture' },
    })).rejects.toMatchObject({ code: 'UNTRUSTED_ORIGIN' })
    expect(fetcher).not.toHaveBeenCalled()
  } finally { vi.unstubAllGlobals() }
})
