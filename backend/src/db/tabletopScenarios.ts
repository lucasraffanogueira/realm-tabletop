// Biblioteca de cenários do Tabletop (migração 0014). Tudo filtra pela campanha: um cenário nunca aparece em outra.
// - Cenário = uma linha de `tabletops` (mapa, dimensões, escala, ambiente, local narrativo, arte, metadados visuais).
// - Um cenário ativo por campanha. Ativar não move ninguém: presenças ficam onde estão.
// - Transferir um personagem muda a presença de cenário, mantendo a identidade (mesmo id, sem cópia indevida).
// - A arte é uma camada visual: nunca altera células, presenças ou obstáculos. Trocar a arte preserva o alinhamento.
// - Metadados visuais (prompt, provedor e modelo) ficam guardados, mas NENHUMA geração de imagem é feita aqui.
import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { TABLETOP_MAX_TOKENS, TABLETOP_MAX_SIDE, TABLETOP_MIN_SIDE, cellLabel, inBounds } from '../tabletop/tabletopGrid.js'
import { type DiagonalRule, isDiagonalRule } from '../tabletop/movement.js'
import { cellKey, type GridCell } from '../tabletop/terrain.js'
import {
  ENVIRONMENT_LABEL,
  type Environment,
  type TabletopRecord,
  activeScenarioId,
  firstPlaceableCell,
  insertScenario,
  isEnvironment,
  scenarioRow,
  stateOfTabletop,
  transaction,
} from './tabletopRepository.js'

export const SCENARIO_NAME_MAX = 120
export const SCENARIO_DESCRIPTION_MAX = 2000
export const SCENARIO_LOCATION_MAX = 200
// Prompt editável de DETALHE do cenário (por cenário). Mantém o limite de 4.000 caracteres.
export const VISUAL_PROMPT_MAX = 4000
// Prompts-mestres da campanha (mapa, token e Snapshot). Campos amplos; acima disso o salvamento é recusado, nunca cortado.
export const MASTER_PROMPT_MAX = 10000
export const METERS_MIN = 0.1
export const METERS_MAX = 1000
export const ART_SCALE_MAX = 100
export const ART_OFFSET_MAX = 100_000
const TILE_W = 64
const UNIT_PER_CELL_SIDE = TILE_W / 2 // largura isométrica de uma casa, em unidades do mapa (32)

export interface ScenarioInput {
  name: string
  description: string
  narrativeLocation: string
  environment: Environment
  preset: string
  cols: number
  rows: number
  metersPerCell: number
  diagonalRule: DiagonalRule
}

export interface ArtRow {
  scenarioId: string
  relativePath: string
  mimeType: string
  byteSize: number
  sha256: string
  pixelWidth: number
  pixelHeight: number
  originX: number
  originY: number
  scale: number
  opacity: number
  visible: boolean
  version: number
  updatedAt: string
}

export interface ArtView {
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

export interface ScenarioView {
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
  diagonalRule: DiagonalRule
  active: boolean
  archived: boolean
  archivedAt: string | null
  lastVisitedAt: string | null
  version: number
  createdAt: string
  updatedAt: string
  tokenCount: number
  art: ArtView | null
  visualPrompt: string
}

// Texto para comparar nomes e pesquisar: sem acento e sem caixa.
export function normalizeText(value: string): string {
  return value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}

const round2 = (value: number) => Math.round(value * 100) / 100

function artRowOf(db: DatabaseSync, scenarioId: string): ArtRow | null {
  const row = db.prepare('SELECT * FROM tabletop_scenario_art WHERE scenarioId = ?').get(scenarioId) as unknown as Record<string, unknown> | undefined
  if (!row) return null
  return {
    scenarioId: String(row.scenarioId),
    relativePath: String(row.relativePath),
    mimeType: String(row.mimeType),
    byteSize: Number(row.byteSize),
    sha256: String(row.sha256),
    pixelWidth: Number(row.pixelWidth),
    pixelHeight: Number(row.pixelHeight),
    originX: Number(row.originX),
    originY: Number(row.originY),
    scale: Number(row.scale),
    opacity: Number(row.opacity),
    visible: Number(row.visible) === 1,
    version: Number(row.version),
    updatedAt: String(row.updatedAt),
  }
}

export function artViewOf(campaignId: string, scenarioId: string, art: ArtRow): ArtView {
  return {
    url: `/campaigns/${campaignId}/tabletop/scenarios/${scenarioId}/art?v=${art.version}`,
    mimeType: art.mimeType,
    pixelWidth: art.pixelWidth,
    pixelHeight: art.pixelHeight,
    byteSize: art.byteSize,
    originX: art.originX,
    originY: art.originY,
    scale: art.scale,
    opacity: art.opacity,
    visible: art.visible,
    version: art.version,
    updatedAt: art.updatedAt,
  }
}

function visualPromptOf(db: DatabaseSync, scenarioId: string): string {
  const row = db.prepare('SELECT prompt FROM tabletop_scenario_visual WHERE scenarioId = ?').get(scenarioId) as unknown as { prompt: string } | undefined
  return row ? String(row.prompt) : ''
}

function tokenCountOf(db: DatabaseSync, scenarioId: string): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM tabletop_tokens WHERE scenarioId = ?').get(scenarioId) as unknown as { n: number }
  return Number(row.n)
}

