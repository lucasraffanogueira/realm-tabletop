// Cliente das sugestões de local (migração 0016). Só transporta pedidos e respostas: quem decide criação, geometria
// e retorno é o servidor (backend/src/db/locationSuggestions.ts e tabletop/locationAi.ts).
import type { Environment } from './tabletopScenariosApi'

export type FeatureKind = 'wall' | 'obstacle' | 'tree' | 'water' | 'difficult' | 'door' | 'stairs' | 'bar' | 'table' | 'window' | 'decor'
export const FEATURE_LABEL: Record<FeatureKind, string> = {
  wall: 'Parede',
  obstacle: 'Obstáculo',
  tree: 'Árvore',
  water: 'Água',
  difficult: 'Terreno difícil',
  door: 'Porta',
  stairs: 'Escada',
  bar: 'Balcão',
  table: 'Mesa',
  window: 'Janela',
  decor: 'Decoração (não bloqueia)',
}

export type RelationKind = 'behind' | 'left_of_entrance' | 'right_of_entrance' | 'near' | 'at'
export const RELATION_LABEL: Record<RelationKind, string> = {
  behind: 'atrás de',
  left_of_entrance: 'à esquerda da entrada',
  right_of_entrance: 'à direita da entrada',
  near: 'perto de',
  at: 'junto a',
}

export interface PlacementReference {
  relation: RelationKind
  target: FeatureKind
  confidence: 'confirmed' | 'suggested'
  text: string
}

export interface LayoutNotice {
  code: string
  severity: 'aviso' | 'info'
  message: string
  cells: string[]
}

export interface LayoutAnalysis {
  notices: LayoutNotice[]
  stats: { walkable: number; blocked: number; blockedShare: number; reachable: number; entrances: number }
}

export interface ProposalFeature {
  kind: FeatureKind
  x: number
  y: number
  label: string
}

export interface ProposalPlacement {
  characterId: string
  x: number
  y: number
  // Único modo: "move" (transfere a presença atual para este cenário). Não há cópia simultânea.
  mode: 'move'
  reference: PlacementReference | null
}

export interface ScenarioProposal {
  name: string
  description: string
  narrativeLocation: string
  environment: Environment
  preset: string
  cols: number
  rows: number
  metersPerCell: number
  diagonalRule: 'none' | 'uniform' | 'alternating'
  features: ProposalFeature[]
  placements: ProposalPlacement[]
  narrativeElements: FeatureKind[]
  visualPrompt: string
  // Figurantes que a IA pôs na cena (guarda, lobos), com a aparência para gerar o token. Viram personagens ao aprovar.
  newCharacters?: Array<{ id: string; name: string; kind: 'npc' | 'enemy'; appearance: string }>
}

export interface DraftCharacter {
  id: string
  name: string
  kind: string
  // Cenários em que o personagem tem presença hoje (para decidir mover ou manter).
  presentIn: Array<{ id: string; name: string }>
}

export type OfferStatus = 'pending' | 'drafted' | 'rejected' | 'accepted' | 'superseded'

export interface LocationOffer {
  id: string
  kind: 'new' | 'return'
  status: OfferStatus
  name: string
  narrativeLocation: string
  environment: Environment
  reason: string
  scenarioId: string | null
  // Nome do cenário já cadastrado (só nas sugestões de retorno).
  scenarioName: string | null
  createdAt: string
  updatedAt: string
  draft: { mode?: string; proposal?: ScenarioProposal; notices?: string[] } | null
}

export interface LocationSuggestionsState {
  available: boolean
  enabled: boolean
  offers: LocationOffer[]
  // Quem a IA colocou no mapa sem imagem de token e espera a pergunta "gerar ou subir" (migração 0017).
  pendingTokens?: Array<{ id: string; name: string }>
}

export interface CreatedScenario {
  id: string
  name: string
  active: boolean
  visualPrompt: string
}

export type LocationResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; code: string | null; message: string; errors: string[]; similar: string[] }

const TIMEOUT_MS = 15000
// A proposta é gerada pelo modelo (pode levar mais de um minuto); os demais pedidos são locais e curtos.
const DRAFT_TIMEOUT_MS = 200000
const CONNECTION = 'Não foi possível conectar ao servidor local. Nada foi alterado.'

function base(campaignId: string): string {
  return `/api/campaigns/${encodeURIComponent(campaignId)}/tabletop`
}

async function request<T>(method: string, url: string, body: unknown, pick: (data: unknown) => T | null, timeoutMs = TIMEOUT_MS): Promise<LocationResult<T>> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, {
      method,
      headers: body === undefined ? { Accept: 'application/json' } : { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    })
    const data: unknown = await response.json().catch(() => null)
    if (response.ok) {
      const value = pick(data)
      if (value === null) return { ok: false, status: response.status, code: null, message: 'Resposta inesperada do servidor. Recarregue o Tabletop.', errors: [], similar: [] }
      return { ok: true, value }
    }
    const record = (typeof data === 'object' && data !== null ? data : {}) as { error?: unknown; code?: unknown; errors?: unknown; similar?: unknown }
    return {
      ok: false,
      status: response.status,
      code: typeof record.code === 'string' ? record.code : null,
      message: typeof record.error === 'string' ? record.error : 'Não foi possível concluir. Nada foi alterado.',
      errors: Array.isArray(record.errors) ? record.errors.filter((e): e is string => typeof e === 'string') : [],
      similar: Array.isArray(record.similar) ? record.similar.filter((s): s is string => typeof s === 'string') : [],
    }
  } catch {
    return { ok: false, status: 0, code: 'network', message: CONNECTION, errors: [], similar: [] }
  } finally {
    clearTimeout(timer)
  }
}

