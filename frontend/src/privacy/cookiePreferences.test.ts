import { describe, expect, it, vi } from 'vitest'
import {
  acceptOptional, cookieStorageKey, createCookieManager, readPreference, rejectOptional, savePreference,
} from './cookiePreferences'

function storage() {
  const values = new Map<string, string>()
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) }
}

describe('Выбор Cookie', () => {
  it('требует выбора при первом визите и после смены редакции', () => {
    const client = storage()
    expect(readPreference(client)).toBeNull()
    client.setItem(cookieStorageKey, JSON.stringify({ ...acceptOptional, policyVersion: 'old' }))
    expect(readPreference(client)).toBeNull()
    client.setItem(cookieStorageKey, '{')
    expect(readPreference(client)).toBeNull()
  })

  it('сохраняет принятие, отказ и выбор отдельных категорий', () => {
    const client = storage()
    for (const selection of [acceptOptional, rejectOptional, { ...rejectOptional, functional: true }]) {
      expect(savePreference(client, selection).persisted).toBe(true)
      expect(readPreference(client)).toMatchObject(selection)
    }
  })

  it('использует выбор текущей страницы при блокировке хранилища', () => {
    const client = { setItem() { throw new Error('Storage disabled') } }
    expect(savePreference(client, rejectOptional)).toMatchObject({ preference: rejectOptional, persisted: false })
  })

  it('запускает только разрешённые адаптеры и останавливает их при отзыве', () => {
    const cleanup = vi.fn()
    const analytics = vi.fn<(signal: AbortSignal) => typeof cleanup>(() => cleanup)
    const marketing = vi.fn()
    const apply = createCookieManager([{ category: 'analytics', activate: analytics }, { category: 'marketing', activate: marketing }])
    apply(null)
    apply(rejectOptional)
    expect(analytics).not.toHaveBeenCalled()
    expect(marketing).not.toHaveBeenCalled()
    const selection = { ...rejectOptional, analytics: true }
    apply(selection)
    apply(selection)
    expect(analytics).toHaveBeenCalledTimes(1)
    expect(marketing).not.toHaveBeenCalled()
    const signal = analytics.mock.calls[0][0]
    expect(signal.aborted).toBe(false)
    apply(rejectOptional)
    expect(signal.aborted).toBe(true)
    expect(cleanup).toHaveBeenCalledTimes(1)
    apply(selection)
    expect(analytics).toHaveBeenCalledTimes(2)
  })
})
