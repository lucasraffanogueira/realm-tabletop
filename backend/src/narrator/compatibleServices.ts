// Serviços de texto no formato OpenAI (POST {endereço}/chat/completions). Lista única dos endereços sugeridos e as
// regras de endereço, modelo e chave. A chave é sempre guardada POR ENDEREÇO: nunca é enviada a um endereço diferente
// daquele para o qual o usuário a cadastrou.
import { createHash } from 'node:crypto'

export const COMPATIBLE_SERVICE_IDS = ['openai', 'deepseek', 'openrouter', 'groq', 'mistral', 'qwen', 'ollama', 'lmstudio', 'custom'] as const
export type CompatibleServiceId = (typeof COMPATIBLE_SERVICE_IDS)[number]

export interface CompatibleService {
  id: CompatibleServiceId
  label: string
  // Endereço sugerido; null = o usuário informa. Pode ser trocado na tela (ex.: outra região).
  baseUrl: string | null
  // Nome do campo de limite de saída aceito pelo serviço. A OpenAI descontinuou max_tokens.
  maxTokensField: 'max_tokens' | 'max_completion_tokens'
  // Pede a contagem de tokens no streaming (stream_options). Só onde o serviço documenta o campo.
  streamUsage: boolean
}

export const COMPATIBLE_SERVICES: readonly CompatibleService[] = [
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', maxTokensField: 'max_completion_tokens', streamUsage: true },
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', maxTokensField: 'max_tokens', streamUsage: true },
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', maxTokensField: 'max_tokens', streamUsage: false },
  { id: 'groq', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', maxTokensField: 'max_tokens', streamUsage: false },
  { id: 'mistral', label: 'Mistral', baseUrl: 'https://api.mistral.ai/v1', maxTokensField: 'max_tokens', streamUsage: false },
  { id: 'qwen', label: 'Qwen (Alibaba, região internacional)', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', maxTokensField: 'max_tokens', streamUsage: false },
  { id: 'ollama', label: 'Ollama (no seu computador)', baseUrl: 'http://localhost:11434/v1', maxTokensField: 'max_tokens', streamUsage: false },
  { id: 'lmstudio', label: 'LM Studio (no seu computador)', baseUrl: 'http://localhost:1234/v1', maxTokensField: 'max_tokens', streamUsage: false },
  { id: 'custom', label: 'Outro endereço', baseUrl: null, maxTokensField: 'max_tokens', streamUsage: false },
]

export function compatibleService(id: CompatibleServiceId | null): CompatibleService | null {
  return COMPATIBLE_SERVICES.find((service) => service.id === id) ?? null
}

export type Checked = { ok: true; value: string } | { ok: false; reason: string }

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

// Verdadeiro para um servidor no próprio computador (Ollama, LM Studio): aceita http e dispensa chave.
export function isLoopbackAddress(baseUrl: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(baseUrl).hostname.toLowerCase())
  } catch {
    return false
  }
}

export const BASE_URL_MAX_LENGTH = 200

// Normaliza e valida o endereço: https (http só no próprio computador), sem usuário/senha, sem parâmetros.
export function validateBaseUrl(raw: unknown): Checked {
  if (typeof raw !== 'string' || raw.trim().length === 0) return { ok: false, reason: 'Informe o endereço do serviço.' }
  const text = raw.trim()
  if (text.length > BASE_URL_MAX_LENGTH) return { ok: false, reason: 'O endereço é longo demais.' }
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return { ok: false, reason: 'O endereço não é válido. Exemplo: https://api.exemplo.com/v1' }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, reason: 'O endereço precisa começar com https://.' }
  if (url.protocol === 'http:' && !LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
    return { ok: false, reason: 'Use https://. O endereço sem criptografia (http://) só vale para um servidor no próprio computador (localhost).' }
  }
  if (url.username !== '' || url.password !== '') return { ok: false, reason: 'Não coloque usuário, senha ou chave no endereço.' }
  if (url.search !== '' || url.hash !== '') return { ok: false, reason: 'O endereço não pode ter parâmetros (?) nem âncora (#).' }
  // Quem copia o endereço completo da documentação costuma incluir a rota.
  const path = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '')
  return { ok: true, value: `${url.protocol}//${url.host}${path}` }
}

const COMPATIBLE_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/

export function validateCompatibleModelId(raw: unknown): Checked {
  if (typeof raw !== 'string' || raw.trim().length === 0) return { ok: false, reason: 'Informe o identificador do modelo.' }
  const value = raw.trim()
  if (!COMPATIBLE_MODEL_PATTERN.test(value)) {
    return { ok: false, reason: 'Identificador de modelo inválido: use o nome exato, sem espaços (até 128 caracteres).' }
  }
  return { ok: true, value }
}

// Caracteres visíveis, sem espaços: cada serviço tem o próprio formato de chave.
const COMPATIBLE_KEY_PATTERN = /^[\x21-\x7E]{8,512}$/

export function isCompatibleApiKey(value: string): boolean {
  return COMPATIBLE_KEY_PATTERN.test(value)
}

// Alvo no Gerenciador de Credenciais: um por endereço, separado das credenciais da Gemini.
export function credentialTargetForAddress(baseUrl: string): string {
  return `RealmTabletop/Text-${createHash('sha256').update(baseUrl).digest('hex').slice(0, 32)}`
}
