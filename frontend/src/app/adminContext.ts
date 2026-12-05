import type { Dispatch, SetStateAction } from 'react'
import { useOutletContext } from 'react-router-dom'
import type { AdminApi, AdminApiError } from '../services/adminApi'

export interface AdminListControls {
  offset: number
  query: string
  status: string
  priority: string
}

export const initialAdminListControls: AdminListControls = { offset: 0, query: '', status: '', priority: '' }

export interface AdminContext {
  api: AdminApi
  token: string
  onAccessDenied: (error: AdminApiError) => void
  controls: AdminListControls
  setControls: Dispatch<SetStateAction<AdminListControls>>
}

export function useAdmin() {
  return useOutletContext<AdminContext>()
}
