// Cliente da biblioteca de cenários do Tabletop (Fase 4). Só transporta pedidos e respostas: nenhuma regra de
// movimento, visão ou transferência mora aqui; quem decide é o servidor (backend/src/db/tabletopScenarios.ts).
import { call, type TabletopResult } from './tabletopApi'

export type Environment = 'interior' | 'exterior' | 'regional'
export const ENVIRONMENT_OPTIONS: Array<{ value: Environment; label: string }> = [
  { value: 'interior', label: 'Interno' },
  { value: 'exterior', label: 'Externo' },
  { value: 'regional', label: 'Regional' },
]
export const ENVIRONMENT_LABEL: Record<Environment, string> = { interior: 'Interno', exterior: 'Externo', regional: 'Regional' }

export interface ArtInfo {
  url: string
  mimeType: string
  pixelWidth: number
  pixelHeight: number
  byteSize: number
  originX: number
  originY: number
  scale: number
  opacity: number
  visible: boolean
  version: number
  updatedAt: string
}

export interface ScenarioInfo {
  id: string
  name: string
  description: string
  narrativeLocation: string
  environment: Environment
  environmentLabel: string
  preset: string
  cols: number
  rows: number
  metersPerCell: number
  widthMeters: number
  heightMeters: number
  diagonalRule: 'none' | 'uniform' | 'alternating'
  active: boolean
  archived: boolean
  archivedAt: string | null
  lastVisitedAt: string | null
  version: number
  createdAt: string
  updatedAt: string
  tokenCount: number
  art: ArtInfo | null
  visualPrompt: string
}

export interface ScenarioList {
  activeScenarioId: string | null
  scenarios: ScenarioInfo[]
}

export interface ScenarioInput {
  name: string
  description: string
  narrativeLocation: string
  environment: Environment
  preset: string
  cols: number
  rows: number
  metersPerCell: number
  diagonalRule: 'none' | 'uniform' | 'alternating'
}

export interface VisitInfo {
  scenarioId: string
  name: string
  visitedAt: string
  archived: boolean
}

export interface CharacterInfo {
  id: string
  campaignId: string
  name: string
  kind: 'player' | 'npc' | 'enemy' | 'marker'
  color: string | null
  icon: string
  npcCardId: string | null
  speed: number | null
  createdAt: string
  updatedAt: string
  presentIn: string[]
  // Imagem do TOKEN (Fase 5), separada do retrato. Ausente em servidores sem a migração 0015.
  image?: { url: string } | null
  // Token DE COSTAS (migração 0018). Ausente ou null: o personagem não tem.
  backImage?: { url: string } | null
}

export interface TravelOutcome {
  characterId: string
  presenceId: string
  fromScenarioId: string
  toScenarioId: string
  leftBehind: boolean
  activeScenarioId: string
  token: { x: number; y: number }
}

export interface VisualSettings {
  masterPrompt: string
  imageProvider: string | null
  imageModel: string | null
}

export const ART_ACCEPT = 'image/png,image/jpeg,image/webp'
export const ART_MAX_BYTES = 25 * 1024 * 1024
const ART_TYPES = ['image/png', 'image/jpeg', 'image/webp']

const base = (campaignId: string) => `/api/campaigns/${encodeURIComponent(campaignId)}/tabletop`
const scenarioUrl = (campaignId: string, scenarioId: string) => `${base(campaignId)}/scenarios/${encodeURIComponent(scenarioId)}`
const asObject = <T>(data: unknown): T | null => (typeof data === 'object' && data !== null ? (data as T) : null)
const pickScenario = (data: unknown): { scenario: ScenarioInfo } | null => {
  const scenario = typeof data === 'object' && data !== null ? (data as { scenario?: unknown }).scenario : undefined
  return typeof scenario === 'object' && scenario !== null ? { scenario: scenario as ScenarioInfo } : null
}

export const artSrc = (art: ArtInfo): string => `/api${art.url}`

export function fetchScenarios(campaignId: string, options: { query?: string; archived?: boolean } = {}): Promise<TabletopResult<ScenarioList>> {
  const params = new URLSearchParams()
  if (options.query) params.set('q', options.query)
  if (options.archived) params.set('archived', '1')
  const qs = params.toString()
  return call<ScenarioList>('GET', `${base(campaignId)}/scenarios${qs ? `?${qs}` : ''}`, undefined, (data) => {
    const value = asObject<ScenarioList>(data)
    return value && Array.isArray(value.scenarios) ? value : null
  })
}

export const createScenario = (campaignId: string, input: ScenarioInput & { activate?: boolean }) => call(`POST`, `${base(campaignId)}/scenarios`, input, pickScenario)

export const patchScenario = (campaignId: string, scenarioId: string, expectedVersion: number, patch: Partial<ScenarioInput>) =>
  call('PATCH', scenarioUrl(campaignId, scenarioId), { expectedVersion, ...patch }, pickScenario)

export const activateScenario = (campaignId: string, scenarioId: string) => call('POST', `${scenarioUrl(campaignId, scenarioId)}/activate`, {}, asObject)

