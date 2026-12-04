// Gerenciamento dos GM Guides de uma campanha: lista, guia aberto, rascunho, salvamento e ações.
// Respostas atrasadas (de outra campanha ou de outro guia) são descartadas por contador de requisição.
import { useCallback, useEffect, useReducer, useRef } from 'react'
import {
  createGmGuide,
  deleteGmGuide,
  getGmGuide,
  listGmGuides,
  reorderGmGuides,
  restoreGmGuideRevision,
  setGmGuideState,
  updateGmGuide,
  type GmGuide,
  type GmGuideSummary,
} from '../api/gmGuidesApi'
import {
  gmGuidesReducer,
  initialGmGuidesState,
  patchFromDraft,
  validateDraft,
  type GmGuideDraft,
  type GmGuidesState,
} from '../utils/gmGuideState'

export interface GmGuidesActions {
  reload: () => void
  open: (id: string) => void
  changeDraft: (change: Partial<GmGuideDraft>) => void
  discardDraft: () => void
  save: () => void
  create: (input: { title: string; description: string; content: string; tags: string[]; enabled: boolean }) => Promise<GmGuide | null>
  setActive: (id: string, enabled: boolean) => void
  setArchived: (id: string, archived: boolean) => void
  move: (id: string, delta: -1 | 1) => void
  remove: (id: string, confirmTitle: string) => Promise<boolean>
  restore: (version: number) => void
  notify: (message: string | null) => void
}

export function useGmGuides(campaignId: string): { state: GmGuidesState; actions: GmGuidesActions } {
  const [state, dispatch] = useReducer(gmGuidesReducer, campaignId, initialGmGuidesState)
  const stateRef = useRef(state)
  useEffect(() => {
    stateRef.current = state
  })
  const campaignRef = useRef(campaignId)
  const listToken = useRef(0)
  const detailToken = useRef(0)

  const loadList = useCallback(
    async (targetCampaign: string) => {
      const token = ++listToken.current
      dispatch({ type: 'list-start' })
      const result = await listGmGuides(targetCampaign)
      if (token !== listToken.current || campaignRef.current !== targetCampaign) return
      if (result.ok) dispatch({ type: 'list-ok', guides: result.value })
      else dispatch({ type: 'list-error', message: result.message, unavailable: result.unavailable })
    },
    [],
  )

  const loadDetail = useCallback(async (targetCampaign: string, id: string) => {
    const token = ++detailToken.current
    dispatch({ type: 'select', id })
    const result = await getGmGuide(targetCampaign, id)
    if (token !== detailToken.current || campaignRef.current !== targetCampaign) return
    if (result.ok) dispatch({ type: 'detail-ok', guide: result.value })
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

  const changeDraft = useCallback((change: Partial<GmGuideDraft>) => dispatch({ type: 'draft', change }), [])
  const discardDraft = useCallback(() => dispatch({ type: 'discard' }), [])
  const notify = useCallback((message: string | null) => dispatch({ type: 'notice', message }), [])

  const save = useCallback(async () => {
    const current = stateRef.current
    const guide = current.detail.guide
    const draft = current.draft
    if (!guide || !draft) return
    const problem = validateDraft(draft)
    if (problem) {
      dispatch({ type: 'save-error', message: problem })
      return
    }
    const patch = patchFromDraft(draft, guide)
    if (Object.keys(patch).length === 0) {
      dispatch({ type: 'save-ok', guide, changed: false })
      return
    }
    const targetCampaign = campaignRef.current
    dispatch({ type: 'save-start' })
    const result = await updateGmGuide(targetCampaign, guide.id, guide.version, patch)
    if (campaignRef.current !== targetCampaign) return
    if (result.ok) {
      dispatch({ type: 'save-ok', guide: result.value.guide, changed: result.value.changed })
    } else if (result.conflict) {
      dispatch({ type: 'save-conflict', message: result.message, currentVersion: result.currentVersion ?? null })
    } else {
      dispatch({ type: 'save-error', message: result.message })
    }
  }, [])

  const create = useCallback(
    async (input: { title: string; description: string; content: string; tags: string[]; enabled: boolean }) => {
      const targetCampaign = campaignRef.current
      const result = await createGmGuide(targetCampaign, input)
      if (campaignRef.current !== targetCampaign) return null
      if (!result.ok) {
        dispatch({ type: 'notice', message: result.message })
        return null
      }
      await loadList(targetCampaign)
      void loadDetail(targetCampaign, result.value.id)
      return result.value
    },
    [loadDetail, loadList],
  )

  const applySummary = useCallback((guide: GmGuideSummary) => dispatch({ type: 'summary', guide }), [])

  const setState = useCallback(
    async (id: string, change: { enabled?: boolean; archived?: boolean }) => {
      const targetCampaign = campaignRef.current
      const result = await setGmGuideState(targetCampaign, id, change)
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
      const current = stateRef.current.list.guides
      const index = current.findIndex((guide) => guide.id === id)
      const target = index + delta
      if (index < 0 || target < 0 || target >= current.length) return
      const ids = current.map((guide) => guide.id)
      ;[ids[index], ids[target]] = [ids[target], ids[index]]
      const targetCampaign = campaignRef.current
      const result = await reorderGmGuides(targetCampaign, ids)
      if (campaignRef.current !== targetCampaign) return
      if (result.ok) dispatch({ type: 'list-replace', guides: result.value })
      else {
        dispatch({ type: 'notice', message: `${result.message} A lista foi atualizada.` })
        void loadList(targetCampaign)
      }
    },
    [loadList],
  )

  const remove = useCallback(async (id: string, confirmTitle: string): Promise<boolean> => {
    const targetCampaign = campaignRef.current
    const result = await deleteGmGuide(targetCampaign, id, confirmTitle)
    if (campaignRef.current !== targetCampaign) return false
    if (result.ok) {
      dispatch({ type: 'guide-removed', id })
      dispatch({ type: 'notice', message: 'Guia excluído definitivamente.' })
      return true
    }
    dispatch({ type: 'notice', message: result.message })
    return false
  }, [])

  const restore = useCallback((version: number) => {
    const current = stateRef.current.detail.guide
    if (!current) return
    const targetCampaign = campaignRef.current
    void (async () => {
      const result = await restoreGmGuideRevision(targetCampaign, current.id, version, current.version)
      if (campaignRef.current !== targetCampaign) return
      if (result.ok) {
        dispatch({ type: 'detail-ok', guide: result.value.guide })
        dispatch({ type: 'summary', guide: result.value.guide })
        dispatch({ type: 'notice', message: result.value.changed ? `Versão ${version} restaurada como nova versão ${result.value.guide.version}.` : 'O texto já era igual ao da versão escolhida.' })
      } else if (result.conflict) {
        dispatch({ type: 'notice', message: `${result.message} Recarregue o guia antes de restaurar.` })
      } else {
        dispatch({ type: 'notice', message: result.message })
      }
    })()
  }, [])

  return {
    state,
    actions: { reload, open, changeDraft, discardDraft, save, create, setActive, setArchived, move, remove, restore, notify },
  }
}
