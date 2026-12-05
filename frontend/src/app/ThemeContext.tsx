import { createContext, use, useEffect, useState, type ReactNode } from 'react'
import { useCookieConsent } from '../privacy/CookieConsent'
import { themeStorageKey } from '../privacy/cookiePreferences'

export type Theme = 'light' | 'dark'

type ThemeContextValue = {
  theme: Theme
  toggleTheme: () => void
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

export function ThemeProvider({ children }: { children: ReactNode }) {
  const { preference } = useCookieConsent()
  const rememberTheme = preference?.functional === true
  const [theme, setTheme] = useState<Theme>(() => {
    if (!rememberTheme) return 'light'
    try { return window.localStorage.getItem(themeStorageKey) === 'dark' ? 'dark' : 'light' }
    catch { return 'light' }
  })

  const toggleTheme = () => setTheme(previous => previous === 'light' ? 'dark' : 'light')

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    if (rememberTheme) {
      try { window.localStorage.setItem(themeStorageKey, theme) } catch { /* The current theme still applies with storage disabled. */ }
    }
  }, [theme, rememberTheme])

  return <ThemeContext value={{ theme, toggleTheme }}>{children}</ThemeContext>
}

export function useTheme() {
  const context = use(ThemeContext)
  if (!context) throw new Error('ThemeProvider is required')
  return context
}
