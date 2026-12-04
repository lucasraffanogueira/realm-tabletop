// Sugestões de local (migração 0016). Regras:
// - Desligado por padrão em cada campanha. Ligado, a detecção roda após cada rodada concluída.
// - Uma proposta só é criada quando o LOCAL MUDA (mesma chave, nenhuma proposta). Não há proposta a cada rodada.
// - Propostas pendentes/rascunhadas: no máximo uma aberta por campanha (uma nova substitui a anterior).
// - Local recusado (proposta de cenário novo) não volta a ser sugerido por detecção automática.
// - Retorno a cenário existente só ativa o cenário (transação de activateScenario). Nenhum personagem é movido.
// - Criação: cenário + geometria + presenças + prompt visual em UMA transação. Qualquer falha desfaz tudo.
// Todas as leituras e escritas filtram pela campanha.
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { type NewCharacter, type ProposalFeature, type ProposalPlacement, type ScenarioProposal, cellPropsFor, locationKey, namesSimilar } from '../tabletop/locationAi.js'
import { cellKey } from '../tabletop/terrain.js'
import { activeScenarioId as activeScenarioIdOf, ensureNpcCharacter, getTabletopState, hasTokenExtras, listCharacters, presencesOfCharacter, transaction, type Environment } from './tabletopRepository.js'
import { characterImageRow } from './tokenImages.js'
import { type ScenarioView, activateScenario, createScenario, scenarioById, setScenarioVisualPrompt } from './tabletopScenarios.js'

export const OFFER_KINDS = ['new', 'return'] as const
export type OfferKind = (typeof OFFER_KINDS)[number]
export type OfferStatus = 'pending' | 'drafted' | 'rejected' | 'accepted' | 'superseded'
const OPEN_STATUSES: readonly OfferStatus[] = ['pending', 'drafted']

export function hasLocationTables(db: DatabaseSync): boolean {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('tabletop_location_tracker', 'tabletop_location_offers')")
    .all() as unknown as Array<{ name: string }>
  return rows.length === 2
}

export interface TrackerState {
  enabled: boolean
  currentKey: string | null
  currentScenarioId: string | null
}

export function trackerOf(db: DatabaseSync, campaignId: string): TrackerState {
  const row = db.prepare('SELECT enabled, currentKey, currentScenarioId FROM tabletop_location_tracker WHERE campaignId = ?').get(campaignId) as unknown as
    | { enabled: number; currentKey: string | null; currentScenarioId: string | null }
    | undefined
  if (!row) return { enabled: false, currentKey: null, currentScenarioId: null }
  return { enabled: Number(row.enabled) === 1, currentKey: row.currentKey ?? null, currentScenarioId: row.currentScenarioId ?? null }
}

function ensureTracker(db: DatabaseSync, campaignId: string, now: string): void {
  db.prepare('INSERT INTO tabletop_location_tracker (campaignId, enabled, currentKey, currentScenarioId, updatedAt) VALUES (?, 0, NULL, NULL, ?) ON CONFLICT (campaignId) DO NOTHING').run(campaignId, now)
}

export function setDetectionEnabled(db: DatabaseSync, campaignId: string, enabled: boolean, now = new Date().toISOString()): TrackerState {
  return transaction(db, () => {
    ensureTracker(db, campaignId, now)
    db.prepare('UPDATE tabletop_location_tracker SET enabled = ?, updatedAt = ? WHERE campaignId = ?').run(enabled ? 1 : 0, now, campaignId)
    return trackerOf(db, campaignId)
  })
}

export interface OfferRecord {
  id: string
  kind: OfferKind
  status: OfferStatus
  fingerprint: string
  name: string
  narrativeLocation: string
  environment: Environment
  reason: string
  excerpt: string
  scenarioId: string | null
  sourceTurnId: string | null
  draft: unknown | null
  createdAt: string
  updatedAt: string
  decidedAt: string | null
}

