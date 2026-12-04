import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from 'react'
import { isRealCampaign, type RealCampaign } from '../hooks/useCampaigns'
import { useModal } from '../hooks/useModal'

// Mesmos limites do backend (campaignInput.ts).
const NAME_MAX_LENGTH = 150
const DESCRIPTION_MAX_LENGTH = 10000
const CREATE_URL = '/api/campaigns'
const TIMEOUT_MS = 8000
const GENERIC_ERROR = 'Não foi possível criar a campanha. Verifique se o servidor local está disponível e tente novamente.'

function countCharacters(text: string): number {
  return Array.from(text).length
}

function readServerError(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null
  const message = (data as { error?: unknown }).error
  return typeof message === 'string' ? message : null
}

interface CreateCampaignDialogProps {
  onClose: () => void
  onCreated: (campaign: RealCampaign) => void
  returnFocusRef: RefObject<HTMLElement | null>
}

export function CreateCampaignDialog({ onClose, onCreated, returnFocusRef }: CreateCampaignDialogProps) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [submitAttempted, setSubmitAttempted] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [serverError, setServerError] = useState<string | null>(null)
  const submittingRef = useRef(false)
  const dialogRef = useRef<HTMLDivElement>(null)
  const nameInputRef = useRef<HTMLInputElement>(null)
  const baseId = useId()
  const titleId = `${baseId}-title`
  const nameId = `${baseId}-name`
  const nameHintId = `${baseId}-name-hint`
  const descriptionId = `${baseId}-description`
  const descriptionHintId = `${baseId}-description-hint`

  const trimmedName = name.trim()
  const trimmedDescription = description.trim()
  const nameLength = countCharacters(trimmedName)
  const descriptionLength = countCharacters(trimmedDescription)

  const nameError =
    trimmedName.length === 0
      ? 'Informe um nome para a campanha.'
      : nameLength > NAME_MAX_LENGTH
        ? `O nome pode ter no máximo ${NAME_MAX_LENGTH} caracteres.`
        : null
  const descriptionError =
    descriptionLength > DESCRIPTION_MAX_LENGTH
      ? `A descrição pode ter no máximo ${DESCRIPTION_MAX_LENGTH} caracteres.`
      : null
  const hasErrors = nameError !== null || descriptionError !== null

  // Erros só aparecem depois da primeira tentativa de envio, ou quando o campo já foi preenchido.
  const showNameError = (submitAttempted || name.length > 0) && nameError !== null
  const showDescriptionError = (submitAttempted || description.length > 0) && descriptionError !== null

  const { onDialogKeyDown } = useModal({
    dialogRef,
    returnFocusRef,
    onClose,
    closeDisabled: submitting,
  })

  useEffect(() => {
    nameInputRef.current?.focus()
  }, [])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    // Impede envio duplicado enquanto uma criação já está em andamento.
    if (submittingRef.current) return
    setSubmitAttempted(true)
    if (hasErrors) return

    submittingRef.current = true
    setSubmitting(true)
    setServerError(null)

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    try {
      const response = await fetch(CREATE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          name: trimmedName,
          description: trimmedDescription.length > 0 ? trimmedDescription : null,
        }),
        signal: controller.signal,
      })
      const data: unknown = await response.json().catch(() => null)
      const campaign = typeof data === 'object' && data !== null ? (data as { campaign?: unknown }).campaign : undefined

      if (response.status === 201 && isRealCampaign(campaign)) {
        onCreated(campaign)
        return
      }
      if (response.status === 400) {
        setServerError(readServerError(data) ?? GENERIC_ERROR)
      } else {
        setServerError(GENERIC_ERROR)
      }
    } catch {
      setServerError(GENERIC_ERROR)
    } finally {
      clearTimeout(timer)
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  return (
    <div className="modal-backdrop">
      <div
        ref={dialogRef}
        className="form-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onDialogKeyDown}
      >
        <header className="notes-header">
          <div>
            <h2 id={titleId} className="notes-title">
              Nova campanha
            </h2>
            <p className="notes-campaign">Dê um nome e, se quiser, uma descrição.</p>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={submitting}
            aria-label="Fechar formulário de nova campanha"
          >
            ×
          </button>
        </header>

        <form className="form-body" onSubmit={handleSubmit} noValidate>
          <div className="field">
            <label htmlFor={nameId}>
              Nome da campanha <span className="field-tag">obrigatório</span>
            </label>
            <input
              id={nameId}
              ref={nameInputRef}
              type="text"
              value={name}
              onChange={(event) => setName(event.target.value)}
              disabled={submitting}
              autoComplete="off"
              aria-invalid={showNameError ? 'true' : 'false'}
              aria-describedby={nameHintId}
            />
            <div className="field-meta">
              <span id={nameHintId} className={showNameError ? 'field-error' : undefined} role={showNameError ? 'alert' : undefined}>
                {showNameError ? nameError : ''}
              </span>
              <span>
                {nameLength}/{NAME_MAX_LENGTH}
              </span>
            </div>
          </div>

          <div className="field">
            <label htmlFor={descriptionId}>
              Descrição <span className="field-tag">opcional</span>
            </label>
            <textarea
              id={descriptionId}
              rows={4}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              disabled={submitting}
              aria-invalid={showDescriptionError ? 'true' : 'false'}
              aria-describedby={descriptionHintId}
            />
            <div className="field-meta">
              <span
                id={descriptionHintId}
                className={showDescriptionError ? 'field-error' : undefined}
                role={showDescriptionError ? 'alert' : undefined}
              >
                {showDescriptionError ? descriptionError : ''}
              </span>
              <span>
                {descriptionLength}/{DESCRIPTION_MAX_LENGTH}
              </span>
            </div>
          </div>

          {serverError && (
            <p className="form-error" role="alert">
              {serverError}
            </p>
          )}

          <div className="form-actions">
            <button type="button" className="btn" onClick={onClose} disabled={submitting}>
              Cancelar
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? 'Criando...' : 'Criar campanha'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}