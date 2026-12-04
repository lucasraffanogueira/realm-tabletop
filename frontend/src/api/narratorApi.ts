// Cliente do ciclo narrativo (COMANDO 076). Mensagens curtas e sem detalhes técnicos. Nenhuma chave passa por aqui.
import type { NarrativeMessage } from './narrativeApi'

// Disponibilidade decidida pelo servidor (COMANDO 076-S). A interface só narra automaticamente quando available é true.
export interface NarratorAvailability {
  available: boolean
  code: string
  message: string
}

export interface NarratorStatus {
  // Provedor selecionado pelo ambiente. kind é null quando não há provedor (não configurado ou configuração inválida).
  provider: { kind: 'simulated' | 'gemini' | 'compatible' | null; label: string | null; simulated: boolean }
  availability: NarratorAvailability
  integration: { configured: boolean; reason: string } | null
  maxAttempts: number
  timeoutMs: number
  testHooks: boolean
}

export type TurnStatus = 'pending' | 'completed' | 'failed'

export interface TurnView {
  id: string
  clientRequestId: string
  status: TurnStatus
  errorCode: string | null
  errorMessage: string | null
  retryable: boolean
  attempts: number
  maxAttempts: number
  providerKind: 'simulated' | 'gemini'
  providerLabel: string
  playerMessageId: string
  responseMessageId: string | null
  createdAt: string
  updatedAt: string
  completedAt: string | null
  // COMANDO 078: rodada pendente com execução viva no servidor. Pendente sem execução = interrompida (pode ser retomada).
  running?: boolean
  // Medidas da última tentativa (tempos, motivo de término, tokens). Sem texto.
  diagnostics?: TurnDiagnostics | null
}

export interface TurnDiagnostics {
  outcome?: string
  finishReason?: string | null
  contextMs?: number
  providerMs?: number
  contextCharacters?: number
  responseCharacters?: number
  promptTokens?: number | null
  outputTokens?: number | null
  thoughtTokens?: number | null
  maxOutputTokens?: number | null
  discardedCharacters?: number
  model?: string | null
}

export interface TurnBody {
  turn: TurnView | null
  playerMessage: NarrativeMessage | null
  responseMessage: NarrativeMessage | null
  notices: string[]
  cancelled?: boolean
}

export type NarratorApiResult<T> =
  | { ok: true; status: number; value: T }
  | { ok: false; status: number; code: string | null; message: string; notices: string[]; uncertain: boolean; activeTurnId: string | null }

// Maior que o tempo limite do narrador no servidor (90 s, COMANDO 078), para a resposta do servidor sempre chegar antes.
const TIMEOUT_MS = 150_000
const CONNECTION_MESSAGE = 'Não foi possível conectar ao servidor local. Verifique se ele está disponível e tente novamente.'

function fieldOf(data: unknown, key: string): unknown {
  return typeof data === 'object' && data !== null ? (data as Record<string, unknown>)[key] : undefined
}

async function call(url: string, method: 'GET' | 'POST', body?: unknown): Promise<{ status: number; data: unknown }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const response = await fetch(url, {
      method,
      headers: body === undefined ? { Accept: 'application/json' } : { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    })
    return { status: response.status, data: await response.json().catch(() => null) }
  } finally {
    clearTimeout(timer)
  }
}

function failureOf<T>(status: number, data: unknown): NarratorApiResult<T> {
  const code = typeof fieldOf(data, 'code') === 'string' ? (fieldOf(data, 'code') as string) : null
  const error = typeof fieldOf(data, 'error') === 'string' ? (fieldOf(data, 'error') as string) : null
  const notices = Array.isArray(fieldOf(data, 'notices')) ? (fieldOf(data, 'notices') as string[]) : []
  const activeTurnId = typeof fieldOf(data, 'activeTurnId') === 'string' ? (fieldOf(data, 'activeTurnId') as string) : null
  const message =
    code === 'narrative_turn_migration_pending'
      ? 'O ciclo narrativo ainda não está disponível neste banco (migração 0009 pendente). Nada foi alterado.'
      : error ?? (status >= 500 ? 'Erro interno no servidor. Nada foi duplicado.' : 'Não foi possível concluir a operação.')
  return { ok: false, status, code, message, notices, uncertain: false, activeTurnId }
}

async function request<T>(url: string, method: 'GET' | 'POST', body: unknown, pick: (data: unknown) => T | null): Promise<NarratorApiResult<T>> {
  let reply: { status: number; data: unknown }
  try {
    reply = await call(url, method, body)
  } catch {
    return { ok: false, status: 0, code: null, message: CONNECTION_MESSAGE, notices: [], uncertain: true, activeTurnId: null }
  }
  if (reply.status < 200 || reply.status >= 300) return failureOf<T>(reply.status, reply.data)
  const value = pick(reply.data)
  if (value === null) return { ok: false, status: reply.status, code: null, message: 'Resposta inesperada do servidor.', notices: [], uncertain: false, activeTurnId: null }
  return { ok: true, status: reply.status, value }
}

