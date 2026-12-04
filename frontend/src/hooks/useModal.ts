import { useEffect, useRef, type KeyboardEvent, type RefObject } from 'react'

interface ModalOptions {
  dialogRef: RefObject<HTMLElement | null>
  returnFocusRef: RefObject<HTMLElement | null>
  onClose: () => void
  closeDisabled: boolean
}

// Comportamento comum de janelas modais: ESC fecha, Tab fica preso dentro da janela
// e o foco volta ao botão que abriu a janela.
export function useModal({ dialogRef, returnFocusRef, onClose, closeDisabled }: ModalOptions) {
  const latest = useRef({ onClose, closeDisabled })

  useEffect(() => {
    latest.current = { onClose, closeDisabled }
  })

  useEffect(() => {
    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      if (!latest.current.closeDisabled) latest.current.onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  useEffect(() => {
    const target = returnFocusRef
    return () => {
      target.current?.focus()
    }
  }, [returnFocusRef])

  function onDialogKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Tab' || !dialogRef.current) return

    const focusable = Array.from(
      dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), textarea:not([disabled])'),
    ).filter((el) => el.tabIndex >= 0)
    if (focusable.length === 0) return

    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    const active = document.activeElement

    if (event.shiftKey && (active === first || active === dialogRef.current)) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && active === last) {
      event.preventDefault()
      first.focus()
    }
  }

  return { onDialogKeyDown }
}