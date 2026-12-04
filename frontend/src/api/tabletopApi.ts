// Cliente do Tabletop. Mensagens compreensíveis, sem detalhes técnicos. "unavailable" indica migração pendente (0012/0013).
// O terreno, as regras e as recusas vêm do SERVIDOR: o frontend só desenha e pede. Nada aqui decide movimento ou visão.
export type TokenKind = 'player' | 'npc' | 'enemy' | 'marker'

export const KIND_LABEL: Record<TokenKind, string> = { player: 'Jogador', npc: 'NPC', enemy: 'Inimigo', marker: 'Marcador' }
export const KIND_COLOR: Record<TokenKind, string> = { player: '#39C9E5', npc: '#6FCF97', enemy: '#F28B82', marker: '#E0B25A' }
export const TOKEN_KINDS: TokenKind[] = ['player', 'npc', 'enemy', 'marker']

export type DiagonalRule = 'none' | 'uniform' | 'alternating'
export const DIAGONAL_LABEL: Record<DiagonalRule, string> = {
  none: 'sem diagonal',
  uniform: 'diagonal conta 1 casa',
  alternating: 'diagonal alterna 1 e 2 casas',
}

export type TerrainType = 'normal' | 'difficult' | 'wall' | 'water' | 'tree' | 'obstacle'
export const TERRAIN_TYPES: TerrainType[] = ['normal', 'difficult', 'wall', 'water', 'tree', 'obstacle']
export const TERRAIN_LABEL: Record<TerrainType, string> = {
  normal: 'Terreno normal',
  difficult: 'Terreno difícil',
  wall: 'Parede',
  water: 'Água',
  tree: 'Árvore',
  obstacle: 'Obstáculo',
}
export type CoverLevel = 'none' | 'half' | 'three_quarters' | 'full'
export const COVER_LABEL: Record<CoverLevel, string> = {
  none: 'sem cobertura',
  half: 'meia cobertura',
  three_quarters: 'três quartos',
  full: 'cobertura total',
}
export const COVER_LEVELS: CoverLevel[] = ['none', 'half', 'three_quarters', 'full']

export interface TabletopMapInfo {
  campaignId: string
  title: string
  preset: string
  cols: number
  rows: number
  diagonalRule: DiagonalRule
  // 0 enquanto o mapa padrão ainda não foi gravado.
  version: number
  persisted: boolean
  // Fase 4: cenário. id null = mapa padrão ainda não gravado.
  id: string | null
  description: string
  narrativeLocation: string
  environment: 'interior' | 'exterior' | 'regional'
  metersPerCell: number
  active: boolean
  archivedAt: string | null
  lastVisitedAt: string | null
}

export interface TabletopToken {
  id: string
  campaignId: string
  name: string
  kind: TokenKind
  x: number
  y: number
  color: string | null
  icon: string
  npcCardId: string | null
  // Deslocamento em custo de terreno. null = sem limite.
  speed: number | null
  version: number
  createdAt: string
  updatedAt: string
  // Fase 4: a presença pertence a um cenário e a um personagem persistente.
  scenarioId?: string
  characterId?: string
  // Tamanho do token deste personagem (1 = normal). Ausente em servidores sem a migração 0017.
  tokenScale?: number
}

// Uma célula com o terreno efetivo (padrão do preset + edições). É a fonte de desenho e de regras.
export interface GridCell {
  x: number
  y: number
  cell: string
  terrain: TerrainType
  walkable: boolean
  moveCost: number
  blocksSight: boolean
  cover: CoverLevel
  elevation: number
  label: string
  variant: number
  overridden: boolean
}

export interface TabletopView {
  tabletop: TabletopMapInfo
  tokens: TabletopToken[]
  cells: GridCell[]
}

export interface RouteStep {
  cell: string
  cost: number
}

export interface RouteInfo {
  from: string
  to: string
  ok: boolean
  code: string | null
  message: string | null
  cost: number | null
  speed: number | null
  withinSpeed: boolean | null
  steps: RouteStep[] | null
  geometricDistance: number
  straightDistance: number
  rule: DiagonalRule
}

export interface ReachInfo {
  tokenId: string
  from: string
  budget: number | null
  cells: Array<{ cell: string; x: number; y: number; cost: number }>
}

export interface LosInfo {
  from: string
  to: string
  clear: boolean
  blockedBy: { cell: string; reason: string } | null
  cover: CoverLevel
  coverLabel: string
  coverCells: string[]
  geometricDistance: number
  straightDistance: number
  travelDistance: number | null
  summary: string
}

export type TabletopResult<T> = { ok: true; value: T } | { ok: false; message: string; code: string | null; unavailable?: true; conflict?: true; route?: RouteStep[] | null; cost?: number | null }

const TIMEOUT_MS = 10000
const CONNECTION = 'Não foi possível conectar ao servidor local. Nada foi alterado.'

function base(campaignId: string): string {
  return `/api/campaigns/${encodeURIComponent(campaignId)}/tabletop`
}

export async function call<T>(method: string, url: string, body: unknown, pick: (data: unknown) => T | null): Promise<TabletopResult<T>> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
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
      return value === null ? { ok: false, message: 'Resposta inesperada do servidor. Recarregue o Tabletop.', code: null } : { ok: true, value }
    }
    const record = (typeof data === 'object' && data !== null ? data : {}) as { error?: unknown; code?: unknown; route?: unknown; cost?: unknown }
    const code = typeof record.code === 'string' ? record.code : null
    return {
      ok: false,
      message: typeof record.error === 'string' ? record.error : 'Não foi possível concluir. Nada foi alterado.',
      code,
      unavailable: code === 'tabletop_migration_pending' ? true : undefined,
      conflict: response.status === 409 && code === 'version_conflict' ? true : undefined,
      route: Array.isArray(record.route) ? (record.route as RouteStep[]) : null,
      cost: typeof record.cost === 'number' ? record.cost : null,
    }
  } catch {
    return { ok: false, message: CONNECTION, code: 'network' }
  } finally {
    clearTimeout(timer)
  }
}