export function scenarioView(db: DatabaseSync, record: TabletopRecord): ScenarioView {
  const id = record.id as string
  const art = artRowOf(db, id)
  return {
    id,
    name: record.title,
    description: record.description,
    narrativeLocation: record.narrativeLocation,
    environment: record.environment,
    environmentLabel: ENVIRONMENT_LABEL[record.environment],
    preset: record.preset,
    cols: record.cols,
    rows: record.rows,
    metersPerCell: record.metersPerCell,
    widthMeters: round2(record.cols * record.metersPerCell),
    heightMeters: round2(record.rows * record.metersPerCell),
    diagonalRule: record.diagonalRule,
    active: record.active,
    archived: record.archivedAt !== null,
    archivedAt: record.archivedAt,
    lastVisitedAt: record.lastVisitedAt,
    version: record.version,
    createdAt: record.createdAt ?? '',
    updatedAt: record.updatedAt ?? '',
    tokenCount: tokenCountOf(db, id),
    art: art ? artViewOf(record.campaignId, id, art) : null,
    visualPrompt: visualPromptOf(db, id),
  }
}

function allScenarios(db: DatabaseSync, campaignId: string): TabletopRecord[] {
  const rows = db.prepare('SELECT id FROM tabletops WHERE campaignId = ? ORDER BY createdAt ASC, id ASC').all(campaignId) as unknown as Array<{ id: string }>
  return rows.map((row) => scenarioRow(db, campaignId, String(row.id))).filter((r): r is TabletopRecord => r !== null)
}

// Lista e pesquisa (nome, descrição, local narrativo e ambiente). Arquivados só com includeArchived.
export function listScenarios(db: DatabaseSync, campaignId: string, options: { query?: string; includeArchived?: boolean } = {}): { activeScenarioId: string | null; scenarios: ScenarioView[] } {
  const term = normalizeText(options.query ?? '')
  const views = allScenarios(db, campaignId)
    .filter((record) => options.includeArchived === true || record.archivedAt === null)
    .map((record) => scenarioView(db, record))
    .filter((view) => {
      if (term === '') return true
      const haystack = normalizeText([view.name, view.description, view.narrativeLocation, view.environmentLabel].join(' | '))
      return haystack.includes(term)
    })
    .sort((a, b) => Number(b.active) - Number(a.active) || (b.lastVisitedAt ?? '').localeCompare(a.lastVisitedAt ?? '') || a.name.localeCompare(b.name, 'pt-BR'))
  return { activeScenarioId: activeScenarioId(db, campaignId), scenarios: views }
}

export function scenarioById(db: DatabaseSync, campaignId: string, scenarioId: string): ScenarioView | null {
  const record = scenarioRow(db, campaignId, scenarioId)
  return record ? scenarioView(db, record) : null
}

function nameTaken(db: DatabaseSync, campaignId: string, name: string, exceptId: string | null): boolean {
  const wanted = normalizeText(name)
  return allScenarios(db, campaignId).some((record) => record.id !== exceptId && normalizeText(record.title) === wanted)
}

export function validateScenarioFields(input: Partial<ScenarioInput>): string | null {
  if (input.name !== undefined && (input.name.trim().length === 0 || Array.from(input.name.trim()).length > SCENARIO_NAME_MAX)) return `O nome do cenário deve ter de 1 a ${SCENARIO_NAME_MAX} caracteres.`
  if (input.description !== undefined && input.description.length > SCENARIO_DESCRIPTION_MAX) return `A descrição passa de ${SCENARIO_DESCRIPTION_MAX} caracteres.`
  if (input.narrativeLocation !== undefined && input.narrativeLocation.length > SCENARIO_LOCATION_MAX) return `O local narrativo passa de ${SCENARIO_LOCATION_MAX} caracteres.`
  if (input.environment !== undefined && !isEnvironment(input.environment)) return 'Ambiente desconhecido. Use interno, externo ou regional.'
  if (input.cols !== undefined && (!Number.isSafeInteger(input.cols) || input.cols < TABLETOP_MIN_SIDE || input.cols > TABLETOP_MAX_SIDE)) return `Colunas: de ${TABLETOP_MIN_SIDE} a ${TABLETOP_MAX_SIDE}.`
  if (input.rows !== undefined && (!Number.isSafeInteger(input.rows) || input.rows < TABLETOP_MIN_SIDE || input.rows > TABLETOP_MAX_SIDE)) return `Linhas: de ${TABLETOP_MIN_SIDE} a ${TABLETOP_MAX_SIDE}.`
  if (input.metersPerCell !== undefined && (!Number.isFinite(input.metersPerCell) || input.metersPerCell < METERS_MIN || input.metersPerCell > METERS_MAX)) return `Escala: de ${METERS_MIN} a ${METERS_MAX} metros por casa.`
  if (input.diagonalRule !== undefined && !isDiagonalRule(input.diagonalRule)) return 'Regra diagonal inválida. Use none, uniform ou alternating.'
  return null
}