const OFFER_COLUMNS = 'id, kind, status, fingerprint, name, narrativeLocation, environment, reason, excerpt, scenarioId, sourceTurnId, draftJson, createdAt, updatedAt, decidedAt'

function offerOf(row: Record<string, unknown>): OfferRecord {
  let draft: unknown = null
  if (typeof row.draftJson === 'string') {
    try {
      draft = JSON.parse(row.draftJson) as unknown
    } catch {
      draft = null
    }
  }
  return {
    id: String(row.id),
    kind: String(row.kind) as OfferKind,
    status: String(row.status) as OfferStatus,
    fingerprint: String(row.fingerprint),
    name: String(row.name),
    narrativeLocation: String(row.narrativeLocation),
    environment: String(row.environment) as Environment,
    reason: String(row.reason),
    excerpt: String(row.excerpt),
    scenarioId: row.scenarioId === null || row.scenarioId === undefined ? null : String(row.scenarioId),
    sourceTurnId: row.sourceTurnId === null || row.sourceTurnId === undefined ? null : String(row.sourceTurnId),
    draft,
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
    decidedAt: row.decidedAt === null || row.decidedAt === undefined ? null : String(row.decidedAt),
  }
}

export function offerById(db: DatabaseSync, campaignId: string, offerId: string): OfferRecord | null {
  const row = db.prepare(`SELECT ${OFFER_COLUMNS} FROM tabletop_location_offers WHERE id = ? AND campaignId = ?`).get(offerId, campaignId) as unknown as Record<string, unknown> | undefined
  return row ? offerOf(row) : null
}

// Propostas em aberto (pendentes ou com rascunho). No máximo uma, pela regra de substituição.
export function openOffers(db: DatabaseSync, campaignId: string): OfferRecord[] {
  const rows = db
    .prepare(`SELECT ${OFFER_COLUMNS} FROM tabletop_location_offers WHERE campaignId = ? AND status IN ('pending', 'drafted') ORDER BY createdAt DESC, id DESC LIMIT 5`)
    .all(campaignId) as unknown as Record<string, unknown>[]
  return rows.map(offerOf)
}

export interface DetectedLocation {
  turnId: string | null
  name: string
  narrativeLocation: string
  environment: Environment
  reason: string
  excerpt: string
  // Id escolhido pelo modelo (já validado contra a lista de cenários).
  matchScenarioId: string | null
}

export interface CandidateScenario {
  id: string
  name: string
  narrativeLocation: string
}

export type DetectionApply =
  | { status: 'unchanged'; reason: 'no_location' | 'same_location' }
  | { status: 'already_active'; scenarioId: string }
  | { status: 'suppressed' }
  | { status: 'offered'; offer: OfferRecord }

// Aplica uma detecção. Decide tudo numa transação: mudança de local, correspondência com biblioteca e propostas.
export function applyDetection(
  db: DatabaseSync,
  campaignId: string,
  detected: DetectedLocation,
  candidates: readonly CandidateScenario[],
  activeScenarioId: string | null,
  now = new Date().toISOString(),
): DetectionApply {
  return transaction(db, (): DetectionApply => {
    const key = locationKey(detected.name)
    if (key === '') return { status: 'unchanged', reason: 'no_location' }
    ensureTracker(db, campaignId, now)
    const tracker = trackerOf(db, campaignId)
    if (tracker.currentKey === key) return { status: 'unchanged', reason: 'same_location' }
    // Correspondência com a biblioteca: o modelo escolheu um id OU um nome parecido existe.
    let scenarioId = detected.matchScenarioId
    let reason = detected.reason
    if (scenarioId === null) {
      const similar = candidates.find(
        (c) => namesSimilar(detected.name, c.name) || namesSimilar(detected.name, c.narrativeLocation) || (detected.narrativeLocation !== '' && namesSimilar(detected.narrativeLocation, c.name)),
      )
      if (similar) {
        scenarioId = similar.id
        reason = `Parece com "${similar.name}". ${reason}`.slice(0, 500)
      }
    }
    db.prepare('UPDATE tabletop_location_tracker SET currentKey = ?, currentScenarioId = ?, updatedAt = ? WHERE campaignId = ?').run(key, scenarioId, now, campaignId)
    // Uma proposta aberta é substituída pela nova situação (nunca há duas abertas).
    db.prepare("UPDATE tabletop_location_offers SET status = 'superseded', decidedAt = ?, updatedAt = ? WHERE campaignId = ? AND status IN ('pending', 'drafted')").run(now, now, campaignId)
    if (scenarioId !== null) {
      if (scenarioId === activeScenarioId) return { status: 'already_active', scenarioId }
      return { status: 'offered', offer: insertOffer(db, campaignId, 'return', key, detected, reason, scenarioId, now) }
    }
    const rejected = db.prepare("SELECT 1 AS ok FROM tabletop_location_offers WHERE campaignId = ? AND kind = 'new' AND status = 'rejected' AND fingerprint = ? LIMIT 1").get(campaignId, key)
    if (rejected !== undefined) return { status: 'suppressed' }
    return { status: 'offered', offer: insertOffer(db, campaignId, 'new', key, detected, reason, null, now) }
  })
}

