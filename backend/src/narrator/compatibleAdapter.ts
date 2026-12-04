// Adaptador do formato OpenAI (chat/completions), usado por OpenAI, DeepSeek, OpenRouter, Groq, Mistral, Qwen, Ollama,
// LM Studio e outros serviços compatíveis. Mesmas garantias do adaptador Gemini: nenhuma nova tentativa automática, nenhuma
// chave ou texto do provedor em mensagens, resposta cortada nunca é gravada como narração completa.
// Não envia temperature nem opções de raciocínio: vale o padrão de cada modelo (alguns recusam esses campos).
import type { CredentialSource } from './credentials.js'
import { GEMINI_TEST_MESSAGES, mapHttpStatus, readGeminiSse as readSse, type GeminiModelInfo, type GeminiTestCode, type GeminiTestResult } from './geminiAdapter.js'
import { isLoopbackAddress } from './compatibleServices.js'
import { failure, type NarratorDiagnostics, type NarratorFailureCode, type NarratorOutcome, type NarratorRequest, type TextModelAdapter } from './provider.js'

export const COMPATIBLE_MAX_OUTPUT_TOKENS = 8192
export const COMPATIBLE_TEST_PROMPT = 'Responda apenas com a palavra ok.'
export const COMPATIBLE_TEST_TIMEOUT_MS = 20_000
// Um servidor local pode precisar carregar o modelo na primeira chamada.
export const COMPATIBLE_LOCAL_TEST_TIMEOUT_MS = 60_000
const MODEL_LIST_LIMIT = 1000

export interface CompatibleAdapterOptions {
  baseUrl: string | null
  model: string | null
  // null = nenhum cabeçalho de chave (servidor no próprio computador sem chave cadastrada).
  credentials: CredentialSource | null
  serviceLabel: string
  maxTokensField?: 'max_tokens' | 'max_completion_tokens'
  streamUsage?: boolean
  maxOutputTokens?: number
  fetchImpl?: typeof fetch
  streaming?: boolean
}

type Json = Record<string, unknown>

function objectOf(value: unknown): Json | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : null
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

const CONTEXT_PATTERN = /context.?length|maximum context|context window|context_length|too many tokens|prompt is too long|reduce the length|request too large|input is too long/i
const MODEL_MISSING_PATTERN = /model[^.]{0,80}?(not exist|not found|does not exist|not a valid)|not a valid model|invalid model|unknown model|no such model/i

// Classifica a falha pelo status e, quando preciso, pelo código do erro. O texto do provedor serve só para classificar:
// nunca é exibido, gravado ou registrado.
export function classifyCompatibleError(status: number, body: unknown): NarratorFailureCode {
  const root = objectOf(body)
  const error = objectOf(root?.error)
  const code = `${stringOf(error?.code)} ${stringOf(error?.type)} ${stringOf(root?.code)}`
  const message = stringOf(error?.message) || stringOf(root?.error) || stringOf(root?.message)
  if (/insufficient_quota|insufficient_balance/i.test(code)) return 'billing_required'
  if (status === 413) return 'context_too_large'
  if (status === 400 || status === 422 || status === 404) {
    if (/context_length_exceeded/i.test(code) || CONTEXT_PATTERN.test(message)) return 'context_too_large'
    if (/model_not_found/i.test(code) || MODEL_MISSING_PATTERN.test(message)) return 'model_not_found'
    if (status === 422) return 'invalid_request'
  }
  if (status === 408) return 'timeout'
  if (status === 529) return 'unavailable'
  return mapHttpStatus(status)
}

async function errorBodyOf(response: Response): Promise<unknown> {
  try {
    return JSON.parse((await response.text()).slice(0, 20_000))
  } catch {
    return null
  }
}

