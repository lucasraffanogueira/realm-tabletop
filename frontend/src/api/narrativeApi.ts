// Cliente do histórico narrativo. Contrato real do backend (backend/src/narrativeRoutes.ts).
// Erros viram tipos e mensagens compreensíveis, sem detalhes técnicos.
// A distinção central: uma resposta de erro do servidor (4xx/5xx) significa que a mensagem NÃO foi gravada;
// falha de rede ou tempo esgotado no envio significa "resultado incerto" (kind: 'network' ou 'timeout').

export type NarrativeRole = 'player' | 'gm'
export type NarrativeKind = 'action' | 'dialogue' | 'narration' | 'roll' | 'note'

export interface NarrativeMessage {
  id: string
  campaignId: string
  sequence: number
  role: NarrativeRole
  kind: NarrativeKind
  authorName: string | null
  content: string
  replyToId: string | null
  regeneratesId: string | null
  createdAt: string
}

// Página em ordem crescente de sequência. Os cursores são null quando não há mais páginas naquela direção.
export interface NarrativePage {
  messages: NarrativeMessage[]
  hasMore: boolean
  nextAfterSequence: number | null
  hasMoreBefore: boolean
  nextBeforeSequence: number | null
  latestSequence: number
  pageLimit: number
}

export interface NarrativeRounds {
  completedRounds: number
  summaryIntervalRounds: number
}

export interface NewNarrativeMessagePayload {
  role: NarrativeRole
  kind: NarrativeKind
  content: string
  authorName?: string | null
  replyToId?: string | null
}

export const NARRATIVE_PAGE_LIMIT = 100
// Mesmo limite de transporte do backend (8 MiB). Acima disso o servidor responde 413.
export const NARRATIVE_BODY_LIMIT_BYTES = 8 * 1024 * 1024

const GET_TIMEOUT_MS = 15000
const POST_TIMEOUT_MS = 60000

export type NarrativeErrorKind =
  | 'migration_pending'
  | 'unavailable'
  | 'not_found'
  | 'invalid'
  | 'conflict'
  | 'too_large'
  | 'server'
  | 'network'
  | 'timeout'
  | 'unexpected'

export type NarrativeResult<T> =
  | { ok: true; value: T }
  | { ok: false; kind: NarrativeErrorKind; message: string; activeMessageId: string | null }

const MESSAGES: Record<NarrativeErrorKind, string> = {
  migration_pending:
    'O histórico narrativo ainda não está disponível neste banco de dados. Nenhuma mensagem foi carregada nem criada.',
  unavailable: 'O banco de dados não está disponível agora. Tente novamente em instantes.',
  not_found: 'Esta campanha ou mensagem não foi encontrada. Atualize a lista de campanhas.',
  invalid: 'Os dados da mensagem são inválidos. Revise o texto e tente novamente.',
  conflict: 'Esta mensagem conflita com o histórico atual. Atualize o histórico e tente novamente.',
  too_large: 'A mensagem é grande demais para ser enviada (limite de 8 MiB).',
  server: 'Ocorreu um erro interno ao acessar o histórico. Tente novamente.',
  network: 'Não foi possível conectar ao servidor local. Verifique se ele está disponível.',
  timeout: 'O servidor demorou demais para responder. Não sabemos se a mensagem foi gravada.',
  unexpected: 'Resposta inesperada do servidor. Tente novamente.',
}

interface Reply {
  status: number
  data: unknown
}

function base(campaignId: string): string {
  return `/api/campaigns/${encodeURIComponent(campaignId)}/narrative`
}

function fieldOf(data: unknown, key: string): unknown {
  return typeof data === 'object' && data !== null ? (data as Record<string, unknown>)[key] : undefined
}

