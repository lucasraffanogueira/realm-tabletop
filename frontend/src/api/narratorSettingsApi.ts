// Cliente das Configurações do Narrador (COMANDO 077). Nenhuma chave é guardada aqui: ela só existe no corpo da
// requisição de gravação e sai da memória logo depois. Nenhum corpo de requisição é registrado.
export type NarratorSettingsState = 'not_configured' | 'key_unverified' | 'ready' | 'error' | 'unavailable' | 'invalid'
export type CredentialSourceKind = 'none' | 'app' | 'windows-existing'

export interface CompatibleView {
  service: string | null
  baseUrl: string | null
  model: string | null
  enabled: boolean
  keyStored: boolean
  keyRequired: boolean
  lastTest: { at: string; ok: boolean; code: string } | null
}

export interface NarratorSettingsView {
  state: NarratorSettingsState
  stateMessage: string
  provider: 'gemini' | 'compatible' | null
  geminiEnabled: boolean
  // Serviço no formato OpenAI e os endereços sugeridos pelo servidor.
  compatible?: CompatibleView
  services?: Array<{ id: string; label: string; baseUrl: string | null }>
  model: string | null
  // Nível de raciocínio pedido na narração. 'default' = o padrão do modelo (nada é enviado).
  thinkingLevel: 'default' | 'low' | 'medium' | 'high'
  credential: { source: CredentialSourceKind; stored: boolean; storeLabel: string }
  lastTest: { at: string; ok: boolean; code: string } | null
  legacyEnvIgnored: boolean
  storeSupported: boolean
  availability: { available: boolean; code: string; message: string }
}

export interface TestConnectionView {
  ok: boolean
  code: string
  message: string
  settings: NarratorSettingsView
}

export type SettingsApiResult<T> = { ok: true; value: T } | { ok: false; status: number; code: string | null; message: string }

const BASE = '/api/narrator'
const TIMEOUT_MS = 10_000
// A chamada de teste tem prazo próprio no servidor (20 s). Aqui o limite só evita espera infinita na interface.
const TEST_TIMEOUT_MS = 25_000
// Um servidor no próprio computador pode demorar a carregar o modelo (o servidor espera até 60 s).
const SERVICE_TIMEOUT_MS = 65_000
const NETWORK_MESSAGE = 'Não foi possível falar com o servidor local. Verifique se o Realm Tabletop está em execução.'
const GENERIC_MESSAGE = 'Não foi possível concluir a operação. Nada foi alterado.'

function readField(data: unknown, key: string): unknown {
  return typeof data === 'object' && data !== null ? (data as Record<string, unknown>)[key] : undefined
}

async function request<T>(
  method: 'GET' | 'PUT' | 'POST' | 'DELETE',
  path: string,
  body: unknown | undefined,
  pick: (data: unknown) => T | null,
  timeoutMs: number = TIMEOUT_MS,
): Promise<SettingsApiResult<T>> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${BASE}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    })
    const data: unknown = await response.json().catch(() => null)
    if (response.ok) {
      const value = pick(data)
      return value === null ? { ok: false, status: response.status, code: null, message: GENERIC_MESSAGE } : { ok: true, value }
    }
    const message = readField(data, 'error')
    const code = readField(data, 'code')
    return {
      ok: false,
      status: response.status,
      code: typeof code === 'string' ? code : null,
      message: typeof message === 'string' ? message : GENERIC_MESSAGE,
    }
  } catch {
    return { ok: false, status: 0, code: 'network', message: NETWORK_MESSAGE }
  } finally {
    clearTimeout(timer)
  }
}

const asView = (data: unknown): NarratorSettingsView | null => (typeof data === 'object' && data !== null ? (data as NarratorSettingsView) : null)

export function fetchNarratorSettings(): Promise<SettingsApiResult<NarratorSettingsView>> {
  return request('GET', '/settings', undefined, asView)
}

