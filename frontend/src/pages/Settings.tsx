import { Moon, Sun } from 'lucide-react'
import { useDemo } from '../app/DemoLayout'
import { PageHeading, Panel } from '../components/ui'
import { CookieSettingsButton } from '../privacy/CookieConsent'

export default function Settings() {
  const { theme, toggleTheme } = useDemo()
  return <>
    <PageHeading title="Настройки" description="Оформление сайта и демопанели." />
    <Panel title="Внешний вид">
      <div className="theme-setting"><div><h3>Тема интерфейса</h3><p>Тема применяется к главной странице и демопанели. Чтобы сохранить выбор между посещениями, разрешите функциональное хранение.</p></div>
        <button type="button" className="button button-outline" role="switch" aria-checked={theme === 'dark'} aria-label="Тёмная тема" onClick={toggleTheme}>
          {theme === 'dark' ? <Moon size={18} aria-hidden="true" /> : <Sun size={18} aria-hidden="true" />}
          {theme === 'dark' ? 'Тёмная тема' : 'Светлая тема'}
        </button>
      </div>
      <CookieSettingsButton />
    </Panel>
  </>
}
