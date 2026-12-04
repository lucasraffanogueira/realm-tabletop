// Estado da tela do Campaign Summary, em forma pura: sem React e sem rede.
// Rascunho, conflito, histórico, visualização e restauração ficam aqui para serem testados com node --test
// (frontend/tests/unit/summaryState.test.ts). O hook useCampaignSummary só chama a API e envia ações a este reducer.
import type { CampaignSummary, RevisionDetail, RevisionInfo } from '../api/campaignSummaryApi'

// Espelha o limite de caracteres do backend (backend/src/campaignSummaryInput.ts). Se mudar lá, mude aqui.
// COMANDO 079: capacidade total de 160.000 caracteres (manual e automática). Legado acima do limite não é cortado.
export const SUMMARY_MAX_CHARACTERS = 160_000

export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error'
export type SaveStatus = 'idle' | 'saving' | 'saved' | 'conflict' | 'error'
export type RequestKind = 'load' | 'save' | 'history' | 'view' | 'restore'

// Última versão confirmada pelo servidor. Quando ainda não existe Summary, o estado guarda null (versão 0).
export interface SummarySnapshot {
  version: number
  content: string
  updatedAt: string
}

export interface ViewingState {
  version: number
  status: 'loading' | 'ready' | 'error'
  content: string | null
  message: string | null
}

export interface SummaryState {
  campaignId: string | null
  load: LoadStatus
  loadError: string | null
  saved: SummarySnapshot | null
  draft: string
  save: SaveStatus
  saveMessage: string | null
  conflictVersion: number | null
  history: { status: 'idle' | 'loading' | 'ready' | 'error'; items: RevisionInfo[]; message: string | null }
  viewing: ViewingState | null
  restore: { status: 'idle' | 'restoring' | 'conflict' | 'error'; confirmVersion: number | null; message: string | null }
  // Número da requisição mais recente de cada tipo. Respostas de requisições antigas são descartadas.
  latest: Record<RequestKind, number>
}

export type SummaryAction =
  | { type: 'load-started'; campaignId: string; requestId: number }
  | { type: 'load-succeeded'; campaignId: string; requestId: number; summary: SummarySnapshot | null }
  | { type: 'load-failed'; campaignId: string; requestId: number; message: string }
  | { type: 'draft-changed'; text: string }
  | { type: 'save-started'; campaignId: string; requestId: number }
  | { type: 'save-succeeded'; campaignId: string; requestId: number; summary: SummarySnapshot; changed: boolean }
  | { type: 'save-conflicted'; campaignId: string; requestId: number; currentVersion: number | null; message: string }
  | { type: 'save-failed'; campaignId: string; requestId: number; message: string }
  | { type: 'history-started'; campaignId: string; requestId: number }
  | { type: 'history-succeeded'; campaignId: string; requestId: number; items: RevisionInfo[] }
  | { type: 'history-failed'; campaignId: string; requestId: number; message: string }
  | { type: 'view-started'; campaignId: string; requestId: number; version: number }
  | { type: 'view-succeeded'; campaignId: string; requestId: number; revision: RevisionDetail }
  | { type: 'view-failed'; campaignId: string; requestId: number; message: string }
  | { type: 'view-closed' }
  | { type: 'restore-ask'; version: number }
  | { type: 'restore-cancel' }
  | { type: 'restore-started'; campaignId: string; requestId: number }
  | {
      type: 'restore-succeeded'
      campaignId: string
      requestId: number
      summary: SummarySnapshot
      changed: boolean
      restoredFromVersion: number
    }
  | { type: 'restore-conflicted'; campaignId: string; requestId: number; currentVersion: number | null; message: string }
  | { type: 'restore-failed'; campaignId: string; requestId: number; message: string }

export function initialSummaryState(campaignId: string | null): SummaryState {
  return {
    campaignId,
    load: campaignId === null ? 'idle' : 'loading',
    loadError: null,
    saved: null,
    draft: '',
    save: 'idle',
    saveMessage: null,
    conflictVersion: null,
    history: { status: 'idle', items: [], message: null },
    viewing: null,
    restore: { status: 'idle', confirmVersion: null, message: null },
    latest: { load: 0, save: 0, history: 0, view: 0, restore: 0 },
  }
}

