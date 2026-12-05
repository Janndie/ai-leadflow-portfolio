import { z } from 'zod'

export const knowledgeStatus = z.enum(['draft', 'processing', 'ready', 'failed', 'archived'])
export const jobStatus = z.enum(['pending', 'processing', 'retry', 'completed', 'failed', 'cancelled'])
const count = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
  .pipe(z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER))
const timestamp = z.iso.datetime({ offset: true })
export const knowledgeDocument = z.object({
  id: z.uuid(), title: z.string(), category: z.string(), status: knowledgeStatus,
  version: z.number().int().positive(), created_at: timestamp, updated_at: timestamp,
  chunk_count: count, job_status: jobStatus.nullable(),
  attempts: z.number().int().nonnegative().nullable(), last_error_code: z.string().nullable(),
})
export const knowledgeDetail = knowledgeDocument.extend({ content: z.string() })
export const knowledgePage = z.object({
  items: z.array(knowledgeDocument).max(50), limit: z.number().int().min(1).max(50),
  offset: z.number().int().min(0).max(10000),
})
export const knowledgeMutation = z.object({
  outcome: z.enum(['created', 'already_created', 'updated']),
  id: z.uuid(), version: z.number().int().positive(), status: z.enum(['draft', 'archived']),
})
export const knowledgeQueueResult = z.object({
  outcome: z.enum(['queued', 'already_queued']), id: z.uuid(), version: z.number().int().positive(),
  job_id: z.uuid(), job_status: jobStatus,
})
export const knowledgeFields = z.strictObject({
  title: z.string().trim().min(1).max(250).refine(s => !s.includes('\0')),
  content: z.string().trim().min(1).max(20000).refine(s => !s.includes('\0')),
  category: z.string().trim().min(1).max(100).refine(s => !s.includes('\0')),
})
export type KnowledgeDocument = z.infer<typeof knowledgeDocument>
export type KnowledgeDetail = z.infer<typeof knowledgeDetail>
export type KnowledgeFields = z.infer<typeof knowledgeFields>
export type KnowledgePage = z.infer<typeof knowledgePage>

