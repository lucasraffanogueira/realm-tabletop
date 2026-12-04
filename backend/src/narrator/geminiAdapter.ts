// Adaptador Gemini (COMANDO 076 e 077).
// Contrato confirmado na documentação oficial da Gemini API (consulta de 21/11/2026, páginas em aistudio.google.com/docs
// e /api-reference, para onde ai.google.dev redireciona):
//   POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent
//   Cabeçalho de chave: x-goog-api-key (usado pelos exemplos REST da documentação). A chave NÃO vai na URL.
//   Corpo: contents[].role ('user' ou 'model'), contents[].parts[].text, systemInstruction, generationConfig (maxOutputTokens, temperature).
//   Resposta: candidates[].content.parts[].text, candidates[].finishReason, promptFeedback.blockReason, modelVersion.
// Erros: a documentação de erros oficial é a da API Interactions (códigos snake_case). Não há confirmação de que a tabela
// vale para generateContent; por isso o mapeamento usa o status HTTP e nunca depende do texto da mensagem de erro.
// Nenhuma tentativa automática é feita: falhas são classificadas e a repetição depende de ação do usuário.
import type { CredentialSource } from './credentials.js'
import {
  failure,
  type NarratorDiagnostics,
  type NarratorFailureCode,
  type NarratorOutcome,
  type NarratorProvider,
  type NarratorRequest,
} from './provider.js'

export const GEMINI_DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com'
export const GEMINI_TEST_TIMEOUT_MS = 20_000
export const GEMINI_TEST_PROMPT = 'Responda apenas com a palavra ok.'

export interface GeminiAdapterOptions {
  credentials: CredentialSource
  // Identificador de modelo informado pelo usuário. Nunca fixado no código.
  model: string | null
  fetchImpl?: typeof fetch
  baseUrl?: string
  maxOutputTokens?: number
  temperature?: number
  // Nível de raciocínio pedido (generationConfig.thinkingConfig.thinkingLevel). null/ausente = nada é enviado (padrão do modelo).
  thinkingLevel?: 'low' | 'medium' | 'high' | null
  // COMANDO 079: o streaming só é oferecido depois de validado com uma chamada real autorizada. Padrão: desligado.
  streamingValidated?: boolean
}

interface RequestTrace {
  requestedModel: string
  thinkingRequested: string
  thinkingSent: string
}

const BLOCKED_FINISH_REASONS = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY'])
const BLOCKED_PROMPT_REASONS = new Set(['SAFETY', 'OTHER', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'IMAGE_SAFETY'])

// Status HTTP -> falha classificada. Sem corpo de erro, sem chave, sem texto do provedor nas mensagens.
export function mapHttpStatus(status: number): NarratorFailureCode {
  if (status === 400) return 'invalid_request'
  if (status === 401) return 'auth_failed'
  if (status === 403) return 'permission_denied'
  if (status === 404) return 'model_not_found'
  if (status === 402) return 'billing_required'
  if (status === 429) return 'rate_limited'
  if (status === 500 || status === 502 || status === 503) return 'unavailable'
  if (status === 504) return 'timeout'
  return 'provider_error'
}

// COMANDO 078. Saída máxima pedida por chamada. Em modelos com raciocínio, a documentação da Interactions API diz que o
// limite vale para raciocínio + resposta; a de generateContent não esclarece. O valor anterior (2048) produziu respostas
// gravadas com 219 e 274 caracteres numa campanha real (diagnóstico na seção AE do handoff).
export const GEMINI_MAX_OUTPUT_TOKENS = 8192
// finishReason oficial (GenerateContentResponse.Candidate.finishReason) que indica saída interrompida por limite.
const TRUNCATED_FINISH_REASONS = new Set(['MAX_TOKENS', 'CONTINUATION'])

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

