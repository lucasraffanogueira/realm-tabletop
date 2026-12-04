// Adaptador de IMAGEM do Gemini (Fase 5). Duas operações, ambas com UMA requisição e sem retentativa:
// - checkGeminiImageModel: GET do modelo (metadados). Confirma que o identificador existe e se aceita generateContent.
//   NÃO prova que o modelo gera imagem: essa prova só vem de uma geração real.
// - generateGeminiImage: POST generateContent pedindo saída de imagem. Gera custo na conta do usuário. Só é chamada
//   depois de confirmação explícita do usuário (a regra fica nas rotas, não aqui).
// Regras: a chave entra só no cabeçalho x-goog-api-key e nunca vai para log, erro ou resposta. Os bytes devolvidos são
// validados (formato pelo conteúdo, dimensões e tamanho) antes de qualquer gravação. Nada é truncado.
import { GEMINI_DEFAULT_BASE_URL } from '../narrator/geminiAdapter.js'
import { detectImageKind, readImageDimensions } from '../portraitRoutes.js'

export const IMAGE_GENERATION_TIMEOUT_MS = 120_000
export const IMAGE_CHECK_TIMEOUT_MS = 20_000
export const IMAGE_MAX_BYTES = 25 * 1024 * 1024
export const IMAGE_MAX_SIDE = 12_000
export const IMAGE_MAX_PIXELS = 40_000_000
// Prompt final montado (campos do usuário + prompt-mestre inteiro). Acima disso a geração é recusada, nunca cortada.
export const IMAGE_PROMPT_LIMIT = 40_000

export type ImageCode =
  | 'ok'
  | 'auth_failed'
  | 'permission_denied'
  | 'model_not_found'
  | 'billing_required'
  | 'rate_limited'
  | 'timeout'
  | 'network_error'
  | 'unavailable'
  | 'provider_error'
  | 'invalid_response'
  | 'blocked'
  | 'empty_response'
  | 'invalid_image'
  | 'image_too_large'

export const IMAGE_CODE_MESSAGES: Record<ImageCode, string> = {
  ok: 'Concluído.',
  auth_failed: 'A chave foi recusada pelo provedor. Confira a chave em Configurações da narração.',
  permission_denied: 'A chave não tem permissão para este modelo de imagem, ou o projeto está restrito.',
  model_not_found: 'O modelo de imagem não foi encontrado para esta chave. Confira o identificador. Nada foi trocado.',
  billing_required: 'A conta do provedor precisa de créditos ou de faturamento ativo para gerar imagens. Nada foi salvo.',
  rate_limited: 'Limite de requisições ou cota atingido agora. Nenhuma nova tentativa foi feita. Nada foi salvo.',
  timeout: 'O provedor não respondeu a tempo. Nenhuma nova tentativa foi feita. Nada foi salvo.',
  network_error: 'Não foi possível conectar ao provedor. Verifique a conexão com a internet. Nada foi salvo.',
  unavailable: 'O serviço do provedor está indisponível agora. Nenhuma nova tentativa foi feita. Nada foi salvo.',
  provider_error: 'O provedor recusou a requisição. Confira o modelo e tente mais tarde. Nada foi salvo.',
  invalid_response: 'O provedor respondeu em formato inesperado. Nada foi salvo.',
  blocked: 'O provedor bloqueou esta solicitação por política de conteúdo. Revise o prompt, se quiser. Nada foi salvo.',
  empty_response: 'O provedor não devolveu nenhuma imagem. Nada foi salvo.',
  invalid_image: 'O provedor devolveu um arquivo que não é PNG, JPEG ou WebP válido. Nada foi salvo.',
  image_too_large: 'A imagem devolvida passa dos limites aceitos (25 MB ou 12.000 px por lado). Nada foi salvo.',
}

// Foto de referência de um personagem (photoplay ou retrato da ficha): o modelo vê a imagem e mantém a mesma aparência.
export interface ReferenceImage {
  name: string
  mimeType: string
  base64: string
}

export interface GeminiImageOptions {
  apiKey: string
  model: string
  fetchImpl?: typeof fetch
  baseUrl?: string
  timeoutMs?: number
}

export interface GeminiImageCheckResult {
  ok: boolean
  code: ImageCode
  message: string
  acceptsGenerateContent: boolean
  displayName: string | null
}

export type GeminiImageResult =
  | { ok: true; bytes: Buffer; mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; ext: 'png' | 'jpg' | 'webp'; width: number; height: number }
  | { ok: false; code: ImageCode; message: string }

const BLOCKED_FINISH_REASONS = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'IMAGE_SAFETY', 'BLOCKLIST', 'SPII', 'IMAGE_PROHIBITED_CONTENT'])

// Mapeamento de status HTTP para códigos neutros. Sem o corpo da resposta na mensagem.
export function imageCodeForStatus(status: number, bodyText: string): ImageCode {
  // Cobrança primeiro: o provedor também responde 403 quando a conta precisa de faturamento.
  if (status === 402 || /billing/i.test(bodyText)) return 'billing_required'
  if (status === 401) return 'auth_failed'
  if (status === 403) return 'permission_denied'
  if (status === 404) return 'model_not_found'
  if (status === 429) return 'rate_limited'
  if (status === 408 || status === 504) return 'timeout'
  if (status >= 500) return 'unavailable'
  return 'provider_error'
}

function failure(code: ImageCode): { ok: false; code: ImageCode; message: string } {
  return { ok: false, code, message: IMAGE_CODE_MESSAGES[code] }
}

function apiUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}${path}`
}

// GET /v1beta/models/{model}: metadados apenas. Uma requisição, sem retentativa.
export async function checkGeminiImageModel(options: GeminiImageOptions): Promise<GeminiImageCheckResult> {
  const fetchImpl = options.fetchImpl ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? IMAGE_CHECK_TIMEOUT_MS)
  const notOk = (code: ImageCode): GeminiImageCheckResult => ({ ok: false, code, message: IMAGE_CODE_MESSAGES[code], acceptsGenerateContent: false, displayName: null })
  try {
    let response: Response
    try {
      response = await fetchImpl(apiUrl(options.baseUrl ?? GEMINI_DEFAULT_BASE_URL, `/v1beta/models/${encodeURIComponent(options.model)}`), {
        method: 'GET',
        headers: { 'x-goog-api-key': options.apiKey },
        signal: controller.signal,
      })
    } catch {
      return notOk(controller.signal.aborted ? 'timeout' : 'network_error')
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      return notOk(imageCodeForStatus(response.status, text))
    }
    const parsed = (await response.json().catch(() => null)) as Record<string, unknown> | null
    if (!parsed || typeof parsed !== 'object' || parsed.name !== `models/${options.model}`) return notOk('invalid_response')
    const methods = Array.isArray(parsed.supportedGenerationMethods) ? parsed.supportedGenerationMethods : []
    return {
      ok: true,
      code: 'ok',
      message: IMAGE_CODE_MESSAGES.ok,
      acceptsGenerateContent: methods.includes('generateContent'),
      displayName: typeof parsed.displayName === 'string' ? parsed.displayName.slice(0, 120) : null,
    }
  } finally {
    clearTimeout(timer)
  }
}

// POST generateContent com saída de imagem. Uma requisição, sem retentativa. Valida tudo que volta antes de devolver.
// Partes da requisição: o prompt e, se houver, cada foto de referência precedida do nome do personagem.
export function imageRequestParts(prompt: string, references: readonly ReferenceImage[] = []): unknown[] {
  if (references.length === 0) return [{ text: prompt }]
  const parts: unknown[] = [{ text: `${prompt}\n\nFotos de referência: cada personagem abaixo deve aparecer na cena exatamente com o rosto, o cabelo, as roupas e o porte da foto dele.` }]
  for (const reference of references) {
    parts.push({ text: `Referência de ${reference.name}:` })
    parts.push({ inlineData: { mimeType: reference.mimeType, data: reference.base64 } })
  }
  return parts
}

export async function generateGeminiImage(options: GeminiImageOptions & { prompt: string; references?: readonly ReferenceImage[] }): Promise<GeminiImageResult> {
  if (options.prompt.trim().length === 0) return failure('invalid_response')
  if (options.prompt.length > IMAGE_PROMPT_LIMIT) return failure('provider_error')
  const fetchImpl = options.fetchImpl ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? IMAGE_GENERATION_TIMEOUT_MS)
  try {
    let response: Response
    try {
      response = await fetchImpl(apiUrl(options.baseUrl ?? GEMINI_DEFAULT_BASE_URL, `/v1beta/models/${encodeURIComponent(options.model)}:generateContent`), {
        method: 'POST',
        headers: { 'x-goog-api-key': options.apiKey, 'content-type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: imageRequestParts(options.prompt, options.references) }],
          generationConfig: { responseModalities: ['IMAGE'] },
        }),
        signal: controller.signal,
      })
    } catch {
      return failure(controller.signal.aborted ? 'timeout' : 'network_error')
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      return failure(imageCodeForStatus(response.status, text))
    }
    const parsed = (await response.json().catch(() => null)) as Record<string, unknown> | null
    if (!parsed || typeof parsed !== 'object') return failure('invalid_response')
    const feedback = parsed.promptFeedback as Record<string, unknown> | undefined
    if (feedback && typeof feedback.blockReason === 'string') return failure('blocked')
    const candidates = Array.isArray(parsed.candidates) ? parsed.candidates : []
    const first = (candidates[0] ?? null) as Record<string, unknown> | null
    if (first && typeof first.finishReason === 'string' && BLOCKED_FINISH_REASONS.has(first.finishReason)) return failure('blocked')
    const content = first?.content as Record<string, unknown> | undefined
    const parts = Array.isArray(content?.parts) ? (content?.parts as unknown[]) : []
    const imagePart = parts
      .map((part) => (part as Record<string, unknown>)?.inlineData as Record<string, unknown> | undefined)
      .find((inline) => inline !== undefined && typeof inline?.data === 'string')
    if (imagePart === undefined) return failure('empty_response')
    const data = imagePart.data as string
    // Base64 antes de decodificar: limite de tamanho pelo texto (sem alocar um buffer gigante).
    if (data.length > Math.ceil((IMAGE_MAX_BYTES * 4) / 3) + 8) return failure('image_too_large')
    if (!/^[A-Za-z0-9+/=\r\n]+$/.test(data)) return failure('invalid_image')
    const bytes = Buffer.from(data, 'base64')
    if (bytes.length === 0) return failure('empty_response')
    if (bytes.length > IMAGE_MAX_BYTES) return failure('image_too_large')
    const kind = detectImageKind(bytes)
    if (kind === null) return failure('invalid_image')
    const dims = readImageDimensions(bytes, kind)
    if (dims === null || dims.width < 1 || dims.height < 1) return failure('invalid_image')
    if (dims.width > IMAGE_MAX_SIDE || dims.height > IMAGE_MAX_SIDE || dims.width * dims.height > IMAGE_MAX_PIXELS) return failure('image_too_large')
    return { ok: true, bytes, mimeType: kind.mime as 'image/png' | 'image/jpeg' | 'image/webp', ext: kind.ext, width: dims.width, height: dims.height }
  } finally {
    clearTimeout(timer)
  }
}
