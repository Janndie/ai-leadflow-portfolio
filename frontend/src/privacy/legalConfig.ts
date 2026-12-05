export const consentDocument = {
  purpose: "lead_intake",
  basis: "consent",
  documentVersion: "demo-1",
  textVersion: "demo-1",
  publishedAt: "2026-12-02",
  title: "Согласие на обработку данных тестовой заявки",
  text: "Я соглашаюсь на обработку данных тестовой заявки для её рассмотрения и подготовки ответа. Использую только вымышленные имя, контактные данные, компанию и описание задачи. В рамках демонстрации данные записываются в базу, анализируются средствами Gemini через n8n и могут передаваться в Bitrix24, Telegram и Resend для проверки сценария. Отозвать согласие можно в центре приватности по номеру заявки и коду доступа или из аккаунта, использованного при отправке. Реквизиты оператора и сроки хранения для работы с реальными данными подлежат утверждению.",
} as const;

export const cookiePolicyVersion = "1";

type OperatorDetails = {
  legalName: string | null
  registrationNumber: string | null
  taxNumber: string | null
  address: string | null
  privacyContact: string | null
  retentionSchedule: string | null
}

export const operator: OperatorDetails = {
  legalName: null,
  registrationNumber: null,
  taxNumber: null,
  address: null,
  privacyContact: null,
  retentionSchedule: null,
}

export const legalEdition = { version: 'demo-1', publishedAt: '2026-12-02' }

export const legalLinks = {
  policy: { label: 'Политика обработки персональных данных', path: '/privacy/policy' },
  consent: { label: 'Согласие на обработку персональных данных', path: '/privacy/consent' },
  cookies: { label: 'Политика использования Cookie', path: '/privacy/cookies' },
  terms: { label: 'Пользовательское соглашение', path: '/privacy/terms' },
  operator: { label: 'Контакты оператора', path: '/privacy/operator' },
} as const

export type LegalDocument = keyof typeof legalLinks
