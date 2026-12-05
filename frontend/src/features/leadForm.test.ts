import { describe, expect, it } from 'vitest'
import { emptyForm, leadFormSchema, sampleForm, toLeadRequest } from './leadForm'

describe('Валидация публичной формы', () => {
  it('возвращает ошибки для незаполненных обязательных полей', () => {
    const result = leadFormSchema.safeParse(emptyForm)
    expect(result.error?.issues.map(issue => issue.path[0])).toEqual(['fullName', 'email', 'message', 'consent'])
  })

  it('отклоняет неверный email, телефон и превышение длины', () => {
    const result = leadFormSchema.safeParse({ ...sampleForm, email: 'incorrect', phone: '42', message: 'x'.repeat(2_001) })
    expect(result.error?.issues.map(issue => issue.path[0])).toEqual(['email', 'phone', 'message'])
  })

  it('нормализует пробелы, сохраняет переносы строк и пропускает пустые необязательные поля', () => {
    const values = leadFormSchema.parse({
      ...sampleForm, fullName: '  Анна   Примерова ', email: ' demo@leadflow.example ',
      phone: '', company: '  ', message: ' Тестовая   задача\nДетали задачи ',
    })
    expect(toLeadRequest(values)).toEqual({
      fullName: 'Анна Примерова', email: 'demo@leadflow.example', message: 'Тестовая задача\nДетали задачи',
      consent: true, source: 'website',
    })
  })
})