// Separa o raciocínio que alguns modelos locais escrevem no começo da resposta (<think>...</think>), inclusive quando as
// marcas chegam partidas entre fragmentos. Só o começo da resposta é examinado.
export function createThinkFilter(emit: (text: string) => void): { push: (chunk: string) => void; end: () => void; ignored: () => number } {
  const OPEN = '<think>'
  const CLOSE = '</think>'
  let state: 'start' | 'thinking' | 'pass' = 'start'
  let buffer = ''
  let ignored = 0
  const push = (chunk: string): void => {
    if (state === 'pass') {
      if (chunk.length > 0) emit(chunk)
      return
    }
    buffer += chunk
    if (state === 'start') {
      const head = buffer.trimStart()
      if (head.length < OPEN.length && OPEN.startsWith(head)) return
      if (!head.startsWith(OPEN)) {
        state = 'pass'
        emit(buffer)
        buffer = ''
        return
      }
      state = 'thinking'
      buffer = head.slice(OPEN.length)
    }
    const close = buffer.indexOf(CLOSE)
    if (close < 0) return
    ignored = 1
    state = 'pass'
    const rest = buffer.slice(close + CLOSE.length).trimStart()
    buffer = ''
    if (rest.length > 0) emit(rest)
  }
  const end = (): void => {
    if (state === 'start' && buffer.length > 0) emit(buffer)
    if (state === 'thinking') ignored = 1
    buffer = ''
  }
  return { push, end, ignored: () => ignored }
}

// content pode ser texto ou uma lista de partes; só as partes de texto entram (partes de raciocínio ficam de fora).
function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => {
      const record = objectOf(part)
      return record && record.type === 'text' ? stringOf(record.text) : ''
    })
    .join('')
}

function usageDiagnostics(usage: unknown): Partial<NarratorDiagnostics> {
  const record = objectOf(usage)
  const details = objectOf(record?.completion_tokens_details)
  return {
    promptTokens: numberOrNull(record?.prompt_tokens),
    outputTokens: numberOrNull(record?.completion_tokens),
    thoughtTokens: numberOrNull(details?.reasoning_tokens),
    totalTokens: numberOrNull(record?.total_tokens),
  }
}

interface Completion {
  text: string
  finishReason: string | null
  refused: boolean
  model: string | null
  usage: unknown
  thoughtsIgnored: number
}

// Decide o desfecho a partir da resposta completa (comum ou acumulada do streaming).
function outcomeOf(completion: Completion, requestedModel: string, maxOutputTokens: number): NarratorOutcome {
  const diagnostics: NarratorDiagnostics = {
    finishReason: completion.finishReason,
    ...usageDiagnostics(completion.usage),
    maxOutputTokens,
    thoughtPartsIgnored: completion.thoughtsIgnored,
  }
  const fail = (code: NarratorFailureCode, extra: Partial<NarratorDiagnostics> = {}): NarratorOutcome => ({ ...failure(code), diagnostics: { ...diagnostics, ...extra } })
  const finish = completion.finishReason
  if (finish === 'content_filter') return fail('blocked')
  if (finish === 'length' || finish === 'model_length') return fail('output_truncated', { discardedCharacters: Array.from(completion.text).length })
  if (finish === 'insufficient_system_resource') return fail('unavailable', { discardedCharacters: Array.from(completion.text).length })
  if (finish === 'error') return fail('provider_error')
  if (completion.text.trim().length === 0) return fail(completion.refused ? 'blocked' : 'empty_response')
  return { ok: true, text: completion.text, model: completion.model ?? requestedModel, diagnostics }
}

// Erro devolvido dentro de uma resposta 200 (acontece em agregadores): o código numérico vale como status.
function embeddedError(body: Json): NarratorFailureCode | null {
  const error = objectOf(body.error)
  if (error === null) return null
  const status = Number(error.code)
  return Number.isInteger(status) && status >= 400 && status < 600 ? classifyCompatibleError(status, body) : 'provider_error'
}

