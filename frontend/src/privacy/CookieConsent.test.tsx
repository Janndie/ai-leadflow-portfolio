import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { CookieConsentProvider } from './CookieConsent'

describe('Баннер выбора Cookie', () => {
  it('показывает три действия при первом визите и отключает необязательные категории', () => {
    const html = renderToStaticMarkup(<MemoryRouter><CookieConsentProvider><main>Основное содержимое</main></CookieConsentProvider></MemoryRouter>)
    expect(html).toContain('Основное содержимое')
    expect(html).toContain('Принять все')
    expect(html).toContain('Отклонить необязательные')
    expect(html).toContain('Настроить')
    expect(html.match(/type="checkbox"/g)).toHaveLength(3)
    expect(html).not.toContain('checked=""')
  })
})
