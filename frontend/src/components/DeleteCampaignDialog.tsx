import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type RefObject } from 'react'
import {
  DELETE_ERROR_MESSAGES,
  deleteCampaign,
  getCampaignDeletionPreview,
  PREVIEW_ERROR_MESSAGE,
  type CampaignDeletionPreview,
  type DeleteFailureReason,
  type PreviewResult,
} from '../api/campaignsApi'
import type { RealCampaign } from '../hooks/useCampaigns'
import { useModal } from '../hooks/useModal'

interface DeleteCampaignDialogProps {
  campaign: RealCampaign
  onClose: () => void
  onDeleted: (id: string) => void
  returnFocusRef: RefObject<HTMLElement | null>
}

// Verificação prévia: o aviso precisa dos dados atuais antes de qualquer confirmação.
type PreviewState = { status: 'loading' } | { status: 'ready'; data: CampaignDeletionPreview } | { status: 'error'; message: string }

// Converte a resposta da verificação no estado do diálogo. Falha de verificação deixa o botão bloqueado.
function previewStateFrom(result: PreviewResult): PreviewState {
  if (result.ok) return { status: 'ready', data: result.value }
  return { status: 'error', message: result.reason === 'not_found' ? DELETE_ERROR_MESSAGES.not_found : PREVIEW_ERROR_MESSAGE }
}