function insertOffer(
  db: DatabaseSync,
  campaignId: string,
  kind: OfferKind,
  fingerprint: string,
  detected: DetectedLocation,
  reason: string,
  scenarioId: string | null,
  now: string,
): OfferRecord {
  const id = randomUUID()
  db.prepare(
    `INSERT INTO tabletop_location_offers (id, campaignId, kind, status, fingerprint, name, narrativeLocation, environment, reason, excerpt, scenarioId, sourceTurnId, draftJson, createdAt, updatedAt, decidedAt)
     VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL)`,
  ).run(id, campaignId, kind, fingerprint, detected.name, detected.narrativeLocation, detected.environment, reason.slice(0, 500), detected.excerpt.slice(0, 2000), scenarioId, detected.turnId, now, now)
  return offerById(db, campaignId, id) as OfferRecord
}

export type DraftSaveResult = { status: 'saved'; offer: OfferRecord } | { status: 'closed' } | { status: 'not_found' }

// Guarda o rascunho gerado pelo modelo (só para revisão: não cria nada).
export function saveDraft(db: DatabaseSync, campaignId: string, offerId: string, draft: unknown, now = new Date().toISOString()): DraftSaveResult {
  return transaction(db, (): DraftSaveResult => {
    const offer = offerById(db, campaignId, offerId)
    if (!offer) return { status: 'not_found' }
    if (!OPEN_STATUSES.includes(offer.status)) return { status: 'closed' }
    db.prepare("UPDATE tabletop_location_offers SET status = 'drafted', draftJson = ?, updatedAt = ? WHERE id = ? AND campaignId = ?").run(JSON.stringify(draft), now, offerId, campaignId)
    return { status: 'saved', offer: offerById(db, campaignId, offerId) as OfferRecord }
  })
}

export type RejectResult = { status: 'rejected'; offer: OfferRecord } | { status: 'closed' } | { status: 'not_found' }

// Recusa a proposta. Recusar um cenário NOVO impede que o mesmo local volte a ser sugerido automaticamente.
export function rejectOffer(db: DatabaseSync, campaignId: string, offerId: string, now = new Date().toISOString()): RejectResult {
  return transaction(db, (): RejectResult => {
    const offer = offerById(db, campaignId, offerId)
    if (!offer) return { status: 'not_found' }
    if (!OPEN_STATUSES.includes(offer.status)) return { status: 'closed' }
    db.prepare("UPDATE tabletop_location_offers SET status = 'rejected', decidedAt = ?, updatedAt = ? WHERE id = ? AND campaignId = ?").run(now, now, offerId, campaignId)
    return { status: 'rejected', offer: offerById(db, campaignId, offerId) as OfferRecord }
  })
}

export type ReturnResult =
  | { status: 'activated'; changed: boolean; scenario: ScenarioView }
  | { status: 'closed' }
  | { status: 'not_found' }
  | { status: 'archived' }