export function mapCompletionBody(body: unknown, requestedModel: string, maxOutputTokens: number): NarratorOutcome {
  const data = objectOf(body)
  if (data === null) return failure('invalid_response')
  const embedded = embeddedError(data)
  if (embedded !== null) return failure(embedded)
  if (!Array.isArray(data.choices)) return failure('invalid_response')
  const choice = objectOf(data.choices[0])
  if (choice === null) return failure('empty_response')
  const message = objectOf(choice.message)
  let text = ''
  const filter = createThinkFilter((piece) => (text += piece))
  filter.push(textOfContent(message?.content))
  filter.end()
  return outcomeOf(
    {
      text,
      finishReason: typeof choice.finish_reason === 'string' ? choice.finish_reason : null,
      refused: stringOf(message?.refusal).length > 0,
      model: typeof data.model === 'string' ? data.model : null,
      usage: data.usage,
      thoughtsIgnored: filter.ignored(),
    },
    requestedModel,
    maxOutputTokens,
  )
}

function headersFor(key: string | null): Record<string, string> {
  return key === null ? { 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }
}

export class CompatibleNarratorAdapter implements TextModelAdapter {
  readonly kind = 'compatible' as const
  readonly label: string
  private readonly options: CompatibleAdapterOptions

  constructor(options: CompatibleAdapterOptions) {
    this.options = options
    this.label = `${options.serviceLabel} (integração real)`.slice(0, 120)
  }

  status(): { configured: boolean; reason: string } {
    if (this.options.baseUrl === null) return { configured: false, reason: 'address_not_configured' }
    if (this.options.model === null) return { configured: false, reason: 'model_not_configured' }
    if (this.options.credentials !== null && this.options.credentials.describe().kind !== 'available') {
      return { configured: false, reason: 'credential_not_authorized' }
    }
    return { configured: true, reason: 'ready' }
  }

  generateTurn(request: NarratorRequest): Promise<NarratorOutcome> {
    return this.call(request, null)
  }

  get generateTurnStream(): ((request: NarratorRequest, onFragment: (fragment: string) => void) => Promise<NarratorOutcome>) | undefined {
    if (this.options.streaming !== true) return undefined
    return (request, onFragment) => this.call(request, onFragment)
  }

