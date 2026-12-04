import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { deleteCharacterDataSection, type CharacterDataSection } from '../api/characterDataApi'
import { useModal } from '../hooks/useModal'
import { formatDateTime, shortId } from '../utils/format'

const PREVIEW_CHARACTERS = 280

// Prévia em texto puro, com corte por caractere (sem quebrar pares de caracteres).
function previewOf(content: string): { text: string; truncated: boolean } {
  const chars = Array.from(content)
  if (chars.length <= PREVIEW_CHARACTERS) return { text: content, truncated: false }
  return { text: chars.slice(0, PREVIEW_CHARACTERS).join(''), truncated: true }
}

interface DeleteSectionDialogProps {
  campaignId: string
  section: CharacterDataSection
  onClose: () => void
  onDeleted: (sectionId: string) => void
  onBusyChange: (busy: boolean) => void
  returnFocusRef: RefObject<HTMLElement | null>
}

export function DeleteSectionDialog({
  campaignId,
  section,
  onClose,
  onDeleted,
  onBusyChange,
  returnFocusRef,
}: DeleteSectionDialogProps) {
  const [submitting, setSubmitting] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const submittingRef = useRef(false)
  const dialogRef = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const baseId = useId()
  const titleId = `${baseId}-title`
  const warningId = `${baseId}-warning`
  const errorId = `${baseId}-error`

  const { onDialogKeyDown } = useModal({
    dialogRef,
    returnFocusRef,
    onClose,
    closeDisabled: submitting,
  })

  // O foco inicial fica em "Cancelar", para uma exclusão nunca acontecer por Enter acidental.
  useEffect(() => {
    cancelRef.current?.focus()
  }, [])

  const preview = previewOf(section.content)

  async function handleConfirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    // Impede requisições duplicadas enquanto a exclusão estiver em andamento.
    if (submittingRef.current) return

    submittingRef.current = true
    setSubmitting(true)
    onBusyChange(true)
    setFailure(null)

    // Usa somente o ID único da seção escolhida.
    const result = await deleteCharacterDataSection(campaignId, section.id)
    submittingRef.current = false
    onBusyChange(false)

    if (result.ok) {
      onDeleted(section.id)
      return
    }
    setSubmitting(false)
    setFailure(result.message)
  }

  return createPortal(
    <div className="modal-backdrop is-nested">
      <div
        ref={dialogRef}
        className="form-dialog delete-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={failure ? `${warningId} ${errorId}` : warningId}
        tabIndex={-1}
        onKeyDown={onDialogKeyDown}
      >
        <header className="notes-header">
          <div>
            <h2 id={titleId} className="notes-title">
              Excluir seção
            </h2>
            <p className="notes-campaign">{section.title}</p>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={submitting}
            aria-label="Fechar confirmação de exclusão da seção"
          >
            ×
          </button>
        </header>

        <form className="form-body" onSubmit={handleConfirm} noValidate>
          <dl className="delete-details">
            <div>
              <dt>Título</dt>
              <dd>{section.title}</dd>
            </div>
            <div>
              <dt>Ordem</dt>
              <dd>{section.sortOrder}</dd>
            </div>
            <div>
              <dt>Criada em</dt>
              <dd>{formatDateTime(section.createdAt)}</dd>
            </div>
            <div>
              <dt>Código</dt>
              <dd className="delete-code">{shortId(section.id)}</dd>
            </div>
          </dl>

          <div className="delete-preview">
            <p className="delete-preview-label">Prévia do conteúdo</p>
            {/* Texto puro: nenhum HTML ou Markdown é interpretado na prévia. */}
            {section.content.length > 0 ? (
              <div className="delete-preview-text">
                {preview.text}
                {preview.truncated && <span className="delete-preview-more">… (conteúdo cortado na prévia)</span>}
              </div>
            ) : (
              <p className="cd-no-content">Sem conteúdo.</p>
            )}
          </div>

          <p id={warningId} className="danger-note">
            Esta ação é permanente. A seção será removida e não poderá ser recuperada. As demais seções desta campanha
            não são alteradas.
          </p>

          {failure && (
            <p id={errorId} className="form-error" role="alert">
              {failure}
            </p>
          )}

          <div className="form-actions">
            <button ref={cancelRef} type="button" className="btn" onClick={onClose} disabled={submitting}>
              Cancelar
            </button>
            <button type="submit" className="btn btn-danger" disabled={submitting}>
              {submitting ? 'Excluindo...' : 'Excluir seção'}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  )
}