export type CreateScenarioResult = { status: 'created'; scenario: ScenarioView } | { status: 'name_taken' } | { status: 'invalid'; reason: string }

export function createScenario(db: DatabaseSync, campaignId: string, input: ScenarioInput, options: { activate: boolean }, now = new Date().toISOString()): CreateScenarioResult {
  const problem = validateScenarioFields(input)
  if (problem) return { status: 'invalid', reason: problem }
  return transaction(db, (): CreateScenarioResult => {
    if (nameTaken(db, campaignId, input.name.trim(), null)) return { status: 'name_taken' }
    const hasActive = activeScenarioId(db, campaignId) !== null
    const record = insertScenario(
      db,
      campaignId,
      {
        title: input.name.trim(),
        description: input.description,
        narrativeLocation: input.narrativeLocation,
        environment: input.environment,
        preset: input.preset,
        cols: input.cols,
        rows: input.rows,
        metersPerCell: input.metersPerCell,
        diagonalRule: input.diagonalRule,
      },
      now,
      options.activate || !hasActive,
    )
    if (record.active) recordVisit(db, campaignId, record.id as string, now)
    return { status: 'created', scenario: scenarioView(db, scenarioRow(db, campaignId, record.id as string) as TabletopRecord) }
  })
}

export type UpdateScenarioResult =
  | { status: 'saved'; scenario: ScenarioView }
  | { status: 'not_found' }
  | { status: 'conflict'; currentVersion: number }
  | { status: 'name_taken' }
  | { status: 'invalid'; reason: string }
  | { status: 'tokens_outside'; names: string[] }
  | { status: 'cells_outside'; labels: string[] }

// Edita metadados, dimensões, escala, ambiente e regra. Reduzir deixando presença ou célula editada fora é RECUSADO:
// nenhuma posição muda sozinha. A arte e o alinhamento não são tocados.
export function updateScenario(db: DatabaseSync, campaignId: string, scenarioId: string, expectedVersion: number, patch: Partial<ScenarioInput>, now = new Date().toISOString()): UpdateScenarioResult {
  const problem = validateScenarioFields(patch)
  if (problem) return { status: 'invalid', reason: problem }
  return transaction(db, (): UpdateScenarioResult => {
    const current = scenarioRow(db, campaignId, scenarioId)
    if (!current) return { status: 'not_found' }
    if (current.version !== expectedVersion) return { status: 'conflict', currentVersion: current.version }
    const next = {
      title: patch.name !== undefined ? patch.name.trim() : current.title,
      description: patch.description ?? current.description,
      narrativeLocation: patch.narrativeLocation ?? current.narrativeLocation,
      environment: patch.environment ?? current.environment,
      preset: patch.preset ?? current.preset,
      cols: patch.cols ?? current.cols,
      rows: patch.rows ?? current.rows,
      metersPerCell: patch.metersPerCell ?? current.metersPerCell,
      diagonalRule: patch.diagonalRule ?? current.diagonalRule,
    }
    if (nameTaken(db, campaignId, next.title, scenarioId)) return { status: 'name_taken' }
    if (next.cols !== current.cols || next.rows !== current.rows) {
      const state = stateOfTabletop(db, current)
      const outsideTokens = state.tokens.filter((token) => !inBounds(token.x, token.y, next.cols, next.rows))
      if (outsideTokens.length > 0) return { status: 'tokens_outside', names: outsideTokens.map((token) => token.name) }
      const outsideCells = [...overridesKeys(db, scenarioId)].map((key) => key.split(',').map(Number) as [number, number]).filter(([x, y]) => !inBounds(x, y, next.cols, next.rows))
      if (outsideCells.length > 0) return { status: 'cells_outside', labels: outsideCells.map(([x, y]) => cellLabel(x, y)) }
    }
    db.prepare(
      `UPDATE tabletops SET title = ?, description = ?, narrativeLocation = ?, environment = ?, preset = ?, cols = ?, rows = ?, metersPerCell = ?, diagonalRule = ?,
        version = version + 1, updatedAt = ? WHERE id = ? AND campaignId = ?`,
    ).run(next.title, next.description, next.narrativeLocation, next.environment, next.preset, next.cols, next.rows, next.metersPerCell, next.diagonalRule, now, scenarioId, campaignId)
    return { status: 'saved', scenario: scenarioView(db, scenarioRow(db, campaignId, scenarioId) as TabletopRecord) }
  })
}

function overridesKeys(db: DatabaseSync, scenarioId: string): string[] {
  const rows = db.prepare('SELECT x, y FROM tabletop_cells WHERE scenarioId = ?').all(scenarioId) as unknown as Array<{ x: number; y: number }>
  return rows.map((row) => cellKey(Number(row.x), Number(row.y)))
}

