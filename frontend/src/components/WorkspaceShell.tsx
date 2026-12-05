import { useEffect, useId, useRef, type ReactNode } from 'react'
import { Menu, X } from 'lucide-react'
import { useLocation } from 'react-router-dom'
import { Brand } from './ui'

type WorkspaceShellProps = {
  contentId: string
  label: string
  navigation: (close?: () => void) => ReactNode
  breadcrumb: ReactNode
  actions: ReactNode
  footer?: ReactNode
  children: ReactNode
}

export function WorkspaceShell({ contentId, label, navigation, breadcrumb, actions, footer, children }: WorkspaceShellProps) {
  const dialogId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const menuButton = useRef<HTMLButtonElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const main = useRef<HTMLElement>(null)
  const { pathname } = useLocation()
  const previousPath = useRef(pathname)

  useEffect(() => {
    if (previousPath.current !== pathname) {
      previousPath.current = pathname
      main.current?.focus({ preventScroll: true })
    }
  }, [pathname])

  useEffect(() => {
    const media = window.matchMedia('(min-width: 961px)')
    const closeOnDesktop = () => {
      if (media.matches) dialog.current?.close()
    }
    media.addEventListener('change', closeOnDesktop)
    return () => media.removeEventListener('change', closeOnDesktop)
  }, [])

  return <div className="workspace-shell">
    <a className="skip-link" href={`#${contentId}`}>К содержанию</a>
    <aside className="workspace-nav workspace-rail">
      <Brand />
      <p className="workspace-label">{label}</p>
      {navigation()}
    </aside>
    <dialog id={dialogId} ref={dialog} className="workspace-dialog" aria-label={`Меню · ${label}`}
      onClose={() => {
        if (document.activeElement !== main.current) menuButton.current?.focus()
      }}
      onClick={event => {
        if (event.target === event.currentTarget) dialog.current?.close()
      }}>
      <div className="workspace-nav workspace-drawer">
        <div className="workspace-drawer-heading">
          <Brand />
          <button className="icon-button" type="button" ref={closeButton} aria-label="Закрыть меню" onClick={() => dialog.current?.close()}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <p className="workspace-label">{label}</p>
        {navigation(() => dialog.current?.close())}
      </div>
    </dialog>
    <div className="workspace-body">
      <header className="workspace-topbar">
        <div className="workspace-path">
          <button className="icon-button workspace-menu" type="button" ref={menuButton}
            aria-label="Открыть меню" aria-controls={dialogId} aria-haspopup="dialog"
            onClick={() => {
              dialog.current?.showModal()
              closeButton.current?.focus()
            }}>
            <Menu size={21} aria-hidden="true" />
          </button>
          {breadcrumb}
        </div>
        <div className="workspace-actions">{actions}</div>
      </header>
      <main ref={main} id={contentId} className="workspace-main" tabIndex={-1}>{children}</main>
      {footer}
    </div>
  </div>
}