// Volta ao cenário já cadastrado: ativa o cenário. Arte, células e presenças ficam como estavam. Ninguém é movido.
export function returnToScenario(db: DatabaseSync, campaignId: string, offerId: string, now = new Date().toISOString()): ReturnResult {
  return transaction(db, (): ReturnResult => {
    const offer = offerById(db, campaignId, offerId)
    if (!offer) return { status: 'not_found' }
    if (!OPEN_STATUSES.includes(offer.status) || offer.kind !== 'return' || offer.scenarioId === null) return { status: 'closed' }
    const result = activateScenario(db, campaignId, offer.scenarioId, now)
    if (result.status === 'not_found') {
      db.prepare("UPDATE tabletop_location_offers SET status = 'superseded', decidedAt = ?, updatedAt = ? WHERE id = ?").run(now, now, offerId)
      return { status: 'not_found' }
    }
    if (result.status === 'archived') return { status: 'archived' }
    db.prepare("UPDATE tabletop_location_offers SET status = 'accepted', decidedAt = ?, updatedAt = ? WHERE id = ? AND campaignId = ?").run(now, now, offerId, campaignId)
    db.prepare('UPDATE tabletop_location_tracker SET currentScenarioId = ?, updatedAt = ? WHERE campaignId = ?').run(offer.scenarioId, now, campaignId)
    return { status: 'activated', changed: result.changed, scenario: result.scenario }
  })
}

export type CreateFromProposalResult =
  | { status: 'created'; scenario: ScenarioView; offerId: string }
  | { status: 'already_created'; scenario: ScenarioView | null; offerId: string }
  | { status: 'closed' }
  | { status: 'not_found' }
  | { status: 'name_taken' }
  | { status: 'invalid'; reason: string }
  | { status: 'character_not_found'; characterId: string }

// Cria o cenário aprovado: cenário, geometria, presenças e prompt visual, tudo na mesma transação.
// Presenças só para personagens desta campanha; o mapa nasce vazio, então não há colisão com presença antiga.
export function createFromProposal(db: DatabaseSync, campaignId: string, offerId: string, proposal: ScenarioProposal, activate: boolean, now = new Date().toISOString()): CreateFromProposalResult {
  return transaction(db, (): CreateFromProposalResult => {
    const offer = offerById(db, campaignId, offerId)
    if (!offer) return { status: 'not_found' }
    if (offer.status === 'accepted' && offer.scenarioId !== null) {
      return { status: 'already_created', scenario: scenarioById(db, campaignId, offer.scenarioId), offerId }
    }
    // "Criar novo local" também vale para uma sugestão de retorno parecida: a proposta é sempre um cenário NOVO.
    if (!OPEN_STATUSES.includes(offer.status)) return { status: 'closed' }
    // Todas as posições são conferidas ANTES de qualquer escrita: a transação confirma o que já foi gravado.
    const newIds = new Set((proposal.newCharacters ?? []).map((n) => n.id))
    for (const placement of proposal.placements) {
      if (newIds.has(placement.characterId)) continue
      if (!placeableExists(db, campaignId, placement.characterId)) return { status: 'character_not_found', characterId: placement.characterId }
    }
    const created = createScenario(
      db,
      campaignId,
      {
        name: proposal.name,
        description: proposal.description,
        narrativeLocation: proposal.narrativeLocation,
        environment: proposal.environment,
        preset: proposal.preset,
        cols: proposal.cols,
        rows: proposal.rows,
        metersPerCell: proposal.metersPerCell,
        diagonalRule: proposal.diagonalRule,
      },
      { activate },
      now,
    )
    if (created.status === 'name_taken') return { status: 'name_taken' }
    if (created.status === 'invalid') return { status: 'invalid', reason: created.reason }
    const scenarioId = created.scenario.id
    insertCells(db, scenarioId, proposal.features, now)
    // Candidata NPC vira o personagem da própria ficha agora (ou reaproveita o que já existe para essa ficha); figurante novo
    // (guarda, lobo) vira personagem com a aparência que a narração descreveu.
    const newById = new Map((proposal.newCharacters ?? []).map((n) => [n.id, n]))
    for (const placement of proposal.placements) {
      const fresh = newById.get(placement.characterId)
      const characterId = fresh ? createFigurant(db, campaignId, fresh, now) : characterForPlacement(db, campaignId, placement.characterId, now)
      placeInScenario(db, campaignId, scenarioId, { ...placement, characterId }, now)
    }
    // Histórico do cenário: a chegada dos personagens fica registrada como visita (a presença atual é a da tabela de presenças).
    if (proposal.placements.length > 0) db.prepare('INSERT INTO tabletop_scenario_visits (campaignId, scenarioId, visitedAt) VALUES (?, ?, ?)').run(campaignId, scenarioId, now)
    if (proposal.visualPrompt.length > 0) {
      const saved = setScenarioVisualPrompt(db, campaignId, scenarioId, proposal.visualPrompt, now)
      if (saved.status !== 'saved') return { status: 'invalid', reason: 'Não foi possível guardar o prompt visual.' }
    }
    db.prepare("UPDATE tabletop_location_offers SET status = 'accepted', scenarioId = ?, decidedAt = ?, updatedAt = ? WHERE id = ? AND campaignId = ?").run(scenarioId, now, now, offerId, campaignId)
    db.prepare("UPDATE tabletop_location_offers SET status = 'superseded', decidedAt = ?, updatedAt = ? WHERE campaignId = ? AND id <> ? AND status IN ('pending', 'drafted')").run(now, now, campaignId, offerId)
    ensureTracker(db, campaignId, now)
    db.prepare('UPDATE tabletop_location_tracker SET currentScenarioId = ?, updatedAt = ? WHERE campaignId = ?').run(scenarioId, now, campaignId)
    // Visão relida depois da geometria, das presenças e do prompt: a resposta mostra o cenário como ficou gravado.
    return { status: 'created', scenario: scenarioById(db, campaignId, scenarioId) as ScenarioView, offerId }
  })
}

