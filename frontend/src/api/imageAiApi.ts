// Cliente da IA de imagem (Fase 5). Só transporta pedidos e respostas: quem decide é o servidor.
// Regras da interface: nada chama o provedor sem confirmação explícita do usuário, e a chave nunca aparece aqui.
import type { TabletopResult } from './tabletopApi'

// Gerar imagem pode levar até dois minutos no provedor; a leitura de metadados é curta.
const GENERATE_TIMEOUT_MS = 150_000
const SHORT_TIMEOUT_MS = 30_000
const CONNECTION = 'Não foi possível conectar ao servidor local. Nada foi alterado.'

export type ImageSettingsState = 'not_configured' | 'needs_credential' | 'unchecked' | 'ready' | 'error' | 'unavailable' | 'invalid'

export interface ImageActionResult {
  at: string
  ok: boolean
  code: string
  model: string
}

export interface ImageSettingsView {
  state: ImageSettingsState
  stateMessage: string
  provider: 'gemini' | null
  model: string | null
  lastCheck: (ImageActionResult & { acceptsGenerateContent: boolean }) | null
  lastGeneration: ImageActionResult | null
  availableProviders: string[]
  narratorModel: string | null
  sameModelAsNarrator: boolean
  credential: { stored: boolean; source: 'none' | 'app' | 'windows-existing'; storeLabel: string; sharedWithNarrator: true }
  storeSupported: boolean
}

export interface ImageCheckResult {
  ok: boolean
  code: string
  message: string
  acceptsGenerateContent: boolean
  displayName: string | null
  outputVerified: false
  settings: ImageSettingsView
}

export interface VisualPrompts {
  masterPrompt: string
  mapPrompt: string
  tokenPrompt: string
  snapshotPrompt: string
  imageProvider: string | null
  imageModel: string | null
  promptColumnsReady: boolean
  suggestions: { map: string; token: string; snapshot: string }
}

export interface PromptDraft {
  prompt: string
  promptLength: number
  limit: number
  withinLimit: boolean
  masterPrompt: string
  hasImage?: boolean
  characters?: string[]
  existingSnapshots?: number
  facts?: { species: string; appearance: string; clothing: string; equipment: string; extra: string }
}

export interface TokenImageInfo {
  url: string
  mimeType: string
  byteSize: number
  pixelWidth: number | null
  pixelHeight: number | null
  source: 'upload' | 'generated' | null
  provider: string | null
  model: string | null
  version: number
  updatedAt: string | null
}

export interface SnapshotInfo {
  id: string
  turnId: string
  prompt: string
  provider: string
  model: string
  mimeType: string
  byteSize: number
  pixelWidth: number
  pixelHeight: number
  createdAt: string
  imageUrl: string
}

const base = (campaignId: string) => `/api/campaigns/${encodeURIComponent(campaignId)}`
const tabletop = (campaignId: string) => `${base(campaignId)}/tabletop`

// Chamada JSON com tempo limite próprio. Erros viram mensagem neutra vinda do servidor (sem detalhes internos).
async function request<T>(method: string, url: string, body: unknown, timeoutMs: number, pick: (data: unknown) => T | null): Promise<TabletopResult<T>> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, {
      method,
      headers: body === undefined ? { Accept: 'application/json' } : { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    })
    const data: unknown = response.status === 204 ? null : await response.json().catch(() => null)
    if (response.ok) {
      const value = pick(data)
      if (value !== null) return { ok: true, value }
      return { ok: false, message: 'Resposta inesperada do servidor local.', code: 'invalid_response' }
    }
    const errorData = (typeof data === 'object' && data !== null ? data : {}) as { error?: string; code?: string; currentVersion?: number }
    return { ok: false, message: errorData.error ?? 'Não foi possível concluir. Nada foi alterado.', code: errorData.code ?? null, conflict: response.status === 409 ? true : undefined }
  } catch (error) {
    const aborted = error instanceof DOMException && error.name === 'AbortError'
    return { ok: false, message: aborted ? 'O servidor demorou demais para responder. Nada foi confirmado; confira antes de tentar de novo.' : CONNECTION, code: aborted ? 'timeout' : 'network' }
  } finally {
    clearTimeout(timer)
  }
}

const asObject = <T>(data: unknown): T | null => (typeof data === 'object' && data !== null ? (data as T) : null)

// ---------------------------------------------------------------- Configuração da IA de imagem (separada da narração)

export const fetchImageSettings = () => request<ImageSettingsView>('GET', '/api/image/settings', undefined, SHORT_TIMEOUT_MS, asObject<ImageSettingsView>)

export const saveImageSettings = (input: { provider: 'gemini' | null; model: string | null }) =>
  request<ImageSettingsView>('PUT', '/api/image/settings', input, SHORT_TIMEOUT_MS, asObject<ImageSettingsView>)

// Verificação do modelo: uma requisição de METADADOS, só com confirmação. Não gera imagem.
export const checkImageModel = () => request<ImageCheckResult>('POST', '/api/image/check', { confirm: true }, GENERATE_TIMEOUT_MS, asObject<ImageCheckResult>)

// ---------------------------------------------------------------- Prompts-mestres da campanha

export const fetchVisualPrompts = (campaignId: string) => request<VisualPrompts>('GET', `${tabletop(campaignId)}/visual-settings`, undefined, SHORT_TIMEOUT_MS, asObject<VisualPrompts>)