function recordVisit(db: DatabaseSync, campaignId: string, scenarioId: string, now: string): void {
  db.prepare('UPDATE tabletops SET lastVisitedAt = ? WHERE id = ? AND campaignId = ?').run(now, scenarioId, campaignId)
  db.prepare('INSERT INTO tabletop_scenario_visits (campaignId, scenarioId, visitedAt) VALUES (?, ?, ?)').run(campaignId, scenarioId, now)
}

export type ActivateResult = { status: 'activated'; scenario: ScenarioView; changed: boolean } | { status: 'not_found' } | { status: 'archived' }

// Torna o cenário o ativo da campanha. Não move personagens: presenças continuam onde estão.
export function activateScenario(db: DatabaseSync, campaignId: string, scenarioId: string, now = new Date().toISOString()): ActivateResult {
  return transaction(db, (): ActivateResult => {
    const target = scenarioRow(db, campaignId, scenarioId)
    if (!target) return { status: 'not_found' }
    if (target.archivedAt !== null) return { status: 'archived' }
    if (target.active) return { status: 'activated', scenario: scenarioView(db, target), changed: false }
    db.prepare('UPDATE tabletops SET active = 0 WHERE campaignId = ? AND active = 1').run(campaignId)
    db.prepare('UPDATE tabletops SET active = 1 WHERE id = ? AND campaignId = ?').run(scenarioId, campaignId)
    recordVisit(db, campaignId, scenarioId, now)
    return { status: 'activated', scenario: scenarioView(db, scenarioRow(db, campaignId, scenarioId) as TabletopRecord), changed: true }
  })
}

export type ArchiveResult = { status: 'saved'; scenario: ScenarioView } | { status: 'not_found' } | { status: 'is_active' }

// Arquiva (ou desarquiva) um cenário. O cenário ativo não pode ser arquivado: ative outro antes.
export function setArchived(db: DatabaseSync, campaignId: string, scenarioId: string, archived: boolean, now = new Date().toISOString()): ArchiveResult {
  return transaction(db, (): ArchiveResult => {
    const target = scenarioRow(db, campaignId, scenarioId)
    if (!target) return { status: 'not_found' }
    if (archived && target.active) return { status: 'is_active' }
    db.prepare('UPDATE tabletops SET archivedAt = ?, version = version + 1, updatedAt = ? WHERE id = ? AND campaignId = ?').run(archived ? now : null, now, scenarioId, campaignId)
    return { status: 'saved', scenario: scenarioView(db, scenarioRow(db, campaignId, scenarioId) as TabletopRecord) }
  })
}

export type DeleteScenarioResult = { status: 'deleted'; artPath: string | null; name: string } | { status: 'not_found' } | { status: 'is_active' } | { status: 'confirmation_required' }

// Exclui o cenário com presenças, terreno, arte e metadados. Os personagens continuam na campanha.
// Exige o nome exato do cenário (confirmação); o cenário ativo não pode ser excluído (ative outro antes).
export function deleteScenario(db: DatabaseSync, campaignId: string, scenarioId: string, confirmName: string | null): DeleteScenarioResult {
  return transaction(db, (): DeleteScenarioResult => {
    const target = scenarioRow(db, campaignId, scenarioId)
    if (!target) return { status: 'not_found' }
    if (target.active) return { status: 'is_active' }
    if (confirmName === null || confirmName.trim() !== target.title) return { status: 'confirmation_required' }
    const art = artRowOf(db, scenarioId)
    db.prepare('DELETE FROM tabletops WHERE id = ? AND campaignId = ?').run(scenarioId, campaignId)
    return { status: 'deleted', artPath: art ? art.relativePath : null, name: target.title }
  })
}

export function listVisits(db: DatabaseSync, campaignId: string, limit = 20): Array<{ scenarioId: string; name: string; visitedAt: string; archived: boolean }> {
  const rows = db
    .prepare(
      `SELECT v.scenarioId AS scenarioId, t.title AS name, v.visitedAt AS visitedAt, t.archivedAt AS archivedAt
       FROM tabletop_scenario_visits v JOIN tabletops t ON t.id = v.scenarioId
       WHERE v.campaignId = ? ORDER BY v.visitedAt DESC, v.id DESC LIMIT ?`,
    )
    .all(campaignId, limit) as unknown as Array<{ scenarioId: string; name: string; visitedAt: string; archivedAt: string | null }>
  return rows.map((row) => ({ scenarioId: String(row.scenarioId), name: String(row.name), visitedAt: String(row.visitedAt), archived: row.archivedAt !== null }))
}

export interface TravelInput {
  characterId: string
  toScenarioId: string
  // Posição no destino. Sem ela, a primeira casa livre e transitável.
  x?: number
  y?: number
  // true: o personagem continua também no cenário de origem (ex.: NPC que fica). false: sai dele (protagonista).
  leaveBehind: boolean
  // true: o destino vira o cenário ativo ao chegar.
  activate: boolean
}

