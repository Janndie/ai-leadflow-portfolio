import { expect, it } from 'vitest'
import { buildAdminHistory } from './adminHistory'

it('объединяет события со сменой статуса и запуски, сохраняет ошибки и вычисляет длительность', () => {
  const rows = buildAdminHistory([
    { event_type: 'status_changed', from_status: 'received', to_status: 'analyzing', created_at: '2026-11-28T12:00:05Z' },
    { type: 'custom', occurred_at: 'invalid' },
  ], [
    { id: 1, status: 'failed', error: { message: 'Сбой' }, started_at: '2026-11-28T12:00:01Z', finished_at: '2026-11-28T12:00:03Z' },
  ])

  expect(rows).toMatchObject([
    { group: 'workflow', status: 'failed', error: 'Сбой', duration: 2000, title: 'Запуск автоматизации' },
    { group: 'event', from: 'received', to: 'analyzing', title: 'Статус заявки изменён' },
    { group: 'event', title: 'custom', time: undefined },
  ])
})

it('переводит типы событий из журнала PostgreSQL', () => {
  const rows = buildAdminHistory([
    { event_type: 'ai_analysis_completed' },
    { event_type: 'telegram_decision_recorded' },
  ], [])

  expect(rows.map(row => row.title)).toEqual(['Анализ Gemini завершён', 'Решение менеджера записано'])
})
