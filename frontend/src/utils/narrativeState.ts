// Estado do chat narrativo, em forma pura (sem React e sem HTTP). O hook useNarrativeChat só chama a API
// e envia ações a este reducer. Respostas de campanhas ou requisições antigas são descartadas aqui.
import type { NarrativeErrorKind, NarrativeKind, NarrativeMessage, NarrativePage, NarrativeRole, NewNarrativeMessagePayload } from '../api/narrativeApi'
import { activeReplyFor, buildNarrativePayload, mergeMessages, narrativeAuthorError, narrativeTextError, payloadTooLarge } from './narrativeChat.ts'

export type NarrativeLoadStatus = 'idle' | 'loading' | 'ready' | 'error' | 'unavailable'
export type NarrativeSendStatus = 'idle' | 'sending' | 'error' | 'uncertain' | 'verifying'
export type NarrativeRequestKind = 'load' | 'older' | 'newer' | 'rounds' | 'send' | 'verify'

export interface ReplyTarget {
  id: string
  sequence: number
  excerpt: string
}

export interface NarrativeDraft {
  role: NarrativeRole
  kind: NarrativeKind
  text: string
  authorName: string
  replyTo: ReplyTarget | null
}

export interface PendingSend {
  payload: NewNarrativeMessagePayload
  sinceSequence: number
}

export interface NarrativeChatState {
  campaignId: string | null
  load: NarrativeLoadStatus
  loadMessage: string | null
  messages: NarrativeMessage[]
  latestSequence: number
  hasMoreBefore: boolean
  nextBeforeSequence: number | null
  older: { status: 'idle' | 'loading' | 'error'; message: string | null }
  newer: { status: 'idle' | 'loading' | 'error'; message: string | null }
  rounds: { status: 'idle' | 'loading' | 'ready' | 'error'; completed: number | null; message: string | null }
  draft: NarrativeDraft
  send: { status: NarrativeSendStatus; message: string | null; pending: PendingSend | null; conflictActiveId: string | null }
  requests: Record<NarrativeRequestKind, number>
}

export type NarrativeAction =
  | { type: 'campaign-entered'; campaignId: string; storedDraft: string; storedPending: PendingSend | null }
  // quiet (COMANDO 078): atualização depois de uma rodada. Com o histórico já na tela, ele continua visível (não volta a
  // 'loading'), as mensagens novas são mescladas às carregadas e a posição de leitura não se perde.
  | { type: 'load-started'; campaignId: string; requestId: number; quiet?: boolean }
  | { type: 'load-succeeded'; campaignId: string; requestId: number; page: NarrativePage; quiet?: boolean }
  | { type: 'load-failed'; campaignId: string; requestId: number; kind: NarrativeErrorKind; message: string; quiet?: boolean }
  | { type: 'older-started'; campaignId: string; requestId: number }
  | { type: 'older-succeeded'; campaignId: string; requestId: number; page: NarrativePage }
  | { type: 'older-failed'; campaignId: string; requestId: number; message: string }
  | { type: 'newer-started'; campaignId: string; requestId: number }
  | { type: 'newer-succeeded'; campaignId: string; requestId: number; page: NarrativePage }
  | { type: 'newer-failed'; campaignId: string; requestId: number; message: string }
  | { type: 'rounds-started'; campaignId: string; requestId: number }
  | { type: 'rounds-succeeded'; campaignId: string; requestId: number; completed: number }
  | { type: 'rounds-failed'; campaignId: string; requestId: number; message: string }
  | { type: 'draft-changed'; patch: Partial<Pick<NarrativeDraft, 'role' | 'kind' | 'text' | 'authorName'>> }
  | { type: 'reply-target-set'; target: ReplyTarget }
  | { type: 'reply-target-cleared' }
  | { type: 'send-started'; campaignId: string; requestId: number; pending: PendingSend }
  | { type: 'send-succeeded'; campaignId: string; requestId: number; message: NarrativeMessage; sentText: string }
  | { type: 'send-rejected'; campaignId: string; requestId: number; message: string; conflictActiveId: string | null }
  | { type: 'send-uncertain'; campaignId: string; requestId: number; message: string }
  | { type: 'verify-started'; campaignId: string; requestId: number }
  | {
      type: 'verify-finished'
      campaignId: string
      requestId: number
      scanned: NarrativeMessage[]
      match: NarrativeMessage | null
      failure: string | null
    }

