import { z } from 'zod'
import { cookiePolicyVersion } from './legalConfig'

export const cookieCategories = {
  functional: { label: 'Функциональные', description: 'Запоминают выбранную тему сайта и демопанели.' },
  analytics: { label: 'Аналитические', description: 'Помогают измерять использование сайта. Сейчас веб-аналитика не подключена.' },
  marketing: { label: 'Маркетинговые', description: 'Помогают измерять эффективность рекламы. Сейчас рекламные инструменты не подключены.' },
} as const

export type CookieCategory = keyof typeof cookieCategories
export const categories = Object.keys(cookieCategories) as CookieCategory[]
export const optionalCookies = z.object({
  functional: z.boolean(),
  analytics: z.boolean(),
  marketing: z.boolean(),
})
export type OptionalCookies = z.infer<typeof optionalCookies>
export const cookieStorageKey = 'ai-leadflow:cookie-preferences'
export const themeStorageKey = 'leadflow-theme'
export const rejectOptional: OptionalCookies = { functional: false, analytics: false, marketing: false }
export const acceptOptional: OptionalCookies = { functional: true, analytics: true, marketing: true }

const storedPreference = optionalCookies.extend({ policyVersion: z.literal(cookiePolicyVersion) })
export type StoredPreference = z.infer<typeof storedPreference>

export function readPreference(storage: Pick<Storage, 'getItem'>): StoredPreference | null {
  try {
    const raw = storage.getItem(cookieStorageKey)
    return raw ? storedPreference.safeParse(JSON.parse(raw)).data ?? null : null
  } catch {
    return null
  }
}

export function savePreference(storage: Pick<Storage, 'setItem'>, selection: OptionalCookies) {
  const preference: StoredPreference = { ...selection, policyVersion: cookiePolicyVersion }
  try {
    storage.setItem(cookieStorageKey, JSON.stringify(preference))
    return { preference, persisted: true }
  } catch {
    return { preference, persisted: false }
  }
}

type Integration = {
  category: CookieCategory
  activate: (signal: AbortSignal) => void | (() => void)
}
type ActiveIntegration = { controller: AbortController; cleanUp?: () => void }

export function createCookieManager(integrations: readonly Integration[] = []) {
  const active = new Map<Integration, ActiveIntegration>()
  return (preference: OptionalCookies | null) => {
    for (const integration of integrations) {
      const current = active.get(integration)
      if (preference?.[integration.category] && !current) {
        const controller = new AbortController()
        active.set(integration, { controller, cleanUp: integration.activate(controller.signal) ?? undefined })
      } else if (!preference?.[integration.category] && current) {
        active.delete(integration)
        current.controller.abort()
        current.cleanUp?.()
      }
    }
  }
}