export const setScenarioArchived = (campaignId: string, scenarioId: string, archived: boolean) =>
  call('POST', `${scenarioUrl(campaignId, scenarioId)}/${archived ? 'archive' : 'unarchive'}`, {}, asObject)

export const deleteScenario = (campaignId: string, scenarioId: string, confirmName: string) => call('DELETE', scenarioUrl(campaignId, scenarioId), { confirmName }, () => true)

export const fetchHistory = (campaignId: string) =>
  call<{ visits: VisitInfo[] }>('GET', `${base(campaignId)}/history`, undefined, (data) => asObject<{ visits: VisitInfo[] }>(data))

export const fetchCharacters = (campaignId: string) =>
  call<{ characters: CharacterInfo[] }>('GET', `${base(campaignId)}/characters`, undefined, (data) => asObject<{ characters: CharacterInfo[] }>(data))

export const deleteCharacter = (campaignId: string, characterId: string) => call('DELETE', `${base(campaignId)}/characters/${encodeURIComponent(characterId)}`, undefined, () => true)

// Ajustes do token do personagem: tamanho (1 = normal, de 0,2 a 4), aparência de NPC genérico e a pendência "gerar ou subir".
export const updateCharacterToken = (campaignId: string, characterId: string, patch: { tokenScale?: number; appearance?: string; tokenPending?: boolean }) =>
  call<{ updated: true }>('PATCH', `${base(campaignId)}/characters/${encodeURIComponent(characterId)}/token`, patch, (data) => asObject<{ updated: true }>(data))

// Personagem da ficha de NPC, criado se ainda não existe. Não coloca nada no mapa: serve para subir ou gerar o token antes.
export const ensureNpcCharacter = (campaignId: string, npcCardId: string) =>
  call<{ character: { id: string; name: string; kind: string; npcCardId: string } }>('POST', `${base(campaignId)}/npc-cards/${encodeURIComponent(npcCardId)}/character`, undefined, (data) =>
    asObject<{ character: { id: string; name: string; kind: string; npcCardId: string } }>(data),
  )

export interface TravelInput {
  characterId: string
  toScenarioId: string
  x?: number
  y?: number
  leaveBehind?: boolean
  activate?: boolean
}

export const travel = (campaignId: string, input: TravelInput) =>
  call<{ travel: TravelOutcome }>('POST', `${base(campaignId)}/travel`, input, (data) => asObject<{ travel: TravelOutcome }>(data))

export const patchArt = (campaignId: string, scenarioId: string, expectedVersion: number, patch: { originX?: number; originY?: number; scale?: number; opacity?: number; visible?: boolean }) =>
  call<{ art: ArtInfo }>('PATCH', `${scenarioUrl(campaignId, scenarioId)}/art`, { expectedVersion, ...patch }, (data) => asObject<{ art: ArtInfo }>(data))

export const deleteArt = (campaignId: string, scenarioId: string) => call('DELETE', `${scenarioUrl(campaignId, scenarioId)}/art`, undefined, () => true)

export const setVisualPrompt = (campaignId: string, scenarioId: string, prompt: string) =>
  call('PUT', `${scenarioUrl(campaignId, scenarioId)}/visual`, { prompt }, asObject)

export const fetchVisualSettings = (campaignId: string) => call<VisualSettings>('GET', `${base(campaignId)}/visual-settings`, undefined, (data) => asObject<VisualSettings>(data))

export const saveVisualSettings = (campaignId: string, masterPrompt: string) =>
  call<VisualSettings>('PUT', `${base(campaignId)}/visual-settings`, { masterPrompt }, (data) => asObject<VisualSettings>(data))

// Envio da imagem: corpo binário bruto. O tipo é conferido pelos BYTES no servidor, não pelo nome do arquivo.
export async function uploadArt(campaignId: string, scenarioId: string, file: File): Promise<TabletopResult<{ art: ArtInfo }>> {
  if (file.size === 0) return { ok: false, message: 'O arquivo está vazio.', code: 'empty' }
  if (file.size > ART_MAX_BYTES) return { ok: false, message: 'A imagem passa de 25 MB. Escolha uma imagem menor.', code: 'too_large' }
  const type = ART_TYPES.includes(file.type) ? file.type : 'application/octet-stream'
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 60000)
  try {
    const response = await fetch(`${scenarioUrl(campaignId, scenarioId)}/art`, { method: 'PUT', headers: { 'Content-Type': type, Accept: 'application/json' }, body: file, signal: controller.signal })
    const data = (await response.json().catch(() => null)) as { art?: ArtInfo; error?: string; code?: string } | null
    if (response.ok && data?.art) return { ok: true, value: { art: data.art } }
    return { ok: false, message: data?.error ?? 'Não foi possível enviar a imagem. Nada foi alterado.', code: data?.code ?? null }
  } catch {
    return { ok: false, message: 'Não foi possível conectar ao servidor local. Nada foi alterado.', code: 'network' }
  } finally {
    clearTimeout(timer)
  }
}
