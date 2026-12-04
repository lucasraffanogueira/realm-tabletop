import { useEffect, useReducer, useRef } from 'react'
import {
  createNarrativeMessage,
  fetchNarrativeAfter,
  fetchNarrativeBefore,
  fetchNarrativeLatest,
  fetchNarrativeRounds,
  type NarrativeMessage,
} from '../api/narrativeApi'
import {
  excerptOf,
  findMatchingMessage,
  readStoredDraft,
  readStoredPending,
  writeStoredDraft,
  writeStoredPending,
} from '../utils/narrativeChat'
import {
  hasUnsentText,
  initialNarrativeState,
  narrativeReducer,
  payloadFromDraft,
  payloadIsTooLarge,
  sendBlockReason,
  type NarrativeChatState,
  type NarrativeDraft,
  type PendingSend,
} from '../utils/narrativeState'

export interface NarrativeChatView {
  state: NarrativeChatState
  blockReason: string | null
  canSend: boolean
  hasUnsentText: boolean
  updateDraft: (patch: Partial<Pick<NarrativeDraft, 'role' | 'kind' | 'text' | 'authorName'>>) => void
  setReplyTarget: (message: NarrativeMessage) => void
  clearReplyTarget: () => void
  send: () => void
  verify: () => void
  reloadLatest: () => void
  refreshLatest: () => void
  loadOlder: () => void
  loadNewer: () => void
  refreshRounds: () => void
}

// Estado de entrada numa campanha: já carrega o rascunho e o envio pendente guardados no navegador.
// Sem isso, recarregar a página ou voltar à campanha perdia o rascunho (campaign-entered ignora a mesma campanha).
function entryState(campaignId: string | null) {
  if (campaignId === null) return initialNarrativeState(null)
  return initialNarrativeState(campaignId, readStoredDraft(campaignId), readStoredPending(campaignId))
}