export function updateNarratorSettings(patch: {
  provider?: 'gemini' | 'compatible' | null
  model?: string | null
  geminiEnabled?: boolean
  thinkingLevel?: 'default' | 'low' | 'medium' | 'high'
  compatible?: { service?: string; baseUrl?: string; model?: string | null; enabled?: boolean }
}): Promise<SettingsApiResult<NarratorSettingsView>> {
  return request('PUT', '/settings', patch, asView)
}

// A chave entra só aqui. O corpo não é guardado em lugar nenhum do frontend.
export function saveNarratorApiKey(apiKey: string, replace: boolean): Promise<SettingsApiResult<NarratorSettingsView>> {
  return request('POST', '/credential', { apiKey, replace }, asView)
}

export function requestUseExistingCredential(): Promise<SettingsApiResult<NarratorSettingsView>> {
  return request('POST', '/credential/use-existing', { confirm: true }, asView)
}

export function verifyNarratorCredential(): Promise<SettingsApiResult<NarratorSettingsView>> {
  return request('POST', '/credential/verify', {}, asView)
}

export function removeNarratorCredential(): Promise<SettingsApiResult<NarratorSettingsView>> {
  return request('DELETE', '/credential', { confirm: true }, asView)
}

// A chave do outro serviço vai com o endereço mostrado na tela: o servidor recusa se ele tiver mudado.
export function saveServiceApiKey(apiKey: string, baseUrl: string, replace: boolean): Promise<SettingsApiResult<NarratorSettingsView>> {
  return request('POST', '/compatible/credential', { apiKey, baseUrl, replace }, asView)
}

export function removeServiceApiKey(): Promise<SettingsApiResult<NarratorSettingsView>> {
  return request('DELETE', '/compatible/credential', { confirm: true }, asView)
}

// Uma única chamada ao provedor, somente depois da confirmação do usuário na interface.
export function testNarratorConnection(timeoutMs: number = TEST_TIMEOUT_MS): Promise<SettingsApiResult<TestConnectionView>> {
  return request(
    'POST',
    '/test-connection',
    { confirm: true },
    (data) => {
      if (typeof data !== 'object' || data === null) return null
      const record = data as Record<string, unknown>
      if (typeof record.ok !== 'boolean' || typeof record.code !== 'string' || typeof record.message !== 'string') return null
      return { ok: record.ok, code: record.code, message: record.message, settings: record.settings as NarratorSettingsView }
    },
    timeoutMs,
  )
}

export function testServiceConnection(): Promise<SettingsApiResult<TestConnectionView>> {
  return testNarratorConnection(SERVICE_TIMEOUT_MS)
}

// ---- Lista de modelos (COMANDO 078) ----
export interface ModelInfo {
  id: string
  displayName: string
  description: string
  inputTokenLimit: number | null
  outputTokenLimit: number | null
  thinking: boolean | null
}

export interface ModelCatalogView {
  models: ModelInfo[]
  loadedAt: string | null
  ignored: number
}

const asCatalog = (data: unknown): ModelCatalogView | null => {
  if (typeof data !== 'object' || data === null) return null
  const record = data as Record<string, unknown>
  if (!Array.isArray(record.models)) return null
  return { models: record.models as ModelInfo[], loadedAt: typeof record.loadedAt === 'string' ? record.loadedAt : null, ignored: typeof record.ignored === 'number' ? record.ignored : 0 }
}

// Última lista carregada (memória do servidor). Não acessa credencial nem provedor.
export function fetchModelCatalog(): Promise<SettingsApiResult<ModelCatalogView>> {
  return request('GET', '/models', undefined, asCatalog)
}

// Uma requisição de listagem ao provedor com a chave guardada, somente após a confirmação do usuário.
export function loadModelCatalog(timeoutMs: number = TEST_TIMEOUT_MS): Promise<SettingsApiResult<ModelCatalogView>> {
  return request('POST', '/models', { confirm: true }, asCatalog, timeoutMs)
}

export function loadServiceModels(): Promise<SettingsApiResult<ModelCatalogView>> {
  return loadModelCatalog(SERVICE_TIMEOUT_MS)
}
