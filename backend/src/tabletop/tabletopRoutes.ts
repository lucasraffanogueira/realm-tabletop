// Rotas do Tabletop.
//   GET    /campaigns/:id/tabletop                       mapa, tokens e grade efetiva (terreno de cada célula)
//   PUT    /campaigns/:id/tabletop/map                   título, desenho, tamanho e regra diagonal (versão obrigatória)
//   PUT    /campaigns/:id/tabletop/cells                 edita terreno em lote (versão obrigatória)
//   POST   /campaigns/:id/tabletop/tokens                cria token (posição opcional; célula bloqueada é recusada)
//   PATCH  /campaigns/:id/tabletop/tokens/:tokenId       nome, tipo, cor, ícone, vínculo, deslocamento
//   POST   /campaigns/:id/tabletop/tokens/:tokenId/move  move VALIDADO (caminho, terreno, ocupação, deslocamento)
//   DELETE /campaigns/:id/tabletop/tokens/:tokenId       remove o token
//   GET    /campaigns/:id/tabletop/route                 caminho, custo e validade entre duas células (sem gravar)
//   GET    /campaigns/:id/tabletop/reach                 células alcançáveis de um token dentro do deslocamento
//   GET    /campaigns/:id/tabletop/los                   linha de visão, cobertura e distâncias entre duas células
//   GET    /campaigns/:id/tabletop/summary               resumo tático em texto (base para o narrador e a IA)
// Sem a migração 0013 (ou 0012), as rotas respondem 409 com code "tabletop_migration_pending" e nada é criado.
import { existsSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { isValidCampaignId } from '../campaignInput.js'
import { campaignExists } from '../db/campaignRepository.js'
import { openDatabase } from '../db/connection.js'
import {
  type CellChange,
  createToken,
  deleteToken,
  getTabletopState,
  hasTabletopTables,
  moveTokenChecked,
  movementContextFor,
  saveTabletopMap,
  setCells,
  type NewTokenInput,
  type TabletopState,
  type TokenPatch,
  updateToken,
} from '../db/tabletopRepository.js'
import { isDiagonalRule, explore, validateMove, type MovementContext } from './movement.js'
import { COVER_LABEL, isCoverLevel, isTerrainType, TERRAIN_LABEL, type CoverLevel, type TerrainType, isValidMoveCost, ELEVATION_MAX, CELL_LABEL_MAX, BULK_CELLS_MAX, MOVE_COST_MAX } from './terrain.js'
import { sight } from './sight.js'
import {
  TABLETOP_MAX_SIDE,
  TABLETOP_MIN_SIDE,
  cellLabel,
  distanceOrthogonal,
  distanceWithDiagonals,
  inBounds,
  isPreset,
  isTokenKind,
  parseCellLabel,
  summarizeTabletop,
} from './tabletopGrid.js'

const MSG_DB = 'O banco de dados não está disponível.'
const MSG_ERROR = 'Não foi possível concluir a operação do Tabletop. Nada foi alterado.'
const MSG_PENDING = 'O Tabletop ainda não está disponível neste banco (migração 0013 pendente). Nada foi alterado.'
const MSG_NO_CAMPAIGN = 'Campanha não encontrada.'
const MSG_NO_TOKEN = 'Token não encontrado nesta campanha.'
const MSG_CONFLICT = 'O mapa ou o token foi alterado em outra operação. Recarregue o Tabletop e tente de novo.'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
const BODY_LIMIT = 256 * 1024
const SPEED_MAX = 200

type Params = { campaignId: string }
type TokenParams = Params & { tokenId: string }
type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }

const asObject = (body: unknown): Record<string, unknown> | null => (typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null)
const isInt = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value)

function parseName(value: unknown, label: string, max: number): Parsed<string> {
  if (typeof value !== 'string') return { ok: false, error: `${label} deve ser texto.` }
  const text = value.trim()
  if (text.length === 0) return { ok: false, error: `${label} não pode ser vazio.` }
  if (Array.from(text).length > max) return { ok: false, error: `${label} deve ter no máximo ${max} caracteres.` }
  if (LONE_SURROGATE.test(text) || /[\u0000-\u001f\u007f]/.test(text)) return { ok: false, error: `${label} tem caracteres inválidos.` }
  return { ok: true, value: text }
}