// Lê usageMetadata e finishReason sem guardar texto nenhum.
function diagnosticsOf(data: Record<string, unknown>, candidate: Record<string, unknown> | null, maxOutputTokens: number | null): NarratorDiagnostics {
  const usage = typeof data.usageMetadata === 'object' && data.usageMetadata !== null ? (data.usageMetadata as Record<string, unknown>) : {}
  return {
    finishReason: candidate && typeof candidate.finishReason === 'string' ? candidate.finishReason : null,
    promptTokens: numberOrNull(usage.promptTokenCount),
    outputTokens: numberOrNull(usage.candidatesTokenCount),
    thoughtTokens: numberOrNull(usage.thoughtsTokenCount),
    totalTokens: numberOrNull(usage.totalTokenCount),
    maxOutputTokens,
  }
}

// Interpreta o corpo da resposta de generateContent.
// - Partes marcadas como raciocínio (Part.thought = true) nunca entram no texto da narração.
// - finishReason MAX_TOKENS/CONTINUATION: a resposta não terminou. Vira falha explícita (output_truncated) em vez de ser
//   gravada como narração completa. O trecho parcial não é guardado; só o seu tamanho vai para o diagnóstico.
export function mapGenerateContentBody(body: unknown, model: string, maxOutputTokens: number | null = null): NarratorOutcome {
  if (typeof body !== 'object' || body === null) return failure('invalid_response')
  const data = body as Record<string, unknown>
  const prompt = data.promptFeedback as Record<string, unknown> | undefined
  const candidates = Array.isArray(data.candidates) ? data.candidates : []
  const candidate = candidates.length > 0 && typeof candidates[0] === 'object' && candidates[0] !== null ? (candidates[0] as Record<string, unknown>) : null
  const diagnostics = diagnosticsOf(data, candidate, maxOutputTokens)
  const fail = (code: Parameters<typeof failure>[0], extra: Partial<NarratorDiagnostics> = {}): NarratorOutcome => ({ ...failure(code), diagnostics: { ...diagnostics, ...extra } })
  if (prompt && typeof prompt.blockReason === 'string' && BLOCKED_PROMPT_REASONS.has(prompt.blockReason)) return fail('blocked')
  if (candidate === null) return fail('empty_response')
  if (typeof candidate.finishReason === 'string' && BLOCKED_FINISH_REASONS.has(candidate.finishReason)) return fail('blocked')
  const content = candidate.content as Record<string, unknown> | undefined
  const parts = content && Array.isArray(content.parts) ? content.parts : []
  let thoughtPartsIgnored = 0
  const text = parts
    .map((part) => {
      if (typeof part !== 'object' || part === null) return ''
      const record = part as Record<string, unknown>
      if (record.thought === true) {
        thoughtPartsIgnored += 1
        return ''
      }
      return typeof record.text === 'string' ? record.text : ''
    })
    .join('')
  if (typeof candidate.finishReason === 'string' && TRUNCATED_FINISH_REASONS.has(candidate.finishReason)) {
    return fail('output_truncated', { thoughtPartsIgnored, discardedCharacters: Array.from(text).length })
  }
  if (text.trim().length === 0) return fail('empty_response', { thoughtPartsIgnored })
  return {
    ok: true,
    text,
    model: typeof data.modelVersion === 'string' ? data.modelVersion : model,
    diagnostics: { ...diagnostics, thoughtPartsIgnored },
  }
}

function endpointFor(baseUrl: string | undefined, model: string): string {
  const base = (baseUrl ?? GEMINI_DEFAULT_BASE_URL).replace(/\/+$/, '')
  return `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`
}

export class GeminiNarratorAdapter implements NarratorProvider {
  readonly kind = 'gemini' as const
  readonly label = 'Gemini (integração real)'
  private readonly options: GeminiAdapterOptions

  constructor(options: GeminiAdapterOptions) {
    this.options = options
  }

  // Corpo ÚNICO da requisição (chamada comum e streaming). O que vai no payload é exatamente o que o diagnóstico registra.
  private buildRequest(request: NarratorRequest, maxOutputTokens: number, model: string): { body: Record<string, unknown>; trace: RequestTrace } {
    const thinking = this.options.thinkingLevel ?? null
    const generationConfig: Record<string, unknown> = { maxOutputTokens, temperature: this.options.temperature ?? 0.8 }
    if (thinking !== null) generationConfig.thinkingConfig = { thinkingLevel: thinking }
    return {
      body: {
        systemInstruction: { parts: [{ text: request.systemText }] },
        contents: [{ role: 'user', parts: [{ text: request.userText }] }],
        generationConfig,
      },
      trace: { requestedModel: model, thinkingRequested: thinking ?? 'default', thinkingSent: thinking ?? 'nenhum (padrão do modelo)' },
    }
  }