export type TravelResult =
  | { status: 'traveled'; characterId: string; presenceId: string; fromScenarioId: string; toScenarioId: string; leftBehind: boolean; activeScenarioId: string; token: { x: number; y: number } }
  | { status: 'no_active' }
  | { status: 'character_not_found' }
  | { status: 'not_in_active' }
  | { status: 'destination_not_found' }
  | { status: 'destination_archived' }
  | { status: 'same_scenario' }
  | { status: 'already_there' }
  | { status: 'out_of_bounds' }
  | { status: 'cell_occupied'; occupiedBy: string }
  | { status: 'cell_blocked'; label: string }
  | { status: 'map_full' }
  | { status: 'limit_reached' }
  | { status: 'no_simultaneous_copies' }

// Transfere a presença de um personagem do cenário ATIVO para outro cenário da mesma campanha, numa transação.
// Sem cópia indevida: com leaveBehind=false a presença muda de cenário (mesmo id); com true, nasce uma nova presença no
// destino e a de origem fica. A identidade do personagem nunca é duplicada.
export function travelCharacter(db: DatabaseSync, campaignId: string, input: TravelInput, now = new Date().toISOString()): TravelResult {
  return transaction(db, (): TravelResult => {
    const originId = activeScenarioId(db, campaignId)
    if (originId === null) return { status: 'no_active' }
    const character = db.prepare('SELECT id FROM tabletop_characters WHERE id = ? AND campaignId = ?').get(input.characterId, campaignId) as unknown as { id: string } | undefined
    if (!character) return { status: 'character_not_found' }
    const presence = db.prepare('SELECT id FROM tabletop_tokens WHERE scenarioId = ? AND characterId = ?').get(originId, input.characterId) as unknown as { id: string } | undefined
    if (!presence) return { status: 'not_in_active' }
    // Uma única presença atual por personagem. Deixar uma cópia no cenário de origem (leaveBehind) é recusado: quem não
    // se desloca simplesmente não é transferido. A transferência (leaveBehind=false) move a MESMA presença.
    if (input.leaveBehind) return { status: 'no_simultaneous_copies' }
    const destination = scenarioRow(db, campaignId, input.toScenarioId)
    if (!destination) return { status: 'destination_not_found' }
    if (destination.archivedAt !== null) return { status: 'destination_archived' }
    if (destination.id === originId) return { status: 'same_scenario' }
    const destState = stateOfTabletop(db, destination)
    if (destState.tokens.some((token) => token.characterId === input.characterId)) return { status: 'already_there' }
    if (destState.tokens.length >= TABLETOP_MAX_TOKENS) return { status: 'limit_reached' }
    let x = input.x
    let y = input.y
    if (x === undefined || y === undefined) {
      const blocked = new Set([...destState.tokens.map((t) => cellKey(t.x, t.y)), ...destState.cells.filter((c) => !c.walkable).map((c) => cellKey(c.x, c.y))])
      const free = firstPlaceableCell(destination.cols, destination.rows, blocked)
      if (free === null) return { status: 'map_full' }
      x = free.x
      y = free.y
    }
    if (!inBounds(x, y, destination.cols, destination.rows)) return { status: 'out_of_bounds' }
    const occupant = destState.tokens.find((t) => t.x === x && t.y === y)
    if (occupant) return { status: 'cell_occupied', occupiedBy: occupant.name }
    const cell: GridCell | undefined = destState.grid.get(cellKey(x, y))
    if (cell && !cell.walkable) return { status: 'cell_blocked', label: cellLabel(x, y) }
    let presenceId = presence.id
    if (input.leaveBehind) {
      presenceId = randomUUID()
      db.prepare('INSERT INTO tabletop_tokens (id, scenarioId, characterId, x, y, version, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, 1, ?, ?)').run(presenceId, destination.id, input.characterId, x, y, now, now)
    } else {
      db.prepare('UPDATE tabletop_tokens SET scenarioId = ?, x = ?, y = ?, version = version + 1, updatedAt = ? WHERE id = ?').run(destination.id, x, y, now, presence.id)
    }
    const destinationId = destination.id as string
    let activeNow = originId
    if (input.activate) {
      db.prepare('UPDATE tabletops SET active = 0 WHERE campaignId = ? AND active = 1').run(campaignId)
      db.prepare('UPDATE tabletops SET active = 1 WHERE id = ? AND campaignId = ?').run(destinationId, campaignId)
      recordVisit(db, campaignId, destinationId, now)
      activeNow = destinationId
    }
    return { status: 'traveled', characterId: input.characterId, presenceId, fromScenarioId: originId, toScenarioId: destinationId, leftBehind: input.leaveBehind, activeScenarioId: activeNow, token: { x, y } }
  })
}

// ---------------------------------------------------------------- Arte do cenário

export interface ArtMeta {
  relativePath: string
  mimeType: string
  byteSize: number
  sha256: string
  pixelWidth: number
  pixelHeight: number
}

export type SaveArtResult = { status: 'saved'; art: ArtView; previousPath: string | null } | { status: 'not_found' }

// Alinhamento padrão: a arte cobre a largura do mapa ((colunas + linhas) casas isométricas) e começa na ponta esquerda do losango.
export function defaultArtAlignment(scenario: { cols: number; rows: number }, pixelWidth: number): { originX: number; originY: number; scale: number } {
  const mapWidthUnits = (scenario.cols + scenario.rows) * UNIT_PER_CELL_SIDE
  return { originX: -(scenario.rows * UNIT_PER_CELL_SIDE), originY: 0, scale: Math.min(ART_SCALE_MAX, Math.max(0.01, mapWidthUnits / pixelWidth)) }
}