// Conta caracteres Unicode (code points). Um par substituto válido conta como um caractere.
export function countCharacters(text: string): number {
  let count = 0
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) index += 1
    }
    count += 1
  }
  return count
}

// NUL e controles C0, exceto tabulação, quebra de linha e retorno de carro (mesma regra do backend).
function hasForbiddenControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return true
  }
  return false
}
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

// Mensagem de erro do rascunho, ou null quando ele pode ser salvo. Mesmas regras do backend.
export function summaryDraftError(text: string): string | null {
  if (countCharacters(text) > SUMMARY_MAX_CHARACTERS) {
    return `O resumo passa do limite de ${SUMMARY_MAX_CHARACTERS.toLocaleString('pt-BR')} caracteres. Reduza o texto para salvar.`
  }
  if (hasForbiddenControlCharacter(text)) {
    return 'O texto contém caracteres de controle não permitidos. Quebras de linha e tabulações são aceitas.'
  }
  if (LONE_SURROGATE.test(text)) {
    return 'O texto contém caracteres Unicode inválidos.'
  }
  return null
}

// Há alterações não salvas? Sem Summary, o rascunho vazio não é alteração.
export function isSummaryDirty(state: SummaryState): boolean {
  return state.saved === null ? state.draft.length > 0 : state.draft !== state.saved.content
}

// Pode salvar agora? Precisa estar carregado, com alterações válidas e sem outra operação em andamento.
export function canSaveSummary(state: SummaryState): boolean {
  return (
    state.load === 'ready' &&
    state.save !== 'saving' &&
    state.save !== 'conflict' &&
    state.restore.status !== 'restoring' &&
    isSummaryDirty(state) &&
    summaryDraftError(state.draft) === null
  )
}

// Respostas só valem se forem da campanha atual e da requisição mais recente daquele tipo.
function isCurrent(state: SummaryState, campaignId: string, kind: RequestKind, requestId: number): boolean {
  return state.campaignId === campaignId && state.latest[kind] === requestId
}

export function toSnapshot(summary: CampaignSummary | null): SummarySnapshot | null {
  return summary === null ? null : { version: summary.version, content: summary.content, updatedAt: summary.updatedAt }
}

