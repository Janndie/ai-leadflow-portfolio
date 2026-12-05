type HistoryRecord = Record<string, unknown>

interface HistoryEntry {
  key: string
  group: 'event' | 'workflow'
  title: string
  time?: string
  status?: string
  from?: string
  to?: string
  duration?: number
  error?: string
}

const eventLabels: Partial<Record<string, string>> = {
  'lead.created': 'Заявка принята',
  'lead.status_changed': 'Статус заявки изменён',
  'status_changed': 'Статус заявки изменён',
  'analysis.completed': 'Анализ завершён',
  ai_analysis_completed: 'Анализ Gemini завершён',
  telegram_decision_recorded: 'Решение менеджера записано',
  'workflow.started': 'Автоматизация запущена',
  'workflow.completed': 'Автоматизация завершена',
  'workflow.failed': 'Ошибка автоматизации',
}

function stringField(record: HistoryRecord, key: string) {
  const value = record[key]
  return typeof value === 'string' && value.trim() ? value : undefined
}

function timestamp(value: string | undefined) {
  return value && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value)) ? value : undefined
}

function readError(record: HistoryRecord) {
  const value = record.error
  if (typeof value === 'object' && value !== null && 'message' in value && typeof value.message === 'string') return value.message
  return stringField(record, 'error_message') ?? stringField(record, 'error')
}

export function buildAdminHistory(events: HistoryRecord[], workflowRuns: HistoryRecord[]): HistoryEntry[] {
  const eventEntries: HistoryEntry[] = events.map((record, index) => {
    const type = stringField(record, 'event_type') ?? stringField(record, 'type')
    const from = stringField(record, 'from_status')
    const to = stringField(record, 'to_status')
    const label = type && Object.hasOwn(eventLabels, type) ? eventLabels[type] : type
    return {
      key: `event-${index}`,
      group: 'event',
      title: label ?? (from || to ? 'Статус заявки изменён' : 'Событие обработки'),
      time: timestamp(stringField(record, 'created_at') ?? stringField(record, 'occurred_at')),
      from,
      to,
      status: stringField(record, 'status'),
      error: readError(record),
    }
  })

  const runEntries: HistoryEntry[] = workflowRuns.map((record, index) => {
    const start = timestamp(stringField(record, 'started_at'))
    const end = timestamp(stringField(record, 'finished_at') ?? stringField(record, 'completed_at'))
    const explicit = record.duration_ms
    const elapsed = start && end ? Date.parse(end) - Date.parse(start) : undefined
    const duration = typeof explicit === 'number' && Number.isFinite(explicit) && explicit >= 0 ? explicit : elapsed
    return {
      key: `run-${index}`,
      group: 'workflow',
      title: stringField(record, 'workflow_name') ?? 'Запуск автоматизации',
      time: start ?? timestamp(stringField(record, 'created_at')) ?? end,
      status: stringField(record, 'status'),
      duration: duration !== undefined && duration >= 0 ? duration : undefined,
      error: readError(record),
    }
  })

  return [...eventEntries, ...runEntries].sort((left, right) => (left.time ? Date.parse(left.time) : Infinity) - (right.time ? Date.parse(right.time) : Infinity))
}