function parseColor(value: unknown): Parsed<string | null> {
  if (value === null || value === undefined || value === '') return { ok: true, value: null }
  if (typeof value !== 'string' || !HEX.test(value)) return { ok: false, error: 'A cor deve ser hexadecimal, como #E0B25A.' }
  return { ok: true, value: value.toUpperCase() }
}

function parseIcon(value: unknown): Parsed<string> {
  if (value === undefined || value === null) return { ok: true, value: '' }
  if (typeof value !== 'string') return { ok: false, error: 'O ícone deve ser texto.' }
  const text = value.trim()
  if (Array.from(text).length > 4) return { ok: false, error: 'O ícone deve ter no máximo 4 caracteres.' }
  if (LONE_SURROGATE.test(text) || /[\u0000-\u001f\u007f]/.test(text)) return { ok: false, error: 'O ícone tem caracteres inválidos.' }
  return { ok: true, value: text }
}

function parseNpcId(value: unknown): Parsed<string | null> {
  if (value === null || value === undefined || value === '') return { ok: true, value: null }
  if (typeof value !== 'string' || !UUID.test(value)) return { ok: false, error: 'O vínculo com a ficha de NPC é inválido.' }
  return { ok: true, value: value.toLowerCase() }
}

function parseSpeed(value: unknown): Parsed<number | null> {
  if (value === null || value === undefined || value === '') return { ok: true, value: null }
  if (!isInt(value) || value < 0 || value > SPEED_MAX) return { ok: false, error: `O deslocamento deve ser um número inteiro de 0 a ${SPEED_MAX} (ou vazio, sem limite).` }
  return { ok: true, value }
}

// Posição por x,y ou por célula ("C4"). Ausente: { }.
function parsePosition(data: Record<string, unknown>): Parsed<{ x?: number; y?: number }> {
  if (data.cell !== undefined) {
    if (typeof data.cell !== 'string') return { ok: false, error: 'A célula deve ser texto, como C4.' }
    const parsed = parseCellLabel(data.cell)
    if (!parsed) return { ok: false, error: 'Célula inválida. Use letra e número, como C4.' }
    return { ok: true, value: parsed }
  }
  if (data.x === undefined && data.y === undefined) return { ok: true, value: {} }
  if (!isInt(data.x) || !isInt(data.y)) return { ok: false, error: 'Informe x e y como números inteiros.' }
  return { ok: true, value: { x: data.x, y: data.y } }
}

function checkKeys(data: Record<string, unknown>, allowed: string[]): string | null {
  const bad = Object.keys(data).find((key) => !allowed.includes(key))
  return bad ? `Campo não permitido: ${bad.slice(0, 40)}.` : null
}

const cellJson = (cell: { x: number; y: number }) => cellLabel(cell.x, cell.y)

// Célula de texto ("C4") ou pares x/y da query string.
function queryCell(query: Record<string, unknown>, label: string, xKey: string, yKey: string): Parsed<{ x: number; y: number }> {
  const raw = query[label]
  if (typeof raw === 'string' && raw.length > 0) {
    const parsed = parseCellLabel(raw)
    return parsed ? { ok: true, value: parsed } : { ok: false, error: `Célula "${raw.slice(0, 20)}" inválida. Use letra e número, como C4.` }
  }
  const x = Number(query[xKey])
  const y = Number(query[yKey])
  if (query[xKey] !== undefined && query[yKey] !== undefined && Number.isSafeInteger(x) && Number.isSafeInteger(y)) return { ok: true, value: { x, y } }
  return { ok: false, error: `Informe a célula ${label === 'from' ? 'de origem' : 'de destino'} (ex.: ${label}=C4).` }
}

