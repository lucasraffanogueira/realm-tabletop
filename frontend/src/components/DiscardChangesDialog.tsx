import { useEffect, useId, useRef, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useModal } from '../hooks/useModal'

const DEFAULT_WARNING = 'Você tem alterações não salvas nesta seção. Se continuar, elas serão perdidas.'

interface DiscardChangesDialogProps {
  // Continuar editando (Cancelar, ESC ou X desta confirmação). Nada é descartado.
  onKeepEditing: () => void
  // Confirma o descarte das alterações e executa a ação que estava pendente.
  onDiscard: () => void
  returnFocusRef: RefObject<HTMLElement | null>
  // Texto de aviso. Padrão: alterações em uma seção.
  warning?: string
}

// Confirmação antes de descartar um formulário com alterações não salvas.
// O foco inicial fica em "Continuar editando", para que um Enter acidental não descarte nada.
export function DiscardChangesDialog({
  onKeepEditing,
  onDiscard,
  returnFocusRef,
  warning = DEFAULT_WARNING,
}: DiscardChangesDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const keepRef = useRef<HTMLButtonElement>(null)
  const baseId = useId()
  const titleId = `${baseId}-title`
  const warningId = `${baseId}-warning`

  const { onDialogKeyDown } = useModal({
    dialogRef,
    returnFocusRef,
    onClose: onKeepEditing,
    closeDisabled: false,
  })

  useEffect(() => {
    keepRef.current?.focus()
  }, [])

  return createPortal(
    <div className="modal-backdrop is-nested">
      <div
        ref={dialogRef}
        className="form-dialog discard-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={warningId}
        tabIndex={-1}
        onKeyDown={onDialogKeyDown}
      >
        <header className="notes-header">
          <div>
            <h2 id={titleId} className="notes-title">
              Descartar alterações?
            </h2>
          </div>
          <button type="button" className="icon-btn" onClick={onKeepEditing} aria-label="Fechar e continuar editando">
            ×
          </button>
        </header>

        <div className="form-body">
          <p id={warningId} className="danger-note">
            {warning}
          </p>
          <div className="form-actions">
            <button ref={keepRef} type="button" className="btn" onClick={onKeepEditing}>
              Continuar editando
            </button>
            <button type="button" className="btn btn-danger" onClick={onDiscard}>
              Descartar alterações
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