const asState = (data: unknown): LocationSuggestionsState | null => {
  if (typeof data !== 'object' || data === null) return null
  const d = data as Partial<LocationSuggestionsState>
  if (typeof d.enabled !== 'boolean' || !Array.isArray(d.offers)) return null
  const pendingTokens = Array.isArray(d.pendingTokens) ? d.pendingTokens.filter((p) => typeof p?.id === 'string' && typeof p?.name === 'string') : []
  return { available: d.available === true, enabled: d.enabled, offers: d.offers, pendingTokens }
}

export function getLocationSuggestions(campaignId: string): Promise<LocationResult<LocationSuggestionsState>> {
  return request('GET', `${base(campaignId)}/location-suggestions`, undefined, asState)
}

export function setLocationSuggestionsEnabled(campaignId: string, enabled: boolean): Promise<LocationResult<{ enabled: boolean }>> {
  return request('PUT', `${base(campaignId)}/location-suggestions`, { enabled }, (data) => {
    const d = data as { enabled?: unknown } | null
    return d && typeof d.enabled === 'boolean' ? { enabled: d.enabled } : null
  })
}

// Contexto arquitetônico: o que está confirmado (com a fonte citada), o que é inferência e as lacunas para o jogador decidir.
export interface ArchitectureView {
  confirmed: Array<{ text: string; source: string }>
  inferred: Array<{ text: string }>
  gaps: string[]
  demoted: number
}
export interface ContextSourceView {
  id: string
  kind: string
  label: string
}
export const EMPTY_ARCHITECTURE: ArchitectureView = { confirmed: [], inferred: [], gaps: [], demoted: 0 }

export function draftLocationOffer(
  campaignId: string,
  offerId: string,
  asNew: boolean,
): Promise<LocationResult<{ offer: LocationOffer; proposal: ScenarioProposal; notices: string[]; layout: LayoutAnalysis; characters: DraftCharacter[]; architecture: ArchitectureView; sources: ContextSourceView[] }>> {
  return request(
    'POST',
    `${base(campaignId)}/location-offers/${encodeURIComponent(offerId)}/draft`,
    { asNew },
    (data) => {
      const d = data as
        | { offer?: LocationOffer; proposal?: ScenarioProposal; notices?: string[]; layout?: LayoutAnalysis; characters?: DraftCharacter[]; architecture?: ArchitectureView; sources?: ContextSourceView[] }
        | null
      return d && d.offer && d.proposal
        ? {
            offer: d.offer,
            proposal: d.proposal,
            notices: d.notices ?? [],
            layout: d.layout ?? EMPTY_LAYOUT,
            characters: d.characters ?? [],
            architecture: d.architecture ?? EMPTY_ARCHITECTURE,
            sources: d.sources ?? [],
          }
        : null
    },
    DRAFT_TIMEOUT_MS,
  )
}

export const EMPTY_LAYOUT: LayoutAnalysis = { notices: [], stats: { walkable: 0, blocked: 0, blockedShare: 0, reachable: 0, entrances: 0 } }

// Pré-visualização: confere a proposta revisada sem gravar nada (erros bloqueiam; avisos informam).
export function checkLocationOffer(campaignId: string, offerId: string, proposal: ScenarioProposal): Promise<LocationResult<{ ok: boolean; errors: string[]; layout: LayoutAnalysis }>> {
  return request('POST', `${base(campaignId)}/location-offers/${encodeURIComponent(offerId)}/check`, { proposal }, (data) => {
    const d = data as { ok?: boolean; errors?: string[]; layout?: LayoutAnalysis } | null
    return d && typeof d.ok === 'boolean' ? { ok: d.ok, errors: d.errors ?? [], layout: d.layout ?? EMPTY_LAYOUT } : null
  })
}

export function approveLocationOffer(
  campaignId: string,
  offerId: string,
  input: { proposal: ScenarioProposal; activate: boolean; confirmSimilar: boolean },
): Promise<LocationResult<{ scenario: CreatedScenario; alreadyCreated: boolean; layout: LayoutAnalysis }>> {
  return request('POST', `${base(campaignId)}/location-offers/${encodeURIComponent(offerId)}/approve`, input, (data) => {
    const d = data as { scenario?: CreatedScenario; alreadyCreated?: boolean; layout?: LayoutAnalysis } | null
    return d && d.scenario ? { scenario: d.scenario, alreadyCreated: d.alreadyCreated === true, layout: d.layout ?? EMPTY_LAYOUT } : null
  })
}

export function rejectLocationOffer(campaignId: string, offerId: string): Promise<LocationResult<{ offer: LocationOffer }>> {
  return request('POST', `${base(campaignId)}/location-offers/${encodeURIComponent(offerId)}/reject`, undefined, (data) => {
    const d = data as { offer?: LocationOffer } | null
    return d && d.offer ? { offer: d.offer } : null
  })
}

export function returnLocationOffer(campaignId: string, offerId: string): Promise<LocationResult<{ scenario: CreatedScenario; changed: boolean }>> {
  return request('POST', `${base(campaignId)}/location-offers/${encodeURIComponent(offerId)}/return`, undefined, (data) => {
    const d = data as { scenario?: CreatedScenario; changed?: boolean } | null
    return d && d.scenario ? { scenario: d.scenario, changed: d.changed === true } : null
  })
}
