// Cliente da memória (COMANDO 079): preferências de Auto-Summary, Auto-Update e Nomenclaturas, e estado do resumo.
// Nenhuma chave passa por aqui.
export interface AutoSummaryPreference {
  enabled: boolean
  stylePreference: string
}

export interface AutoUpdatePreference {
  enabled: boolean
  focus: string
}

export interface NomenclaturePreference {
  enabled: boolean
  cultural: string
  bannedNames: string[]
  canonicalNames: string[]
}

export interface CampaignMemoryPreference {
  inherit: boolean
  autoSummary: AutoSummaryPreference
  autoUpdate: AutoUpdatePreference
  nomenclature: NomenclaturePreference
}

export interface MemoryPreferences {
  global: { autoSummary: AutoSummaryPreference; autoUpdate: AutoUpdatePreference }
  campaigns: Record<string, CampaignMemoryPreference>
}

export interface AutoUpdateSummary {
  status: string
  at: string
  changes: number
  conflicts: number
  reason: string | null
}

export interface MemoryStatus {
  interval: number
  playerMessages: number
  processedThrough: number
  nextCheckpoint: number
  pending: boolean
  enabled: boolean
  summaryVersion: number
  capacityCharacters: number
  providerAvailable: boolean
  autoUpdateAvailable: boolean
  lastAutoUpdate: AutoUpdateSummary | null
  lastEntry: { type: string; at: string } | null
}

export type MemoryApiResult<T> = { ok: true; value: T } | { ok: false; message: string }

// Preferências de estilo e foco não têm limite de caracteres (só o limite técnico do corpo HTTP, 1 MB).
// Nomenclaturas: sem limite de tamanho ou de quantidade (decisão do usuário).
const NETWORK_MESSAGE = 'Não foi possível falar com o servidor local. Verifique se o Realm Tabletop está em execução.'

async function call<T>(method: 'GET' | 'PUT', path: string, body?: unknown): Promise<MemoryApiResult<T>> {
  try {
    const response = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? { Accept: 'application/json' } : { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const data: unknown = await response.json().catch(() => null)
    if (!response.ok) {
      const message = typeof data === 'object' && data !== null && typeof (data as { error?: unknown }).error === 'string' ? (data as { error: string }).error : 'Não foi possível concluir a operação.'
      return { ok: false, message }
    }
    return { ok: true, value: data as T }
  } catch {
    return { ok: false, message: NETWORK_MESSAGE }
  }
}

const DEFAULT_SUMMARY: AutoSummaryPreference = { enabled: true, stylePreference: '' }
const DEFAULT_UPDATE: AutoUpdatePreference = { enabled: true, focus: '' }
const DEFAULT_NAMES: NomenclaturePreference = { enabled: true, cultural: '', bannedNames: [], canonicalNames: [] }

// Completa o formato com os padrões: resposta antiga ou parcial nunca quebra a tela (padrão = comportamento ligado).
function completePreferences(raw: MemoryPreferences): MemoryPreferences {
  const global = raw.global ?? ({} as Partial<MemoryPreferences['global']>)
  const campaigns: Record<string, CampaignMemoryPreference> = {}
  for (const [id, value] of Object.entries(raw.campaigns ?? {})) {
    campaigns[id] = {
      inherit: value.inherit ?? true,
      autoSummary: value.autoSummary ?? DEFAULT_SUMMARY,
      autoUpdate: value.autoUpdate ?? DEFAULT_UPDATE,
      nomenclature: value.nomenclature ?? DEFAULT_NAMES,
    }
  }
  return {
    global: { autoSummary: global.autoSummary ?? DEFAULT_SUMMARY, autoUpdate: global.autoUpdate ?? DEFAULT_UPDATE },
    campaigns,
  }
}

export async function fetchMemoryPreferences(): Promise<MemoryApiResult<MemoryPreferences>> {
  const result = await call<MemoryPreferences>('GET', '/memory/preferences')
  return result.ok ? { ok: true, value: completePreferences(result.value) } : result
}

export type PreferenceSection = 'autoSummary' | 'autoUpdate' | 'nomenclature'

export type SavePreferenceInput =
  | { section?: 'autoSummary' | 'autoUpdate'; scope: 'global' | 'campaign'; campaignId?: string; inherit?: boolean; enabled: boolean; stylePreference?: string; focus?: string }
  | { section: 'nomenclature'; scope: 'campaign'; campaignId: string; enabled: boolean; cultural: string; bannedNames: string[]; canonicalNames: string[] }

export async function saveMemoryPreference(payload: SavePreferenceInput): Promise<MemoryApiResult<MemoryPreferences>> {
  const result = await call<MemoryPreferences>('PUT', '/memory/preferences', payload)
  return result.ok ? { ok: true, value: completePreferences(result.value) } : result
}

export const fetchMemoryStatus = (campaignId: string) => call<MemoryStatus>('GET', `/campaigns/${encodeURIComponent(campaignId)}/memory/status`)

// Lista de nomes digitada uma por linha: remove vazios e duplicados (sem diferenciar maiúsculas) antes de enviar.
export function namesFromText(text: string): string[] {
  const seen = new Set<string>()
  const names: string[] = []
  for (const raw of text.split('\n')) {
    const name = raw.trim()
    const key = name.toLowerCase()
    if (name.length === 0 || seen.has(key)) continue
    seen.add(key)
    names.push(name)
  }
  return names
}