// Distância percorrível entre duas células, ignorando ocupação e deslocamento (só terreno e paredes).
function travelCost(state: TabletopState, from: { x: number; y: number }, to: { x: number; y: number }): number | null {
  const ctx: MovementContext = { ...movementContextFor(state, null), occupied: new Set() }
  return explore(ctx, from).costTo(to.x, to.y)
}

export function registerTabletopRoutes(app: FastifyInstance, databasePath: string): void {
  // Abre o banco, valida campanha e migração, executa e fecha. Exceções viram 500 sem detalhes técnicos.
  async function withTabletop(
    request: { log: { error: (o: unknown, m: string) => void } },
    reply: FastifyReply,
    campaignId: string,
    work: (db: DatabaseSync, id: string) => unknown,
  ): Promise<unknown> {
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
    if (!existsSync(databasePath)) return reply.code(503).send({ error: MSG_DB })
    let db: DatabaseSync | null = null
    try {
      db = openDatabase(databasePath)
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_NO_CAMPAIGN })
      if (!hasTabletopTables(db)) return reply.code(409).send({ error: MSG_PENDING, code: 'tabletop_migration_pending' })
      return work(db, id)
    } catch (error) {
      request.log.error({ err: error }, 'Falha no Tabletop')
      return reply.code(500).send({ error: MSG_ERROR })
    } finally {
      db?.close()
    }
  }

  const checkTokenId = (reply: FastifyReply, value: string): string | null => {
    if (!UUID.test(value)) {
      void reply.code(400).send({ error: 'Identificador de token inválido.' })
      return null
    }
    return value.toLowerCase()
  }

  const cellsView = (state: TabletopState) =>
    state.cells.map((c) => ({ x: c.x, y: c.y, cell: cellLabel(c.x, c.y), terrain: c.terrain, walkable: c.walkable, moveCost: c.moveCost, blocksSight: c.blocksSight, cover: c.cover, elevation: c.elevation, label: c.label, variant: c.variant, overridden: c.overridden }))

  app.get<{ Params: Params }>('/campaigns/:campaignId/tabletop', async (request, reply) =>
    withTabletop(request, reply, request.params.campaignId, (db, id) => {
      const state = getTabletopState(db, id)
      return { tabletop: state.tabletop, tokens: state.tokens, cells: cellsView(state) }
    }),
  )

  app.get<{ Params: Params }>('/campaigns/:campaignId/tabletop/summary', async (request, reply) =>
    withTabletop(request, reply, request.params.campaignId, (db, id) => {
      const state = getTabletopState(db, id)
      return summarizeTabletop(state.tabletop, state.tokens, { cells: state.cells, rule: state.tabletop.diagonalRule })
    }),
  )

  app.put<{ Params: Params }>('/campaigns/:campaignId/tabletop/map', { bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const data = asObject(request.body)
    if (!data) return reply.code(400).send({ error: 'Envie um objeto JSON com o mapa.' })
    const bad = checkKeys(data, ['title', 'preset', 'cols', 'rows', 'expectedVersion', 'diagonalRule'])
    if (bad) return reply.code(400).send({ error: bad })
    const title = parseName(data.title, 'O título do mapa', 120)
    if (!title.ok) return reply.code(400).send({ error: title.error })
    if (!isPreset(data.preset)) return reply.code(400).send({ error: 'Mapa desconhecido. Escolha um dos mapas disponíveis.' })
    if (!isInt(data.cols) || !isInt(data.rows) || data.cols < TABLETOP_MIN_SIDE || data.rows < TABLETOP_MIN_SIDE || data.cols > TABLETOP_MAX_SIDE || data.rows > TABLETOP_MAX_SIDE) {
      return reply.code(400).send({ error: `O mapa deve ter entre ${TABLETOP_MIN_SIDE} e ${TABLETOP_MAX_SIDE} casas por lado.` })
    }
    if (data.diagonalRule !== undefined && !isDiagonalRule(data.diagonalRule)) return reply.code(400).send({ error: 'Regra diagonal inválida. Use none, uniform ou alternating.' })
    if (!isInt(data.expectedVersion) || data.expectedVersion < 0) return reply.code(400).send({ error: 'Informe expectedVersion (0 para o mapa ainda não gravado).' })
    const input = { title: title.value, preset: data.preset, cols: data.cols, rows: data.rows, expectedVersion: data.expectedVersion, diagonalRule: data.diagonalRule }
    return withTabletop(request, reply, request.params.campaignId, (db, id) => {
      const result = saveTabletopMap(db, id, input)
      if (result.status === 'conflict') return reply.code(409).send({ error: MSG_CONFLICT, code: 'version_conflict', currentVersion: result.currentVersion })
      if (result.status === 'tokens_outside') return reply.code(409).send({ error: `Estes tokens ficariam fora do mapa menor: ${result.names.join(', ')}. Mova-os antes.`, code: 'tokens_outside' })
      if (result.status === 'cells_outside') return reply.code(409).send({ error: `Estas células editadas ficariam fora do mapa menor: ${result.labels.slice(0, 12).join(', ')}. Restaure-as antes.`, code: 'cells_outside' })
      return reply.code(200).send({ tabletop: result.tabletop })
    })
  })

  app.put<{ Params: Params }>('/campaigns/:campaignId/tabletop/cells', { bodyLimit: 512 * 1024 }, async (request, reply) => {
    const data = asObject(request.body)
    if (!data) return reply.code(400).send({ error: 'Envie um objeto JSON com as células.' })
    const bad = checkKeys(data, ['expectedVersion', 'cells'])
    if (bad) return reply.code(400).send({ error: bad })
    if (!isInt(data.expectedVersion) || data.expectedVersion < 0) return reply.code(400).send({ error: 'Informe expectedVersion (a versão atual do mapa).' })
    if (!Array.isArray(data.cells) || data.cells.length === 0) return reply.code(400).send({ error: 'Envie ao menos uma célula em "cells".' })
    if (data.cells.length > BULK_CELLS_MAX) return reply.code(400).send({ error: `No máximo ${BULK_CELLS_MAX} células por vez.` })
    const changes: CellChange[] = []
    for (const raw of data.cells) {
      const c = asObject(raw)
      if (!c) return reply.code(400).send({ error: 'Cada célula deve ser um objeto.' })
      const cbad = checkKeys(c, ['cell', 'x', 'y', 'reset', 'terrain', 'walkable', 'moveCost', 'blocksSight', 'cover', 'elevation', 'label'])
      if (cbad) return reply.code(400).send({ error: cbad })
      const position = parsePosition(c)
      if (!position.ok || position.value.x === undefined || position.value.y === undefined) return reply.code(400).send({ error: 'Cada célula precisa de posição (cell, ou x e y).' })
      const change: CellChange = { x: position.value.x, y: position.value.y }
      if (c.reset !== undefined) {
        if (typeof c.reset !== 'boolean') return reply.code(400).send({ error: 'reset deve ser verdadeiro ou falso.' })
        change.reset = c.reset
      }
      if (c.terrain !== undefined) {
        if (!isTerrainType(c.terrain)) return reply.code(400).send({ error: 'Tipo de terreno desconhecido.' })
        change.terrain = c.terrain as TerrainType
      }
      if (c.walkable !== undefined) {
        if (typeof c.walkable !== 'boolean') return reply.code(400).send({ error: 'walkable deve ser verdadeiro ou falso.' })
        change.walkable = c.walkable
      }
      if (c.blocksSight !== undefined) {
        if (typeof c.blocksSight !== 'boolean') return reply.code(400).send({ error: 'blocksSight deve ser verdadeiro ou falso.' })
        change.blocksSight = c.blocksSight
      }
      if (c.moveCost !== undefined) {
        if (!isValidMoveCost(c.moveCost)) return reply.code(400).send({ error: `O custo de movimento deve ser de 1 a ${MOVE_COST_MAX}.` })
        change.moveCost = c.moveCost
      }
      if (c.cover !== undefined) {
        if (!isCoverLevel(c.cover)) return reply.code(400).send({ error: 'Cobertura desconhecida. Use none, half, three_quarters ou full.' })
        change.cover = c.cover as CoverLevel
      }
      if (c.elevation !== undefined) {
        if (!isInt(c.elevation) || c.elevation < 0 || c.elevation > ELEVATION_MAX) return reply.code(400).send({ error: `A altura deve ser de 0 a ${ELEVATION_MAX}.` })
        change.elevation = c.elevation
      }
      if (c.label !== undefined) {
        if (typeof c.label !== 'string' || Array.from(c.label).length > CELL_LABEL_MAX || LONE_SURROGATE.test(c.label)) return reply.code(400).send({ error: `O nome da célula deve ser texto de até ${CELL_LABEL_MAX} caracteres.` })
        change.label = c.label
      }
      changes.push(change)
    }
    return withTabletop(request, reply, request.params.campaignId, (db, id) => {
      const result = setCells(db, id, data.expectedVersion as number, changes)
      if (result.status === 'conflict') return reply.code(409).send({ error: MSG_CONFLICT, code: 'version_conflict', currentVersion: result.currentVersion })
      if (result.status === 'invalid') return reply.code(400).send({ error: result.reason, code: 'invalid_cells' })
      return reply.code(200).send({ tabletop: result.tabletop, changed: result.changed })
    })
  })

  app.post<{ Params: Params }>('/campaigns/:campaignId/tabletop/tokens', { bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const data = asObject(request.body)
    if (!data) return reply.code(400).send({ error: 'Envie um objeto JSON com o token.' })
    const bad = checkKeys(data, ['name', 'kind', 'x', 'y', 'cell', 'color', 'icon', 'npcCardId', 'speed', 'characterId'])
    if (bad) return reply.code(400).send({ error: bad })
    // characterId: coloca um personagem JÁ existente da campanha no mapa ativo (sem criar outro).
    if (data.characterId !== undefined && data.characterId !== null && (typeof data.characterId !== 'string' || !UUID.test(data.characterId))) {
      return reply.code(400).send({ error: 'Identificador de personagem inválido.' })
    }
    const characterId = typeof data.characterId === 'string' ? data.characterId.toLowerCase() : null
    const name = parseName(data.name, 'O nome do token', 120)
    if (!name.ok) return reply.code(400).send({ error: name.error })
    if (!isTokenKind(data.kind)) return reply.code(400).send({ error: 'Tipo inválido. Use player, npc, enemy ou marker.' })
    const color = parseColor(data.color)
    if (!color.ok) return reply.code(400).send({ error: color.error })
    const icon = parseIcon(data.icon)
    if (!icon.ok) return reply.code(400).send({ error: icon.error })
    const npc = parseNpcId(data.npcCardId)
    if (!npc.ok) return reply.code(400).send({ error: npc.error })
    const speed = parseSpeed(data.speed)
    if (!speed.ok) return reply.code(400).send({ error: speed.error })
    const position = parsePosition(data)
    if (!position.ok) return reply.code(400).send({ error: position.error })
    const input: NewTokenInput = { name: name.value, kind: data.kind, color: color.value, icon: icon.value, npcCardId: npc.value, speed: speed.value, characterId, ...position.value }
    return withTabletop(request, reply, request.params.campaignId, (db, id) => {
      const result = createToken(db, id, input)
      if (result.status === 'character_not_found') return reply.code(404).send({ error: 'Personagem não encontrado nesta campanha.', code: 'character_not_found' })
      if (result.status === 'character_present') return reply.code(409).send({ error: 'Este personagem já está neste mapa.', code: 'character_present' })
      if (result.status === 'character_elsewhere') return reply.code(409).send({ error: 'Este personagem já está em outro cenário. Transfira-o em vez de criar outra presença.', code: 'character_elsewhere' })
      if (result.status === 'out_of_bounds') return reply.code(400).send({ error: 'Essa célula fica fora do mapa.', code: 'out_of_bounds' })
      if (result.status === 'cell_occupied') return reply.code(409).send({ error: `Essa célula já está ocupada por ${result.occupiedBy}.`, code: 'cell_occupied' })
      if (result.status === 'cell_blocked') return reply.code(409).send({ error: `A célula ${result.label} é bloqueada (${TERRAIN_LABEL[result.terrain].toLowerCase()}). Escolha outra.`, code: 'cell_blocked' })
      if (result.status === 'map_full') return reply.code(409).send({ error: 'Não há célula livre e transitável no mapa.', code: 'map_full' })
      if (result.status === 'limit_reached') return reply.code(409).send({ error: 'O mapa já tem o máximo de tokens (100).', code: 'limit_reached' })
      if (result.status === 'npc_not_found') return reply.code(404).send({ error: 'Ficha de NPC não encontrada nesta campanha.', code: 'npc_not_found' })
      return reply.code(201).send({ token: result.token, tabletop: result.tabletop })
    })
  })

  app.patch<{ Params: TokenParams }>('/campaigns/:campaignId/tabletop/tokens/:tokenId', { bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const tid = checkTokenId(reply, request.params.tokenId)
    if (tid === null) return reply
    const data = asObject(request.body)
    if (!data) return reply.code(400).send({ error: 'Envie um objeto JSON.' })
    const bad = checkKeys(data, ['version', 'name', 'kind', 'color', 'icon', 'npcCardId', 'speed'])
    if (bad) return reply.code(400).send({ error: bad })
    if (!isInt(data.version) || data.version < 1) return reply.code(400).send({ error: 'Informe a versão atual do token em "version".' })
    const patch: TokenPatch = {}
    if (data.name !== undefined) {
      const name = parseName(data.name, 'O nome do token', 120)
      if (!name.ok) return reply.code(400).send({ error: name.error })
      patch.name = name.value
    }
    if (data.kind !== undefined) {
      if (!isTokenKind(data.kind)) return reply.code(400).send({ error: 'Tipo inválido. Use player, npc, enemy ou marker.' })
      patch.kind = data.kind
    }
    if (data.color !== undefined) {
      const color = parseColor(data.color)
      if (!color.ok) return reply.code(400).send({ error: color.error })
      patch.color = color.value
    }
    if (data.icon !== undefined) {
      const icon = parseIcon(data.icon)
      if (!icon.ok) return reply.code(400).send({ error: icon.error })
      patch.icon = icon.value
    }
    if (data.npcCardId !== undefined) {
      const npc = parseNpcId(data.npcCardId)
      if (!npc.ok) return reply.code(400).send({ error: npc.error })
      patch.npcCardId = npc.value
    }
    if (data.speed !== undefined) {
      const speed = parseSpeed(data.speed)
      if (!speed.ok) return reply.code(400).send({ error: speed.error })
      patch.speed = speed.value
    }
    if (Object.keys(patch).length === 0) return reply.code(400).send({ error: 'Envie ao menos um campo para alterar.' })
    const version = data.version
    return withTabletop(request, reply, request.params.campaignId, (db, id) => {
      const result = updateToken(db, id, tid, version, patch)
      if (result.status === 'not_found') return reply.code(404).send({ error: MSG_NO_TOKEN })
      if (result.status === 'conflict') return reply.code(409).send({ error: MSG_CONFLICT, code: 'version_conflict', currentVersion: result.currentVersion })
      if (result.status === 'npc_not_found') return reply.code(404).send({ error: 'Ficha de NPC não encontrada nesta campanha.', code: 'npc_not_found' })
      return reply.code(200).send({ token: result.token, changed: result.status === 'updated' })
    })
  })

  // Movimento VALIDADO pelo servidor. A recusa traz o código e a mensagem (caminho, custo, ocupação ou deslocamento).
  app.post<{ Params: TokenParams }>('/campaigns/:campaignId/tabletop/tokens/:tokenId/move', { bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const tid = checkTokenId(reply, request.params.tokenId)
    if (tid === null) return reply
    const data = asObject(request.body)
    if (!data) return reply.code(400).send({ error: 'Envie um objeto JSON.' })
    const bad = checkKeys(data, ['version', 'x', 'y', 'cell'])
    if (bad) return reply.code(400).send({ error: bad })
    if (!isInt(data.version) || data.version < 1) return reply.code(400).send({ error: 'Informe a versão atual do token em "version".' })
    const position = parsePosition(data)
    if (!position.ok) return reply.code(400).send({ error: position.error })
    const { x, y } = position.value
    if (x === undefined || y === undefined) return reply.code(400).send({ error: 'Informe a célula de destino (x e y, ou cell).' })
    const version = data.version
    return withTabletop(request, reply, request.params.campaignId, (db, id) => {
      const result = moveTokenChecked(db, id, tid, version, { x, y })
      if (result.status === 'not_found') return reply.code(404).send({ error: MSG_NO_TOKEN })
      if (result.status === 'conflict') return reply.code(409).send({ error: MSG_CONFLICT, code: 'version_conflict', currentVersion: result.currentVersion })
      if (result.status === 'out_of_bounds') return reply.code(400).send({ error: 'Essa célula fica fora do mapa.', code: 'out_of_bounds' })
      if (result.status === 'rejected') {
        const status = result.verdict.code === 'destination_occupied' || result.verdict.code === 'no_route' || result.verdict.code === 'out_of_speed' || result.verdict.code === 'destination_blocked' ? 409 : 400
        return reply.code(status).send({ error: result.verdict.message, code: result.verdict.code, cost: result.verdict.cost, route: result.verdict.steps?.map((s) => ({ cell: cellJson(s), cost: s.cost })) ?? null })
      }
      return reply.code(200).send({
        token: result.token,
        moved: true,
        from: cellJson(result.from),
        route: { cost: result.verdict.cost, cells: result.verdict.steps?.map((s) => ({ cell: cellJson(s), cost: s.cost })) ?? [] },
      })
    })
  })

  app.delete<{ Params: TokenParams }>('/campaigns/:campaignId/tabletop/tokens/:tokenId', async (request, reply) => {
    const tid = checkTokenId(reply, request.params.tokenId)
    if (tid === null) return reply
    return withTabletop(request, reply, request.params.campaignId, (db, id) => {
      if (!deleteToken(db, id, tid)) return reply.code(404).send({ error: MSG_NO_TOKEN })
      return reply.code(204).send()
    })
  })

  // Caminho entre duas células (sem gravar). Com tokenId: origem é a célula do token, ocupação e deslocamento dele.
  app.get<{ Params: Params; Querystring: Record<string, unknown> }>('/campaigns/:campaignId/tabletop/route', async (request, reply) =>
    withTabletop(request, reply, request.params.campaignId, (db, id) => {
      const q = request.query
      const from = queryCell(q, 'from', 'fromX', 'fromY')
      const to = queryCell(q, 'to', 'toX', 'toY')
      if (!from.ok) return reply.code(400).send({ error: from.error })
      if (!to.ok) return reply.code(400).send({ error: to.error })
      const state = getTabletopState(db, id)
      let speed: number | null = null
      let tokenId: string | null = null
      const tokenParam = typeof q.tokenId === 'string' ? q.tokenId : ''
      if (tokenParam.length > 0) {
        if (!UUID.test(tokenParam)) return reply.code(400).send({ error: 'Identificador de token inválido.' })
        const token = state.tokens.find((t) => t.id === tokenParam.toLowerCase())
        if (!token) return reply.code(404).send({ error: MSG_NO_TOKEN })
        if (token.x !== from.value.x || token.y !== from.value.y) return reply.code(400).send({ error: `O token ${token.name} está em ${cellLabel(token.x, token.y)}, não em ${cellLabel(from.value.x, from.value.y)}.` })
        tokenId = token.id
        speed = token.speed
      }
      const ctx = movementContextFor(state, tokenId)
      const verdict = validateMove(ctx, from.value, to.value, speed)
      const geometric = distanceWithDiagonals(from.value.x, from.value.y, to.value.x, to.value.y)
      const straight = distanceOrthogonal(from.value.x, from.value.y, to.value.x, to.value.y)
      return {
        from: cellJson(from.value),
        to: cellJson(to.value),
        ok: verdict.ok,
        code: verdict.code,
        message: verdict.message,
        cost: verdict.cost,
        speed,
        withinSpeed: verdict.code === 'out_of_speed' ? false : verdict.ok ? true : null,
        steps: verdict.steps?.map((s) => ({ cell: cellJson(s), cost: s.cost })) ?? null,
        geometricDistance: geometric,
        straightDistance: straight,
        rule: state.tabletop.diagonalRule,
      }
    }),
  )

  // Células que um token alcança dentro do deslocamento (ou dentro de `budget`, quando informado).
  app.get<{ Params: Params; Querystring: Record<string, unknown> }>('/campaigns/:campaignId/tabletop/reach', async (request, reply) =>
    withTabletop(request, reply, request.params.campaignId, (db, id) => {
      const q = request.query
      const tokenParam = typeof q.tokenId === 'string' ? q.tokenId : ''
      if (!UUID.test(tokenParam)) return reply.code(400).send({ error: 'Informe o token (tokenId).' })
      const state = getTabletopState(db, id)
      const token = state.tokens.find((t) => t.id === tokenParam.toLowerCase())
      if (!token) return reply.code(404).send({ error: MSG_NO_TOKEN })
      let budget: number | null = token.speed
      if (q.budget !== undefined) {
        const parsed = Number(q.budget)
        if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 200) return reply.code(400).send({ error: 'O alcance deve ser um número inteiro de 0 a 200.' })
        budget = parsed
      }
      const reach = explore(movementContextFor(state, token.id), { x: token.x, y: token.y }).reachable(budget)
      return { tokenId: token.id, from: cellJson(token), budget, cells: reach.map((c) => ({ cell: cellJson(c), x: c.x, y: c.y, cost: c.cost })) }
    }),
  )

  // Linha de visão e cobertura entre duas células, com as três distâncias separadas.
  app.get<{ Params: Params; Querystring: Record<string, unknown> }>('/campaigns/:campaignId/tabletop/los', async (request, reply) =>
    withTabletop(request, reply, request.params.campaignId, (db, id) => {
      const q = request.query
      const from = queryCell(q, 'from', 'fromX', 'fromY')
      const to = queryCell(q, 'to', 'toX', 'toY')
      if (!from.ok) return reply.code(400).send({ error: from.error })
      if (!to.ok) return reply.code(400).send({ error: to.error })
      const state = getTabletopState(db, id)
      if (!inBounds(from.value.x, from.value.y, state.tabletop.cols, state.tabletop.rows) || !inBounds(to.value.x, to.value.y, state.tabletop.cols, state.tabletop.rows)) {
        return reply.code(400).send({ error: 'Uma das células fica fora do mapa.' })
      }
      const result = sight(state.grid, from.value, to.value)
      const travel = travelCost(state, from.value, to.value)
      const blocking = result.blockedBy ? `${cellLabel(result.blockedBy.x, result.blockedBy.y)}: ${result.blockedBy.reason}` : null
      return {
        from: cellJson(from.value),
        to: cellJson(to.value),
        clear: result.clear,
        blockedBy: result.blockedBy ? { cell: cellJson(result.blockedBy), reason: result.blockedBy.reason } : null,
        cover: result.cover,
        coverLabel: COVER_LABEL[result.cover],
        coverCells: result.coverCells.map(cellJson),
        geometricDistance: distanceWithDiagonals(from.value.x, from.value.y, to.value.x, to.value.y),
        straightDistance: distanceOrthogonal(from.value.x, from.value.y, to.value.x, to.value.y),
        travelDistance: travel,
        summary: result.clear
          ? `Linha de visão livre. ${COVER_LABEL[result.cover]}.`
          : `Linha de visão bloqueada em ${blocking}.`,
      }
    }),
  )

}
