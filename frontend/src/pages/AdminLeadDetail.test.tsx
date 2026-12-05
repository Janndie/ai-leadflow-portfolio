import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { initialAdminListControls, type AdminContext } from '../app/adminContext'
import { useAdminResource } from '../features/useAdminResource'
import { createAdminApi, type AdminLeadDetail as LeadDetail } from '../services/adminApi'
import AdminLeadDetail from './AdminLeadDetail'

vi.mock('../features/useAdminResource')

const createdAt = '2026-11-30T12:00:00Z'
const editedAt = '2026-11-30T12:10:00Z'
const decidedAt = '2026-11-30T12:20:00Z'
const detail: LeadDetail = {
  lead: {
    id: 'lead-1', full_name: 'Клиент', email: 'client@example.test', phone: null, company: null,
    source: 'website', status: 'synced', message: 'Описание задачи', created_at: createdAt, updated_at: createdAt,
  },
  analysis: null, workflowRuns: [], events: [], response: null, managerDecision: null,
}

function renderDetail(overrides: Partial<LeadDetail> = {}) {
  vi.mocked(useAdminResource).mockReturnValue({ result: { ...detail, ...overrides }, retry: vi.fn() })
  const context: AdminContext = {
    api: createAdminApi(async () => 'token'), token: 'token', onAccessDenied: vi.fn(),
    controls: initialAdminListControls, setControls: vi.fn(),
  }
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={['/admin/leads/lead-1']}>
      <Routes>
        <Route element={<Outlet context={context} />}>
          <Route path="/admin/leads/:id" element={<AdminLeadDetail />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )
}

describe('Ответ клиенту в карточке заявки', () => {
  it('показывает три версии текста, даты и отдельное решение менеджера', () => {
    const html = renderDetail({
      response: {
        originalResponse: 'Строка Gemini\nВторая строка', editedResponse: 'Правка текста', finalResponse: 'Итоговый текст', editedAt,
      },
      managerDecision: { action: 'approve', decidedAt },
    })

    expect(html).toContain('Ответ клиенту')
    expect(html).toContain('<h3>Исходный черновик Gemini</h3><p>Строка Gemini\nВторая строка</p>')
    expect(html).toContain('<h3>Подтверждённая правка менеджера</h3><p>Правка текста</p>')
    expect(html).toContain('<h3>Согласованный ответ</h3><p>Итоговый текст</p>')
    expect(html).toContain(`dateTime="${editedAt}"`)
    expect(html).toContain('>В CRM<')
    expect(html).toContain('<dt>Решение менеджера</dt><dd>Одобрено</dd>')
    expect(html).toContain(`<dt>Время принятия решения</dt><dd><time dateTime="${decidedAt}"`)
  })

  it.each([null, { action: 'reject', decidedAt } as const])('не показывает итоговый текст старого API без одобрения %j', managerDecision => {
    const html = renderDetail({
      response: { originalResponse: 'Черновик', editedResponse: 'Правка', editedAt, finalResponse: 'Старый итог' },
      managerDecision,
    })
    expect(html).toContain('Подтверждённая правка менеджера')
    expect(html).not.toContain('Старый итог')
    expect(html).not.toContain('Согласованный ответ')
    expect(html).not.toContain('Тестовая отправка')
  })

  it('показывает принятие тестового письма только при наличии даты', () => {
    const approved = { action: 'approve', decidedAt } as const
    expect(renderDetail({ managerDecision: approved })).toContain('Нет подтверждения')
    expect(renderDetail({
      managerDecision: approved, testEmailDelivery: { status: 'sent', sentAt: null },
    })).toContain('Нет подтверждения')
    expect(renderDetail({
      managerDecision: approved, testEmailDelivery: { status: 'sent', sentAt: decidedAt },
    })).toContain('Принято Resend')
  })

  it('показывает исходный черновик Gemini без правок и окончательного текста', () => {
    const html = renderDetail({ response: { originalResponse: 'Черновик Gemini', editedResponse: '   ', finalResponse: null } })

    expect(html).toContain('<p>Черновик Gemini</p>')
    expect(html).not.toContain('Подтверждённая правка менеджера')
    expect(html).not.toContain('Согласованный ответ')
    expect(html).not.toContain('Черновик ответа пока отсутствует.')
    expect(html).toContain('<dt>Решение менеджера</dt><dd>Ожидается</dd>')
    expect(html).not.toContain('Время принятия решения')
  })

  it.each([null, {}, { originalResponse: '\n  ', editedResponse: null }])(
    'показывает пустое состояние и решение при отсутствии текста %j',
    response => {
      const html = renderDetail({ response, managerDecision: { action: 'reject', decidedAt } })

      expect(html).toContain('Черновик ответа пока отсутствует.')
      expect(html).toContain('>В CRM<')
      expect(html).toContain('<dt>Решение менеджера</dt><dd>Отклонено</dd>')
      expect(html).toContain(`dateTime="${decidedAt}"`)
    },
  )
})

it('отображает полученные тексты как текст и кодирует адрес в mailto', () => {
  const html = renderDetail({
    lead: { ...detail.lead, email: 'name%tag@example.test', message: '<b>Заявка</b>' },
    response: { originalResponse: '<b>Черновик</b>' },
  })
  expect(html).toContain('mailto:name%25tag@example.test')
  expect(html).toContain('&lt;b&gt;Заявка&lt;/b&gt;')
  expect(html).toContain('&lt;b&gt;Черновик&lt;/b&gt;')
})
