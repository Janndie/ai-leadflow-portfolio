// Offline fixtures: no provider calls, embeddings or real company documents.
export const demoKnowledge = [
  { id: 'consultation', title: 'AI-консультация', category: 'Услуги и тарифы', text: 'Стоимость консультации составляет 3000 рублей. Продолжительность консультации — 60 минут.' },
  { id: 'crm', title: 'Интеграция Bitrix24', category: 'CRM', text: 'Базовая стоимость интеграции Bitrix24 — от 15000 рублей.' },
  { id: 'audit', title: 'Аудит процессов', category: 'Услуги и тарифы', text: 'Перед автоматизацией проводится инвентаризация процессов, источников данных и точек ручного контроля.' },
  { id: 'telegram', title: 'Telegram-согласование', category: 'Интеграции', text: 'Менеджер получает черновик ответа, может изменить его, одобрить или отклонить. Решение сохраняется в истории.' },
  { id: 'indexing', title: 'Обновление базы знаний', category: 'База знаний', text: 'Изменённый документ необходимо повторно проиндексировать. Поиск использует актуальную готовую версию.' },
  { id: 'grounding', title: 'Проверка источников', category: 'База знаний', text: 'При отсутствии подтверждённых сведений система предлагает запросить уточнение вместо выдуманного ответа.' },
  { id: 'privacy', title: 'Тестовые данные', category: 'Безопасность', text: 'На демонстрационном стенде используются только синтетические данные. Реальные контакты и документы не допускаются.' },
  { id: 'access', title: 'Административный доступ', category: 'Безопасность', text: 'Доступ к подключённой административной панели требует проверки учётной записи, прав администратора и второго фактора.' },
  { id: 'retry', title: 'Повторные заявки', category: 'Обработка', text: 'Повторная отправка с тем же ключом идемпотентности возвращает исходный номер заявки.' },
  { id: 'delivery', title: 'Отправка ответа', category: 'Обработка', text: 'Одобрение менеджером не запускает отправку реального письма клиенту на демонстрационном стенде.' },
] as const
export const demoRagCases = {
  consultation: { title: 'AI-консультация', question: 'Здравствуйте! Сколько стоит AI-консультация и сколько она длится?', source: 'consultation', score: 70, priority: 'Средний' },
  crm: { title: 'Интеграция Bitrix24', question: 'Здравствуйте! Сколько стоит базовая интеграция Bitrix24?', source: 'crm', score: 50, priority: 'Средний' },
  audit: { title: 'Аудит процессов', question: 'С чего начинается автоматизация процессов?', source: 'audit', score: 65, priority: 'Средний' },
  telegram: { title: 'Согласование', question: 'Может ли менеджер изменить ответ в Telegram?', source: 'telegram', score: 55, priority: 'Средний' },
  indexing: { title: 'Обновление документов', question: 'Что нужно делать после изменения документа?', source: 'indexing', score: 40, priority: 'Средний' },
  grounding: { title: 'Проверка источников', question: 'Что происходит, если в базе нет ответа?', source: 'grounding', score: 35, priority: 'Низкий' },
  privacy: { title: 'Данные на стенде', question: 'Какие данные можно использовать для демонстрации?', source: 'privacy', score: 35, priority: 'Низкий' },
  access: { title: 'Доступ к админке', question: 'Как защищён вход в административную панель?', source: 'access', score: 40, priority: 'Средний' },
  retry: { title: 'Повторная заявка', question: 'Что произойдёт при повторной отправке с тем же ключом?', source: 'retry', score: 45, priority: 'Средний' },
  delivery: { title: 'Отправка клиенту', question: 'Уйдёт ли реальное письмо после одобрения на стенде?', source: 'delivery', score: 45, priority: 'Средний' },
  unknown: { title: 'Вопрос без источника', question: 'Здравствуйте! Какую ставку НДС применяет ваша компания?', source: null, score: 15, priority: 'Низкий' },
  unavailable: { title: 'Недоступность модели', question: 'Здравствуйте! Сколько стоит AI-консультация?', source: null, score: null, priority: null },
} as const
export type DemoRagCase = keyof typeof demoRagCases
export type DemoDecision = 'pending' | 'approved' | 'rejected'
export function simulateRag(scenario: DemoRagCase) {
  const item = demoRagCases[scenario]
  const evidence = demoKnowledge.filter(doc => doc.id === item.source)
  const status = scenario === 'unavailable' ? 'unavailable' : evidence.length ? 'supported' : 'insufficient'
  const draft = evidence.length ? 'Здравствуйте!\n\n' + evidence.map(doc => doc.text).join('\n\n') : 'Здравствуйте! Для точного ответа необходимо уточнить информацию у менеджера.'
  return { scenario, status, question: item.question, score: item.score, priority: item.priority, evidence, draft, requiresReview: true, autoSend: false } as const
}
export function simulateDecision(result: ReturnType<typeof simulateRag>, decision: Exclude<DemoDecision, 'pending'>, draft: string) {
  if (decision === 'approved' && (!draft.trim() || result.status === 'unavailable')) return null
  return { decision, draft: draft.trim(), edited: draft.trim() !== result.draft, crm: decision === 'approved' ? 'Одобрено менеджером' : 'Отклонено менеджером', autoSend: false } as const
}
// Illustrative telemetry only. These numbers are never represented as live measurements.
export const telemetryExample = [
  { stage: 'Классификация', input: 260, output: 48, ms: 460 },
  { stage: 'Эмбеддинг запроса', input: null, output: null, ms: 180 },
  { stage: 'Гибридный поиск', input: null, output: null, ms: 145 },
  { stage: 'Проверка источников', input: 426, output: 64, ms: 710 },
] as const
export function summarizeDemoRag() {
  const results = (Object.keys(demoRagCases) as DemoRagCase[]).map(simulateRag)
  return { total: results.length, supported: results.filter(r => r.status === 'supported').length, insufficient: results.filter(r => r.status === 'insufficient').length, unavailable: results.filter(r => r.status === 'unavailable').length, tokens: telemetryExample.reduce((sum, stage) => sum + (stage.input ?? 0) + (stage.output ?? 0), 0), duration: telemetryExample.reduce((sum, stage) => sum + stage.ms, 0) }
}