export function DeleteCampaignDialog({ campaign, onClose, onDeleted, returnFocusRef }: DeleteCampaignDialogProps) {
  const [typedName, setTypedName] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [failure, setFailure] = useState<DeleteFailureReason | null>(null)
  const [preview, setPreview] = useState<PreviewState>({ status: 'loading' })
  const submittingRef = useRef(false)
  const previewToken = useRef(0)
  const dialogRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const baseId = useId()
  const titleId = `${baseId}-title`
  const inputId = `${baseId}-confirm`
  const warningId = `${baseId}-warning`
  const errorId = `${baseId}-error`

  // Confirmação só vale com o nome exato, sem ajustes de maiúsculas ou espaços.
  const nameMatches = typedName === campaign.name
  const ready = preview.status === 'ready' ? preview.data : null
  const guideCount = ready?.gmGuides.total ?? 0
  const archivedCount = ready?.gmGuides.archived ?? 0
  const npcCount = ready?.npcCards?.total ?? 0
  const npcArchivedCount = ready?.npcCards?.archived ?? 0
  const npcLabel = npcCount === 1 ? 'NPC Card' : 'NPC Cards'
  // Itens da Character Sheet (seções e campos). Campanha sem ficha gravada tem zero e segue sem confirmação extra.
  const sheetItemCount = (ready?.characterSheet?.sections ?? 0) + (ready?.characterSheet?.fields ?? 0)
  // Histórico narrativo vai junto com a campanha (decisão de 22/11/2026). Só fica bloqueado se o banco ainda não tiver a
  // migração 0010: nesse caso o servidor recusa e nada é removido, e o diálogo diz isso antes de o usuário tentar.
  const narrativeMessages = ready?.narrative?.messages ?? 0
  const narrativeTurns = ready?.narrative?.turns ?? 0
  const hasNarrative = narrativeMessages > 0 || narrativeTurns > 0
  const migrationBlocked = hasNarrative && ready?.migrationApplied === false
  // Sem verificação concluída, o botão de excluir não é liberado.
  const canConfirm = ready !== null && !migrationBlocked && nameMatches && !submitting

  const { onDialogKeyDown } = useModal({
    dialogRef,
    returnFocusRef,
    onClose,
    closeDisabled: submitting,
  })

  // Recarga após conflito de guias. Quem chama marca 'loading' antes. Só a resposta mais recente vale.
  const loadPreview = useCallback(async () => {
    const token = ++previewToken.current
    const result = await getCampaignDeletionPreview(campaign.id)
    if (token !== previewToken.current) return
    setPreview(previewStateFrom(result))
  }, [campaign.id])

  // Carga inicial ao abrir o diálogo. A resposta é tratada dentro do then, nunca de forma síncrona no efeito.
  useEffect(() => {
    const token = ++previewToken.current
    void getCampaignDeletionPreview(campaign.id).then((result) => {
      if (token === previewToken.current) setPreview(previewStateFrom(result))
    })
  }, [campaign.id])

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  async function handleConfirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    // Impede requisições duplicadas e exclusões sem a verificação concluída e o nome exato.
    if (submittingRef.current || !canConfirm) return

    submittingRef.current = true
    setSubmitting(true)
    setFailure(null)

    // Com GM Guides, o servidor recebe o nome e a quantidade vistos no aviso, e confere os dois na mesma transação.
    // Só as quantidades que existem entram na confirmação. Campanha sem guias nem fichas segue sem corpo, como antes.
    const confirmation = {
      confirmName: typedName,
      ...(guideCount > 0 ? { expectedGmGuideCount: guideCount } : {}),
      ...(npcCount > 0 ? { expectedNpcCardCount: npcCount } : {}),
      ...(sheetItemCount > 0 ? { expectedCharacterSheetItemCount: sheetItemCount } : {}),
    }
    const hasProtectedItems = hasNarrative || guideCount > 0 || npcCount > 0 || sheetItemCount > 0
    const result = hasProtectedItems ? await deleteCampaign(campaign.id, confirmation) : await deleteCampaign(campaign.id)
    submittingRef.current = false
    if (result.ok) {
      onDeleted(campaign.id)
      return
    }
    setSubmitting(false)
    setFailure(result.reason)
    // Se os guias mudaram ou a campanha passou a exigir confirmação, o aviso é atualizado antes de nova tentativa.
    if (
      result.reason === 'gm_guides_changed' ||
      result.reason === 'gm_guides_required' ||
      result.reason === 'npc_cards_changed' ||
      result.reason === 'npc_cards_required' ||
      result.reason === 'character_sheet_changed' ||
      result.reason === 'character_sheet_required'
    ) {
      // Enquanto recarrega, o botão fica bloqueado: sem verificação concluída, nada é liberado.
      setPreview({ status: 'loading' })
      void loadPreview()
    }
  }

  const describedBy = failure ? `${warningId} ${errorId}` : warningId
  const guidesLabel = guideCount === 1 ? 'GM Guide' : 'GM Guides'
  // Rótulo do botão: descreve tudo o que será apagado (ex.: "Excluir campanha e 1 GM Guide e 2 NPC Cards").
  const removedParts = [
    hasNarrative ? 'histórico narrativo' : null,
    guideCount > 0 ? `${guideCount} ${guidesLabel}` : null,
    npcCount > 0 ? `${npcCount} ${npcLabel}` : null,
    sheetItemCount > 0 ? 'a Character Sheet' : null,
  ].filter((part): part is string => part !== null)
  const submitLabel = removedParts.length === 0 ? 'Excluir permanentemente' : `Excluir campanha e ${removedParts.join(' e ')}`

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
              Excluir campanha
            </h2>
            <p className="notes-campaign">{campaign.name}</p>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={submitting}
            aria-label="Fechar confirmação de exclusão"
          >
            ×
          </button>
        </header>

        <form className="form-body" onSubmit={handleConfirm} noValidate>
          <p id={warningId} className="danger-note">
            Esta ação é permanente. A campanha e tudo o que pertence a ela serão apagados do banco de dados e não poderão ser recuperados.
          </p>

          {preview.status === 'loading' && (
            <p className="hint" role="status">
              Verificando GM Guides e histórico antes da exclusão...
            </p>
          )}

          {preview.status === 'error' && (
            <p className="form-error" role="alert">
              {preview.message}
            </p>
          )}

          {ready !== null && hasNarrative && (
            <p className="danger-note" role="status" data-testid="narrative-warning">
              Esta campanha tem {narrativeMessages} mensagem(ns) de histórico narrativo e {narrativeTurns} rodada(s). Ao excluir a campanha, o histórico
              inteiro é apagado junto e não poderá ser recuperado.
            </p>
          )}

          {migrationBlocked && (
            <p className="form-error" role="alert" data-testid="migration-blocked">
              {DELETE_ERROR_MESSAGES.migration_pending}
            </p>
          )}

          {ready !== null && guideCount > 0 && (
            <p className="danger-note" role="status" data-testid="gm-guides-warning">
              Esta campanha tem {guideCount} {guidesLabel}
              {archivedCount > 0 ? `, sendo ${archivedCount} arquivado(s)` : ''}. Ao excluir a campanha, todos os guias e o histórico de versões deles serão apagados permanentemente e não poderão ser recuperados.
            </p>
          )}

          {ready !== null && npcCount > 0 && (
            <p className="danger-note" role="status" data-testid="npc-cards-warning">
              Esta campanha tem {npcCount} {npcLabel}
              {npcArchivedCount > 0 ? `, sendo ${npcArchivedCount} arquivada(s)` : ''}. Ao excluir a campanha, todas as fichas e o histórico de versões delas serão apagados permanentemente e não poderão ser recuperados.
            </p>
          )}

          {ready !== null && sheetItemCount > 0 && (
            <p className="danger-note" role="status" data-testid="character-sheet-warning">
              A Character Sheet desta campanha tem {ready.characterSheet?.sections ?? 0} seção(ões) e {ready.characterSheet?.fields ?? 0} campo(s). Ao
              excluir a campanha, a ficha e todas as suas versões serão apagadas permanentemente e não poderão ser recuperadas.
            </p>
          )}

          <div className="field">
            <label htmlFor={inputId}>
              Para confirmar, digite exatamente o nome da campanha: <span className="confirm-name">{campaign.name}</span>
            </label>
            <input
              id={inputId}
              ref={inputRef}
              type="text"
              value={typedName}
              onChange={(event) => setTypedName(event.target.value)}
              disabled={submitting}
              autoComplete="off"
              spellCheck={false}
              aria-describedby={describedBy}
            />
          </div>

          {failure && (
            <p id={errorId} className="form-error" role="alert">
              {DELETE_ERROR_MESSAGES[failure]}
            </p>
          )}

          <div className="form-actions">
            <button type="button" className="btn" onClick={onClose} disabled={submitting}>
              Cancelar
            </button>
            <button type="submit" className="btn btn-danger" disabled={!canConfirm}>
              {submitting ? 'Excluindo...' : submitLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