  // Anexa ao desfecho o rastreio de modelo e de raciocínio (sem texto, sem chave).
  private traced(outcome: NarratorOutcome, trace: RequestTrace, httpStatus: number | null, streamed: boolean): NarratorOutcome {
    const returned = outcome.ok ? outcome.model : null
    const mismatch = returned !== null && !returned.startsWith(trace.requestedModel)
    return { ...outcome, diagnostics: { ...(outcome.diagnostics ?? {}), ...trace, httpStatus, streamedResponse: streamed, returnedModel: returned, modelMismatch: mismatch } } as NarratorOutcome
  }

  // Estado público da integração, sem a chave e sem acessar o armazenamento.
  status(): { configured: boolean; reason: string } {
    if (this.options.model === null) return { configured: false, reason: 'model_not_configured' }
    if (this.options.credentials.describe().kind !== 'available') return { configured: false, reason: 'credential_not_authorized' }
    return { configured: true, reason: 'ready' }
  }

  async generateTurn(request: NarratorRequest): Promise<NarratorOutcome> {
    const { model } = this.options
    if (model === null || this.options.credentials.describe().kind !== 'available') return failure('not_configured')
    // Cancelado antes de qualquer acesso: nada é lido nem enviado.
    if (request.signal.aborted) return failure('cancelled')
    let key: string | null
    try {
      key = await this.options.credentials.readKey()
    } catch {
      return failure('credential_unavailable')
    }
    if (!key) return failure('credential_unavailable')
    // Cancelado durante a leitura da chave: a requisição não é enviada.
    if (request.signal.aborted) return failure('cancelled')

    const maxOutputTokens = this.options.maxOutputTokens ?? GEMINI_MAX_OUTPUT_TOKENS
    const { body, trace } = this.buildRequest(request, maxOutputTokens, model)
    const fetchImpl = this.options.fetchImpl ?? fetch
    let response: Response
    try {
      response = await fetchImpl(endpointFor(this.options.baseUrl, model), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
        signal: request.signal,
      })
    } catch {
      return this.traced(failure(request.signal.aborted ? 'cancelled' : 'network_error'), trace, null, false)
    }
    if (!response.ok) return this.traced(failure(mapHttpStatus(response.status)), trace, response.status, false)
    const parsed = await response.json().catch(() => null)
    return this.traced(mapGenerateContentBody(parsed, model, maxOutputTokens), trace, response.status, false)
  }

  // Streaming (COMANDO 079). Contrato confirmado no SDK oficial @google/genai 3.6.1 (dist/node/index.cjs):
  // POST {base}/v1beta/models/{model}:streamGenerateContent?alt=sse, cabeçalho x-goog-api-key, corpo igual ao generateContent.
  // Cada evento SSE tem linhas "data: <JSON>" no formato GenerateContentResponse. O fim é o fechamento do corpo (sem sentinela).
  // O texto acumulado passa pelo MESMO mapeamento do generateContent (bloqueio, truncamento, vazio, pensamento descartado).
  // Este caminho só fica disponível quando streamingValidated = true (validação real ainda não autorizada).
  get generateTurnStream(): ((request: NarratorRequest, onFragment: (fragment: string) => void) => Promise<NarratorOutcome>) | undefined {
    if (this.options.streamingValidated !== true) return undefined
    return (request, onFragment) => this.streamTurn(request, onFragment)
  }

  private async streamTurn(request: NarratorRequest, onFragment: (fragment: string) => void): Promise<NarratorOutcome> {
    const { model } = this.options
    if (model === null || this.options.credentials.describe().kind !== 'available') return failure('not_configured')
    if (request.signal.aborted) return failure('cancelled')
    let key: string | null
    try {
      key = await this.options.credentials.readKey()
    } catch {
      return failure('credential_unavailable')
    }
    if (!key) return failure('credential_unavailable')
    if (request.signal.aborted) return failure('cancelled')
    const maxOutputTokens = this.options.maxOutputTokens ?? GEMINI_MAX_OUTPUT_TOKENS
    const { body, trace } = this.buildRequest(request, maxOutputTokens, model)
    const fetchImpl = this.options.fetchImpl ?? fetch
    let response: Response
    try {
      response = await fetchImpl(streamEndpointFor(this.options.baseUrl, model), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
        signal: request.signal,
      })
    } catch {
      return this.traced(failure(request.signal.aborted ? 'cancelled' : 'network_error'), trace, null, true)
    }
    if (!response.ok) return this.traced(failure(mapHttpStatus(response.status)), trace, response.status, true)
    if (response.body === null) return this.traced(failure('invalid_response'), trace, response.status, true)
    const collected = { text: '', candidate: null as Record<string, unknown> | null, prompt: null as Record<string, unknown> | null, modelVersion: null as string | null, usage: null as Record<string, unknown> | null }
    try {
      await readGeminiSse(response.body, (event) => {
        if (typeof event !== 'object' || event === null) return
        const data = event as Record<string, unknown>
        if (typeof data.modelVersion === 'string') collected.modelVersion = data.modelVersion
        if (data.usageMetadata && typeof data.usageMetadata === 'object') collected.usage = data.usageMetadata as Record<string, unknown>
        if (data.promptFeedback && typeof data.promptFeedback === 'object') collected.prompt = data.promptFeedback as Record<string, unknown>
        const first = Array.isArray(data.candidates) && typeof data.candidates[0] === 'object' ? (data.candidates[0] as Record<string, unknown>) : null
        if (first === null) return
        collected.candidate = { ...(collected.candidate ?? {}), ...first, finishReason: first.finishReason ?? collected.candidate?.finishReason }
        const parts = first.content && typeof first.content === 'object' && Array.isArray((first.content as Record<string, unknown>).parts) ? ((first.content as Record<string, unknown>).parts as unknown[]) : []
        for (const part of parts) {
          if (typeof part !== 'object' || part === null) continue
          const record = part as Record<string, unknown>
          if (record.thought === true || typeof record.text !== 'string') continue
          collected.text += record.text
          onFragment(record.text)
        }
      })
    } catch {
      return this.traced(failure(request.signal.aborted ? 'cancelled' : 'network_error'), trace, response.status, true)
    }
    // Conexão encerrada SEM finishReason: a resposta pode estar incompleta. Nunca é gravada como narração completa.
    const finish = collected.candidate?.finishReason
    if (collected.prompt === null && typeof finish !== 'string') {
      const partial = failure('network_error')
      return this.traced({ ...partial, diagnostics: { discardedCharacters: Array.from(collected.text).length } } as NarratorOutcome, trace, response.status, true)
    }
    // Mesma validação do generateContent: o texto acumulado é conferido como uma resposta completa.
    const synthetic = {
      candidates: collected.candidate ? [{ ...collected.candidate, content: { role: 'model', parts: collected.text.length > 0 ? [{ text: collected.text }] : [] } }] : [],
      promptFeedback: collected.prompt ?? undefined,
      modelVersion: collected.modelVersion ?? undefined,
      usageMetadata: collected.usage ?? undefined,
    }
    return this.traced(mapGenerateContentBody(synthetic, model, maxOutputTokens), trace, response.status, true)
  }
}