export function summaryReducer(state: SummaryState, action: SummaryAction): SummaryState {
  switch (action.type) {
    case 'load-started': {
      // Trocar de campanha começa do zero: o rascunho da campanha anterior não pode aparecer na nova.
      const base = state.campaignId === action.campaignId ? state : initialSummaryState(action.campaignId)
      return { ...base, load: 'loading', loadError: null, latest: { ...base.latest, load: action.requestId } }
    }

    case 'load-succeeded': {
      if (!isCurrent(state, action.campaignId, 'load', action.requestId)) return state
      // Carregar do servidor substitui o rascunho: quem chama já pediu confirmação quando havia texto não salvo.
      return {
        ...state,
        load: 'ready',
        loadError: null,
        saved: action.summary,
        draft: action.summary === null ? '' : action.summary.content,
        save: 'idle',
        saveMessage: null,
        conflictVersion: null,
      }
    }

    case 'load-failed': {
      if (!isCurrent(state, action.campaignId, 'load', action.requestId)) return state
      return { ...state, load: 'error', loadError: action.message }
    }

    case 'draft-changed': {
      // Digitar depois de salvar ou de um erro encerra a mensagem anterior. Conflito e gravação em andamento continuam.
      const keepsStatus = state.save === 'saving' || state.save === 'conflict'
      return {
        ...state,
        draft: action.text,
        save: keepsStatus ? state.save : 'idle',
        saveMessage: keepsStatus ? state.saveMessage : null,
      }
    }

    case 'save-started': {
      if (state.campaignId !== action.campaignId) return state
      return { ...state, save: 'saving', saveMessage: null, latest: { ...state.latest, save: action.requestId } }
    }

    case 'save-succeeded': {
      if (!isCurrent(state, action.campaignId, 'save', action.requestId)) return state
      // O rascunho continua como o usuário deixou: se ele digitou durante a gravação, essas alterações seguem não salvas.
      return {
        ...state,
        saved: action.summary,
        save: 'saved',
        saveMessage: action.changed
          ? `Resumo salvo na versão ${action.summary.version}.`
          : 'Nenhuma alteração para salvar: o texto já estava igual ao salvo.',
        conflictVersion: null,
      }
    }

    case 'save-conflicted': {
      if (!isCurrent(state, action.campaignId, 'save', action.requestId)) return state
      return { ...state, save: 'conflict', saveMessage: action.message, conflictVersion: action.currentVersion }
    }

    case 'save-failed': {
      if (!isCurrent(state, action.campaignId, 'save', action.requestId)) return state
      return { ...state, save: 'error', saveMessage: action.message }
    }

    case 'history-started': {
      if (state.campaignId !== action.campaignId) return state
      return {
        ...state,
        history: { ...state.history, status: 'loading', message: null },
        latest: { ...state.latest, history: action.requestId },
      }
    }

    case 'history-succeeded': {
      if (!isCurrent(state, action.campaignId, 'history', action.requestId)) return state
      return { ...state, history: { status: 'ready', items: action.items, message: null } }
    }

    case 'history-failed': {
      if (!isCurrent(state, action.campaignId, 'history', action.requestId)) return state
      return { ...state, history: { status: 'error', items: state.history.items, message: action.message } }
    }

    case 'view-started': {
      if (state.campaignId !== action.campaignId) return state
      return {
        ...state,
        viewing: { version: action.version, status: 'loading', content: null, message: null },
        latest: { ...state.latest, view: action.requestId },
      }
    }

    case 'view-succeeded': {
      if (!isCurrent(state, action.campaignId, 'view', action.requestId)) return state
      if (state.viewing === null || state.viewing.version !== action.revision.version) return state
      return {
        ...state,
        viewing: { version: action.revision.version, status: 'ready', content: action.revision.content, message: null },
      }
    }

    case 'view-failed': {
      if (!isCurrent(state, action.campaignId, 'view', action.requestId)) return state
      if (state.viewing === null) return state
      return { ...state, viewing: { ...state.viewing, status: 'error', message: action.message } }
    }

    case 'view-closed': {
      // Zerar o pedido faz qualquer resposta de visualização que ainda estiver a caminho ser descartada.
      return { ...state, viewing: null, latest: { ...state.latest, view: 0 } }
    }

    case 'restore-ask': {
      return { ...state, restore: { ...state.restore, confirmVersion: action.version, message: null } }
    }

    case 'restore-cancel': {
      return { ...state, restore: { ...state.restore, confirmVersion: null } }
    }

    case 'restore-started': {
      if (state.campaignId !== action.campaignId) return state
      return {
        ...state,
        restore: { status: 'restoring', confirmVersion: null, message: null },
        latest: { ...state.latest, restore: action.requestId },
      }
    }

    case 'restore-succeeded': {
      if (!isCurrent(state, action.campaignId, 'restore', action.requestId)) return state
      // A restauração troca o texto do editor pelo da versão restaurada (o usuário já confirmou o descarte, se havia).
      return {
        ...state,
        saved: action.summary,
        draft: action.summary.content,
        save: 'idle',
        saveMessage: null,
        conflictVersion: null,
        viewing: null,
        restore: {
          status: 'idle',
          confirmVersion: null,
          message: action.changed
            ? `Versão ${action.summary.version} criada a partir da versão ${action.restoredFromVersion}.`
            : 'O resumo atual já tinha este texto. Nenhuma versão foi criada.',
        },
      }
    }

    case 'restore-conflicted': {
      if (!isCurrent(state, action.campaignId, 'restore', action.requestId)) return state
      return { ...state, restore: { status: 'conflict', confirmVersion: null, message: action.message } }
    }

    case 'restore-failed': {
      if (!isCurrent(state, action.campaignId, 'restore', action.requestId)) return state
      return { ...state, restore: { status: 'error', confirmVersion: null, message: action.message } }
    }
  }
}