export function isFrozenKnowledge(id: string) {
  return id.toLowerCase().startsWith('a1000000-0000-4000-8000-')
}
export function isKnowledgeBusy(doc: KnowledgeDocument) {
  return doc.status === 'processing' || ['pending', 'processing', 'retry'].includes(doc.job_status ?? '')
}
export function knowledgeLabel(doc: KnowledgeDocument): string {
  if (doc.status === 'archived') return 'В архиве'
  if (doc.job_status === 'pending') return 'В очереди'
  if (doc.job_status === 'retry') return 'Ожидает повтора'
  if (doc.status === 'processing' || doc.job_status === 'processing') return 'Индексация'
  if (doc.status === 'ready') return 'Готов'
  if (doc.status === 'failed') return 'Ошибка'
  return 'Черновик'
}
const categoryLabels: Record<string, string> = {
  general: 'Общее', services: 'Услуги и тарифы', crm: 'CRM', telegram: 'Telegram',
  ai: 'Искусственный интеллект', automation: 'Автоматизация', support: 'Поддержка',
  billing: 'Оплата и договор', consultation: 'Консультации', security: 'Безопасность',
  process: 'Этапы работы', test: 'Тестирование',
}
export function knowledgeCategoryLabel(category: string) {
  return Object.hasOwn(categoryLabels, category) ? categoryLabels[category]! : category
}
export const playgroundResult = z.object({
  status: z.enum(['supported','insufficient','unavailable']),
  answer: z.string().max(10008).nullable(),
  requires_review: z.literal(true),
  candidates: z.array(z.object({
    document_id:z.uuid(), chunk_id:z.uuid(), document_title:z.string(), category:z.string(),
    chunk_index:z.number().int().nonnegative(), similarity:z.number().min(-1.000001).max(1.000001),
    lexical_match:z.boolean(), semantic_match:z.boolean(), rrf_score:z.number().finite().nonnegative(),
  })).max(5),
  evidence: z.array(z.object({
    document_id:z.uuid(),chunk_id:z.uuid(),document_title:z.string(),quote:z.string().min(8).max(2000),
  })).max(5),
  timing: z.object({embedding_ms:count,search_ms:count,grounding_ms:count,total_ms:count}),
}).superRefine((data,ctx)=>{
  const valid = data.status === 'supported'
    ? data.evidence.length > 0 && data.answer === [...new Set(data.evidence.map(e=>e.quote))].join('\n\n')
    : data.answer === null && data.evidence.length === 0
  if (!valid || data.evidence.some(e=>!data.candidates.some(c=>c.chunk_id===e.chunk_id && c.document_id===e.document_id && c.document_title===e.document_title)))
    ctx.addIssue({code:'custom',message:'Invalid evidence contract'})
})
export type PlaygroundResult = z.infer<typeof playgroundResult>
export const testLeadScenario = z.enum(['consultation','crm','unknown'])
export type TestLeadScenario = z.infer<typeof testLeadScenario>
export const testLeadResult = z.object({
  version:z.literal(1),mode:z.literal('synthetic-lead-v1'),run_id:z.uuid(),scenario:testLeadScenario,
  message:z.string().min(1).max(1200),
  classification:z.object({category:z.enum(['crm','ai','telegram','automation','support','billing','other']),
    score:z.number().int().min(0).max(100),priority:z.enum(['low','medium','high'])}).nullable(),
  review_saved:z.boolean().optional(),notification_requested:z.boolean().optional(),classification_ms:count,rag:playgroundResult,draft_response:z.string().max(10100),
  requires_review:z.literal(true),auto_send:z.literal(false),decision:z.literal('pending'),
  delivery:z.literal('preview_only'),total_ms:count,
}).superRefine((data,ctx)=>{
  const expected=data.rag.status==='supported'&&data.rag.answer
    ? 'Здравствуйте!\n\n'+data.rag.answer
    : 'Здравствуйте! Для точного ответа необходимо уточнить информацию у менеджера.'
  if(data.draft_response!==expected)ctx.addIssue({code:'custom',message:'Invalid draft contract'})
})
export type TestLeadResult=z.infer<typeof testLeadResult>
export const reviewRecord=z.object({
  id:z.uuid(),snapshot:testLeadResult,draft:z.string().min(1).max(10100),
  version:z.number().int().positive(),decision:z.enum(['pending','approved','rejected']),
  delivery:z.enum(['not_requested','queued','sending','sent','uncertain']),updated_at:z.string(),
  crm:z.object({status:z.enum(['pending','syncing','synced','blocked']),deal_id:z.string().regex(/^[1-9]\d{0,14}$/).nullable(),synced_version:z.number().int().nonnegative(),deal_url:z.string().regex(/^https:\/\/[a-z0-9-]+\.bitrix24\.ru\/crm\/deal\/details\/[1-9]\d{0,14}\/$/).nullable(),last_error:z.enum(['CRM_UNCERTAIN','CRM_CONFLICT','CRM_UNAVAILABLE']).nullable()}).nullable().optional(),
}).refine(r=>r.id===r.snapshot.run_id)
export type ReviewRecord=z.infer<typeof reviewRecord>
export const knowledgeErrors: Record<string, string> = {
  DOCUMENT_NOT_FOUND: 'Документ не найден.',
  DOCUMENT_PROTECTED: 'Этот документ защищён от изменений.',
  DOCUMENT_CONFLICT: 'Идентификатор уже используется. Обновите список документов.',
  VERSION_CONFLICT: 'Документ уже изменён. Откройте актуальную версию перед сохранением.',
  DOCUMENT_ARCHIVED: 'Архивный документ нельзя изменить.',
  DOCUMENT_BUSY: 'Документ обрабатывается. Дождитесь окончания индексации.',
  INVALID_DOCUMENT: 'Проверьте название, категорию и текст документа.',
  SENSITIVE_DOCUMENT: 'В документе обнаружены возможные персональные данные или секреты. Удалите их и используйте только синтетический текст.',
  KNOWLEDGE_UNAVAILABLE: 'База знаний временно недоступна.',
  NOT_FOUND: 'Раздел базы знаний пока не включён на сервере.',
  REQUEST_CONFLICT: 'Идентификатор задания уже используется. Обновите документ.',
  INVALID_INDEX_REQUEST: 'Подтвердите обработку синтетических данных и проверьте версию.',
  INDEX_APPROVAL_REQUIRED: 'Требуется подтверждение обработки синтетических данных.',
  INVALID_DOCUMENT_STATE: 'Документ нельзя индексировать в текущем состоянии.',
  REVIEW_DISABLED: 'Сохранение тестовых решений не включено.',
  REVIEW_UNAVAILABLE: 'Хранилище тестовых решений временно недоступно.',
  TEST_RUN_NOT_FOUND: 'Тестовая заявка не найдена.',
  TELEGRAM_NOT_CONFIGURED: 'Тестовый Telegram-бот ещё не настроен.',
  TEST_RUN_DECIDED: 'Решение по заявке уже принято.',
  TEST_LEAD_DISABLED: 'Тестовые заявки не включены на сервере.',
  INVALID_TEST_LEAD: 'Выберите один из предусмотренных тестовых сценариев.',
  PLAYGROUND_DISABLED: 'Тестирование RAG не включено на сервере.',
  INVALID_PLAYGROUND_REQUEST: 'Введите вопрос и подтвердите синтетический характер данных.',
  SENSITIVE_QUERY: 'Вопрос похож на персональные данные или секрет. Удалите их перед отправкой.',
  PLAYGROUND_BUSY: 'Другой запрос обрабатывается. Повторите попытку после его завершения.',
  RATE_LIMITED: 'Превышен лимит запросов. Повторите через минуту.',
  INDEXING_DISABLED: 'Индексация пока отключена.',
}
