import { z } from 'zod'

const singleLine = (value: string) => value.trim().replace(/\s+/gu, ' ')
const normalizeMessage = (value: string) => value.trim().replace(/[^\S\n]+/gu, ' ')

export const leadFormSchema = z.object({
  fullName: z.string().transform(singleLine).pipe(z.string().min(2, 'Введите имя из двух или более символов').max(100, 'До 100 символов')),
  email: z.string().trim().max(254, 'До 254 символов').pipe(z.email('Укажите корректный email')),
  phone: z.string().transform(singleLine).pipe(z.string().max(30, 'До 30 символов').refine(
    value => !value || (/^\+?[\d ().-]+$/.test(value) && value.replace(/\D/g, '').length >= 7 && value.replace(/\D/g, '').length <= 15),
    'Укажите телефон с 7–15 цифрами',
  )),
  company: z.string().transform(singleLine).pipe(z.string().max(120, 'До 120 символов')),
  message: z.string().transform(normalizeMessage).pipe(z.string().min(10, 'Опишите задачу минимум в 10 символах').max(2_000, 'До 2000 символов')),
  consent: z.boolean().refine(Boolean, 'Подтвердите согласие на обработку данных'),
})

export type LeadFormValues = z.input<typeof leadFormSchema>
export const leadFormFields = leadFormSchema.keyof()
export const emptyForm: LeadFormValues = { fullName: '', email: '', phone: '', company: '', message: '', consent: false }
export const sampleForm: LeadFormValues = {
  fullName: 'Анна Примерова',
  email: 'demo@leadflow.example',
  phone: '+1 202 555 0100',
  company: 'Демо Команда',
  message: 'Хотим автоматически распределять входящие заявки между отделами и сохранять их в CRM.',
  consent: true,
}

export function toLeadRequest(values: LeadFormValues) {
  const { phone, company, ...required } = values
  return { ...required, ...(phone ? { phone } : {}), ...(company ? { company } : {}), source: 'website' as const }
}