// Candidatas NPC: fichas de NPC (não arquivadas) que ainda não são personagens do Tabletop. Aparecem na proposta com o
// id "npc:<ficha>". Só ao APROVAR uma proposta que as coloca no cenário a ficha vira personagem (kind npc) e o token entra
// no mapa. Nada é criado antes da aprovação.
export const NPC_CANDIDATE_PREFIX = 'npc:'

export interface PlaceableCharacter {
  id: string
  name: string
  kind: string
  presentIn: string[]
}

export function npcCandidatesOf(db: DatabaseSync, campaignId: string): PlaceableCharacter[] {
  const rows = db
    .prepare(
      `SELECT id, name FROM npc_cards
       WHERE campaignId = ? AND archivedAt IS NULL
         AND id NOT IN (SELECT npcCardId FROM tabletop_characters WHERE campaignId = ? AND npcCardId IS NOT NULL)
       ORDER BY sortOrder ASC, name ASC`,
    )
    .all(campaignId, campaignId) as unknown as Array<{ id: string; name: string }>
  return rows.map((row) => ({ id: `${NPC_CANDIDATE_PREFIX}${row.id}`, name: row.name, kind: 'npc', presentIn: [] }))
}

// Tudo o que uma proposta pode colocar no cenário: personagens do Tabletop e fichas de NPC ainda sem personagem.
export function placeableCharactersOf(db: DatabaseSync, campaignId: string): PlaceableCharacter[] {
  const characters = listCharacters(db, campaignId).map((c) => ({ id: c.id, name: c.name, kind: c.kind, presentIn: [...c.presentIn] }))
  return [...characters, ...npcCandidatesOf(db, campaignId)]
}

function placeableExists(db: DatabaseSync, campaignId: string, characterId: string): boolean {
  if (characterId.startsWith(NPC_CANDIDATE_PREFIX)) {
    const cardId = characterId.slice(NPC_CANDIDATE_PREFIX.length)
    return db.prepare('SELECT id FROM npc_cards WHERE id = ? AND campaignId = ? AND archivedAt IS NULL').get(cardId, campaignId) !== undefined
  }
  return db.prepare('SELECT id FROM tabletop_characters WHERE id = ? AND campaignId = ?').get(characterId, campaignId) !== undefined
}

