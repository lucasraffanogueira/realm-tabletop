// Contrato do narrador (COMANDO 076). A lógica de campanha depende só desta interface, nunca de um modelo ou biblioteca.
// Quem chama recebe sempre um resultado: texto validado ou falha classificada. Nenhum detalhe técnico, chave ou
// conteúdo de requisição sai por aqui.

// COMANDO 078: 45 s cortava respostas longas de modelos com raciocínio (uma rodada real precisou de 2 tentativas).
// O cliente da interface espera mais do que este valor (ver frontend/src/api/narratorApi.ts).
export const NARRATOR_TIMEOUT_MS_DEFAULT = 90_000
// COMANDO 078: comporta a saída máxima pedida à Gemini (8192 tokens) sem recusar uma resposta completa e longa.
export const NARRATOR_MAX_RESPONSE_CHARACTERS = 40_000
// Tentativas por turno, somente por ação explícita do jogador. Nenhuma repetição automática.
export const NARRATOR_MAX_ATTEMPTS = 3

export type NarratorFailureCode =
  | 'timeout'
  | 'cancelled'
  | 'provider_error'
  | 'empty_response'
  | 'invalid_response'
  | 'not_configured'
  | 'rate_limited'
  | 'unavailable'
  | 'blocked'
  | 'reply_conflict'
  | 'auth_failed'
  | 'permission_denied'
  | 'model_not_found'
  | 'billing_required'
  | 'network_error'
  | 'credential_unavailable'
  | 'output_truncated'
  | 'invalid_request'
  | 'context_too_large'

// Mensagens curtas, em português, sem detalhes técnicos. O detalhe fica só no log, sem dados sensíveis.
export const NARRATOR_FAILURE_MESSAGES: Record<NarratorFailureCode, string> = {
  timeout: 'O narrador não respondeu a tempo. Sua ação foi guardada; você pode repetir a resposta.',
  cancelled: 'A resposta do narrador foi cancelada. Sua ação foi guardada; você pode repetir a resposta.',
  provider_error: 'O narrador falhou ao gerar a resposta. Sua ação foi guardada; você pode repetir a resposta.',
  empty_response: 'O narrador devolveu uma resposta vazia. Sua ação foi guardada; você pode repetir a resposta.',
  invalid_response: 'A resposta do narrador não pôde ser aceita. Sua ação foi guardada; você pode repetir a resposta.',
  not_configured: 'A integração com o narrador real não está configurada. Nenhuma resposta foi gerada.',
  rate_limited: 'O serviço do narrador está com muitas requisições agora. Sua ação foi guardada; repita depois.',
  unavailable: 'O serviço do narrador está indisponível agora. Sua ação foi guardada; você pode repetir a resposta.',
  blocked: 'O narrador não pôde responder a esta ação pelas regras de conteúdo. Sua ação foi guardada.',
  reply_conflict: 'Esta ação já tinha uma resposta gravada por outra operação. Nada foi duplicado.',
  auth_failed: 'A chave do narrador foi recusada pelo provedor. Confira a chave em Configurações do Narrador. Sua ação foi guardada.',
  permission_denied: 'A chave não tem permissão para este modelo ou o projeto está restrito. Sua ação foi guardada.',
  model_not_found: 'O modelo escolhido não foi encontrado para esta chave. Escolha outro modelo em Configurações do Narrador. Sua ação foi guardada.',
  billing_required: 'A conta do provedor precisa de créditos ou de faturamento ativo. Sua ação foi guardada.',
  network_error: 'Não foi possível conectar ao provedor do narrador. Sua ação foi guardada; você pode repetir a resposta.',
  credential_unavailable: 'A chave do narrador não pôde ser lida no Gerenciador de Credenciais. Sua ação foi guardada.',
  output_truncated:
    'A resposta do modelo foi interrompida pelo limite de saída antes de terminar. O trecho incompleto não foi gravado como narração. Sua ação foi guardada; você pode repetir a resposta.',
  invalid_request:
    'O provedor recusou os parâmetros enviados (por exemplo, o nível de raciocínio escolhido pode não ser aceito por este modelo). Nada foi trocado em silêncio: ajuste em Configurações do Narrador. Sua ação foi guardada.',
  context_too_large:
    'O texto desta campanha é maior do que este modelo (ou o limite da sua conta no serviço) aceita. Escolha um modelo com contexto maior em Configurações do Narrador. Sua ação foi guardada.',
}