export interface SaveArtOptions {
  // Geração e upload: a imagem nova volta ao alinhamento padrão da sua largura, porque o alinhamento anterior era de outra
  // imagem. Só a opção explícita recalcula; quem não passa a opção mantém o alinhamento escolhido.
  recalculateAlignment?: boolean
}

// Grava (ou troca) a arte. Na primeira vez, a arte cobre o mapa inteiro. Trocas mantêm o alinhamento escolhido,
// salvo quando options.recalculateAlignment pede o padrão para a imagem nova (geração e upload).
export function saveArt(db: DatabaseSync, campaignId: string, scenarioId: string, meta: ArtMeta, now = new Date().toISOString(), options: SaveArtOptions = {}): SaveArtResult {
  return transaction(db, (): SaveArtResult => {
    const scenario = scenarioRow(db, campaignId, scenarioId)
    if (!scenario) return { status: 'not_found' }
    const previous = artRowOf(db, scenarioId)
    if (previous && options.recalculateAlignment === true) {
      const alignment = defaultArtAlignment(scenario, meta.pixelWidth)
      db.prepare('UPDATE tabletop_scenario_art SET relativePath = ?, mimeType = ?, byteSize = ?, sha256 = ?, pixelWidth = ?, pixelHeight = ?, originX = ?, originY = ?, scale = ?, version = version + 1, updatedAt = ? WHERE scenarioId = ?').run(
        meta.relativePath,
        meta.mimeType,
        meta.byteSize,
        meta.sha256,
        meta.pixelWidth,
        meta.pixelHeight,
        alignment.originX,
        alignment.originY,
        alignment.scale,
        now,
        scenarioId,
      )
    } else if (previous) {
      db.prepare('UPDATE tabletop_scenario_art SET relativePath = ?, mimeType = ?, byteSize = ?, sha256 = ?, pixelWidth = ?, pixelHeight = ?, version = version + 1, updatedAt = ? WHERE scenarioId = ?').run(
        meta.relativePath,
        meta.mimeType,
        meta.byteSize,
        meta.sha256,
        meta.pixelWidth,
        meta.pixelHeight,
        now,
        scenarioId,
      )
    } else {
      const alignment = defaultArtAlignment(scenario, meta.pixelWidth)
      db.prepare(
        `INSERT INTO tabletop_scenario_art (scenarioId, relativePath, mimeType, byteSize, sha256, pixelWidth, pixelHeight, originX, originY, scale, opacity, visible, version, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0.85, 1, 1, ?)`,
      ).run(scenarioId, meta.relativePath, meta.mimeType, meta.byteSize, meta.sha256, meta.pixelWidth, meta.pixelHeight, alignment.originX, alignment.originY, alignment.scale, now)
    }
    const art = artRowOf(db, scenarioId) as ArtRow
    return { status: 'saved', art: artViewOf(campaignId, scenarioId, art), previousPath: previous && previous.relativePath !== meta.relativePath ? previous.relativePath : null }
  })
}

export interface ArtAlignmentPatch {
  originX?: number
  originY?: number
  scale?: number
  opacity?: number
  visible?: boolean
}

export type ArtAlignmentResult =
  | { status: 'saved'; art: ArtView }
  | { status: 'not_found' }
  | { status: 'no_art' }
  | { status: 'conflict'; currentVersion: number }
  | { status: 'invalid'; reason: string }

// Alinhamento da arte: origem (em unidades do mapa), escala, opacidade e visibilidade. Não toca em células nem presenças.
export function updateArtAlignment(db: DatabaseSync, campaignId: string, scenarioId: string, expectedVersion: number, patch: ArtAlignmentPatch, now = new Date().toISOString()): ArtAlignmentResult {
  if (patch.originX !== undefined && (!Number.isFinite(patch.originX) || Math.abs(patch.originX) > ART_OFFSET_MAX)) return { status: 'invalid', reason: 'Deslocamento horizontal fora do limite.' }
  if (patch.originY !== undefined && (!Number.isFinite(patch.originY) || Math.abs(patch.originY) > ART_OFFSET_MAX)) return { status: 'invalid', reason: 'Deslocamento vertical fora do limite.' }
  if (patch.scale !== undefined && (!Number.isFinite(patch.scale) || patch.scale <= 0 || patch.scale > ART_SCALE_MAX)) return { status: 'invalid', reason: `A escala deve estar entre 0 e ${ART_SCALE_MAX}.` }
  if (patch.opacity !== undefined && (!Number.isFinite(patch.opacity) || patch.opacity < 0 || patch.opacity > 1)) return { status: 'invalid', reason: 'A opacidade vai de 0 a 1.' }
  return transaction(db, (): ArtAlignmentResult => {
    const scenario = scenarioRow(db, campaignId, scenarioId)
    if (!scenario) return { status: 'not_found' }
    const art = artRowOf(db, scenarioId)
    if (!art) return { status: 'no_art' }
    if (art.version !== expectedVersion) return { status: 'conflict', currentVersion: art.version }
    const next = {
      originX: patch.originX ?? art.originX,
      originY: patch.originY ?? art.originY,
      scale: patch.scale ?? art.scale,
      opacity: patch.opacity ?? art.opacity,
      visible: patch.visible ?? art.visible,
    }
    db.prepare('UPDATE tabletop_scenario_art SET originX = ?, originY = ?, scale = ?, opacity = ?, visible = ?, version = version + 1, updatedAt = ? WHERE scenarioId = ?').run(
      next.originX,
      next.originY,
      next.scale,
      next.opacity,
      next.visible ? 1 : 0,
      now,
      scenarioId,
    )
    return { status: 'saved', art: artViewOf(campaignId, scenarioId, artRowOf(db, scenarioId) as ArtRow) }
  })
}

