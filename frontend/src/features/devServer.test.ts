import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('starts the development proxy on loopback by default', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
  expect(pkg.scripts.dev.split(/\s+/)).toEqual(['vite', '--host', '127.0.0.1'])
})

it('disables the API proxy in demo mode', async () => {
  const { resolveConfig } = await import('vite')
  const config = await resolveConfig({ mode: 'demo' }, 'serve')
  expect(config.server.proxy).toBeUndefined()
})

it('starts the static demo preview without an API proxy', async () => {
  const root = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'))
  expect(root.scripts['demo:preview']).toBe('npm --prefix frontend run preview -- --mode demo')
  const { resolveConfig } = await import('vite')
  const config = await resolveConfig({ mode: 'demo' }, 'serve', 'production', 'production', true)
  expect(config.preview.proxy).toBeUndefined()
})