const asView = (data: unknown): TabletopView | null => {
  if (typeof data !== 'object' || data === null) return null
  const v = data as TabletopView
  return typeof v.tabletop === 'object' && Array.isArray(v.tokens) && Array.isArray(v.cells) ? v : null
}
const pickToken = (data: unknown): TabletopToken | null => {
  const token = typeof data === 'object' && data !== null ? (data as { token?: unknown }).token : undefined
  return typeof token === 'object' && token !== null && typeof (token as TabletopToken).id === 'string' ? (token as TabletopToken) : null
}

export const fetchTabletop = (campaignId: string) => call('GET', base(campaignId), undefined, asView)

export interface MapInput {
  title: string
  preset: string
  cols: number
  rows: number
  expectedVersion: number
  diagonalRule?: DiagonalRule
}
export const saveMap = (campaignId: string, input: MapInput) =>
  call('PUT', `${base(campaignId)}/map`, input, (data) => {
    const tabletop = typeof data === 'object' && data !== null ? (data as { tabletop?: unknown }).tabletop : undefined
    return typeof tabletop === 'object' && tabletop !== null ? (tabletop as TabletopMapInfo) : null
  })

export interface CellEdit {
  x: number
  y: number
  reset?: boolean
  terrain?: TerrainType
  walkable?: boolean
  moveCost?: number
  blocksSight?: boolean
  cover?: CoverLevel
  elevation?: number
  label?: string
}
export const saveCells = (campaignId: string, expectedVersion: number, cells: CellEdit[]) =>
  call('PUT', `${base(campaignId)}/cells`, { expectedVersion, cells }, (data) => {
    const record = typeof data === 'object' && data !== null ? (data as { tabletop?: unknown; changed?: unknown }) : null
    return record && typeof record.tabletop === 'object' && record.tabletop !== null ? { tabletop: record.tabletop as TabletopMapInfo, changed: Number(record.changed) } : null
  })

export interface NewTokenInput {
  name: string
  kind: TokenKind
  x?: number
  y?: number
  color?: string | null
  icon?: string
  npcCardId?: string | null
  speed?: number | null
  // Fase 4: coloca um personagem já cadastrado da campanha no mapa ativo (sem criar outro).
  characterId?: string | null
}
export const createToken = (campaignId: string, input: NewTokenInput) => call('POST', `${base(campaignId)}/tokens`, input, pickToken)

export interface TokenPatchInput {
  version: number
  name?: string
  kind?: TokenKind
  color?: string | null
  icon?: string
  npcCardId?: string | null
  speed?: number | null
}
export const updateToken = (campaignId: string, tokenId: string, patch: TokenPatchInput) => call('PATCH', `${base(campaignId)}/tokens/${encodeURIComponent(tokenId)}`, patch, pickToken)

// Movimento validado pelo servidor. Em caso de recusa, o código e o caminho/custo (quando existir) voltam junto.
export const moveToken = (campaignId: string, tokenId: string, version: number, cell: string) =>
  call('POST', `${base(campaignId)}/tokens/${encodeURIComponent(tokenId)}/move`, { version, cell }, (data) => {
    const record = typeof data === 'object' && data !== null ? (data as { token?: unknown; route?: { cost?: unknown; cells?: unknown } }) : null
    return record && typeof record.token === 'object' && record.token !== null ? { token: record.token as TabletopToken, cost: Number(record.route?.cost ?? 0) } : null
  })

export const deleteToken = (campaignId: string, tokenId: string) => call('DELETE', `${base(campaignId)}/tokens/${encodeURIComponent(tokenId)}`, undefined, () => true)

const qs = (params: Record<string, string | number | null | undefined>) =>
  Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&')

export const fetchRoute = (campaignId: string, from: string, to: string, tokenId?: string | null) =>
  call('GET', `${base(campaignId)}/route?${qs({ from, to, tokenId })}`, undefined, (data) => (typeof data === 'object' && data !== null ? (data as RouteInfo) : null))

export const fetchReach = (campaignId: string, tokenId: string, budget: number) =>
  call('GET', `${base(campaignId)}/reach?${qs({ tokenId, budget })}`, undefined, (data) => (typeof data === 'object' && data !== null ? (data as ReachInfo) : null))

export const fetchLos = (campaignId: string, from: string, to: string) =>
  call('GET', `${base(campaignId)}/los?${qs({ from, to })}`, undefined, (data) => (typeof data === 'object' && data !== null ? (data as LosInfo) : null))

// Fichas de NPC da campanha (nome, cor e miniatura) para vincular a tokens.
export interface NpcOption {
  id: string
  name: string
  color: string
  hasThumb: boolean
  version: number | null
}
export async function fetchNpcOptions(campaignId: string): Promise<NpcOption[]> {
  try {
    const response = await fetch(`/api/campaigns/${encodeURIComponent(campaignId)}/npc-cards`, { headers: { Accept: 'application/json' } })
    if (!response.ok) return []
    const data = (await response.json()) as { cards?: Array<{ id: string; name: string; color: string; archived?: boolean; portrait?: { hasThumb?: boolean; version?: number | null } }> }
    return (data.cards ?? [])
      .filter((card) => !card.archived)
      .map((card) => ({ id: card.id, name: card.name, color: card.color, hasThumb: card.portrait?.hasThumb === true, version: card.portrait?.version ?? null }))
  } catch {
    return []
  }
}