export function removeArt(db: DatabaseSync, campaignId: string, scenarioId: string): { status: 'removed'; relativePath: string } | { status: 'not_found' } | { status: 'no_art' } {
  return transaction(db, () => {
    if (!scenarioRow(db, campaignId, scenarioId)) return { status: 'not_found' as const }
    const art = artRowOf(db, scenarioId)
    if (!art) return { status: 'no_art' as const }
    db.prepare('DELETE FROM tabletop_scenario_art WHERE scenarioId = ?').run(scenarioId)
    return { status: 'removed' as const, relativePath: art.relativePath }
  })
}

export function getArt(db: DatabaseSync, campaignId: string, scenarioId: string): ArtRow | null {
  if (!scenarioRow(db, campaignId, scenarioId)) return null
  return artRowOf(db, scenarioId)
}

// Caminho de arte para o hash/SHA-256 do conteúdo (identifica o arquivo gravado).
export function sha256Of(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

// ---------------------------------------------------------------- Metadados visuais (reservados, sem geração)

export function setScenarioVisualPrompt(db: DatabaseSync, campaignId: string, scenarioId: string, prompt: string, now = new Date().toISOString()): { status: 'saved'; prompt: string } | { status: 'not_found' } | { status: 'invalid'; reason: string } {
  if (prompt.length > VISUAL_PROMPT_MAX) return { status: 'invalid', reason: `O prompt passa de ${VISUAL_PROMPT_MAX} caracteres.` }
  return transaction(db, () => {
    if (!scenarioRow(db, campaignId, scenarioId)) return { status: 'not_found' as const }
    db.prepare(
      `INSERT INTO tabletop_scenario_visual (scenarioId, prompt, imageProvider, imageModel, updatedAt) VALUES (?, ?, NULL, NULL, ?)
       ON CONFLICT (scenarioId) DO UPDATE SET prompt = excluded.prompt, updatedAt = excluded.updatedAt`,
    ).run(scenarioId, prompt, now)
    return { status: 'saved' as const, prompt }
  })
}

// Prompts-mestres da campanha (Fase 5). Três campos independentes: mapa, token e Snapshot. Persistem por campanha.
// Até a migração 0015 só existe masterPrompt (que passa a valer para o mapa); as outras colunas chegam com ela.
export const MASTER_PROMPT_KINDS = ['map', 'token', 'snapshot'] as const
export type MasterPromptKind = (typeof MASTER_PROMPT_KINDS)[number]

export interface CampaignVisualSettings {
  mapPrompt: string
  tokenPrompt: string
  snapshotPrompt: string
  imageProvider: string | null
  imageModel: string | null
}

// A tabela já tem as colunas da 0015? Sem elas, a campanha não pode salvar os prompts de token e Snapshot.
export function hasCampaignVisualPromptColumns(db: DatabaseSync): boolean {
  const columns = db.prepare('PRAGMA table_info(tabletop_campaign_visual)').all() as unknown as Array<{ name: string }>
  const names = new Set(columns.map((column) => column.name))
  return names.has('tokenPrompt') && names.has('snapshotPrompt')
}

export function getCampaignVisual(db: DatabaseSync, campaignId: string): CampaignVisualSettings & { masterPrompt: string } {
  const hasNew = hasCampaignVisualPromptColumns(db)
  const row = db
    .prepare(
      hasNew
        ? 'SELECT masterPrompt, tokenPrompt, snapshotPrompt, imageProvider, imageModel FROM tabletop_campaign_visual WHERE campaignId = ?'
        : 'SELECT masterPrompt, imageProvider, imageModel FROM tabletop_campaign_visual WHERE campaignId = ?',
    )
    .get(campaignId) as unknown as
    | { masterPrompt: string; tokenPrompt?: string; snapshotPrompt?: string; imageProvider: string | null; imageModel: string | null }
    | undefined
  const mapPrompt = row ? String(row.masterPrompt) : ''
  return {
    mapPrompt,
    masterPrompt: mapPrompt,
    tokenPrompt: row?.tokenPrompt !== undefined ? String(row.tokenPrompt) : '',
    snapshotPrompt: row?.snapshotPrompt !== undefined ? String(row.snapshotPrompt) : '',
    imageProvider: row?.imageProvider ?? null,
    imageModel: row?.imageModel ?? null,
  }
}

// Grava só os campos informados. Acima do limite, RECUSA (nunca corta). Campos ausentes mantêm o valor atual.
export function setCampaignVisual(
  db: DatabaseSync,
  campaignId: string,
  patch: Partial<Record<MasterPromptKind, string>> & { masterPrompt?: string },
  now = new Date().toISOString(),
): { status: 'saved' } | { status: 'invalid'; reason: string } {
  const mapPrompt = patch.map ?? patch.masterPrompt
  const entries: Array<[MasterPromptKind, string | undefined]> = [
    ['map', mapPrompt],
    ['token', patch.token],
    ['snapshot', patch.snapshot],
  ]
  const labels: Record<MasterPromptKind, string> = { map: 'do mapa', token: 'de tokens', snapshot: 'de Snapshots' }
  for (const [kind, value] of entries) {
    if (value !== undefined && value.length > MASTER_PROMPT_MAX) {
      return { status: 'invalid', reason: `O prompt-mestre ${labels[kind]} passa de ${MASTER_PROMPT_MAX} caracteres. Encurte o texto; nada foi cortado.` }
    }
  }
  if (!hasCampaignVisualPromptColumns(db)) {
    if (patch.token !== undefined || patch.snapshot !== undefined) return { status: 'invalid', reason: 'Os prompts de tokens e de Snapshots dependem da migração 0015, ainda não aplicada.' }
  }
  const current = getCampaignVisual(db, campaignId)
  const next = {
    map: mapPrompt ?? current.mapPrompt,
    token: patch.token ?? current.tokenPrompt,
    snapshot: patch.snapshot ?? current.snapshotPrompt,
  }
  if (hasCampaignVisualPromptColumns(db)) {
    db.prepare(
      `INSERT INTO tabletop_campaign_visual (campaignId, masterPrompt, tokenPrompt, snapshotPrompt, imageProvider, imageModel, updatedAt) VALUES (?, ?, ?, ?, NULL, NULL, ?)
       ON CONFLICT (campaignId) DO UPDATE SET masterPrompt = excluded.masterPrompt, tokenPrompt = excluded.tokenPrompt, snapshotPrompt = excluded.snapshotPrompt, updatedAt = excluded.updatedAt`,
    ).run(campaignId, next.map, next.token, next.snapshot, now)
  } else {
    db.prepare(
      `INSERT INTO tabletop_campaign_visual (campaignId, masterPrompt, imageProvider, imageModel, updatedAt) VALUES (?, ?, NULL, NULL, ?)
       ON CONFLICT (campaignId) DO UPDATE SET masterPrompt = excluded.masterPrompt, updatedAt = excluded.updatedAt`,
    ).run(campaignId, next.map, now)
  }
  return { status: 'saved' }
}

// ---------------------------------------------------------------- Narrador

// Linhas de contexto para o narrador: cenário ativo (com escala e dimensões) e uma lista CURTA dos outros cenários,
// para ele reconhecer um local já existente antes de sugerir outro. Nunca inclui mapas nem células.
export function narratorScenarioLines(db: DatabaseSync, campaignId: string): string[] | null {
  const activeId = activeScenarioId(db, campaignId)
  if (activeId === null) return null
  const active = scenarioRow(db, campaignId, activeId)
  if (!active) return null
  const view = scenarioView(db, active)
  const others = allScenarios(db, campaignId)
    .filter((record) => record.id !== activeId && record.archivedAt === null)
    .map((record) => scenarioView(db, record))
    .sort((a, b) => (b.lastVisitedAt ?? '').localeCompare(a.lastVisitedAt ?? '') || a.name.localeCompare(b.name, 'pt-BR'))
    .slice(0, 8)
  const lines = [
    `Cenário ativo: ${view.name} (${view.environmentLabel.toLowerCase()}).`,
    view.narrativeLocation ? `Local narrativo: ${view.narrativeLocation}.` : '',
    view.description ? `Descrição: ${view.description.slice(0, 600)}` : '',
    `Dimensões: ${view.cols}×${view.rows} casas; cada casa representa ${view.metersPerCell} m (área de ${view.widthMeters} m × ${view.heightMeters} m).`,
    view.art ? 'Há uma imagem de apoio para este cenário (a arte não altera as regras de movimento nem de visão).' : '',
  ].filter((line) => line !== '')
  if (others.length > 0) {
    lines.push('Outros cenários desta campanha (não estão ativos; antes de sugerir um local novo, confira se já existe um destes):')
    for (const other of others) {
      const visit = other.lastVisitedAt ? `, última visita ${other.lastVisitedAt.slice(0, 10)}` : ''
      lines.push(`- ${other.name} (${other.environmentLabel.toLowerCase()}${other.narrativeLocation ? `, ${other.narrativeLocation}` : ''}${visit}).`)
    }
  }
  lines.push('Só o jogador troca de cenário. Não mude de cenário nem leve personagens para outro local por conta própria.')
  return lines
}