// Lê um corpo text/event-stream: junta linhas "data:" de cada evento (separado por linha em branco) e entrega o JSON.
// Eventos com JSON inválido derrubam a leitura (falha explícita), nunca são ignorados em silêncio.
// O formato OpenAI encerra com "data: [DONE]" (não é JSON): quem lê esse formato passa onDone. A Gemini não envia isso.
export async function readGeminiSse(body: ReadableStream<Uint8Array>, onEvent: (event: unknown) => void, onDone?: () => void): Promise<void> {
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  const flush = (block: string): void => {
    const dataLines = block
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''))
    if (dataLines.length === 0) return
    if (onDone !== undefined && dataLines.join('\n').trim() === '[DONE]') {
      onDone()
      return
    }
    onEvent(JSON.parse(dataLines.join('\n')))
  }
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    // Normaliza o buffer inteiro: um \r pode ter chegado num pedaço e o \n no seguinte.
    buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n')
    let index = buffer.indexOf('\n\n')
    while (index >= 0) {
      const block = buffer.slice(0, index)
      buffer = buffer.slice(index + 2)
      flush(block)
      index = buffer.indexOf('\n\n')
    }
  }
  buffer += decoder.decode()
  if (buffer.trim().length > 0) flush(buffer)
}

function streamEndpointFor(baseUrl: string | undefined, model: string): string {
  const base = (baseUrl ?? GEMINI_DEFAULT_BASE_URL).replace(/\/+$/, '')
  return `${base}/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`
}
// ---- Lista de modelos (COMANDO 078): GET /v1beta/models, só por ação explícita do usuário. ----
// Campos do recurso Model confirmados na referência oficial: name ("models/{model}"), baseModelId, version, displayName,
// description, inputTokenLimit, outputTokenLimit, supportedGenerationMethods, thinking. A paginação (pageToken /
// nextPageToken) não aparece na página lida: se a resposta trouxer nextPageToken, as páginas seguintes são lidas, até 5.

