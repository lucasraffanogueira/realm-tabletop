// Repositório do Tabletop (migrações 0012, 0013 e 0014).
// Desde a 0014: cada mapa é um CENÁRIO (tabela tabletops, id estável). A campanha tem no máximo um cenário ATIVO.
// Tokens são PRESENÇAS (tabela tabletop_tokens) de um PERSONAGEM persistente (tabela tabletop_characters) num cenário.
// As funções desta página operam sempre no cenário ATIVO da campanha; a biblioteca (criar, editar, arquivar,
// transferir personagens, imagem) fica em tabletopScenarios.ts.
// Regras: toda leitura e escrita filtra pela campanha; escritas usam BEGIN IMMEDIATE; mapa, presenças e células têm versão
// (controle otimista: conflito -> nada é gravado); uma presença por célula e um personagem por cenário (banco garante).
// Movimento e colocação são validados AQUI, na mesma transação da gravação (o servidor é a autoridade).
// Sem cenário ativo, a campanha usa o mapa padrão e NADA é gravado até a primeira alteração.
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  TABLETOP_DEFAULT_COLS,
  TABLETOP_DEFAULT_PRESET,
  TABLETOP_DEFAULT_ROWS,
  TABLETOP_MAX_TOKENS,
  cellLabel,
  inBounds,
  isTokenKind,
  type TokenKind,
} from '../tabletop/tabletopGrid.js'
import {
  BULK_CELLS_MAX,
  CELL_LABEL_MAX,
  ELEVATION_MAX,
  MOVE_COST_MAX,
  buildGrid,
  cellKey,
  defaultsFor,
  gridMap,
  isCoverLevel,
  isTerrainType,
  type CellProps,
  type GridCell,
  type TerrainType,
  type CoverLevel,
} from '../tabletop/terrain.js'
import { validateMove, type DiagonalRule, type MoveVerdict, type MovementContext, isDiagonalRule } from '../tabletop/movement.js'

export const DEFAULT_TABLETOP_TITLE = 'Mapa da campanha'
export const DEFAULT_DIAGONAL_RULE: DiagonalRule = 'uniform'
export const DEFAULT_METERS_PER_CELL = 1.5
export const ENVIRONMENTS = ['interior', 'exterior', 'regional'] as const
export type Environment = (typeof ENVIRONMENTS)[number]
export const ENVIRONMENT_LABEL: Record<Environment, string> = { interior: 'Interno', exterior: 'Externo', regional: 'Regional' }

export function isEnvironment(value: unknown): value is Environment {
  return typeof value === 'string' && (ENVIRONMENTS as readonly string[]).includes(value)
}

// Ambiente sugerido pelo desenho quando o cenário é criado sem escolha explícita.
export function environmentFor(preset: string): Environment {
  return preset === 'campo' ? 'exterior' : 'interior'
}

export interface TabletopRecord {
  // null = mapa padrão ainda não gravado (nenhum cenário no banco).
  id: string | null
  campaignId: string
  title: string
  description: string
  narrativeLocation: string
  environment: Environment
  preset: string
  cols: number
  rows: number
  metersPerCell: number
  diagonalRule: DiagonalRule
  active: boolean
  archivedAt: string | null
  lastVisitedAt: string | null
  // 0 enquanto o mapa padrão ainda não foi gravado.
  version: number
  persisted: boolean
  createdAt: string | null
  updatedAt: string | null
}

// Presença de um personagem no cenário. O id é o da PRESENÇA (estável enquanto ela existir).
export interface TabletopTokenRecord {
  id: string
  scenarioId: string
  characterId: string
  campaignId: string
  name: string
  kind: TokenKind
  x: number
  y: number
  color: string | null
  icon: string
  npcCardId: string | null
  // Deslocamento máximo em custo de terreno. null = sem limite.
  speed: number | null
  // Tamanho do token deste personagem (1 = normal). Migração 0017; antes dela, sempre 1.
  tokenScale: number
  version: number
  createdAt: string
  updatedAt: string
}

// Entidade persistente: existe na campanha mesmo fora de qualquer mapa.
export interface CharacterRecord {
  id: string
  campaignId: string
  name: string
  kind: TokenKind
  color: string | null
  icon: string
  npcCardId: string | null
  speed: number | null
  createdAt: string
  updatedAt: string
  // Cenários onde o personagem tem presença agora.
  presentIn: string[]
  // Migração 0017 (antes dela: 1, '' e false): tamanho do token, aparência de NPC genérico e pergunta "gerar ou subir" pendente.
  tokenScale: number
  appearance: string
  tokenPending: boolean
}

// Colunas da migração 0017 (tamanho, aparência e pendência do token). Bancos antigos continuam funcionando sem elas.
export function hasTokenExtras(db: DatabaseSync): boolean {
  try {
    const columns = db.prepare('PRAGMA table_info(tabletop_characters)').all() as unknown as Array<{ name: string }>
    return columns.some((column) => column.name === 'tokenScale')
  } catch {
    return false
  }
}

const extrasSelect = (db: DatabaseSync, alias: string) =>
  hasTokenExtras(db) ? `${alias}.tokenScale, ${alias}.appearance, ${alias}.tokenPending` : `1 AS tokenScale, '' AS appearance, 0 AS tokenPending`

