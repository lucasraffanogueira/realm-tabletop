import { useEffect, useReducer, useRef } from 'react'
import {
  fetchCampaignSummary,
  fetchCampaignSummaryRevision,
  fetchCampaignSummaryRevisions,
  restoreCampaignSummary,
  saveCampaignSummary,
  type CampaignSummary,
} from '../api/campaignSummaryApi'
import {
  canSaveSummary,
  initialSummaryState,
  isSummaryDirty,
  summaryReducer,
  type SummarySnapshot,
  type SummaryState,
} from '../utils/summaryState'

export interface CampaignSummaryView {
  state: SummaryState
  dirty: boolean
  canSave: boolean
  setDraft: (text: string) => void
  save: () => void
  reload: () => void
  loadHistory: () => void
  openRevision: (version: number) => void
  closeRevision: () => void
  askRestore: (version: number) => void
  cancelRestore: () => void
  confirmRestore: () => void
}

function snapshotOf(summary: CampaignSummary): SummarySnapshot {
  return { version: summary.version, content: summary.content, updatedAt: summary.updatedAt }
}

// Liga a tela do Campaign Summary à API. As regras ficam no reducer puro (utils/summaryState.ts).
// Respostas de campanhas ou de requisições antigas são descartadas pelo próprio reducer.
export function useCampaignSummary(campaignId: string): CampaignSummaryView {
  const [stored, dispatch] = useReducer(summaryReducer, campaignId, initialSummaryState)
  // Se a campanha armazenada não for esta, a tela mostra o estado inicial até a primeira ação da nova campanha.
  const state = stored.campaignId === campaignId ? stored : initialSummaryState(campaignId)

  const latestState = useRef(state)
  const requestCounter = useRef(0)
  // Guardas contra envio duplicado: um clique repetido não dispara uma segunda gravação ou restauração.
  const inFlight = useRef({ save: false, restore: false })

  useEffect(() => {
    latestState.current = state
  })

  function nextRequestId(): number {
    requestCounter.current += 1
    return requestCounter.current
  }

  async function fetchHistory(id: string) {
    const requestId = nextRequestId()
    dispatch({ type: 'history-started', campaignId: id, requestId })
    const result = await fetchCampaignSummaryRevisions(id)
    if (result.ok) dispatch({ type: 'history-succeeded', campaignId: id, requestId, items: result.value })
    else dispatch({ type: 'history-failed', campaignId: id, requestId, message: result.message })
  }

  async function fetchSummary(id: string) {
    const requestId = nextRequestId()
    dispatch({ type: 'load-started', campaignId: id, requestId })
    const result = await fetchCampaignSummary(id)
    if (result.ok) {
      dispatch({ type: 'load-succeeded', campaignId: id, requestId, summary: result.value ? snapshotOf(result.value) : null })
    } else {
      dispatch({ type: 'load-failed', campaignId: id, requestId, message: result.message })
    }
  }

  // Ao abrir a aba ou trocar de campanha, carrega o Summary e o histórico desta campanha.
  useEffect(() => {
    void fetchSummary(campaignId)
    void fetchHistory(campaignId)
    // fetchSummary e fetchHistory só dependem de campaignId.
  }, [campaignId])

  function setDraft(text: string) {
    dispatch({ type: 'draft-changed', text })
  }

  async function performSave(current: SummaryState) {
    const requestId = nextRequestId()
    dispatch({ type: 'save-started', campaignId, requestId })
    try {
      const result = await saveCampaignSummary(campaignId, {
        content: current.draft,
        expectedVersion: current.saved?.version ?? 0,
      })
      if (result.ok) {
        dispatch({
          type: 'save-succeeded',
          campaignId,
          requestId,
          summary: snapshotOf(result.value.summary),
          changed: result.value.changed,
        })
        void fetchHistory(campaignId)
      } else if (result.conflict) {
        dispatch({
          type: 'save-conflicted',
          campaignId,
          requestId,
          currentVersion: result.currentVersion ?? null,
          message: result.message,
        })
      } else {
        dispatch({ type: 'save-failed', campaignId, requestId, message: result.message })
      }
    } finally {
      inFlight.current.save = false
    }
  }

  function save() {
    const current = latestState.current
    if (current.campaignId !== campaignId || inFlight.current.save || !canSaveSummary(current)) return
    inFlight.current.save = true
    void performSave(current)
  }

  // Recarrega o Summary e o histórico do servidor. Quem chama pede confirmação antes, quando há texto não salvo.
  function reload() {
    if (inFlight.current.save || inFlight.current.restore) return
    void fetchSummary(campaignId)
    void fetchHistory(campaignId)
  }

  function loadHistory() {
    void fetchHistory(campaignId)
  }

  async function performView(version: number) {
    const requestId = nextRequestId()
    dispatch({ type: 'view-started', campaignId, requestId, version })
    const result = await fetchCampaignSummaryRevision(campaignId, version)
    if (result.ok) dispatch({ type: 'view-succeeded', campaignId, requestId, revision: result.value })
    else dispatch({ type: 'view-failed', campaignId, requestId, message: result.message })
  }

  function openRevision(version: number) {
    void performView(version)
  }

  function closeRevision() {
    dispatch({ type: 'view-closed' })
  }

  function askRestore(version: number) {
    dispatch({ type: 'restore-ask', version })
  }

  function cancelRestore() {
    dispatch({ type: 'restore-cancel' })
  }

  async function performRestore(version: number, expectedVersion: number) {
    const requestId = nextRequestId()
    dispatch({ type: 'restore-started', campaignId, requestId })
    try {
      const result = await restoreCampaignSummary(campaignId, { sourceVersion: version, expectedVersion })
      if (result.ok) {
        dispatch({
          type: 'restore-succeeded',
          campaignId,
          requestId,
          summary: snapshotOf(result.value.summary),
          changed: result.value.changed,
          restoredFromVersion: result.value.restoredFromVersion,
        })
        void fetchHistory(campaignId)
      } else if (result.conflict) {
        dispatch({
          type: 'restore-conflicted',
          campaignId,
          requestId,
          currentVersion: result.currentVersion ?? null,
          message: result.message,
        })
      } else {
        dispatch({ type: 'restore-failed', campaignId, requestId, message: result.message })
      }
    } finally {
      inFlight.current.restore = false
    }
  }

  // Restaura a versão confirmada pelo usuário. A versão esperada é a atual que a tela conhece.
  function confirmRestore() {
    const current = latestState.current
    const version = current.restore.confirmVersion
    if (current.campaignId !== campaignId || version === null || inFlight.current.save || inFlight.current.restore) return
    inFlight.current.restore = true
    void performRestore(version, current.saved?.version ?? 0)
  }

  return {
    state,
    dirty: isSummaryDirty(state),
    canSave: canSaveSummary(state),
    setDraft,
    save,
    reload,
    loadHistory,
    openRevision,
    closeRevision,
    askRestore,
    cancelRestore,
    confirmRestore,
  }
}