export interface GeminiModelInfo {
  id: string
  displayName: string
  description: string
  inputTokenLimit: number | null
  outputTokenLimit: number | null
  thinking: boolean | null
}

export type GeminiModelListResult =
  | { ok: true; models: GeminiModelInfo[]; ignored: number }
  | { ok: false; code: GeminiTestCode; message: string }

const MODEL_LIST_MAX_PAGES = 5

// Converte um item de models[] em modelo utilizável, ou null se não serve para generateContent ou tem id inválido.
export function modelInfoOf(item: unknown): GeminiModelInfo | null {
  if (typeof item !== 'object' || item === null) return null
  const record = item as Record<string, unknown>
  if (typeof record.name !== 'string' || !record.name.startsWith('models/')) return null
  const id = record.name.slice('models/'.length)
  if (!/^[a-z0-9][a-z0-9.-]{1,63}$/.test(id)) return null
  const methods = Array.isArray(record.supportedGenerationMethods) ? record.supportedGenerationMethods : []
  if (!methods.includes('generateContent')) return null
  return {
    id,
    displayName: typeof record.displayName === 'string' && record.displayName.trim().length > 0 ? record.displayName.slice(0, 120) : id,
    description: typeof record.description === 'string' ? record.description.slice(0, 300) : '',
    inputTokenLimit: numberOrNull(record.inputTokenLimit),
    outputTokenLimit: numberOrNull(record.outputTokenLimit),
    thinking: typeof record.thinking === 'boolean' ? record.thinking : null,
  }
}

export async function listGeminiModels(options: { apiKey: string; fetchImpl?: typeof fetch; baseUrl?: string; timeoutMs?: number }): Promise<GeminiModelListResult> {
  const fetchImpl = options.fetchImpl ?? fetch
  const base = (options.baseUrl ?? GEMINI_DEFAULT_BASE_URL).replace(/\/+$/, '')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? GEMINI_TEST_TIMEOUT_MS)
  const models: GeminiModelInfo[] = []
  const seen = new Set<string>()
  let ignored = 0
  let pageToken: string | null = null
  const finishFail = (code: GeminiTestCode): GeminiModelListResult => ({ ok: false, code, message: GEMINI_TEST_MESSAGES[code] })
  try {
    for (let page = 0; page < MODEL_LIST_MAX_PAGES; page += 1) {
      const url: string = pageToken === null ? `${base}/v1beta/models` : `${base}/v1beta/models?pageToken=${encodeURIComponent(pageToken)}`
      let response: Response
      try {
        response = await fetchImpl(url, { method: 'GET', headers: { 'x-goog-api-key': options.apiKey }, signal: controller.signal })
      } catch {
        return finishFail(controller.signal.aborted ? 'timeout' : 'network_error')
      }
      if (!response.ok) return finishFail(TEST_CODE_BY_FAILURE[mapHttpStatus(response.status)] ?? 'provider_error')
      const parsed = (await response.json().catch(() => null)) as Record<string, unknown> | null
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.models)) return finishFail('invalid_response')
      for (const item of parsed.models) {
        const info = modelInfoOf(item)
        if (info === null || seen.has(info.id)) {
          ignored += 1
          continue
        }
        seen.add(info.id)
        models.push(info)
      }
      pageToken = typeof parsed.nextPageToken === 'string' && parsed.nextPageToken.length > 0 ? parsed.nextPageToken : null
      if (pageToken === null) break
    }
    models.sort((a, b) => a.id.localeCompare(b.id))
    return { ok: true, models, ignored }
  } finally {
    clearTimeout(timer)
  }
}