// Presença na cena atual: coloca no cenário ativo quem a narração pôs no local. Casa ocupada, bloqueada ou fora do mapa: vai
// para a casa livre mais perto. Quem já está no mapa não é tocado; ninguém é removido. Quem fica sem imagem de token fica com
// a pergunta "gerar ou subir" pendente. Devolve os nomes de quem entrou. Chamar dentro de uma transação.
export function placePresentInScenario(
  db: DatabaseSync,
  campaignId: string,
  scenarioId: string,
  entries: ReadonlyArray<{ characterId: string; x: number; y: number }>,
  newCharacters: readonly NewCharacter[],
  now: string,
): string[] {
  if (activeScenarioIdOf(db, campaignId) !== scenarioId) return []
  const state = getTabletopState(db, campaignId)
  const occupied = new Set(state.tokens.map((t) => cellKey(t.x, t.y)))
  const blocked = new Set(state.cells.filter((c) => !c.walkable).map((c) => cellKey(c.x, c.y)))
  const onMap = new Set(state.tokens.map((t) => t.characterId))
  const { cols, rows } = state.tabletop
  const freeNear = (x: number, y: number): { x: number; y: number } | null => {
    let best: { x: number; y: number } | null = null
    let bestDistance = Infinity
    for (let cy = 0; cy < rows; cy += 1) {
      for (let cx = 0; cx < cols; cx += 1) {
        const key = cellKey(cx, cy)
        if (occupied.has(key) || blocked.has(key)) continue
        const distance = (cx - x) ** 2 + (cy - y) ** 2
        if (distance < bestDistance) {
          best = { x: cx, y: cy }
          bestDistance = distance
        }
      }
    }
    return best
  }
  const newById = new Map(newCharacters.map((n) => [n.id, n]))
  const placed: string[] = []
  for (const entry of entries) {
    const fresh = newById.get(entry.characterId)
    if (!fresh && !placeableExists(db, campaignId, entry.characterId)) continue
    if (!fresh && onMap.has(entry.characterId)) continue
    const characterId = fresh ? createFigurant(db, campaignId, fresh, now) : characterForPlacement(db, campaignId, entry.characterId, now)
    if (onMap.has(characterId)) continue
    const cell = freeNear(entry.x, entry.y)
    if (cell === null) break
    placeInScenario(db, campaignId, scenarioId, { characterId, x: cell.x, y: cell.y, mode: 'move', reference: null }, now)
    occupied.add(cellKey(cell.x, cell.y))
    onMap.add(characterId)
    const row = db.prepare('SELECT name FROM tabletop_characters WHERE id = ?').get(characterId) as unknown as { name: string } | undefined
    placed.push(row ? String(row.name) : 'personagem')
    if (hasTokenExtras(db) && characterImageRow(db, campaignId, characterId)?.relativePath == null) {
      db.prepare('UPDATE tabletop_characters SET tokenPending = 1 WHERE id = ?').run(characterId)
    }
  }
  return placed
}

// Quem está no cenário ativo, sem imagem de token, esperando a pergunta "gerar ou subir" (migração 0017).
export function pendingTokensOf(db: DatabaseSync, campaignId: string): Array<{ id: string; name: string }> {
  if (!hasTokenExtras(db)) return []
  const scenarioId = activeScenarioIdOf(db, campaignId)
  if (scenarioId === null) return []
  const rows = db
    .prepare(
      `SELECT DISTINCT c.id, c.name, c.createdAt FROM tabletop_characters c JOIN tabletop_tokens p ON p.characterId = c.id
        WHERE c.campaignId = ? AND p.scenarioId = ? AND c.tokenPending = 1 AND c.imageRelativePath IS NULL ORDER BY c.createdAt, c.name`,
    )
    .all(campaignId, scenarioId) as unknown as Array<{ id: string; name: string }>
  return rows.map((r) => ({ id: String(r.id), name: String(r.name) }))
}