export const saveVisualPrompts = (campaignId: string, patch: { mapPrompt?: string; tokenPrompt?: string; snapshotPrompt?: string }) =>
  request<VisualPrompts>('PUT', `${tabletop(campaignId)}/visual-settings`, patch, SHORT_TIMEOUT_MS, asObject<VisualPrompts>)

// ---------------------------------------------------------------- Imagem do cenário (mapa)

export const draftScenarioArt = (campaignId: string, scenarioId: string) =>
  request<PromptDraft>('GET', `${tabletop(campaignId)}/scenarios/${encodeURIComponent(scenarioId)}/art/draft`, undefined, SHORT_TIMEOUT_MS, asObject<PromptDraft>)

export const generateScenarioArt = (campaignId: string, scenarioId: string, prompt: string) =>
  request<{ art: unknown; model: string }>(
    'POST',
    `${tabletop(campaignId)}/scenarios/${encodeURIComponent(scenarioId)}/art/generate`,
    { confirm: true, prompt },
    GENERATE_TIMEOUT_MS,
    asObject<{ art: unknown; model: string }>,
  )

// ---------------------------------------------------------------- Imagem do token (persistente por personagem)

export const tokenImageUrl = (campaignId: string, characterId: string, version: number) =>
  `${tabletop(campaignId)}/characters/${encodeURIComponent(characterId)}/image?v=${version}`

export const draftTokenImage = (campaignId: string, characterId: string) =>
  request<PromptDraft>('GET', `${tabletop(campaignId)}/characters/${encodeURIComponent(characterId)}/image/draft`, undefined, SHORT_TIMEOUT_MS, asObject<PromptDraft>)

export const generateTokenImage = (campaignId: string, characterId: string, prompt: string) =>
  request<{ image: TokenImageInfo }>(
    'POST',
    `${tabletop(campaignId)}/characters/${encodeURIComponent(characterId)}/image/generate`,
    { confirm: true, prompt },
    GENERATE_TIMEOUT_MS,
    asObject<{ image: TokenImageInfo }>,
  )

export const deleteTokenImage = (campaignId: string, characterId: string) =>
  request<{ removed: true }>('DELETE', `${tabletop(campaignId)}/characters/${encodeURIComponent(characterId)}/image`, undefined, SHORT_TIMEOUT_MS, asObject<{ removed: true }>)

// Upload manual: o tipo é conferido pelos bytes no servidor, não pelo nome do arquivo.
export const uploadBackTokenImage = (campaignId: string, characterId: string, file: File) => uploadTokenImage(campaignId, characterId, file, 'image-back')

export async function uploadTokenImage(campaignId: string, characterId: string, file: File, slot: 'image' | 'image-back' = 'image'): Promise<TabletopResult<{ image: TokenImageInfo }>> {
  if (file.size === 0) return { ok: false, message: 'O arquivo está vazio.', code: 'empty' }
  if (file.size > 25 * 1024 * 1024) return { ok: false, message: 'A imagem passa de 25 MB. Escolha uma imagem menor.', code: 'too_large' }
  const types = ['image/png', 'image/jpeg', 'image/webp']
  const type = types.includes(file.type) ? file.type : 'application/octet-stream'
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), SHORT_TIMEOUT_MS)
  try {
    const response = await fetch(`${tabletop(campaignId)}/characters/${encodeURIComponent(characterId)}/${slot}`, {
      method: 'PUT',
      headers: { 'Content-Type': type, Accept: 'application/json' },
      body: file,
      signal: controller.signal,
    })
    const data = (await response.json().catch(() => null)) as { image?: TokenImageInfo; error?: string; code?: string } | null
    if (response.ok && data?.image) return { ok: true, value: { image: data.image } }
    return { ok: false, message: data?.error ?? 'Não foi possível enviar a imagem. Nada foi alterado.', code: data?.code ?? null }
  } catch {
    return { ok: false, message: CONNECTION, code: 'network' }
  } finally {
    clearTimeout(timer)
  }
}

// ---------------------------------------------------------------- Snapshots narrativos (ligados à rodada)

export const listSnapshots = (campaignId: string) =>
  request<{ snapshots: SnapshotInfo[] }>('GET', `${base(campaignId)}/snapshots`, undefined, SHORT_TIMEOUT_MS, asObject<{ snapshots: SnapshotInfo[] }>)

export const draftSnapshot = (campaignId: string, turnId: string) =>
  request<PromptDraft>('GET', `${base(campaignId)}/rounds/${encodeURIComponent(turnId)}/snapshot/draft`, undefined, SHORT_TIMEOUT_MS, asObject<PromptDraft>)

export const generateSnapshot = (campaignId: string, turnId: string, prompt: string) =>
  request<{ snapshot: SnapshotInfo }>(
    'POST',
    `${base(campaignId)}/rounds/${encodeURIComponent(turnId)}/snapshot/generate`,
    { confirm: true, prompt },
    GENERATE_TIMEOUT_MS,
    asObject<{ snapshot: SnapshotInfo }>,
  )

export const deleteSnapshot = (campaignId: string, snapshotId: string) =>
  request<{ deleted: true }>('DELETE', `${base(campaignId)}/snapshots/${encodeURIComponent(snapshotId)}`, undefined, SHORT_TIMEOUT_MS, asObject<{ deleted: true }>)
