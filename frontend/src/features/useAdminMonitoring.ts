import { useEffect, useRef, useState } from 'react'
import { AdminApiError, isAccessDenied, type AdminMonitoring } from '../services/adminApi'

const POLL_INTERVAL_MS = 30_000

interface MonitoringState {
  data?: AdminMonitoring
  updatedAt?: number
  error?: string
  refreshing: boolean
}

export function useAdminMonitoring(
  load: (signal: AbortSignal) => Promise<AdminMonitoring>,
  onAccessDenied: (error: AdminApiError) => void,
) {
  const [state, setState] = useState<MonitoringState>({ refreshing: true })
  const refreshPage = useRef<() => void>(null)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let inFlight = false
    let interval: number | undefined

    async function refresh() {
      if (inFlight || signal.aborted || document.hidden) return
      inFlight = true
      setState(previous => ({ ...previous, refreshing: true }))
      try {
        const data = await load(signal)
        if (!signal.aborted) setState({ data, updatedAt: Date.now(), refreshing: false })
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof AdminApiError && isAccessDenied(error)) {
          controller.abort()
          window.clearInterval(interval)
          onAccessDenied(error)
          return
        }
        const message = error instanceof AdminApiError ? error.message : 'Не удалось загрузить мониторинг.'
        setState(previous => ({ ...previous, error: message, refreshing: false }))
      } finally {
        inFlight = false
      }
    }

    function syncVisibility() {
      window.clearInterval(interval)
      if (document.hidden || signal.aborted) return
      void refresh()
      interval = window.setInterval(refresh, POLL_INTERVAL_MS)
    }

    refreshPage.current = refresh
    document.addEventListener('visibilitychange', syncVisibility)
    syncVisibility()
    return () => {
      controller.abort()
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', syncVisibility)
      refreshPage.current = null
    }
  }, [load, onAccessDenied])

  return { ...state, refresh: () => refreshPage.current?.() }
}
