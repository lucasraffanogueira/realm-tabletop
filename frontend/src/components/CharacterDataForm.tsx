import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import {
  createCharacterDataSection,
  fetchCharacterDataSections,
  SECTION_TITLE_MAX_LENGTH,
  updateCharacterDataSection,
  type CharacterDataSection,
  type SaveSectionResult,
} from '../api/characterDataApi'
import { shortId } from '../utils/format'
import {
  buildCreatePayload,
  countCharacters,
  diffDraft,
  draftFromValues,
  emptyDraft,
  hasUnsavedChanges,
  validateDraft,
  type SectionDraft,
} from '../utils/sectionDraft'

export type SectionSavedMode = 'create' | 'edit'

interface SharedFormProps {
  campaignId: string
  // Pedido de fechar (Cancelar). Quem recebe decide se pede confirmação antes de descartar alterações.
  onRequestClose: () => void
  // Chamado após HTTP 200. Quem recebe fecha o formulário e atualiza a lista.
  onSaved: (section: CharacterDataSection, mode: SectionSavedMode) => void
  // Informa se há alterações não salvas.
  onUnsavedChange: (dirty: boolean) => void
  onBusyChange: (busy: boolean) => void
}

// Criação: formulário vazio. Edição: formulário com os valores atuais da seção e a versão que o editor carregou.
export type CharacterDataFormProps = SharedFormProps &
  ({ mode: 'create'; folderId?: string | null } | { mode: 'edit'; section: CharacterDataSection })