function serverText(data: unknown): string | null {
  const text = fieldOf(data, 'error')
  return typeof text === 'string' ? text : null
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

async function call(url: string, method: 'GET' | 'POST', body: string | undefined, timeoutMs: number, signal?: AbortSignal): Promise<Reply> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const abort = () => controller.abort()
  signal?.addEventListener('abort', abort)
  try {
    const response = await fetch(url, {
      method,
      headers: body === undefined ? { Accept: 'application/json' } : { 'Content-Type': 'application/json', Accept: 'application/json' },
      body,
      signal: controller.signal,
    })
    const data: unknown = await response.json().catch(() => null)
    return { status: response.status, data }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

// Converte uma resposta de erro do servidor. O servidor respondeu: a escrita, se havia, não ocorreu.
function failureFromReply(status: number, data: unknown): NarrativeResult<never> {
  if (status === 503) {
    const kind: NarrativeErrorKind = fieldOf(data, 'code') === 'narrative_migration_pending' ? 'migration_pending' : 'unavailable'
    return { ok: false, kind, message: MESSAGES[kind], activeMessageId: null }
  }
  if (status === 400) return { ok: false, kind: 'invalid', message: serverText(data) ?? MESSAGES.invalid, activeMessageId: null }
  if (status === 404) return { ok: false, kind: 'not_found', message: serverText(data) ?? MESSAGES.not_found, activeMessageId: null }
  if (status === 409) {
    const active = fieldOf(data, 'activeMessageId') ?? fieldOf(data, 'currentActiveId')
    return {
      ok: false,
      kind: 'conflict',
      message: serverText(data) ?? MESSAGES.conflict,
      activeMessageId: typeof active === 'string' ? active : null,
    }
  }
  if (status === 413) return { ok: false, kind: 'too_large', message: MESSAGES.too_large, activeMessageId: null }
  if (status === 500) return { ok: false, kind: 'server', message: MESSAGES.server, activeMessageId: null }
  return { ok: false, kind: 'unexpected', message: MESSAGES.unexpected, activeMessageId: null }
}

function isNarrativeMessage(value: unknown): value is NarrativeMessage {
  if (typeof value !== 'object' || value === null) return false
  const m = value as Record<string, unknown>
  return (
    typeof m.id === 'string' &&
    typeof m.campaignId === 'string' &&
    typeof m.sequence === 'number' &&
    (m.role === 'player' || m.role === 'gm') &&
    typeof m.kind === 'string' &&
    (m.authorName === null || typeof m.authorName === 'string') &&
    typeof m.content === 'string' &&
    (m.replyToId === null || typeof m.replyToId === 'string') &&
    (m.regeneratesId === null || typeof m.regeneratesId === 'string') &&
    typeof m.createdAt === 'string'
  )
}

function parsePage(data: unknown): NarrativePage | null {
  const messages = fieldOf(data, 'messages')
  if (!Array.isArray(messages) || !messages.every(isNarrativeMessage)) return null
  const hasMore = fieldOf(data, 'hasMore')
  const hasMoreBefore = fieldOf(data, 'hasMoreBefore')
  const nextAfter = fieldOf(data, 'nextAfterSequence')
  const nextBefore = fieldOf(data, 'nextBeforeSequence')
  const latest = fieldOf(data, 'latestSequence')
  const limit = fieldOf(data, 'pageLimit')
  if (typeof hasMore !== 'boolean' || typeof hasMoreBefore !== 'boolean') return null
  if (typeof latest !== 'number' || typeof limit !== 'number') return null
  if (nextAfter !== null && typeof nextAfter !== 'number') return null
  if (nextBefore !== null && typeof nextBefore !== 'number') return null
  return {
    messages,
    hasMore,
    nextAfterSequence: nextAfter,
    hasMoreBefore,
    nextBeforeSequence: nextBefore,
    latestSequence: latest,
    pageLimit: limit,
  }
}

async function readPage(url: string, signal?: AbortSignal): Promise<NarrativeResult<NarrativePage>> {
  try {
    const reply = await call(url, 'GET', undefined, GET_TIMEOUT_MS, signal)
    if (reply.status === 200) {
      const page = parsePage(reply.data)
      return page ? { ok: true, value: page } : { ok: false, kind: 'unexpected', message: MESSAGES.unexpected, activeMessageId: null }
    }
    return failureFromReply(reply.status, reply.data) as NarrativeResult<NarrativePage>
  } catch (error) {
    if (signal?.aborted) return { ok: false, kind: 'timeout', message: MESSAGES.timeout, activeMessageId: null }
    const kind: NarrativeErrorKind = error instanceof DOMException && error.name === 'AbortError' ? 'timeout' : 'network'
    return { ok: false, kind, message: MESSAGES[kind], activeMessageId: null }
  }
}

// Últimas mensagens da campanha (abertura do chat).
export function fetchNarrativeLatest(campaignId: string, limit = NARRATIVE_PAGE_LIMIT, signal?: AbortSignal) {
  return readPage(`${base(campaignId)}/messages?latest=true&limit=${limit}`, signal)
}

// Mensagens imediatamente anteriores ao cursor (carregar histórico antigo).
export function fetchNarrativeBefore(campaignId: string, beforeSequence: number, limit = NARRATIVE_PAGE_LIMIT, signal?: AbortSignal) {
  return readPage(`${base(campaignId)}/messages?beforeSequence=${beforeSequence}&limit=${limit}`, signal)
}

// Mensagens posteriores ao cursor (buscar novidades e verificar um envio incerto).
export function fetchNarrativeAfter(campaignId: string, afterSequence: number, limit = NARRATIVE_PAGE_LIMIT, signal?: AbortSignal) {
  return readPage(`${base(campaignId)}/messages?afterSequence=${afterSequence}&limit=${limit}`, signal)
}

export async function fetchNarrativeRounds(campaignId: string, signal?: AbortSignal): Promise<NarrativeResult<NarrativeRounds>> {
  try {
    const reply = await call(`${base(campaignId)}/rounds`, 'GET', undefined, GET_TIMEOUT_MS, signal)
    if (reply.status === 200) {
      const completed = fieldOf(reply.data, 'completedRounds')
      const interval = fieldOf(reply.data, 'summaryIntervalRounds')
      if (typeof completed === 'number' && typeof interval === 'number') {
        return { ok: true, value: { completedRounds: completed, summaryIntervalRounds: interval } }
      }
      return { ok: false, kind: 'unexpected', message: MESSAGES.unexpected, activeMessageId: null }
    }
    return failureFromReply(reply.status, reply.data) as NarrativeResult<NarrativeRounds>
  } catch {
    return { ok: false, kind: 'network', message: MESSAGES.network, activeMessageId: null }
  }
}

// Registra uma mensagem. Sucesso só com 201 e resposta com a mensagem gravada.
// Falha de rede ou tempo esgotado: resultado incerto (kind 'network' ou 'timeout'). Não repetir sem verificar.
export async function createNarrativeMessage(
  campaignId: string,
  payload: NewNarrativeMessagePayload,
): Promise<NarrativeResult<NarrativeMessage>> {
  const body = JSON.stringify(payload)
  if (utf8ByteLength(body) > NARRATIVE_BODY_LIMIT_BYTES) {
    return { ok: false, kind: 'too_large', message: MESSAGES.too_large, activeMessageId: null }
  }
  try {
    const reply = await call(`${base(campaignId)}/messages`, 'POST', body, POST_TIMEOUT_MS)
    if (reply.status === 201) {
      const message = fieldOf(reply.data, 'message')
      return isNarrativeMessage(message)
        ? { ok: true, value: message }
        : { ok: false, kind: 'unexpected', message: MESSAGES.unexpected, activeMessageId: null }
    }
    return failureFromReply(reply.status, reply.data) as NarrativeResult<NarrativeMessage>
  } catch (error) {
    const kind: NarrativeErrorKind = error instanceof DOMException && error.name === 'AbortError' ? 'timeout' : 'network'
    return { ok: false, kind, message: MESSAGES[kind], activeMessageId: null }
  }
}