function base(campaignId: string): string {
  return `/api/campaigns/${encodeURIComponent(campaignId)}/narrative/turns`
}

export function fetchNarratorStatus(): Promise<NarratorApiResult<NarratorStatus>> {
  return request('/api/narrator/status', 'GET', undefined, (data) => (typeof data === 'object' && data !== null ? (data as NarratorStatus) : null))
}

// Envio de uma ação. Repetir com o mesmo clientRequestId devolve o mesmo turno, sem nova ação.
export function startNarratorTurn(campaignId: string, clientRequestId: string, content: string): Promise<NarratorApiResult<TurnBody>> {
  return request(base(campaignId), 'POST', { clientRequestId, content }, (data) => (typeof data === 'object' && data !== null ? (data as TurnBody) : null))
}

export function retryNarratorTurn(campaignId: string, turnId: string): Promise<NarratorApiResult<TurnBody>> {
  return request(`${base(campaignId)}/${encodeURIComponent(turnId)}/retry`, 'POST', {}, (data) => (typeof data === 'object' && data !== null ? (data as TurnBody) : null))
}

export function cancelNarratorTurn(campaignId: string, turnId: string): Promise<NarratorApiResult<{ turn?: TurnView | null; cancelRequested: boolean }>> {
  return request(`${base(campaignId)}/${encodeURIComponent(turnId)}/cancel`, 'POST', {}, (data) =>
    typeof data === 'object' && data !== null ? (data as { turn?: TurnView | null; cancelRequested: boolean }) : null,
  )
}

export function listNarratorTurns(campaignId: string, limit = 20): Promise<NarratorApiResult<{ turns: TurnView[]; pending: boolean }>> {
  return request(`${base(campaignId)}?limit=${limit}`, 'GET', undefined, (data) => {
    const turns = fieldOf(data, 'turns')
    return Array.isArray(turns) ? { turns: turns as TurnView[], pending: fieldOf(data, 'pending') === true } : null
  })
}

// ---- Envio com streaming (COMANDO 079) ----
// Lê o SSE do servidor e entrega cada fragmento assim que chega. O resultado final vem no evento "done", com o mesmo
// corpo do envio comum. Se a conexão cair antes do "done", o envio fica INCERTO: repetir com o mesmo clientRequestId não
// cria nova ação nem nova chamada (o servidor devolve o turno existente).
export interface StreamHandlers {
  onAccepted?: (turn: TurnView) => void
  onFragment?: (text: string) => void
}

export async function startNarratorTurnStream(campaignId: string, clientRequestId: string, content: string, handlers: StreamHandlers): Promise<NarratorApiResult<TurnBody>> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  let done: { status: number; body: unknown } | null = null
  try {
    const response = await fetch(`${base(campaignId)}/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json' },
      body: JSON.stringify({ clientRequestId, content }),
      signal: controller.signal,
    })
    const contentType = response.headers.get('content-type') ?? ''
    if (!response.ok || !contentType.includes('text/event-stream') || response.body === null) {
      const data = await response.json().catch(() => null)
      if (response.ok) return { ok: false, status: response.status, code: null, message: 'Resposta inesperada do servidor.', notices: [], uncertain: false, activeTurnId: null }
      return failureOf<TurnBody>(response.status, data)
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      buffer += decoder.decode(chunk.value, { stream: true })
      let index = buffer.indexOf('\n\n')
      while (index !== -1) {
        const block = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        index = buffer.indexOf('\n\n')
        const event = /^event: (.+)$/m.exec(block)?.[1]
        const dataText = /^data: (.+)$/m.exec(block)?.[1]
        if (event === undefined || dataText === undefined) continue
        const data: unknown = JSON.parse(dataText)
        if (event === 'turn') {
          const turn = fieldOf(data, 'turn')
          if (typeof turn === 'object' && turn !== null) handlers.onAccepted?.(turn as TurnView)
        } else if (event === 'fragment') {
          const text = fieldOf(data, 'text')
          if (typeof text === 'string') handlers.onFragment?.(text)
        } else if (event === 'done') {
          done = { status: Number(fieldOf(data, 'status')), body: fieldOf(data, 'body') }
        }
      }
    }
  } catch {
    return { ok: false, status: 0, code: null, message: CONNECTION_MESSAGE, notices: [], uncertain: true, activeTurnId: null }
  } finally {
    clearTimeout(timer)
  }
  if (done === null) {
    return { ok: false, status: 0, code: null, message: 'A conexão com o narrador caiu antes do fim. Nada foi duplicado: use "Repetir envio" para conferir.', notices: [], uncertain: true, activeTurnId: null }
  }
  const finished: { status: number; body: unknown } = done
  if (finished.status < 200 || finished.status >= 300) return failureOf<TurnBody>(finished.status, finished.body)
  const value = typeof finished.body === 'object' && finished.body !== null ? (finished.body as TurnBody) : null
  if (value === null) return { ok: false, status: finished.status, code: null, message: 'Resposta inesperada do servidor.', notices: [], uncertain: false, activeTurnId: null }
  return { ok: true, status: finished.status, value }
}