  private async call(request: NarratorRequest, onFragment: ((fragment: string) => void) | null): Promise<NarratorOutcome> {
    const { baseUrl, model, credentials } = this.options
    if (baseUrl === null || model === null || !this.status().configured) return failure('not_configured')
    if (request.signal.aborted) return failure('cancelled')
    let key: string | null = null
    if (credentials !== null) {
      try {
        key = await credentials.readKey()
      } catch {
        return failure('credential_unavailable')
      }
      if (!key) return failure('credential_unavailable')
    }
    if (request.signal.aborted) return failure('cancelled')

    const streaming = onFragment !== null
    const maxOutputTokens = this.options.maxOutputTokens ?? COMPATIBLE_MAX_OUTPUT_TOKENS
    const body: Json = {
      model,
      messages: [
        { role: 'system', content: request.systemText },
        { role: 'user', content: request.userText },
      ],
      [this.options.maxTokensField ?? 'max_tokens']: maxOutputTokens,
    }
    if (streaming) {
      body.stream = true
      if (this.options.streamUsage === true) body.stream_options = { include_usage: true }
    }
    const traced = (outcome: NarratorOutcome, httpStatus: number | null): NarratorOutcome => {
      const returned = outcome.ok ? outcome.model : null
      return {
        ...outcome,
        diagnostics: {
          ...(outcome.diagnostics ?? {}),
          requestedModel: model,
          thinkingRequested: 'default',
          thinkingSent: 'nenhum (padrão do modelo)',
          httpStatus,
          streamedResponse: streaming,
          returnedModel: returned,
          modelMismatch: returned !== null && !returned.startsWith(model),
        },
      } as NarratorOutcome
    }

    const fetchImpl = this.options.fetchImpl ?? fetch
    let response: Response
    try {
      // redirect: 'error' — o pedido (com a chave) nunca segue para outro endereço.
      response = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: headersFor(key),
        body: JSON.stringify(body),
        redirect: 'error',
        signal: request.signal,
      })
    } catch {
      return traced(failure(request.signal.aborted ? 'cancelled' : 'network_error'), null)
    }
    key = null
    if (!response.ok) return traced(failure(classifyCompatibleError(response.status, await errorBodyOf(response))), response.status)

    // Alguns servidores ignoram stream e devolvem JSON: o texto é entregue de uma vez.
    const isStream = streaming && !(response.headers.get('content-type') ?? '').includes('application/json')
    if (!isStream) {
      const outcome = mapCompletionBody(await response.json().catch(() => null), model, maxOutputTokens)
      if (outcome.ok && onFragment !== null) onFragment(outcome.text)
      return traced(outcome, response.status)
    }
    return traced(await this.readStream(response, request, onFragment, model, maxOutputTokens), response.status)
  }

  private async readStream(
    response: Response,
    request: NarratorRequest,
    onFragment: (fragment: string) => void,
    model: string,
    maxOutputTokens: number,
  ): Promise<NarratorOutcome> {
    if (response.body === null) return failure('invalid_response')
    const completion: Completion = { text: '', finishReason: null, refused: false, model: null, usage: null, thoughtsIgnored: 0 }
    const filter = createThinkFilter((piece) => {
      completion.text += piece
      onFragment(piece)
    })
    let done = false
    let streamError: NarratorFailureCode | null = null
    try {
      await readSse(
        response.body,
        (event) => {
          const data = objectOf(event)
          if (data === null) return
          streamError = embeddedError(data) ?? streamError
          if (typeof data.model === 'string') completion.model = data.model
          if (objectOf(data.usage)) completion.usage = data.usage
          const choice = Array.isArray(data.choices) ? objectOf(data.choices[0]) : null
          if (choice === null) return
          if (typeof choice.finish_reason === 'string') completion.finishReason = choice.finish_reason
          const delta = objectOf(choice.delta)
          if (stringOf(delta?.refusal).length > 0) completion.refused = true
          const piece = textOfContent(delta?.content)
          if (piece.length > 0) filter.push(piece)
        },
        () => {
          done = true
        },
      )
    } catch {
      return failure(request.signal.aborted ? 'cancelled' : 'network_error')
    }
    filter.end()
    completion.thoughtsIgnored = filter.ignored()
    if (streamError !== null) return failure(streamError)
    // Conexão encerrada sem finish_reason e sem [DONE]: a resposta pode estar incompleta.
    if (!done && completion.finishReason === null) {
      return { ...failure('network_error'), diagnostics: { discardedCharacters: Array.from(completion.text).length } } as NarratorOutcome
    }
    return outcomeOf(completion, model, maxOutputTokens)
  }
}

// ---- Teste de conexão e lista de modelos: uma requisição cada, somente por ação explícita do usuário. ----

const TEST_CODES = new Set<string>(Object.keys(GEMINI_TEST_MESSAGES))

export function compatibleTestMessage(code: GeminiTestCode): string {
  if (code === 'model_not_found') return 'O modelo ou o endereço não foi encontrado. Confira o identificador do modelo e o endereço do serviço.'
  if (code === 'network_error') return 'Não foi possível conectar ao serviço. Confira o endereço, a internet ou se o servidor local está ligado.'
  return GEMINI_TEST_MESSAGES[code]
}

function testCodeOf(failureCode: NarratorFailureCode): GeminiTestCode {
  return TEST_CODES.has(failureCode) ? (failureCode as GeminiTestCode) : 'provider_error'
}