export function CharacterDataForm(props: CharacterDataFormProps) {
  const { campaignId, onRequestClose, onSaved, onUnsavedChange, onBusyChange } = props
  const initialBase = props.mode === 'edit' ? props.section : null

  // "base" é a seção como o editor a conhece. Na criação, é null.
  const [base, setBase] = useState<CharacterDataSection | null>(initialBase)
  const [draft, setDraft] = useState<SectionDraft>(() => (initialBase ? draftFromValues(initialBase) : emptyDraft()))
  const [submitAttempted, setSubmitAttempted] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [serverError, setServerError] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const [confirmReload, setConfirmReload] = useState(false)
  const [reloading, setReloading] = useState(false)
  const [reloadError, setReloadError] = useState<string | null>(null)
  const submittingRef = useRef(false)
  const mountedRef = useRef(false)
  const titleInputRef = useRef<HTMLInputElement>(null)
  const baseId = useId()
  const titleId = `${baseId}-title`
  const titleHintId = `${baseId}-title-hint`
  const contentId = `${baseId}-content`
  const orderId = `${baseId}-order`
  const orderHintId = `${baseId}-order-hint`

  const isEdit = base !== null
  const errors = validateDraft(draft, isEdit ? 'edit' : 'create')
  const dirty = hasUnsavedChanges(draft, base)
  const titleLength = countCharacters(draft.title.trim())
  const showTitleError = (submitAttempted || draft.title.length > 0) && errors.title !== null
  const showOrderError = (submitAttempted || draft.sortOrderText.length > 0) && errors.sortOrder !== null
  const locked = submitting || reloading

  useEffect(() => {
    mountedRef.current = true
    titleInputRef.current?.focus()
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    onUnsavedChange(dirty)
  }, [dirty, onUnsavedChange])

  function updateDraft(patch: Partial<SectionDraft>) {
    setDraft((previous) => ({ ...previous, ...patch }))
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    // Impede envio duplicado durante uma gravação, e não envia enquanto houver conflito pendente.
    if (submittingRef.current || conflict) return
    setSubmitAttempted(true)
    if (errors.title !== null || errors.sortOrder !== null) return

    function startSaving() {
      submittingRef.current = true
      setSubmitting(true)
      onBusyChange(true)
      setServerError(null)
    }

    let result: SaveSectionResult
    if (base) {
      // Edição: envia somente os campos alterados, junto com a versão que o editor carregou.
      const changes = diffDraft(draft, base)
      if (Object.keys(changes).length === 0) {
        // Nada mudou: fecha normalmente, sem enviar PATCH.
        onRequestClose()
        return
      }
      startSaving()
      result = await updateCharacterDataSection(campaignId, base.id, { version: base.version, ...changes })
    } else {
      // Criação: envia só os campos preenchidos. ID, versão e datas são gerados pelo servidor.
      startSaving()
      const targetFolder = props.mode === 'create' ? props.folderId : null
      result = await createCharacterDataSection(campaignId, targetFolder ? { ...buildCreatePayload(draft), folderId: targetFolder } : buildCreatePayload(draft))
    }

    submittingRef.current = false
    onBusyChange(false)
    // O formulário foi desmontado durante o envio (por exemplo, ao trocar de campanha): a resposta não é aplicada.
    if (!mountedRef.current) return
    setSubmitting(false)

    if (result.ok) {
      onSaved(result.section, isEdit ? 'edit' : 'create')
      return
    }
    if (result.conflict) {
      // Não sobrescreve nada e não descarta o texto: o usuário decide entre recarregar ou cancelar.
      setConflict(true)
      return
    }
    setServerError(result.message)
  }

  // Recarrega a seção atual do servidor. Só acontece depois da confirmação do usuário, pois substitui o texto digitado.
  async function handleReload() {
    if (!base || reloading) return
    const sectionId = base.id
    setReloading(true)
    setReloadError(null)
    const result = await fetchCharacterDataSections(campaignId)
    if (!mountedRef.current) return
    setReloading(false)

    if (!result.ok) {
      setReloadError(result.message)
      return
    }
    const current = result.sections.find((section) => section.id === sectionId)
    if (!current) {
      setConfirmReload(false)
      setReloadError('Esta seção não existe mais nesta campanha. Ela pode ter sido excluída.')
      return
    }
    setBase(current)
    setDraft(draftFromValues(current))
    setConflict(false)
    setConfirmReload(false)
    setSubmitAttempted(false)
    setServerError(null)
  }

  return (
    <form className="cd-form" onSubmit={handleSubmit} noValidate>
      {base && <p className="cd-form-caption">Editando seção · Código {shortId(base.id)}</p>}

      <div className="field">
        <label htmlFor={titleId}>
          Título <span className="field-tag">obrigatório</span>
        </label>
        <input
          id={titleId}
          ref={titleInputRef}
          type="text"
          value={draft.title}
          onChange={(event) => updateDraft({ title: event.target.value })}
          disabled={locked}
          autoComplete="off"
          aria-invalid={showTitleError ? 'true' : 'false'}
          aria-describedby={titleHintId}
        />
        <div className="field-meta">
          <span id={titleHintId} className={showTitleError ? 'field-error' : undefined} role={showTitleError ? 'alert' : undefined}>
            {showTitleError ? errors.title : ''}
          </span>
          <span>
            {titleLength}/{SECTION_TITLE_MAX_LENGTH}
          </span>
        </div>
      </div>

      <div className="field">
        <label htmlFor={contentId}>
          Conteúdo (Markdown) <span className="field-tag">opcional</span>
        </label>
        <textarea
          id={contentId}
          className="cd-textarea"
          rows={12}
          value={draft.content}
          onChange={(event) => updateDraft({ content: event.target.value })}
          disabled={locked}
          spellCheck={false}
        />
        <div className="field-meta">
          <span>Você pode usar Markdown. O texto é salvo exatamente como foi digitado.</span>
          <span>{countCharacters(draft.content)} caracteres</span>
        </div>
      </div>

      <div className="cd-form-row">
        <div className="field cd-order-field">
          <label htmlFor={orderId}>
            Ordem <span className="field-tag">{isEdit ? 'obrigatório' : 'opcional'}</span>
          </label>
          <input
            id={orderId}
            type="text"
            inputMode="numeric"
            placeholder="0"
            value={draft.sortOrderText}
            onChange={(event) => updateDraft({ sortOrderText: event.target.value })}
            disabled={locked}
            autoComplete="off"
            aria-invalid={showOrderError ? 'true' : 'false'}
            aria-describedby={orderHintId}
          />
          <div className="field-meta">
            <span id={orderHintId} className={showOrderError ? 'field-error' : undefined} role={showOrderError ? 'alert' : undefined}>
              {showOrderError ? errors.sortOrder : ''}
            </span>
          </div>
        </div>

        <label className="cd-toggle">
          <input
            type="checkbox"
            checked={draft.enabled}
            onChange={(event) => updateDraft({ enabled: event.target.checked })}
            disabled={locked}
          />
          <span>Seção ativa</span>
        </label>
      </div>

      {conflict && (
        <div className="cd-conflict" role="alert">
          <p>
            Esta seção foi modificada desde que o editor foi aberto. O texto que você digitou continua aqui e ainda não foi
            salvo.
          </p>
          {confirmReload ? (
            <>
              <p>Recarregar substitui o texto digitado pelos dados atuais da seção. Deseja continuar?</p>
              <div className="form-actions">
                <button type="button" className="btn" onClick={() => setConfirmReload(false)} disabled={reloading}>
                  Voltar
                </button>
                <button type="button" className="btn btn-danger" onClick={handleReload} disabled={reloading}>
                  {reloading ? 'Recarregando...' : 'Sim, substituir pelos dados atuais'}
                </button>
              </div>
            </>
          ) : (
            <div className="form-actions">
              <button type="button" className="btn" onClick={() => setConfirmReload(true)} disabled={reloading}>
                Recarregar dados atuais
              </button>
            </div>
          )}
          {reloadError && <p className="form-error">{reloadError}</p>}
        </div>
      )}

      {serverError && (
        <p className="form-error" role="alert">
          {serverError}
        </p>
      )}

      <div className="form-actions">
        <button type="button" className="btn" onClick={onRequestClose} disabled={submitting}>
          Cancelar
        </button>
        <button type="submit" className="btn btn-primary" disabled={submitting || conflict}>
          {submitting ? 'Salvando...' : isEdit ? 'Salvar alterações' : 'Salvar seção'}
        </button>
      </div>
    </form>
  )
}