// Falhas que podem ser repetidas por ação explícita do jogador (sem tentativa automática).
export const NARRATOR_RETRYABLE: Record<NarratorFailureCode, boolean> = {
  timeout: true,
  cancelled: true,
  provider_error: true,
  empty_response: true,
  invalid_response: true,
  not_configured: false,
  rate_limited: true,
  unavailable: true,
  blocked: false,
  reply_conflict: false,
  auth_failed: false,
  permission_denied: false,
  model_not_found: false,
  billing_required: false,
  network_error: true,
  credential_unavailable: true,
  output_truncated: true,
  invalid_request: false,
  context_too_large: false,
}

// Diagnóstico técnico de uma chamada, sem texto, sem chave e sem prompt (COMANDO 078). Guardado no resumo do turno.
export interface NarratorDiagnostics {
  finishReason?: string | null
  promptTokens?: number | null
  outputTokens?: number | null
  thoughtTokens?: number | null
  totalTokens?: number | null
  maxOutputTokens?: number | null
  // Partes de raciocínio ignoradas na resposta (nunca exibidas nem gravadas).
  thoughtPartsIgnored?: number
  // Tamanho do trecho descartado quando a saída foi interrompida (apenas a contagem, nunca o texto).
  discardedCharacters?: number
  // Rastreabilidade (modelo e raciocínio): o que foi pedido, o que foi enviado e o que o provedor devolveu.
  requestedModel?: string | null
  returnedModel?: string | null
  modelMismatch?: boolean
  thinkingRequested?: string | null
  thinkingSent?: string | null
  httpStatus?: number | null
  streamedResponse?: boolean
}

export interface NarratorRequest {
  campaignId: string
  turnId: string
  roundNumber: number
  // Instruções do narrador (regras fixas do aplicativo).
  systemText: string
  // Contexto montado pelo motor e a ação atual, já delimitados como dados.
  userText: string
  // Ação atual do jogador (texto original), para o provedor que precisar dela isoladamente.
  actionText: string
  // Última narração gravada antes desta ação, ou null na primeira rodada.
  previousNarration: string | null
  signal: AbortSignal
}

export type NarratorOutcome =
  | { ok: true; text: string; model: string | null; diagnostics?: NarratorDiagnostics }
  | { ok: false; code: NarratorFailureCode; retryable: boolean; message: string; diagnostics?: NarratorDiagnostics }

export type NarratorProviderKind = 'simulated' | 'gemini' | 'compatible'

// Adaptador de um modelo real: além de narrar, informa se está configurado (sem ler a chave).
export interface TextModelAdapter extends NarratorProvider {
  status(): { configured: boolean; reason: string }
}

export interface NarratorProvider {
  readonly kind: NarratorProviderKind
  readonly label: string
  generateTurn(request: NarratorRequest): Promise<NarratorOutcome>
  // Streaming (COMANDO 079): emite fragmentos de texto à medida que chegam e devolve o desfecho final. Opcional: quem não
  // o implementa usa generateTurn e recebe o texto de uma vez. O texto final ainda passa por validateOutcome.
  generateTurnStream?(request: NarratorRequest, onFragment: (fragment: string) => void): Promise<NarratorOutcome>
}

export function failure(code: NarratorFailureCode): NarratorOutcome {
  return { ok: false, code, retryable: NARRATOR_RETRYABLE[code], message: NARRATOR_FAILURE_MESSAGES[code] }
}

