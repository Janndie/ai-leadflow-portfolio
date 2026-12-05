import { ApiError, errorByStatus, type LeadApi } from './leadApi'

export const mockScenarios = [
  { id: 'success', label: 'Заявка принята' },
  { id: 'invalid', label: 'Ошибка поля' },
  { id: 'duplicate', label: 'Дубликат' },
  { id: 'limit', label: 'Лимит запросов' },
  { id: 'server', label: 'Ошибка сервера' },
  { id: 'unavailable', label: 'Сервис недоступен' },
  { id: 'network', label: 'Ошибка сети' },
  { id: 'timeout', label: 'Таймаут' },
] as const

export type MockScenario = typeof mockScenarios[number]['id']
const scenarioStatus = { invalid: 400, duplicate: 409, limit: 429, server: 500, unavailable: 503 } as const

export function createMockLeadApi(scenario: MockScenario, delay = 650): LeadApi {
  return {
    async submit() {
      await new Promise(resolve => setTimeout(resolve, delay))
      if (scenario === 'success') {
        const randomBytes = crypto.getRandomValues(new Uint8Array(6))
        const id = Array.from(randomBytes, byte => byte.toString(16).padStart(2, '0')).join('')
        return { id: `demo_${id}`, status: 'received', createdAt: new Date().toISOString() }
      }
      if (scenario === 'network') throw new ApiError('NETWORK_ERROR', 'Не удалось подключиться. Проверьте соединение и повторите попытку.')
      if (scenario === 'timeout') throw new ApiError('TIMEOUT', 'Сервер не ответил вовремя. Повторите попытку.')
      const { code, message } = errorByStatus[scenarioStatus[scenario]]
      throw new ApiError(code, message, scenario === 'invalid' ? { email: 'Демонстрационная ошибка проверки email.' } : {})
    },
  }
}