export interface TabletopState {
  tabletop: TabletopRecord
  tokens: TabletopTokenRecord[]
  // Grade efetiva (padrão do preset + edições). Única fonte de regras e de desenho.
  cells: GridCell[]
  grid: Map<string, GridCell>
}

const REQUIRED_TABLES = [
  'tabletops',
  'tabletop_characters',
  'tabletop_tokens',
  'tabletop_cells',
  'tabletop_scenario_art',
  'tabletop_scenario_visual',
  'tabletop_campaign_visual',
  'tabletop_scenario_visits',
]

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>).some((c) => c.name === column)
}

// Verdadeiro só com as tabelas e colunas da 0014. Com a 0013 (ou sem migração), as rotas respondem 409 de migração pendente.
export function hasTabletopTables(db: DatabaseSync): boolean {
  const placeholders = REQUIRED_TABLES.map(() => '?').join(', ')
  const rows = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${placeholders})`).all(...REQUIRED_TABLES) as unknown as Array<{ name: string }>
  if (rows.length !== REQUIRED_TABLES.length) return false
  return hasColumn(db, 'tabletops', 'active') && hasColumn(db, 'tabletops', 'metersPerCell') && hasColumn(db, 'tabletop_tokens', 'characterId') && hasColumn(db, 'tabletop_characters', 'speed')
}

export function transaction<T>(db: DatabaseSync, work: () => T): T {
  if (db.isTransaction) return work()
  db.exec('BEGIN IMMEDIATE;')
  try {
    const result = work()
    db.exec('COMMIT;')
    return result
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
}

function defaultTabletop(campaignId: string): TabletopRecord {
  return {
    id: null,
    campaignId,
    title: DEFAULT_TABLETOP_TITLE,
    description: '',
    narrativeLocation: '',
    environment: environmentFor(TABLETOP_DEFAULT_PRESET),
    preset: TABLETOP_DEFAULT_PRESET,
    cols: TABLETOP_DEFAULT_COLS,
    rows: TABLETOP_DEFAULT_ROWS,
    metersPerCell: DEFAULT_METERS_PER_CELL,
    diagonalRule: DEFAULT_DIAGONAL_RULE,
    active: false,
    archivedAt: null,
    lastVisitedAt: null,
    version: 0,
    persisted: false,
    createdAt: null,
    updatedAt: null,
  }
}

const str = (value: unknown): string | null => (value === null || value === undefined ? null : String(value))

function toTabletop(row: Record<string, unknown>): TabletopRecord {
  return {
    id: String(row.id),
    campaignId: String(row.campaignId),
    title: String(row.title),
    description: String(row.description),
    narrativeLocation: String(row.narrativeLocation),
    environment: isEnvironment(row.environment) ? row.environment : 'interior',
    preset: String(row.preset),
    cols: Number(row.cols),
    rows: Number(row.rows),
    metersPerCell: Number(row.metersPerCell),
    diagonalRule: isDiagonalRule(row.diagonalRule) ? row.diagonalRule : DEFAULT_DIAGONAL_RULE,
    active: Number(row.active) === 1,
    archivedAt: str(row.archivedAt),
    lastVisitedAt: str(row.lastVisitedAt),
    version: Number(row.version),
    persisted: true,
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  }
}

function toToken(row: Record<string, unknown>): TabletopTokenRecord {
  return {
    id: String(row.id),
    scenarioId: String(row.scenarioId),
    characterId: String(row.characterId),
    campaignId: String(row.campaignId),
    name: String(row.name),
    kind: String(row.kind) as TokenKind,
    x: Number(row.x),
    y: Number(row.y),
    color: str(row.color),
    icon: String(row.icon),
    npcCardId: str(row.npcCardId),
    speed: row.speed === null || row.speed === undefined ? null : Number(row.speed),
    tokenScale: row.tokenScale === undefined || row.tokenScale === null ? 1 : Number(row.tokenScale),
    version: Number(row.version),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  }
}

function toCellProps(row: Record<string, unknown>): CellProps {
  return {
    terrain: String(row.terrain) as TerrainType,
    walkable: Number(row.walkable) === 1,
    moveCost: Number(row.moveCost),
    blocksSight: Number(row.blocksSight) === 1,
    cover: String(row.cover) as CoverLevel,
    elevation: Number(row.elevation),
    label: String(row.label),
  }
}

const TABLETOP_SELECT = 'SELECT id, campaignId, title, description, narrativeLocation, environment, preset, cols, rows, metersPerCell, diagonalRule, active, archivedAt, lastVisitedAt, version, createdAt, updatedAt FROM tabletops'
const tokenSelect = (db: DatabaseSync) =>
  `SELECT p.id, p.scenarioId, p.characterId, c.campaignId, c.name, c.kind, p.x, p.y, c.color, c.icon, c.npcCardId, c.speed, ${extrasSelect(db, 'c')}, p.version, p.createdAt, p.updatedAt FROM tabletop_tokens p JOIN tabletop_characters c ON c.id = p.characterId`

// Cenário dentro da campanha (nunca de outra campanha). null quando não existe ou pertence a outra campanha.
export function scenarioRow(db: DatabaseSync, campaignId: string, scenarioId: string): TabletopRecord | null {
  const row = db.prepare(`${TABLETOP_SELECT} WHERE id = ? AND campaignId = ?`).get(scenarioId, campaignId) as unknown as Record<string, unknown> | undefined
  return row ? toTabletop(row) : null
}

export function activeScenarioId(db: DatabaseSync, campaignId: string): string | null {
  const row = db.prepare('SELECT id FROM tabletops WHERE campaignId = ? AND active = 1').get(campaignId) as unknown as { id: string } | undefined
  return row ? String(row.id) : null
}

// Cenário ativo, ou o mapa padrão (não persistido) quando a campanha ainda não tem nenhum.
export function activeTabletop(db: DatabaseSync, campaignId: string): TabletopRecord {
  const id = activeScenarioId(db, campaignId)
  if (id === null) return defaultTabletop(campaignId)
  return scenarioRow(db, campaignId, id) ?? defaultTabletop(campaignId)
}

function tokensOf(db: DatabaseSync, scenarioId: string): TabletopTokenRecord[] {
  const rows = db.prepare(`${tokenSelect(db)} WHERE p.scenarioId = ? ORDER BY p.createdAt ASC, p.id ASC`).all(scenarioId) as unknown as Record<string, unknown>[]
  return rows.map(toToken)
}

function presenceOf(db: DatabaseSync, scenarioId: string, presenceId: string): TabletopTokenRecord | null {
  const row = db.prepare(`${tokenSelect(db)} WHERE p.scenarioId = ? AND p.id = ?`).get(scenarioId, presenceId) as unknown as Record<string, unknown> | undefined
  return row ? toToken(row) : null
}

function overridesOf(db: DatabaseSync, scenarioId: string): Map<string, CellProps> {
  const rows = db.prepare('SELECT x, y, terrain, walkable, moveCost, blocksSight, cover, elevation, label FROM tabletop_cells WHERE scenarioId = ?').all(scenarioId) as unknown as Record<string, unknown>[]
  return new Map(rows.map((row) => [cellKey(Number(row.x), Number(row.y)), toCellProps(row)]))
}

// Estado completo de um cenário: mapa, presenças e a grade efetiva. Usado por rotas, resumo, narrador e assistente.
export function stateOfTabletop(db: DatabaseSync, tabletop: TabletopRecord): TabletopState {
  const overrides = tabletop.id === null ? new Map<string, CellProps>() : overridesOf(db, tabletop.id)
  const cells = buildGrid(tabletop.cols, tabletop.rows, tabletop.preset, overrides)
  const tokens = tabletop.id === null ? [] : tokensOf(db, tabletop.id)
  return { tabletop, tokens, cells, grid: gridMap(cells) }
}

// Estado do cenário ativo (ou do mapa padrão, sem nada gravado).
export function getTabletopState(db: DatabaseSync, campaignId: string): TabletopState {
  return stateOfTabletop(db, activeTabletop(db, campaignId))
}

// Estado de um cenário específico da campanha (para biblioteca e transferências). null se não for desta campanha.
export function getScenarioState(db: DatabaseSync, campaignId: string, scenarioId: string): TabletopState | null {
  const tabletop = scenarioRow(db, campaignId, scenarioId)
  return tabletop ? stateOfTabletop(db, tabletop) : null
}

export function getTabletop(db: DatabaseSync, campaignId: string): { tabletop: TabletopRecord; tokens: TabletopTokenRecord[]; cells: GridCell[] } {
  const state = getTabletopState(db, campaignId)
  return { tabletop: state.tabletop, tokens: state.tokens, cells: state.cells }
}

// Contexto de movimento de uma presença: tudo o que não é ela ocupa a célula (ninguém atravessa nem termina em cima de outro).
export function movementContextFor(state: TabletopState, tokenId: string | null): MovementContext {
  const others = state.tokens.filter((t) => t.id !== tokenId)
  const occupied = new Set(others.map((t) => cellKey(t.x, t.y)))
  const occupiedNames = new Map(others.map((t) => [cellKey(t.x, t.y), t.name]))
  return { cols: state.tabletop.cols, rows: state.tabletop.rows, cells: state.grid, rule: state.tabletop.diagonalRule, occupied, occupiedNames }
}

export interface NewScenarioFields {
  title: string
  description: string
  narrativeLocation: string
  environment: Environment
  preset: string
  cols: number
  rows: number
  metersPerCell: number
  diagonalRule: DiagonalRule
}

// Insere um cenário. Com makeActive, o cenário ativo anterior deixa de ser o ativo (um só por campanha).
export function insertScenario(db: DatabaseSync, campaignId: string, fields: NewScenarioFields, now: string, makeActive: boolean): TabletopRecord {
  const id = randomUUID()
  if (makeActive) db.prepare('UPDATE tabletops SET active = 0 WHERE campaignId = ? AND active = 1').run(campaignId)
  db.prepare(
    `INSERT INTO tabletops (id, campaignId, title, description, narrativeLocation, environment, preset, cols, rows, metersPerCell, diagonalRule, active, archivedAt, lastVisitedAt, version, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 1, ?, ?)`,
  ).run(
    id,
    campaignId,
    fields.title,
    fields.description,
    fields.narrativeLocation,
    fields.environment,
    fields.preset,
    fields.cols,
    fields.rows,
    fields.metersPerCell,
    fields.diagonalRule,
    makeActive ? 1 : 0,
    now,
    now,
  )
  return scenarioRow(db, campaignId, id) as TabletopRecord
}

// Garante um cenário ativo (cria o padrão na primeira alteração). Retorna o cenário ativo.
function ensureActive(db: DatabaseSync, campaignId: string, now: string): TabletopRecord {
  const current = activeTabletop(db, campaignId)
  if (current.persisted) return current
  return insertScenario(
    db,
    campaignId,
    {
      title: current.title,
      description: '',
      narrativeLocation: '',
      environment: environmentFor(current.preset),
      preset: current.preset,
      cols: current.cols,
      rows: current.rows,
      metersPerCell: DEFAULT_METERS_PER_CELL,
      diagonalRule: current.diagonalRule,
    },
    now,
    true,
  )
}

export type SaveMapResult =
  | { status: 'saved'; tabletop: TabletopRecord }
  | { status: 'conflict'; currentVersion: number }
  | { status: 'tokens_outside'; names: string[] }
  | { status: 'cells_outside'; labels: string[] }

export interface SaveMapInput {
  title: string
  preset: string
  cols: number
  rows: number
  expectedVersion: number
  diagonalRule?: DiagonalRule
}

// Troca o mapa do cenário ativo. Reduzir deixando token OU célula editada fora é recusado: nada é movido nem apagado.
export function saveTabletopMap(db: DatabaseSync, campaignId: string, input: SaveMapInput, now = new Date().toISOString()): SaveMapResult {
  return transaction(db, (): SaveMapResult => {
    const current = activeTabletop(db, campaignId)
    if (current.version !== input.expectedVersion) return { status: 'conflict', currentVersion: current.version }
    if (current.id !== null) {
      const outsideTokens = tokensOf(db, current.id).filter((token) => !inBounds(token.x, token.y, input.cols, input.rows))
      if (outsideTokens.length > 0) return { status: 'tokens_outside', names: outsideTokens.map((token) => token.name) }
      const outsideCells = [...overridesOf(db, current.id).keys()]
        .map((key) => key.split(',').map(Number) as [number, number])
        .filter(([x, y]) => !inBounds(x, y, input.cols, input.rows))
      if (outsideCells.length > 0) return { status: 'cells_outside', labels: outsideCells.map(([x, y]) => cellLabel(x, y)) }
    }
    const rule = input.diagonalRule ?? current.diagonalRule
    if (!current.persisted) {
      insertScenario(
        db,
        campaignId,
        {
          title: input.title,
          description: '',
          narrativeLocation: '',
          environment: environmentFor(input.preset),
          preset: input.preset,
          cols: input.cols,
          rows: input.rows,
          metersPerCell: DEFAULT_METERS_PER_CELL,
          diagonalRule: rule,
        },
        now,
        true,
      )
    } else {
      db.prepare('UPDATE tabletops SET title = ?, preset = ?, cols = ?, rows = ?, diagonalRule = ?, version = version + 1, updatedAt = ? WHERE id = ? AND campaignId = ?').run(
        input.title,
        input.preset,
        input.cols,
        input.rows,
        rule,
        now,
        current.id,
        campaignId,
      )
    }
    return { status: 'saved', tabletop: activeTabletop(db, campaignId) }
  })
}

// Posição de colocação: a primeira célula livre e transitável, em espiral a partir do centro.
export function firstPlaceableCell(cols: number, rows: number, blocked: ReadonlySet<string>): { x: number; y: number } | null {
  const cx = Math.floor((cols - 1) / 2)
  const cy = Math.floor((rows - 1) / 2)
  const cells: Array<{ x: number; y: number; d: number }> = []
  for (let y = 0; y < rows; y += 1) for (let x = 0; x < cols; x += 1) cells.push({ x, y, d: Math.max(Math.abs(x - cx), Math.abs(y - cy)) })
  cells.sort((a, b) => a.d - b.d || a.y - b.y || a.x - b.x)
  const found = cells.find((cell) => !blocked.has(cellKey(cell.x, cell.y)))
  return found ? { x: found.x, y: found.y } : null
}

export interface NewTokenInput {
  name: string
  kind: TokenKind
  // Sem posição, o servidor escolhe a primeira célula livre e transitável.
  x?: number
  y?: number
  color: string | null
  icon: string
  npcCardId: string | null
  speed?: number | null
  // Colocar um personagem EXISTENTE da campanha no mapa ativo (não cria outro personagem).
  characterId?: string | null
}

export type CreateTokenResult =
  | { status: 'created'; token: TabletopTokenRecord; tabletop: TabletopRecord }
  | { status: 'out_of_bounds' }
  | { status: 'cell_occupied'; occupiedBy: string }
  | { status: 'cell_blocked'; label: string; terrain: TerrainType }
  | { status: 'map_full' }
  | { status: 'limit_reached' }
  | { status: 'npc_not_found' }
  | { status: 'character_not_found' }
  | { status: 'character_present' }
  // O personagem já tem presença atual em outro cenário. Não existe cópia simultânea: transfira a presença em vez disso.
  | { status: 'character_elsewhere' }

// Personagem da ficha de NPC, criado se ainda não existe. NÃO coloca nada no mapa: a ficha passa a ter personagem (kind npc)
// e, portanto, pode receber token (imagem) antes de a NPC entrar em algum cenário. Quem já tem personagem recebe o mesmo
// (sem duplicar). Ficha arquivada ou de outra campanha: null.
export function ensureNpcCharacter(db: DatabaseSync, campaignId: string, npcCardId: string, now = new Date().toISOString()): { id: string; name: string; created: boolean } | null {
  return transaction(db, () => {
    const card = db.prepare('SELECT id, name, color FROM npc_cards WHERE id = ? AND campaignId = ? AND archivedAt IS NULL').get(npcCardId, campaignId) as unknown as
      | { id: string; name: string; color: string | null }
      | undefined
    if (card === undefined) return null
    const existing = db
      .prepare('SELECT id, name FROM tabletop_characters WHERE campaignId = ? AND npcCardId = ? ORDER BY createdAt ASC LIMIT 1')
      .get(campaignId, npcCardId) as unknown as { id: string; name: string } | undefined
    if (existing !== undefined) return { id: existing.id, name: existing.name, created: false }
    const id = randomUUID()
    db.prepare('INSERT INTO tabletop_characters (id, campaignId, name, kind, color, icon, npcCardId, speed, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      id,
      campaignId,
      card.name,
      'npc',
      card.color,
      '',
      npcCardId,
      null,
      now,
      now,
    )
    return { id, name: card.name, created: true }
  })
}

function npcBelongs(db: DatabaseSync, campaignId: string, npcCardId: string): boolean {
  try {
    return db.prepare('SELECT 1 AS ok FROM npc_cards WHERE id = ? AND campaignId = ?').get(npcCardId, campaignId) !== undefined
  } catch {
    return false
  }
}

// Protagonista = personagem do tipo jogador. Ele tem no máximo UMA presença na campanha, em qualquer cenário.
export function isPlayerCharacter(db: DatabaseSync, campaignId: string, characterId: string): boolean {
  const row = db.prepare('SELECT kind FROM tabletop_characters WHERE id = ? AND campaignId = ?').get(characterId, campaignId) as unknown as { kind: string } | undefined
  return row !== undefined && row.kind === 'player'
}

// Presenças de um personagem na campanha, em qualquer cenário (mais antiga primeiro).
export function presencesOfCharacter(db: DatabaseSync, campaignId: string, characterId: string): Array<{ id: string; scenarioId: string; x: number; y: number }> {
  const rows = db
    .prepare('SELECT p.id, p.scenarioId, p.x, p.y FROM tabletop_tokens p JOIN tabletop_characters c ON c.id = p.characterId WHERE p.characterId = ? AND c.campaignId = ? ORDER BY p.createdAt ASC, p.id ASC')
    .all(characterId, campaignId) as unknown as Array<{ id: string; scenarioId: string; x: number; y: number }>
  return rows.map((row) => ({ id: String(row.id), scenarioId: String(row.scenarioId), x: Number(row.x), y: Number(row.y) }))
}

// Cria uma presença. Sem characterId, cria também o personagem (entidade). Com characterId, só coloca o existente.
export function createToken(db: DatabaseSync, campaignId: string, input: NewTokenInput, now = new Date().toISOString()): CreateTokenResult {
  return transaction(db, (): CreateTokenResult => {
    const tabletop = ensureActive(db, campaignId, now)
    const state = stateOfTabletop(db, tabletop)
    if (state.tokens.length >= TABLETOP_MAX_TOKENS) return { status: 'limit_reached' }
    let characterId: string
    if (input.characterId) {
      const character = db.prepare('SELECT id FROM tabletop_characters WHERE id = ? AND campaignId = ?').get(input.characterId, campaignId) as unknown as { id: string } | undefined
      if (!character) return { status: 'character_not_found' }
      if (state.tokens.some((token) => token.characterId === input.characterId)) return { status: 'character_present' }
      // Qualquer personagem: uma presença atual. Outra presença seria o mesmo personagem em dois lugares ao mesmo tempo.
      if (presencesOfCharacter(db, campaignId, input.characterId).length > 0) return { status: 'character_elsewhere' }
      characterId = input.characterId
    } else {
      if (input.npcCardId !== null && !npcBelongs(db, campaignId, input.npcCardId)) return { status: 'npc_not_found' }
      characterId = randomUUID()
    }
    const occupiedKeys = new Set(state.tokens.map((token) => cellKey(token.x, token.y)))
    let x = input.x
    let y = input.y
    if (x === undefined || y === undefined) {
      const blocked = new Set([...occupiedKeys, ...state.cells.filter((c) => !c.walkable).map((c) => cellKey(c.x, c.y))])
      const free = firstPlaceableCell(tabletop.cols, tabletop.rows, blocked)
      if (free === null) return { status: 'map_full' }
      x = free.x
      y = free.y
    }
    if (!inBounds(x, y, tabletop.cols, tabletop.rows)) return { status: 'out_of_bounds' }
    const occupant = state.tokens.find((token) => token.x === x && token.y === y)
    if (occupant) return { status: 'cell_occupied', occupiedBy: occupant.name }
    const cell = state.grid.get(cellKey(x, y))
    if (cell && !cell.walkable) return { status: 'cell_blocked', label: cellLabel(x, y), terrain: cell.terrain }
    if (!input.characterId) {
      db.prepare('INSERT INTO tabletop_characters (id, campaignId, name, kind, color, icon, npcCardId, speed, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        characterId,
        campaignId,
        input.name,
        input.kind,
        input.color,
        input.icon,
        input.npcCardId,
        input.speed ?? null,
        now,
        now,
      )
    }
    const presenceId = randomUUID()
    db.prepare('INSERT INTO tabletop_tokens (id, scenarioId, characterId, x, y, version, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, 1, ?, ?)').run(presenceId, tabletop.id, characterId, x, y, now, now)
    return { status: 'created', token: presenceOf(db, tabletop.id as string, presenceId) as TabletopTokenRecord, tabletop }
  })
}

export interface TokenPatch {
  name?: string
  kind?: TokenKind
  color?: string | null
  icon?: string
  npcCardId?: string | null
  speed?: number | null
}

export type UpdateTokenResult =
  | { status: 'updated'; token: TabletopTokenRecord }
  | { status: 'unchanged'; token: TabletopTokenRecord }
  | { status: 'not_found' }
  | { status: 'conflict'; currentVersion: number }
  | { status: 'npc_not_found' }

// Edita o personagem (entidade) pela presença no cenário ativo. A versão é a da presença; a edição vale em todos os cenários.
export function updateToken(db: DatabaseSync, campaignId: string, tokenId: string, expectedVersion: number, patch: TokenPatch, now = new Date().toISOString()): UpdateTokenResult {
  return transaction(db, (): UpdateTokenResult => {
    const scenarioId = activeScenarioId(db, campaignId)
    if (scenarioId === null) return { status: 'not_found' }
    const current = presenceOf(db, scenarioId, tokenId)
    if (!current) return { status: 'not_found' }
    if (current.version !== expectedVersion) return { status: 'conflict', currentVersion: current.version }
    if (patch.npcCardId !== undefined && patch.npcCardId !== null && !npcBelongs(db, campaignId, patch.npcCardId)) return { status: 'npc_not_found' }
    const next = {
      name: patch.name ?? current.name,
      kind: patch.kind ?? current.kind,
      color: patch.color === undefined ? current.color : patch.color,
      icon: patch.icon ?? current.icon,
      npcCardId: patch.npcCardId === undefined ? current.npcCardId : patch.npcCardId,
      speed: patch.speed === undefined ? current.speed : patch.speed,
    }
    if (next.name === current.name && next.kind === current.kind && next.color === current.color && next.icon === current.icon && next.npcCardId === current.npcCardId && next.speed === current.speed) {
      return { status: 'unchanged', token: current }
    }
    db.prepare('UPDATE tabletop_characters SET name = ?, kind = ?, color = ?, icon = ?, npcCardId = ?, speed = ?, updatedAt = ? WHERE id = ? AND campaignId = ?').run(
      next.name,
      next.kind,
      next.color,
      next.icon,
      next.npcCardId,
      next.speed,
      now,
      current.characterId,
      campaignId,
    )
    db.prepare('UPDATE tabletop_tokens SET version = version + 1, updatedAt = ? WHERE id = ? AND scenarioId = ? AND version = ?').run(now, tokenId, scenarioId, expectedVersion)
    return { status: 'updated', token: presenceOf(db, scenarioId, tokenId) as TabletopTokenRecord }
  })
}

export type MoveTokenResult =
  | { status: 'moved'; token: TabletopTokenRecord; from: { x: number; y: number }; verdict: MoveVerdict }
  | { status: 'rejected'; verdict: MoveVerdict }
  | { status: 'not_found' }
  | { status: 'conflict'; currentVersion: number }
  | { status: 'out_of_bounds' }

// Move uma presença do cenário ativo VALIDANDO caminho, terreno, ocupação e deslocamento. Validação e gravação são uma transação.
export function moveTokenChecked(db: DatabaseSync, campaignId: string, tokenId: string, expectedVersion: number, target: { x: number; y: number }, now = new Date().toISOString()): MoveTokenResult {
  return transaction(db, (): MoveTokenResult => {
    const state = getTabletopState(db, campaignId)
    const token = state.tokens.find((t) => t.id === tokenId)
    if (!token || state.tabletop.id === null) return { status: 'not_found' }
    if (token.version !== expectedVersion) return { status: 'conflict', currentVersion: token.version }
    if (!inBounds(target.x, target.y, state.tabletop.cols, state.tabletop.rows)) return { status: 'out_of_bounds' }
    const verdict = validateMove(movementContextFor(state, tokenId), { x: token.x, y: token.y }, target, token.speed)
    if (!verdict.ok) return { status: 'rejected', verdict }
    db.prepare('UPDATE tabletop_tokens SET x = ?, y = ?, version = version + 1, updatedAt = ? WHERE id = ? AND scenarioId = ? AND version = ?').run(
      target.x,
      target.y,
      now,
      tokenId,
      state.tabletop.id,
      expectedVersion,
    )
    return { status: 'moved', token: presenceOf(db, state.tabletop.id, tokenId) as TabletopTokenRecord, from: { x: token.x, y: token.y }, verdict }
  })
}

// Tira a presença do cenário ativo. O personagem continua existindo na campanha (pode voltar ao mapa depois).
export function deleteToken(db: DatabaseSync, campaignId: string, tokenId: string): boolean {
  const scenarioId = activeScenarioId(db, campaignId)
  if (scenarioId === null) return false
  const result = db.prepare('DELETE FROM tabletop_tokens WHERE id = ? AND scenarioId = ?').run(tokenId, scenarioId)
  return Number(result.changes) > 0
}

// Personagens da campanha (entidades), com os cenários onde cada um tem presença.
export function listCharacters(db: DatabaseSync, campaignId: string): CharacterRecord[] {
  const rows = db
    .prepare(`SELECT c.id, c.campaignId, c.name, c.kind, c.color, c.icon, c.npcCardId, c.speed, ${extrasSelect(db, 'c')}, c.createdAt, c.updatedAt FROM tabletop_characters c WHERE c.campaignId = ? ORDER BY c.createdAt ASC, c.id ASC`)
    .all(campaignId) as unknown as Record<string, unknown>[]
  const presences = db.prepare('SELECT p.characterId, p.scenarioId FROM tabletop_tokens p JOIN tabletop_characters c ON c.id = p.characterId WHERE c.campaignId = ?').all(campaignId) as unknown as Array<{ characterId: string; scenarioId: string }>
  return rows.map((row) => ({
    id: String(row.id),
    campaignId: String(row.campaignId),
    name: String(row.name),
    kind: String(row.kind) as TokenKind,
    color: str(row.color),
    icon: String(row.icon),
    npcCardId: str(row.npcCardId),
    speed: row.speed === null || row.speed === undefined ? null : Number(row.speed),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
    presentIn: presences.filter((p) => p.characterId === String(row.id)).map((p) => p.scenarioId),
    tokenScale: Number(row.tokenScale ?? 1),
    appearance: String(row.appearance ?? ''),
    tokenPending: Number(row.tokenPending ?? 0) === 1,
  }))
}

export const TOKEN_SCALE_MIN = 0.2
export const TOKEN_SCALE_MAX = 4

// Ajustes do token de um personagem (migração 0017): tamanho, aparência (NPC genérico) e a pendência "gerar ou subir".
// Só grava o que veio. Sem a migração, recusa sem gravar nada.
export type CharacterTokenPatch = { tokenScale?: number; appearance?: string; tokenPending?: boolean }
export function updateCharacterToken(
  db: DatabaseSync,
  campaignId: string,
  characterId: string,
  patch: CharacterTokenPatch,
  now = new Date().toISOString(),
): { status: 'updated' } | { status: 'not_found' } | { status: 'unavailable' } | { status: 'invalid'; reason: string } {
  if (!hasTokenExtras(db)) return { status: 'unavailable' }
  if (patch.tokenScale !== undefined && !(Number.isFinite(patch.tokenScale) && patch.tokenScale >= TOKEN_SCALE_MIN && patch.tokenScale <= TOKEN_SCALE_MAX)) {
    return { status: 'invalid', reason: `O tamanho do token vai de ${TOKEN_SCALE_MIN * 100}% a ${TOKEN_SCALE_MAX * 100}%.` }
  }
  if (patch.appearance !== undefined && patch.appearance.length > 2000) return { status: 'invalid', reason: 'A aparência passa de 2000 caracteres.' }
  const exists = db.prepare('SELECT 1 AS ok FROM tabletop_characters WHERE id = ? AND campaignId = ?').get(characterId, campaignId)
  if (exists === undefined) return { status: 'not_found' }
  const sets: string[] = []
  const values: Array<string | number> = []
  if (patch.tokenScale !== undefined) {
    sets.push('tokenScale = ?')
    values.push(Math.round(patch.tokenScale * 100) / 100)
  }
  if (patch.appearance !== undefined) {
    sets.push('appearance = ?')
    values.push(patch.appearance)
  }
  if (patch.tokenPending !== undefined) {
    sets.push('tokenPending = ?')
    values.push(patch.tokenPending ? 1 : 0)
  }
  if (sets.length === 0) return { status: 'updated' }
  db.prepare(`UPDATE tabletop_characters SET ${sets.join(', ')}, updatedAt = ? WHERE id = ? AND campaignId = ?`).run(...values, now, characterId, campaignId)
  return { status: 'updated' }
}

// Exclui o personagem e todas as presenças dele (em todos os cenários). A confirmação é responsabilidade da rota.
export function deleteCharacter(db: DatabaseSync, campaignId: string, characterId: string): boolean {
  const result = db.prepare('DELETE FROM tabletop_characters WHERE id = ? AND campaignId = ?').run(characterId, campaignId)
  return Number(result.changes) > 0
}

// ---------------------------------------------------------------- Terreno

export interface CellChange {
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

export type SetCellsResult =
  | { status: 'saved'; tabletop: TabletopRecord; changed: number }
  | { status: 'conflict'; currentVersion: number }
  | { status: 'invalid'; reason: string }

// Grava edições de terreno no cenário ativo, em lote. Cada alteração parte do padrão do tipo escolhido (ou da célula atual)
// e aplica os campos enviados. Bloquear uma célula onde há token é recusado: nada muda.
export function setCells(db: DatabaseSync, campaignId: string, expectedVersion: number, changes: readonly CellChange[], now = new Date().toISOString()): SetCellsResult {
  if (changes.length === 0) return { status: 'invalid', reason: 'Nenhuma célula para alterar.' }
  if (changes.length > BULK_CELLS_MAX) return { status: 'invalid', reason: `No máximo ${BULK_CELLS_MAX} células por vez.` }
  return transaction(db, (): SetCellsResult => {
    // A versão é conferida ANTES de criar o cenário: um mapa ainda não gravado tem versão 0 e o cliente envia 0.
    const current = activeTabletop(db, campaignId)
    if (current.version !== expectedVersion) return { status: 'conflict', currentVersion: current.version }
    const tabletop = ensureActive(db, campaignId, now)
    const state = stateOfTabletop(db, tabletop)
    const seen = new Set<string>()
    const planned: Array<{ key: string; x: number; y: number; props: CellProps | null }> = []
    for (const change of changes) {
      if (!inBounds(change.x, change.y, tabletop.cols, tabletop.rows)) return { status: 'invalid', reason: `A célula ${cellLabel(change.x, change.y)} fica fora do mapa.` }
      const key = cellKey(change.x, change.y)
      if (seen.has(key)) return { status: 'invalid', reason: `A célula ${cellLabel(change.x, change.y)} aparece repetida.` }
      seen.add(key)
      if (change.reset === true) {
        planned.push({ key, x: change.x, y: change.y, props: null })
        continue
      }
      const existing = state.grid.get(key)
      const base: CellProps = change.terrain !== undefined ? defaultsFor(change.terrain) : existing ? { ...existing } : defaultsFor('normal')
      const walkable = change.walkable !== undefined ? change.walkable : base.walkable
      const moveCost = change.moveCost !== undefined ? change.moveCost : base.moveCost
      if (change.moveCost !== undefined && (!Number.isSafeInteger(moveCost) || moveCost < 1 || moveCost > MOVE_COST_MAX)) {
        return { status: 'invalid', reason: `O custo de ${cellLabel(change.x, change.y)} deve ser um número de 1 a ${MOVE_COST_MAX}.` }
      }
      const elevation = change.elevation !== undefined ? change.elevation : base.elevation
      if (!Number.isSafeInteger(elevation) || elevation < 0 || elevation > ELEVATION_MAX) return { status: 'invalid', reason: `A altura de ${cellLabel(change.x, change.y)} deve ser de 0 a ${ELEVATION_MAX}.` }
      const label = change.label !== undefined ? change.label.trim() : base.label
      if (Array.from(label).length > CELL_LABEL_MAX) return { status: 'invalid', reason: `O nome de ${cellLabel(change.x, change.y)} tem mais de ${CELL_LABEL_MAX} caracteres.` }
      const props: CellProps = {
        terrain: change.terrain ?? base.terrain,
        walkable,
        moveCost: walkable ? Math.max(1, moveCost) : 0,
        blocksSight: change.blocksSight !== undefined ? change.blocksSight : base.blocksSight,
        cover: change.cover ?? base.cover,
        elevation,
        label,
      }
      if (!isTerrainType(props.terrain) || !isCoverLevel(props.cover)) return { status: 'invalid', reason: 'Tipo de terreno ou cobertura desconhecidos.' }
      if (!walkable) {
        const occupant = state.tokens.find((t) => t.x === change.x && t.y === change.y)
        if (occupant) return { status: 'invalid', reason: `Não é possível bloquear ${cellLabel(change.x, change.y)}: ${occupant.name} está nela. Mova o token antes.` }
      }
      planned.push({ key, x: change.x, y: change.y, props })
    }
    for (const item of planned) {
      if (item.props === null) {
        db.prepare('DELETE FROM tabletop_cells WHERE scenarioId = ? AND x = ? AND y = ?').run(tabletop.id, item.x, item.y)
        continue
      }
      const p = item.props
      db.prepare(
        `INSERT INTO tabletop_cells (scenarioId, x, y, terrain, walkable, moveCost, blocksSight, cover, elevation, label, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (scenarioId, x, y) DO UPDATE SET terrain = excluded.terrain, walkable = excluded.walkable, moveCost = excluded.moveCost,
           blocksSight = excluded.blocksSight, cover = excluded.cover, elevation = excluded.elevation, label = excluded.label, updatedAt = excluded.updatedAt`,
      ).run(tabletop.id, item.x, item.y, p.terrain, p.walkable ? 1 : 0, p.moveCost, p.blocksSight ? 1 : 0, p.cover, p.elevation, p.label, now)
    }
    db.prepare('UPDATE tabletops SET version = version + 1, updatedAt = ? WHERE id = ? AND campaignId = ?').run(now, tabletop.id, campaignId)
    return { status: 'saved', tabletop: activeTabletop(db, campaignId), changed: planned.length }
  })
}

// Reexporta o validador de tipo de token para as rotas (mesmo critério de antes).
export { isTokenKind }
