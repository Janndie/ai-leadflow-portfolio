import { z } from 'zod'

const storageKey = 'ai-leadflow:lead-submission'
const attemptSchema = z.object({
  key: z.uuidv4(),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  guestCode: z.string().regex(/^[a-f0-9]{64}$/).optional(),
})
type Attempt = z.infer<typeof attemptSchema>

function readAttempt(): Attempt | undefined {
  try {
    const raw = sessionStorage.getItem(storageKey)
    return raw ? attemptSchema.safeParse(JSON.parse(raw)).data : undefined
  } catch {
    return undefined
  }
}

export const toHex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

export async function digestText(value: string) {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))))
}

export function createLeadIdempotency() {
  let pending: Attempt | undefined

  return {
    async prepare(body: string, guest = false) {
      const fingerprint = await digestText(body)
      const previous = pending ?? readAttempt()
      if (previous?.fingerprint === fingerprint) {
        pending = previous
        return previous
      }

      pending = { key: crypto.randomUUID(), fingerprint, ...(guest && { guestCode: toHex(crypto.getRandomValues(new Uint8Array(32))) }) }
      try {
        sessionStorage.setItem(storageKey, JSON.stringify(pending))
      } catch {
        // Storage can be blocked even when the in-memory attempt is available.
      }
      return pending
    },
    clear(key: string) {
      if (pending?.key === key) pending = undefined
      try {
        if (readAttempt()?.key === key) sessionStorage.removeItem(storageKey)
      } catch {
        // Storage can be blocked even when the in-memory attempt is available.
      }
    },
  }
}