export function emptyDraft(): NarrativeDraft {
  return { role: 'player', kind: 'action', text: '', authorName: '', replyTo: null }
}

export function initialNarrativeState(campaignId: string | null, storedDraft = '', storedPending: PendingSend | null = null): NarrativeChatState {
  return {
    campaignId,
    load: campaignId === null ? 'idle' : 'loading',
    loadMessage: null,
    messages: [],
    latestSequence: 0,
    hasMoreBefore: false,
    nextBeforeSequence: null,
    older: { status: 'idle', message: null },
    newer: { status: 'idle', message: null },
    rounds: { status: 'idle', completed: null, message: null },
    draft: { ...emptyDraft(), text: storedDraft },
    send: storedPending
      ? {
          status: 'uncertain',
          message: 'Há um envio anterior que não foi confirmado. Verifique o histórico antes de enviar de novo.',
          pending: storedPending,
          conflictActiveId: null,
        }
      : { status: 'idle', message: null, pending: null, conflictActiveId: null },
    requests: { load: 0, older: 0, newer: 0, rounds: 0, send: 0, verify: 0 },
  }
}

function isCurrent(state: NarrativeChatState, campaignId: string, kind: NarrativeRequestKind, requestId: number): boolean {
  return state.campaignId === campaignId && state.requests[kind] === requestId
}

function withLatest(messages: NarrativeMessage[], latestSequence: number): number {
  const top = messages.length > 0 ? messages[messages.length - 1].sequence : 0
  return Math.max(latestSequence, top)
}

// Motivo pelo qual o envio não pode ser feito agora, ou null quando pode. A tela mostra o motivo.
export function sendBlockReason(state: NarrativeChatState): string | null {
  if (state.load !== 'ready') return 'O histórico precisa estar carregado antes de enviar.'
  if (state.send.status === 'sending') return 'Enviando a mensagem...'
  if (state.send.status === 'uncertain' || state.send.status === 'verifying') {
    return 'Verifique o histórico antes de enviar de novo, para não duplicar a mensagem.'
  }
  const textError = narrativeTextError(state.draft.text)
  if (textError !== null) return textError
  if (payloadIsTooLarge(state)) return 'A mensagem é grande demais para ser enviada (limite de 8 MiB).'
  const authorError = narrativeAuthorError(state.draft.authorName)
  if (authorError !== null) return authorError
  if (state.draft.role === 'gm' && state.draft.replyTo !== null) {
    if (activeReplyFor(state.messages, state.draft.replyTo.id) !== null) {
      return 'Esta mensagem do jogador já tem resposta ativa. Escolha outra mensagem ou envie como narração sem vínculo.'
    }
  }
  return null
}

export function hasUnsentText(state: NarrativeChatState): boolean {
  return state.draft.text.trim().length > 0
}

function patchDraft(state: NarrativeChatState, patch: Partial<NarrativeDraft>): NarrativeChatState {
  return { ...state, draft: { ...state.draft, ...patch } }
}

