import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetModules()
})

it('blocks live adapters even with server settings present in demo mode', async () => {
  vi.stubEnv('MODE', 'demo')
  vi.stubEnv('VITE_USE_MOCK_API', 'false')
  vi.stubEnv('VITE_API_BASE_URL', 'https://api.example.test')
  vi.stubEnv('VITE_SUPABASE_URL', 'https://auth.example.test')
  vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test_key')

  const fetcher = vi.fn(() => { throw new Error('Unexpected request') })
  vi.stubGlobal('fetch', fetcher)

  const { isMockMode } = await import('./config')
  const { supabaseAuth } = await import('./supabaseAuth')
  const { privacyApi } = await import('../privacy/privacyApi')
  expect(isMockMode).toBe(true)
  expect(supabaseAuth).toBeNull()
  await expect(privacyApi.consents({ token: 'synthetic' }, 0)).rejects.toThrow('демонстрационном режиме')
  expect(fetcher).not.toHaveBeenCalled()
})