export interface CompatibleCallOptions {
  baseUrl: string
  apiKey: string | null
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

function timeoutFor(options: CompatibleCallOptions): number {
  return options.timeoutMs ?? (isLoopbackAddress(options.baseUrl) ? COMPATIBLE_LOCAL_TEST_TIMEOUT_MS : COMPATIBLE_TEST_TIMEOUT_MS)
}

export async function testCompatibleConnection(
  options: CompatibleCallOptions & { model: string; maxTokensField?: 'max_tokens' | 'max_completion_tokens' },
): Promise<GeminiTestResult> {
  const finish = (code: GeminiTestCode): GeminiTestResult => ({ ok: code === 'ok', code, message: compatibleTestMessage(code) })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutFor(options))
  try {
    let response: Response
    try {
      response = await (options.fetchImpl ?? fetch)(`${options.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: headersFor(options.apiKey),
        // Folga para modelos que gastam tokens raciocinando antes de responder.
        body: JSON.stringify({ model: options.model, messages: [{ role: 'user', content: COMPATIBLE_TEST_PROMPT }], [options.maxTokensField ?? 'max_tokens']: 256 }),
        redirect: 'error',
        signal: controller.signal,
      })
    } catch {
      return finish(controller.signal.aborted ? 'timeout' : 'network_error')
    }
    if (!response.ok) return finish(testCodeOf(classifyCompatibleError(response.status, await errorBodyOf(response))))
    const parsed = objectOf(await response.json().catch(() => null))
    if (parsed === null) return finish('invalid_response')
    const embedded = embeddedError(parsed)
    if (embedded !== null) return finish(testCodeOf(embedded))
    return finish(Array.isArray(parsed.choices) && parsed.choices.length > 0 ? 'ok' : 'invalid_response')
  } finally {
    clearTimeout(timer)
  }
}

export type CompatibleModelListResult = { ok: true; models: GeminiModelInfo[]; ignored: number } | { ok: false; code: GeminiTestCode; message: string }

export async function listCompatibleModels(options: CompatibleCallOptions): Promise<CompatibleModelListResult> {
  const fail = (code: GeminiTestCode): CompatibleModelListResult => ({ ok: false, code, message: compatibleTestMessage(code) })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutFor(options))
  try {
    let response: Response
    try {
      response = await (options.fetchImpl ?? fetch)(`${options.baseUrl}/models`, {
        method: 'GET',
        headers: options.apiKey === null ? {} : { Authorization: `Bearer ${options.apiKey}` },
        redirect: 'error',
        signal: controller.signal,
      })
    } catch {
      return fail(controller.signal.aborted ? 'timeout' : 'network_error')
    }
    if (!response.ok) return fail(testCodeOf(classifyCompatibleError(response.status, await errorBodyOf(response))))
    const parsed = objectOf(await response.json().catch(() => null))
    const list = parsed && Array.isArray(parsed.data) ? parsed.data : null
    if (list === null) return fail('invalid_response')
    const models: GeminiModelInfo[] = []
    const seen = new Set<string>()
    let ignored = 0
    for (const item of list) {
      const record = objectOf(item)
      const id = stringOf(record?.id)
      if (record === null || !/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/.test(id) || seen.has(id) || models.length >= MODEL_LIST_LIMIT) {
        ignored += 1
        continue
      }
      seen.add(id)
      const top = objectOf(record.top_provider)
      models.push({
        id,
        displayName: stringOf(record.name).trim().slice(0, 120) || id,
        description: stringOf(record.description).slice(0, 300),
        // Nem todo serviço informa o tamanho do contexto.
        inputTokenLimit: numberOrNull(record.context_length) ?? numberOrNull(record.context_window) ?? numberOrNull(record.max_context_length),
        outputTokenLimit: numberOrNull(record.max_completion_tokens) ?? numberOrNull(top?.max_completion_tokens),
        thinking: null,
      })
    }
    models.sort((a, b) => a.id.localeCompare(b.id))
    return { ok: true, models, ignored }
  } finally {
    clearTimeout(timer)
  }
}