// Figurante criado pela narração (guarda, lobo): personagem sem ficha, com a aparência para gerar o token. Com a migração
// 0017, já nasce com a pergunta "gerar ou subir o token" pendente.
function createFigurant(db: DatabaseSync, campaignId: string, figurant: NewCharacter, now: string): string {
  const id = randomUUID()
  db.prepare('INSERT INTO tabletop_characters (id, campaignId, name, kind, color, icon, npcCardId, speed, createdAt, updatedAt) VALUES (?, ?, ?, ?, NULL, ?, NULL, NULL, ?, ?)').run(
    id,
    campaignId,
    figurant.name,
    figurant.kind,
    '',
    now,
    now,
  )
  if (hasTokenExtras(db)) db.prepare('UPDATE tabletop_characters SET appearance = ?, tokenPending = 1 WHERE id = ?').run(figurant.appearance, id)
  return id
}

// Id do personagem usado pela posição: a candidata NPC vira (ou reaproveita) o personagem da própria ficha.
function characterForPlacement(db: DatabaseSync, campaignId: string, characterId: string, now: string): string {
  if (!characterId.startsWith(NPC_CANDIDATE_PREFIX)) return characterId
  const cardId = characterId.slice(NPC_CANDIDATE_PREFIX.length)
  // A aprovação já conferiu que a ficha existe e não está arquivada; sem ela, nada é criado.
  const character = ensureNpcCharacter(db, campaignId, cardId, now)
  if (character === null) throw new Error('Ficha de NPC não encontrada nesta campanha.')
  return character.id
}

// Coloca um personagem aprovado no cenário novo.
// "move": TRANSFERE a presença existente (mesmo id: identidade e histórico preservados); presenças duplicadas antigas são
//         removidas, porque mover significa sair de todos os lugares anteriores.
// "add": mantém as presenças anteriores e acrescenta esta (NPC que continua onde está e também aparece aqui).
// Sem presença anterior, os dois modos criam uma presença nova. Nenhum outro personagem é tocado.
function placeInScenario(db: DatabaseSync, campaignId: string, scenarioId: string, placement: ProposalPlacement, now: string): void {
  const existing = presencesOfCharacter(db, campaignId, placement.characterId)
  if (existing.length > 0) {
    const [keep, ...duplicates] = existing
    db.prepare('UPDATE tabletop_tokens SET scenarioId = ?, x = ?, y = ?, version = version + 1, updatedAt = ? WHERE id = ?').run(scenarioId, placement.x, placement.y, now, keep?.id ?? '')
    for (const duplicate of duplicates) db.prepare('DELETE FROM tabletop_tokens WHERE id = ?').run(duplicate.id)
    return
  }
  db.prepare('INSERT INTO tabletop_tokens (id, scenarioId, characterId, x, y, version, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, 1, ?, ?)').run(
    randomUUID(),
    scenarioId,
    placement.characterId,
    placement.x,
    placement.y,
    now,
    now,
  )
}

// Geometria do desenho aprovado: uma linha por casa (terreno padrão do tipo; porta = casa normal com rótulo).
function insertCells(db: DatabaseSync, scenarioId: string, features: readonly ProposalFeature[], now: string): void {
  const seen = new Set<string>()
  for (const feature of features) {
    const key = cellKey(feature.x, feature.y)
    if (seen.has(key)) continue
    seen.add(key)
    const props = cellPropsFor(feature)
    db.prepare(
      `INSERT INTO tabletop_cells (scenarioId, x, y, terrain, walkable, moveCost, blocksSight, cover, elevation, label, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(scenarioId, feature.x, feature.y, props.terrain, props.walkable ? 1 : 0, props.walkable ? Math.max(1, props.moveCost) : 0, props.blocksSight ? 1 : 0, props.cover, props.elevation, props.label, now)
  }
}