function hasControlCharacters(text: string): boolean {
  return /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text)
}

// Valida a saída do provedor: tipo, texto não vazio, tamanho máximo e sem caracteres de controle.
export function validateOutcome(outcome: unknown, maxCharacters: number): NarratorOutcome {
  if (typeof outcome !== 'object' || outcome === null) return failure('invalid_response')
  const record = outcome as Record<string, unknown>
  const diagnostics = typeof record.diagnostics === 'object' && record.diagnostics !== null ? (record.diagnostics as NarratorDiagnostics) : undefined
  const withDiagnostics = (result: NarratorOutcome): NarratorOutcome => (diagnostics ? { ...result, diagnostics } : result)
  if (record.ok === false) {
    const code = typeof record.code === 'string' && record.code in NARRATOR_RETRYABLE ? (record.code as NarratorFailureCode) : 'provider_error'
    return withDiagnostics(failure(code))
  }
  if (record.ok !== true || typeof record.text !== 'string') return withDiagnostics(failure('invalid_response'))
  const text = record.text.trim()
  if (text.length === 0) return withDiagnostics(failure('empty_response'))
  if (Array.from(text).length > maxCharacters) return withDiagnostics(failure('invalid_response'))
  if (hasControlCharacters(text)) return withDiagnostics(failure('invalid_response'))
  return withDiagnostics({ ok: true, text, model: typeof record.model === 'string' ? record.model : null })
}

export interface RunOptions {
  timeoutMs: number
  maxResponseCharacters: number
  // Cancelamento externo (ex.: o jogador pediu para parar, ou a requisição foi encerrada).
  externalSignal?: AbortSignal
}

// Executa uma chamada ao provedor com tempo limite, cancelamento e validação. Nunca lança: sempre devolve um resultado.
// Tempo limite: a chamada é cancelada e a espera termina no prazo, mesmo que o provedor ignore o cancelamento.
export async function runNarratorTurn(
  provider: NarratorProvider,
  request: Omit<NarratorRequest, 'signal'>,
  options: RunOptions,
): Promise<NarratorOutcome> {
  if (options.externalSignal?.aborted) return failure('cancelled')
  const controller = new AbortController()
  const onExternalAbort = () => controller.abort()
  options.externalSignal?.addEventListener('abort', onExternalAbort, { once: true })

  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<NarratorOutcome>((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      resolve(failure('timeout'))
    }, options.timeoutMs)
  })
  const call = (async (): Promise<NarratorOutcome> => {
    try {
      return validateOutcome(await provider.generateTurn({ ...request, signal: controller.signal }), options.maxResponseCharacters)
    } catch {
      return failure(controller.signal.aborted && !options.externalSignal?.aborted ? 'timeout' : 'provider_error')
    }
  })()

  try {
    const outcome = await Promise.race([call, timeout])
    if (options.externalSignal?.aborted && !outcome.ok) return failure('cancelled')
    return outcome
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    options.externalSignal?.removeEventListener('abort', onExternalAbort)
  }
}

// Mesma regra de tempo limite, cancelamento e validação de runNarratorTurn, com fragmentos. Se o provedor não faz streaming,
// o texto validado é entregue como um único fragmento (fallback honesto, sem animação falsa).
export async function runNarratorTurnStream(
  provider: NarratorProvider,
  request: Omit<NarratorRequest, 'signal'>,
  options: RunOptions,
  onFragment: (fragment: string) => void,
): Promise<NarratorOutcome> {
  const streaming = provider.generateTurnStream
  if (streaming === undefined) {
    const outcome = await runNarratorTurn(provider, request, options)
    if (outcome.ok) onFragment(outcome.text)
    return outcome
  }
  const wrapped: NarratorProvider = {
    kind: provider.kind,
    label: provider.label,
    generateTurn: (req) => streaming.call(provider, req, onFragment),
  }
  return runNarratorTurn(wrapped, request, options)
}