// Liga o chat narrativo à API. Campanhas diferentes nunca compartilham histórico, rascunho ou envio pendente.
export function useNarrativeChat(campaignId: string | null): NarrativeChatView {
  const [stored, dispatch] = useReducer(narrativeReducer, campaignId, entryState)
  const state = stored.campaignId === campaignId ? stored : entryState(campaignId)

  const latestState = useRef(state)
  const counter = useRef(0)
  const inFlight = useRef({ send: false, verify: false, older: false, newer: false })

  useEffect(() => {
    latestState.current = state
  })

  function nextId(): number {
    counter.current += 1
    return counter.current
  }

  async function loadLatest(id: string, quiet = false) {
    const requestId = nextId()
    dispatch({ type: 'load-started', campaignId: id, requestId, quiet })
    const result = await fetchNarrativeLatest(id)
    if (result.ok) dispatch({ type: 'load-succeeded', campaignId: id, requestId, page: result.value, quiet })
    else dispatch({ type: 'load-failed', campaignId: id, requestId, kind: result.kind, message: result.message, quiet })
  }

  async function loadRounds(id: string) {
    const requestId = nextId()
    dispatch({ type: 'rounds-started', campaignId: id, requestId })
    const result = await fetchNarrativeRounds(id)
    if (result.ok) dispatch({ type: 'rounds-succeeded', campaignId: id, requestId, completed: result.value.completedRounds })
    else dispatch({ type: 'rounds-failed', campaignId: id, requestId, message: result.message })
  }

  // Ao entrar numa campanha: restaura rascunho e envio pendente guardados, carrega as mensagens mais recentes e as rodadas.
  useEffect(() => {
    if (campaignId === null) return
    dispatch({
      type: 'campaign-entered',
      campaignId,
      storedDraft: readStoredDraft(campaignId),
      storedPending: readStoredPending(campaignId),
    })
    void loadLatest(campaignId)
    void loadRounds(campaignId)
    // loadLatest e loadRounds dependem somente de campaignId.
  }, [campaignId])

  // Aviso ao sair da página com texto não enviado (o rascunho também fica guardado no navegador).
  const unsent = hasUnsentText(state)
  useEffect(() => {
    if (!unsent) return
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsent])

  // A campanha em que o campo foi desenhado é a referência. Se o estado ainda é de outra campanha (intervalo entre a troca
  // e o efeito que a carrega), nada é alterado: o texto nunca é gravado nem enviado para a campanha errada.
  function isRenderedCampaign(): boolean {
    return campaignId !== null && latestState.current.campaignId === campaignId
  }

  function updateDraft(patch: Partial<Pick<NarrativeDraft, 'role' | 'kind' | 'text' | 'authorName'>>) {
    if (campaignId === null || !isRenderedCampaign()) return
    dispatch({ type: 'draft-changed', patch })
    if (patch.text !== undefined) writeStoredDraft(campaignId, patch.text)
  }

  function setReplyTarget(message: NarrativeMessage) {
    dispatch({
      type: 'reply-target-set',
      target: { id: message.id, sequence: message.sequence, excerpt: excerptOf(message.content) },
    })
  }

  function clearReplyTarget() {
    dispatch({ type: 'reply-target-cleared' })
  }

  async function performSend(id: string, requestId: number, payload: ReturnType<typeof payloadFromDraft>) {
    try {
      const result = await createNarrativeMessage(id, payload)
      if (result.ok) {
        writeStoredPending(id, null)
        // Limpa o rascunho guardado só se ele ainda é o texto enviado (quem digitou mais, mantém o novo texto).
        if (readStoredDraft(id) === payload.content) writeStoredDraft(id, '')
        dispatch({ type: 'send-succeeded', campaignId: id, requestId, message: result.value, sentText: payload.content })
        void loadRounds(id)
      } else if (result.kind === 'network' || result.kind === 'timeout') {
        // Resultado incerto: o marcador pendente continua guardado. Nada é reenviado sem verificação.
        dispatch({ type: 'send-uncertain', campaignId: id, requestId, message: result.message })
      } else {
        writeStoredPending(id, null)
        dispatch({
          type: 'send-rejected',
          campaignId: id,
          requestId,
          message: result.message,
          conflictActiveId: result.activeMessageId,
        })
      }
    } finally {
      inFlight.current.send = false
    }
  }

  function send() {
    const current = latestState.current
    if (campaignId === null || !isRenderedCampaign() || inFlight.current.send) return
    if (sendBlockReason(current) !== null || payloadIsTooLarge(current)) return
    const id = campaignId
    const payload = payloadFromDraft(current)
    const requestId = nextId()
    const pending: PendingSend = {
      payload,
      sinceSequence: current.messages.length > 0 ? current.messages[current.messages.length - 1].sequence : current.latestSequence,
    }
    inFlight.current.send = true
    // O marcador é guardado antes da requisição: se a página for fechada no meio do envio, a verificação é necessária.
    writeStoredPending(id, pending)
    dispatch({ type: 'send-started', campaignId: id, requestId, pending })
    void performSend(id, requestId, payload)
  }

  async function performVerify(id: string, requestId: number, pending: PendingSend) {
    try {
      const scanned: NarrativeMessage[] = []
      let cursor = pending.sinceSequence
      let match: NarrativeMessage | null = null
      let failure: string | null = null
      for (;;) {
        const result = await fetchNarrativeAfter(id, cursor)
        if (!result.ok) {
          failure = 'Não foi possível verificar o histórico agora. O envio continua não confirmado; tente verificar de novo.'
          break
        }
        scanned.push(...result.value.messages)
        match = findMatchingMessage(result.value.messages, pending.payload)
        if (match !== null) break
        if (!result.value.hasMore || result.value.nextAfterSequence === null) break
        cursor = result.value.nextAfterSequence
      }
      if (match !== null) {
        writeStoredPending(id, null)
        if (readStoredDraft(id) === pending.payload.content) writeStoredDraft(id, '')
        void loadRounds(id)
      } else if (failure === null) {
        // Não encontrada: nada foi gravado, então é seguro enviar de novo.
        writeStoredPending(id, null)
      }
      dispatch({ type: 'verify-finished', campaignId: id, requestId, scanned, match, failure })
    } finally {
      inFlight.current.verify = false
    }
  }

  function verify() {
    const current = latestState.current
    if (campaignId === null || !isRenderedCampaign() || current.send.status !== 'uncertain' || current.send.pending === null) return
    if (inFlight.current.verify) return
    const id = campaignId
    const pending = current.send.pending
    const requestId = nextId()
    inFlight.current.verify = true
    dispatch({ type: 'verify-started', campaignId: id, requestId })
    void performVerify(id, requestId, pending)
  }

  function reloadLatest() {
    const current = latestState.current
    if (current.campaignId === null) return
    void loadLatest(current.campaignId)
  }

  // Atualização silenciosa depois de uma rodada (COMANDO 078): não esconde o histórico e não perde a rolagem.
  function refreshLatest() {
    const current = latestState.current
    if (current.campaignId === null) return
    void loadLatest(current.campaignId, true)
  }

  function refreshRounds() {
    const current = latestState.current
    if (current.campaignId === null) return
    void loadRounds(current.campaignId)
  }

  function loadOlder() {
    const current = latestState.current
    if (current.campaignId === null || inFlight.current.older) return
    if (!current.hasMoreBefore || current.nextBeforeSequence === null) return
    const id = current.campaignId
    const cursor = current.nextBeforeSequence
    const requestId = nextId()
    inFlight.current.older = true
    dispatch({ type: 'older-started', campaignId: id, requestId })
    void fetchNarrativeBefore(id, cursor).then((result) => {
      inFlight.current.older = false
      if (result.ok) dispatch({ type: 'older-succeeded', campaignId: id, requestId, page: result.value })
      else dispatch({ type: 'older-failed', campaignId: id, requestId, message: result.message })
    })
  }

  // Busca mensagens criadas depois da última conhecida (por exemplo, em outra aba), até o fim do histórico.
  function loadNewer() {
    const current = latestState.current
    if (current.campaignId === null || inFlight.current.newer) return
    const id = current.campaignId
    const requestId = nextId()
    inFlight.current.newer = true
    dispatch({ type: 'newer-started', campaignId: id, requestId })
    void (async () => {
      let cursor = current.messages.length > 0 ? current.messages[current.messages.length - 1].sequence : current.latestSequence
      let receivedAny = false
      try {
        for (;;) {
          // Campanha trocada no meio da busca: para, sem pedir mais páginas da campanha antiga.
          if (latestState.current.campaignId !== id) return
          const result = await fetchNarrativeAfter(id, cursor)
          if (!result.ok) {
            dispatch({ type: 'newer-failed', campaignId: id, requestId, message: result.message })
            return
          }
          dispatch({ type: 'newer-succeeded', campaignId: id, requestId, page: result.value })
          receivedAny = receivedAny || result.value.messages.length > 0
          if (!result.value.hasMore || result.value.nextAfterSequence === null) break
          cursor = result.value.nextAfterSequence
        }
        // Mensagens novas podem trazer respostas do narrador: a contagem de rodadas é atualizada.
        if (receivedAny) void loadRounds(id)
      } finally {
        inFlight.current.newer = false
      }
    })()
  }

  const blockReason = sendBlockReason(state)
  return {
    state,
    blockReason,
    canSend: blockReason === null,
    hasUnsentText: unsent,
    updateDraft,
    setReplyTarget,
    clearReplyTarget,
    send,
    verify,
    reloadLatest,
    refreshLatest,
    loadOlder,
    loadNewer,
    refreshRounds,
  }
}

