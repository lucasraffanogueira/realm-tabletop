// Gerenciamento das NPC Cards de uma campanha: lista, filtro, ficha aberta, modo ver/editar, rascunho e salvamento.
// Respostas atrasadas (de outra campanha ou de outra ficha) são descartadas por contador de requisição.
import { useCallback, useEffect, useReducer, useRef } from 'react'
import {
  createNpcCard,
  deleteNpcCard,
  getNpcCard,
  listNpcCards,
  reorderNpcCards,
  restoreNpcCardRevision,
  setNpcCardState,
  updateNpcCard,
  type NewNpcCardInput,
  type NpcCard,
  type NpcCardSummary,
} from '../api/npcCardsApi'
import {
  hasUnsavedNpc,
  initialNpcCardsState,
  npcCardsReducer,
  patchFromDraft,
  validateDraft,
  type NpcCardsState,
  type NpcDraft,
  type NpcFilter,
} from '../utils/npcCardState'

export interface NpcCardsActions {
  reload: () => void
  open: (id: string) => void
  setMode: (mode: 'view' | 'edit') => void
  setFilter: (change: Partial<NpcFilter>) => void
  startCreating: () => void
  cancelCreating: () => void
  changeDraft: (change: Partial<NpcDraft>) => void
  discardDraft: () => void
  save: () => void
  create: (input: NewNpcCardInput) => Promise<NpcCard | null>
  setActive: (id: string, enabled: boolean) => void
  setArchived: (id: string, archived: boolean) => void
  move: (id: string, delta: -1 | 1) => void
  remove: (id: string, confirmName: string) => Promise<boolean>
  restore: (version: number) => void
  notify: (message: string | null) => void
}

