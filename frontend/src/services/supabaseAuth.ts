import { createClient } from '@supabase/supabase-js'
import { isDemoMode } from './config'

function createSupabaseAuth() {
  if (isDemoMode) return null
  const url = import.meta.env.VITE_SUPABASE_URL?.trim()
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim()
  if (!url || !key?.startsWith('sb_publishable_')) return null

  try {
    const authUrl = new URL(url)
    if (authUrl.protocol !== 'https:' || authUrl.username || authUrl.password) return null

    const storageKey = `sb-${authUrl.hostname.split('.')[0]}-auth-token`
    let storage: Storage | undefined
    try {
      localStorage.removeItem(storageKey)
      localStorage.removeItem(`${storageKey}-code-verifier`)
    } catch { /* Browser storage can be disabled. */ }
    try {
      storage = sessionStorage
    } catch { /* Browser storage can be disabled. */ }

    return createClient(url, key, {
      auth: { detectSessionInUrl: false, persistSession: Boolean(storage), storage, storageKey },
      global: { fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }) },
    }).auth
  } catch {
    return null
  }
}

export const supabaseAuth = createSupabaseAuth()