// ---- Teste de conexão: uma única requisição, mensagem neutra, sem retentativa, sem dado de campanha. ----

export type GeminiTestCode =
  | 'ok'
  | 'auth_failed'
  | 'permission_denied'
  | 'model_not_found'
  | 'billing_required'
  | 'rate_limited'
  | 'timeout'
  | 'network_error'
  | 'unavailable'
  | 'invalid_response'
  | 'provider_error'

export const GEMINI_TEST_MESSAGES: Record<GeminiTestCode, string> = {
  ok: 'Conexão funcionando: a chave foi aceita e o modelo respondeu.',
  auth_failed: 'A chave foi recusada pelo provedor. Confira se a chave está correta e ativa.',
  permission_denied: 'A chave não tem permissão para este modelo, ou o projeto está restrito.',
  model_not_found: 'O modelo não foi encontrado para esta chave. Confira o identificador do modelo.',
  billing_required: 'A conta do provedor precisa de créditos ou de faturamento ativo.',
  rate_limited: 'Limite de requisições ou cota atingido agora. Nenhuma nova tentativa foi feita.',
  timeout: 'O provedor não respondeu a tempo. Nenhuma nova tentativa foi feita.',
  network_error: 'Não foi possível conectar ao provedor. Verifique a conexão com a internet.',
  unavailable: 'O serviço do provedor está indisponível agora. Nenhuma nova tentativa foi feita.',
  invalid_response: 'O provedor respondeu em formato inesperado.',
  provider_error: 'O provedor recusou a requisição. Confira o modelo e tente mais tarde.',
}

const TEST_CODE_BY_FAILURE: Partial<Record<NarratorFailureCode, GeminiTestCode>> = {
  auth_failed: 'auth_failed',
  permission_denied: 'permission_denied',
  model_not_found: 'model_not_found',
  billing_required: 'billing_required',
  rate_limited: 'rate_limited',
  timeout: 'timeout',
  network_error: 'network_error',
  unavailable: 'unavailable',
  invalid_response: 'invalid_response',
  provider_error: 'provider_error',
}

export interface GeminiTestOptions {
  model: string
  apiKey: string
  fetchImpl?: typeof fetch
  baseUrl?: string
  timeoutMs?: number
}

export interface GeminiTestResult {
  ok: boolean
  code: GeminiTestCode
  message: string
}

// Uma chamada, sem retry. Não grava nada, não registra a chave e não guarda o texto de teste.
export async function testGeminiConnection(options: GeminiTestOptions): Promise<GeminiTestResult> {
  const fetchImpl = options.fetchImpl ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? GEMINI_TEST_TIMEOUT_MS)
  const finish = (code: GeminiTestCode): GeminiTestResult => ({ ok: code === 'ok', code, message: GEMINI_TEST_MESSAGES[code] })
  try {
    let response: Response
    try {
      response = await fetchImpl(endpointFor(options.baseUrl, options.model), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': options.apiKey },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: GEMINI_TEST_PROMPT }] }],
          generationConfig: { maxOutputTokens: 16, temperature: 0 },
        }),
        signal: controller.signal,
      })
    } catch {
      return finish(controller.signal.aborted ? 'timeout' : 'network_error')
    }
    if (!response.ok) return finish(TEST_CODE_BY_FAILURE[mapHttpStatus(response.status)] ?? 'provider_error')
    const parsed = (await response.json().catch(() => null)) as Record<string, unknown> | null
    if (parsed && typeof parsed === 'object' && (Array.isArray(parsed.candidates) || typeof parsed.promptFeedback === 'object')) {
      return finish('ok')
    }
    return finish('invalid_response')
  } finally {
    clearTimeout(timer)
  }
}