export function narrativeReducer(state: NarrativeChatState, action: NarrativeAction): NarrativeChatState {
  switch (action.type) {
    case 'campaign-entered': {
      if (state.campaignId === action.campaignId) return state
      return initialNarrativeState(action.campaignId, action.storedDraft, action.storedPending)
    }

    case 'load-started': {
      const base = state.campaignId === action.campaignId ? state : initialNarrativeState(action.campaignId)
      if (action.quiet && base.load === 'ready') {
        return { ...base, requests: { ...base.requests, load: action.requestId } }
      }
      return {
        ...base,
        load: 'loading',
        loadMessage: null,
        requests: { ...base.requests, load: action.requestId },
      }
    }

    case 'load-succeeded': {
      if (!isCurrent(state, action.campaignId, 'load', action.requestId)) return state
      if (action.quiet && state.load === 'ready' && state.messages.length > 0) {
        const merged = mergeMessages(state.messages, action.page.messages)
        return { ...state, messages: merged, latestSequence: withLatest(merged, action.page.latestSequence), newer: { status: 'idle', message: null } }
      }
      const messages = mergeMessages([], action.page.messages)
      return {
        ...state,
        load: 'ready',
        loadMessage: null,
        messages,
        latestSequence: withLatest(messages, action.page.latestSequence),
        hasMoreBefore: action.page.hasMoreBefore,
        nextBeforeSequence: action.page.nextBeforeSequence,
      }
    }

    case 'load-failed': {
      if (!isCurrent(state, action.campaignId, 'load', action.requestId)) return state
      if (action.quiet && state.load === 'ready') {
        return { ...state, newer: { status: 'error', message: 'Não foi possível atualizar o histórico agora. Use "Buscar novas mensagens".' } }
      }
      return {
        ...state,
        load: action.kind === 'migration_pending' || action.kind === 'unavailable' ? 'unavailable' : 'error',
        loadMessage: action.message,
      }
    }

    case 'older-started': {
      if (state.campaignId !== action.campaignId) return state
      return { ...state, older: { status: 'loading', message: null }, requests: { ...state.requests, older: action.requestId } }
    }

    case 'older-succeeded': {
      if (!isCurrent(state, action.campaignId, 'older', action.requestId)) return state
      return {
        ...state,
        messages: mergeMessages(state.messages, action.page.messages),
        older: { status: 'idle', message: null },
        hasMoreBefore: action.page.hasMoreBefore,
        nextBeforeSequence: action.page.nextBeforeSequence,
      }
    }

    case 'older-failed': {
      if (!isCurrent(state, action.campaignId, 'older', action.requestId)) return state
      return { ...state, older: { status: 'error', message: action.message } }
    }

    case 'newer-started': {
      if (state.campaignId !== action.campaignId) return state
      return { ...state, newer: { status: 'loading', message: null }, requests: { ...state.requests, newer: action.requestId } }
    }

    case 'newer-succeeded': {
      if (!isCurrent(state, action.campaignId, 'newer', action.requestId)) return state
      const messages = mergeMessages(state.messages, action.page.messages)
      return {
        ...state,
        messages,
        latestSequence: withLatest(messages, action.page.latestSequence),
        newer: { status: 'idle', message: null },
      }
    }

    case 'newer-failed': {
      if (!isCurrent(state, action.campaignId, 'newer', action.requestId)) return state
      return { ...state, newer: { status: 'error', message: action.message } }
    }

    case 'rounds-started': {
      if (state.campaignId !== action.campaignId) return state
      return { ...state, rounds: { ...state.rounds, status: 'loading', message: null }, requests: { ...state.requests, rounds: action.requestId } }
    }

    case 'rounds-succeeded': {
      if (!isCurrent(state, action.campaignId, 'rounds', action.requestId)) return state
      return { ...state, rounds: { status: 'ready', completed: action.completed, message: null } }
    }

    case 'rounds-failed': {
      if (!isCurrent(state, action.campaignId, 'rounds', action.requestId)) return state
      return { ...state, rounds: { status: 'error', completed: state.rounds.completed, message: action.message } }
    }

    case 'draft-changed': {
      const next = patchDraft(state, action.patch)
      // Trocar de papel usa o tipo padrão do novo papel (narrador: Narração; jogador: Ação), salvo se o mesmo patch informar o tipo.
      // Depois disso, o tipo escolhido pelo usuário é preservado.
      const changesRole = action.patch.role !== undefined && action.patch.role !== state.draft.role
      const withDefaultKind = changesRole && action.patch.kind === undefined
        ? patchDraft(next, { kind: action.patch.role === 'gm' ? 'narration' : 'action' })
        : next
      // Mensagens do jogador não respondem a outra mensagem: o vínculo some ao voltar para o jogador.
      if (action.patch.role === 'player') return patchDraft(withDefaultKind, { replyTo: null })
      return withDefaultKind
    }

    case 'reply-target-set': {
      // Responder a uma mensagem põe o rascunho no papel de narrador. Vindo do jogador, o tipo padrão do narrador é Narração;
      // se o rascunho já era de narrador, o tipo escolhido pelo usuário é mantido.
      const kind: NarrativeKind = state.draft.role === 'gm' ? state.draft.kind : 'narration'
      return patchDraft(state, { role: 'gm', kind, replyTo: action.target })
    }

    case 'reply-target-cleared': {
      return patchDraft(state, { replyTo: null })
    }

    case 'send-started': {
      if (state.campaignId !== action.campaignId) return state
      // Guarda contra duplicidade: enquanto uma gravação está em andamento ou incerta, nada novo é iniciado.
      if (state.send.status === 'sending' || state.send.status === 'uncertain' || state.send.status === 'verifying') return state
      return {
        ...state,
        send: { status: 'sending', message: null, pending: action.pending, conflictActiveId: null },
        requests: { ...state.requests, send: action.requestId },
      }
    }

    case 'send-succeeded': {
      if (!isCurrent(state, action.campaignId, 'send', action.requestId)) return state
      const messages = mergeMessages(state.messages, [action.message])
      // O texto só sai da tela depois da confirmação do servidor, e só se não foi alterado durante o envio.
      const unchanged = state.draft.text === action.sentText
      return {
        ...state,
        messages,
        latestSequence: withLatest(messages, state.latestSequence),
        draft: unchanged ? { ...state.draft, text: '', replyTo: null } : state.draft,
        send: { status: 'idle', message: null, pending: null, conflictActiveId: null },
      }
    }

    case 'send-rejected': {
      if (!isCurrent(state, action.campaignId, 'send', action.requestId)) return state
      return {
        ...state,
        send: { status: 'error', message: action.message, pending: null, conflictActiveId: action.conflictActiveId },
      }
    }

    case 'send-uncertain': {
      if (!isCurrent(state, action.campaignId, 'send', action.requestId)) return state
      return {
        ...state,
        send: {
          status: 'uncertain',
          message: action.message,
          pending: state.send.pending,
          conflictActiveId: null,
        },
      }
    }

    case 'verify-started': {
      if (state.campaignId !== action.campaignId) return state
      if (state.send.status !== 'uncertain') return state
      return {
        ...state,
        send: { ...state.send, status: 'verifying', message: 'Verificando o histórico...' },
        requests: { ...state.requests, verify: action.requestId },
      }
    }

    case 'verify-finished': {
      if (!isCurrent(state, action.campaignId, 'verify', action.requestId)) return state
      const messages = mergeMessages(state.messages, action.scanned)
      const latestSequence = withLatest(messages, state.latestSequence)
      if (action.match !== null) {
        // Encontrada no histórico: a mensagem foi gravada. O rascunho sai da tela, sem duplicar o envio.
        return {
          ...state,
          messages: mergeMessages(messages, [action.match]),
          latestSequence,
          draft: { ...state.draft, text: '', replyTo: null },
          send: { status: 'idle', message: null, pending: null, conflictActiveId: null },
        }
      }
      if (action.failure !== null) {
        return { ...state, messages, latestSequence, send: { ...state.send, status: 'uncertain', message: action.failure } }
      }
      // Não encontrada: é seguro tentar de novo. O rascunho continua na tela.
      return {
        ...state,
        messages,
        latestSequence,
        send: {
          status: 'error',
          message: 'A mensagem não foi encontrada no histórico, então nada foi gravado. Você pode enviar de novo.',
          pending: null,
          conflictActiveId: null,
        },
      }
    }

    default:
      return state
  }
}

// Corpo do envio montado a partir do rascunho (mesmas regras de nome e de vínculo usadas em todo o chat).
export function payloadFromDraft(state: NarrativeChatState): NewNarrativeMessagePayload {
  return buildNarrativePayload({
    role: state.draft.role,
    kind: state.draft.kind,
    text: state.draft.text,
    authorName: state.draft.authorName,
    replyToId: state.draft.replyTo ? state.draft.replyTo.id : null,
  })
}

export function payloadIsTooLarge(state: NarrativeChatState): boolean {
  return payloadTooLarge(payloadFromDraft(state))
}