export function useNpcCards(campaignId: string): { state: NpcCardsState; actions: NpcCardsActions; dirty: boolean } {
  const [state, dispatch] = useReducer(npcCardsReducer, campaignId, initialNpcCardsState)
  const stateRef = useRef(state)
  useEffect(() => {
    stateRef.current = state
  })
  const campaignRef = useRef(campaignId)
  const listToken = useRef(0)
  const detailToken = useRef(0)

  const loadList = useCallback(async (targetCampaign: string) => {
    const token = ++listToken.current
    dispatch({ type: 'list-start' })
    const result = await listNpcCards(targetCampaign)
    if (token !== listToken.current || campaignRef.current !== targetCampaign) return
    if (result.ok) dispatch({ type: 'list-ok', cards: result.value })
    else dispatch({ type: 'list-error', message: result.message, unavailable: result.unavailable })
  }, [])

  const loadDetail = useCallback(async (targetCampaign: string, id: string) => {
    const token = ++detailToken.current
    dispatch({ type: 'select', id })
    const result = await getNpcCard(targetCampaign, id)
    if (token !== detailToken.current || campaignRef.current !== targetCampaign) return
    if (result.ok) dispatch({ type: 'detail-ok', card: result.value })
    else dispatch({ type: 'detail-error', message: result.message })
  }, [])

  // Troca de campanha: zera tudo e carrega a lista da nova campanha; respostas antigas deixam de valer.
  useEffect(() => {
    campaignRef.current = campaignId
    listToken.current += 1
    detailToken.current += 1
    dispatch({ type: 'campaign', campaignId })
    void loadList(campaignId)
  }, [campaignId, loadList])

  const reload = useCallback(() => {
    void loadList(campaignRef.current)
  }, [loadList])

  const open = useCallback(
    (id: string) => {
      void loadDetail(campaignRef.current, id)
    },
    [loadDetail],
  )

  const setMode = useCallback((mode: 'view' | 'edit') => dispatch({ type: 'mode', mode }), [])
  const setFilter = useCallback((change: Partial<NpcFilter>) => dispatch({ type: 'filter', change }), [])
  const startCreating = useCallback(() => dispatch({ type: 'creating', creating: true }), [])
  const cancelCreating = useCallback(() => dispatch({ type: 'creating', creating: false }), [])
  const changeDraft = useCallback((change: Partial<NpcDraft>) => dispatch({ type: 'draft', change }), [])
  const discardDraft = useCallback(() => dispatch({ type: 'discard' }), [])
  const notify = useCallback((message: string | null) => dispatch({ type: 'notice', message }), [])

  const save = useCallback(async () => {
    const current = stateRef.current
    const card = current.detail.card
    const draft = current.draft
    if (!card || !draft) return
    const problem = validateDraft(draft)
    if (problem) {
      dispatch({ type: 'save-error', message: problem })
      return
    }
    const patch = patchFromDraft(draft, card)
    if (Object.keys(patch).length === 0) {
      dispatch({ type: 'save-ok', card, changed: false })
      return
    }
    const targetCampaign = campaignRef.current
    dispatch({ type: 'save-start' })
    const result = await updateNpcCard(targetCampaign, card.id, card.version, patch)
    if (campaignRef.current !== targetCampaign) return
    if (result.ok) {
      dispatch({ type: 'save-ok', card: result.value.card, changed: result.value.changed })
    } else if (result.conflict) {
      dispatch({ type: 'save-conflict', message: result.message, currentVersion: result.currentVersion ?? null })
    } else {
      dispatch({ type: 'save-error', message: result.message })
    }
  }, [])

  const create = useCallback(
    async (input: NewNpcCardInput): Promise<NpcCard | null> => {
      const targetCampaign = campaignRef.current
      const result = await createNpcCard(targetCampaign, input)
      if (campaignRef.current !== targetCampaign) return null
      if (!result.ok) {
        dispatch({ type: 'notice', message: result.message })
        return null
      }
      await loadList(targetCampaign)
      if (campaignRef.current !== targetCampaign) return null
      dispatch({ type: 'creating', creating: false })
      void loadDetail(targetCampaign, result.value.id)
      return result.value
    },
    [loadDetail, loadList],
  )

  const applySummary = useCallback((card: NpcCardSummary) => dispatch({ type: 'summary', card }), [])

  const setState = useCallback(
    async (id: string, change: { enabled?: boolean; archived?: boolean }) => {
      const targetCampaign = campaignRef.current
      const result = await setNpcCardState(targetCampaign, id, change)
      if (campaignRef.current !== targetCampaign) return
      if (result.ok) applySummary(result.value)
      else dispatch({ type: 'notice', message: result.message })
    },
    [applySummary],
  )

  const setActive = useCallback((id: string, enabled: boolean) => void setState(id, { enabled }), [setState])
  const setArchived = useCallback((id: string, archived: boolean) => void setState(id, { archived }), [setState])

  const move = useCallback(
    async (id: string, delta: -1 | 1) => {
      const current = stateRef.current.list.cards
      const index = current.findIndex((card) => card.id === id)
      const target = index + delta
      if (index < 0 || target < 0 || target >= current.length) return
      const ids = current.map((card) => card.id)
      ;[ids[index], ids[target]] = [ids[target], ids[index]]
      const targetCampaign = campaignRef.current
      const result = await reorderNpcCards(targetCampaign, ids)
      if (campaignRef.current !== targetCampaign) return
      if (result.ok) dispatch({ type: 'list-replace', cards: result.value })
      else {
        dispatch({ type: 'notice', message: `${result.message} A lista foi atualizada.` })
        void loadList(targetCampaign)
      }
    },
    [loadList],
  )

  const remove = useCallback(async (id: string, confirmName: string): Promise<boolean> => {
    const targetCampaign = campaignRef.current
    const result = await deleteNpcCard(targetCampaign, id, confirmName)
    if (campaignRef.current !== targetCampaign) return false
    if (result.ok) {
      dispatch({ type: 'card-removed', id })
      dispatch({ type: 'notice', message: 'Ficha excluída definitivamente.' })
      return true
    }
    dispatch({ type: 'notice', message: result.message })
    return false
  }, [])

  const restore = useCallback((version: number) => {
    const current = stateRef.current.detail.card
    if (!current) return
    const targetCampaign = campaignRef.current
    void (async () => {
      const result = await restoreNpcCardRevision(targetCampaign, current.id, version, current.version)
      if (campaignRef.current !== targetCampaign) return
      if (result.ok) {
        dispatch({ type: 'detail-ok', card: result.value.card })
        dispatch({ type: 'summary', card: result.value.card })
        dispatch({
          type: 'notice',
          message: result.value.changed
            ? `Versão ${version} restaurada como nova versão ${result.value.card.version}.`
            : 'O conteúdo já era igual ao da versão escolhida.',
        })
      } else if (result.conflict) {
        dispatch({ type: 'notice', message: `${result.message} Recarregue a ficha antes de restaurar.` })
      } else {
        dispatch({ type: 'notice', message: result.message })
      }
    })()
  }, [])

  return {
    state,
    dirty: hasUnsavedNpc(state),
    actions: {
      reload,
      open,
      setMode,
      setFilter,
      startCreating,
      cancelCreating,
      changeDraft,
      discardDraft,
      save,
      create,
      setActive,
      setArchived,
      move,
      remove,
      restore,
      notify,
    },
  }
}
