import { useEffect, useState } from 'react'
import { AdminApiError, isAccessDenied } from '../services/adminApi'

export function useAdminResource<T>(load: (signal: AbortSignal) => Promise<T>, onAccessDenied: (error: AdminApiError) => void) {
  const [attempt, setAttempt] = useState(0)
  const [snapshot, setSnapshot] = useState<{ load: typeof load; attempt: number; result: T | AdminApiError }>()

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    load(signal).then(result => {
      if (!signal.aborted) setSnapshot({ load, attempt, result })
    }).catch((error: unknown) => {
      if (signal.aborted) return
      const failure = error instanceof AdminApiError ? error : new AdminApiError('Не удалось загрузить данные.')
      if (isAccessDenied(failure)) onAccessDenied(failure)
      else setSnapshot({ load, attempt, result: failure })
    })
    return () => controller.abort()
  }, [load, attempt, onAccessDenied])

  return {
    result: snapshot?.load === load && snapshot.attempt === attempt ? snapshot.result : null,
    retry: () => setAttempt(value => value + 1),
  }
}
