// Repositório das NPC Cards (tabelas npc_cards e npc_card_revisions, migração 0007; COMANDO 074).
// Regras: toda leitura e escrita filtra pela campanha; escritas usam BEGIN IMMEDIATE; a versão (version) conta alterações
// de conteúdo (nome, cor, campos de texto e etiquetas) e é conferida antes de gravar (controle otimista, conflito 409).
// Ativação, arquivamento e ordem não criam revisão e não mudam a versão. Nada é truncado: o limite é recusa, não corte.
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { pickDefaultNpcColor } from '../npcCardColors.js'
import { campaignExists } from './campaignRepository.js'

export const NPC_NAME_MAX = 120
export const NPC_TEXT_LIMITS = {
  description: 2000,
  role: 2000,
  appearance: 4000,
  personality: 4000,
  relations: 4000,
  notes: 20000,
} as const
export type NpcTextField = keyof typeof NPC_TEXT_LIMITS
export const NPC_TEXT_FIELDS: readonly NpcTextField[] = ['description', 'role', 'appearance', 'personality', 'relations', 'notes']

export type NpcRevisionOrigin = 'create' | 'update' | 'restore'

export interface NpcCardTextFields {
  description: string
  role: string
  appearance: string
  personality: string
  relations: string
  notes: string
}

export interface NpcCardContent extends NpcCardTextFields {
  name: string
  color: string
  tags: string[]
}

export interface NpcCardSummary {
  id: string
  campaignId: string
  name: string
  color: string
  tags: string[]
  enabled: boolean
  archived: boolean
  archivedAt: string | null
  sortOrder: number
  version: number
  createdAt: string
  updatedAt: string
}

export interface NpcCard extends NpcCardSummary, NpcCardTextFields {}

export interface NpcCardRevisionInfo {
  id: string
  cardId: string
  version: number
  origin: NpcRevisionOrigin
  name: string
  color: string
  createdAt: string
}

export interface NpcCardRevision extends NpcCardRevisionInfo, NpcCardTextFields {
  tags: string[]
}

export interface NewNpcCard extends NpcCardTextFields {
  name: string
  // null: o servidor escolhe a próxima cor livre da paleta.
  color: string | null
  tags: string[]
  enabled: boolean
}

export type NpcCardPatch = Partial<NpcCardContent>

export interface NpcCardCounts {
  total: number
  archived: number
}

type Db = DatabaseSync

interface SummaryRow {
  id: string
  campaignId: string
  name: string
  color: string
  tags: string
  enabled: number
  archivedAt: string | null
  sortOrder: number
  version: number
  createdAt: string
  updatedAt: string
}

interface FullRow extends SummaryRow {
  description: string
  role: string
  appearance: string
  personality: string
  relations: string
  notes: string
}

const SUMMARY_COLUMNS = 'id, campaignId, name, color, tags, enabled, archivedAt, sortOrder, version, createdAt, updatedAt'
const FULL_COLUMNS = `${SUMMARY_COLUMNS}, description, role, appearance, personality, relations, notes`

// Verifica se o banco já tem as NPC Cards (migração 0007). Não altera nada.
export function hasNpcCardsTable(db: Db): boolean {
  return db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'npc_cards'").get() !== undefined
}

// Dentro de uma transação já aberta (ex.: aplicação do assistente), a operação participa dela: quem abriu decide o COMMIT.
function transaction<T>(db: Db, work: () => T): T {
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

function parseTags(text: string): string[] {
  try {
    const value: unknown = JSON.parse(text)
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

function toSummary(row: SummaryRow): NpcCardSummary {
  return {
    id: row.id,
    campaignId: row.campaignId,
    name: row.name,
    color: row.color,
    tags: parseTags(row.tags),
    enabled: row.enabled === 1,
    archived: row.archivedAt !== null,
    archivedAt: row.archivedAt,
    sortOrder: Number(row.sortOrder),
    version: Number(row.version),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function toCard(row: FullRow): NpcCard {
  return {
    ...toSummary(row),
    description: row.description,
    role: row.role,
    appearance: row.appearance,
    personality: row.personality,
    relations: row.relations,
    notes: row.notes,
  }
}

function selectSummaries(db: Db, campaignId: string): NpcCardSummary[] {
  const rows = db
    .prepare(`SELECT ${SUMMARY_COLUMNS} FROM npc_cards WHERE campaignId = ? ORDER BY sortOrder ASC, id ASC`)
    .all(campaignId) as unknown as SummaryRow[]
  return rows.map(toSummary)
}

function selectCard(db: Db, campaignId: string, cardId: string): NpcCard | null {
  const row = db.prepare(`SELECT ${FULL_COLUMNS} FROM npc_cards WHERE id = ? AND campaignId = ?`).get(cardId, campaignId) as unknown as
    | FullRow
    | undefined
  return row ? toCard(row) : null
}

// Contagem de fichas da campanha para o aviso de exclusão. Sem a tabela (banco anterior à 0007), não há fichas.
export function countNpcCards(db: Db, campaignId: string): NpcCardCounts {
  if (!hasNpcCardsTable(db)) return { total: 0, archived: 0 }
  const row = db
    .prepare(
      `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN archivedAt IS NOT NULL THEN 1 ELSE 0 END), 0) AS archived
       FROM npc_cards WHERE campaignId = ?`,
    )
    .get(campaignId) as { total: number; archived: number }
  return { total: Number(row.total), archived: Number(row.archived) }
}

interface RevisionValues extends NpcCardTextFields {
  name: string
  color: string
  tags: string[]
}

function insertRevision(db: Db, revision: { cardId: string; campaignId: string; version: number; origin: NpcRevisionOrigin; createdAt: string } & RevisionValues): void {
  db.prepare(
    `INSERT INTO npc_card_revisions (id, cardId, campaignId, version, origin, name, color, description, role, appearance, personality, relations, notes, tags, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    revision.cardId,
    revision.campaignId,
    revision.version,
    revision.origin,
    revision.name,
    revision.color,
    revision.description,
    revision.role,
    revision.appearance,
    revision.personality,
    revision.relations,
    revision.notes,
    JSON.stringify(revision.tags),
    revision.createdAt,
  )
}

export function listNpcCards(db: Db, campaignId: string): NpcCardSummary[] {
  return selectSummaries(db, campaignId)
}

export function getNpcCard(db: Db, campaignId: string, cardId: string): NpcCard | null {
  return selectCard(db, campaignId, cardId)
}

// Fichas ativas: habilitadas e não arquivadas, na ordem configurada. É a base do contexto futuro do narrador.
export function listActiveNpcCards(db: Db, campaignId: string): NpcCard[] {
  const rows = db
    .prepare(
      `SELECT ${FULL_COLUMNS} FROM npc_cards
       WHERE campaignId = ? AND enabled = 1 AND archivedAt IS NULL
       ORDER BY sortOrder ASC, id ASC`,
    )
    .all(campaignId) as unknown as FullRow[]
  return rows.map(toCard)
}

export type CreateNpcCardResult = { status: 'created'; card: NpcCard } | { status: 'campaign_not_found' }

export function createNpcCard(db: Db, campaignId: string, input: NewNpcCard, now = new Date().toISOString()): CreateNpcCardResult {
  return transaction(db, (): CreateNpcCardResult => {
    if (!campaignExists(db, campaignId)) return { status: 'campaign_not_found' }
    const used = (db.prepare('SELECT color FROM npc_cards WHERE campaignId = ?').all(campaignId) as { color: string }[]).map((row) => row.color)
    const color = input.color ?? pickDefaultNpcColor(used)
    const next = db.prepare('SELECT COALESCE(MAX(sortOrder), -1) + 1 AS n FROM npc_cards WHERE campaignId = ?').get(campaignId) as { n: number }
    const id = randomUUID()
    db.prepare(
      `INSERT INTO npc_cards (id, campaignId, name, color, description, role, appearance, personality, relations, notes, tags, enabled, archivedAt, sortOrder, version, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?)`,
    ).run(
      id,
      campaignId,
      input.name,
      color,
      input.description,
      input.role,
      input.appearance,
      input.personality,
      input.relations,
      input.notes,
      JSON.stringify(input.tags),
      input.enabled ? 1 : 0,
      Number(next.n),
      now,
      now,
    )
    insertRevision(db, {
      cardId: id,
      campaignId,
      version: 1,
      origin: 'create',
      name: input.name,
      color,
      description: input.description,
      role: input.role,
      appearance: input.appearance,
      personality: input.personality,
      relations: input.relations,
      notes: input.notes,
      tags: input.tags,
      createdAt: now,
    })
    return { status: 'created', card: selectCard(db, campaignId, id) as NpcCard }
  })
}

export type UpdateNpcCardResult =
  | { status: 'updated' | 'unchanged'; card: NpcCard }
  | { status: 'not_found' }
  | { status: 'conflict'; currentVersion: number }

function sameTags(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((tag, index) => tag === b[index])
}

function sameContent(a: NpcCardContent, b: NpcCardContent): boolean {
  return (
    a.name === b.name &&
    a.color === b.color &&
    a.description === b.description &&
    a.role === b.role &&
    a.appearance === b.appearance &&
    a.personality === b.personality &&
    a.relations === b.relations &&
    a.notes === b.notes &&
    sameTags(a.tags, b.tags)
  )
}

function contentOf(card: NpcCard): NpcCardContent {
  return {
    name: card.name,
    color: card.color,
    description: card.description,
    role: card.role,
    appearance: card.appearance,
    personality: card.personality,
    relations: card.relations,
    notes: card.notes,
    tags: card.tags,
  }
}

// Grava um novo conteúdo com a próxima versão e uma revisão. Usado por edição e por restauração.
function writeContentVersion(db: Db, current: NpcCard, values: NpcCardContent, origin: NpcRevisionOrigin, now: string): NpcCard {
  const nextVersion = current.version + 1
  const result = db
    .prepare(
      `UPDATE npc_cards SET name = ?, color = ?, description = ?, role = ?, appearance = ?, personality = ?, relations = ?, notes = ?,
         tags = ?, version = ?, updatedAt = ?
       WHERE id = ? AND campaignId = ? AND version = ?`,
    )
    .run(
      values.name,
      values.color,
      values.description,
      values.role,
      values.appearance,
      values.personality,
      values.relations,
      values.notes,
      JSON.stringify(values.tags),
      nextVersion,
      now,
      current.id,
      current.campaignId,
      current.version,
    )
  if (Number(result.changes) !== 1) throw new Error('Versão da ficha alterada durante a gravação.')
  insertRevision(db, { cardId: current.id, campaignId: current.campaignId, version: nextVersion, origin, createdAt: now, ...values })
  return selectCard(db, current.campaignId, current.id) as NpcCard
}

export function updateNpcCardContent(
  db: Db,
  campaignId: string,
  cardId: string,
  expectedVersion: number,
  patch: NpcCardPatch,
  now = new Date().toISOString(),
): UpdateNpcCardResult {
  return transaction(db, (): UpdateNpcCardResult => {
    const current = selectCard(db, campaignId, cardId)
    if (!current) return { status: 'not_found' }
    if (current.version !== expectedVersion) return { status: 'conflict', currentVersion: current.version }
    const values: NpcCardContent = { ...contentOf(current), ...definedOnly(patch) }
    if (sameContent(values, contentOf(current))) return { status: 'unchanged', card: current }
    return { status: 'updated', card: writeContentVersion(db, current, values, 'update', now) }
  })
}

function definedOnly(patch: NpcCardPatch): NpcCardPatch {
  const out: NpcCardPatch = {}
  for (const key of Object.keys(patch) as (keyof NpcCardPatch)[]) {
    if (patch[key] !== undefined) (out as Record<string, unknown>)[key] = patch[key]
  }
  return out
}

export type SetNpcCardStateResult = { status: 'updated'; card: NpcCard } | { status: 'not_found' }

// Ativar/desativar e arquivar/desarquivar. Não cria revisão e não muda a versão.
export function setNpcCardState(
  db: Db,
  campaignId: string,
  cardId: string,
  change: { enabled?: boolean; archived?: boolean },
  now = new Date().toISOString(),
): SetNpcCardStateResult {
  return transaction(db, (): SetNpcCardStateResult => {
    const current = selectCard(db, campaignId, cardId)
    if (!current) return { status: 'not_found' }
    const enabled = change.enabled ?? current.enabled
    const archivedAt = change.archived === undefined ? current.archivedAt : change.archived ? (current.archivedAt ?? now) : null
    if (enabled === current.enabled && archivedAt === current.archivedAt) return { status: 'updated', card: current }
    db.prepare('UPDATE npc_cards SET enabled = ?, archivedAt = ?, updatedAt = ? WHERE id = ? AND campaignId = ?').run(
      enabled ? 1 : 0,
      archivedAt,
      now,
      cardId,
      campaignId,
    )
    return { status: 'updated', card: selectCard(db, campaignId, cardId) as NpcCard }
  })
}

export type ReorderNpcCardsResult =
  | { status: 'ok'; cards: NpcCardSummary[] }
  | { status: 'set_mismatch'; currentIds: string[] }
  | { status: 'campaign_not_found' }

// orderedIds deve conter exatamente as fichas da campanha (inclusive arquivadas): nada é reordenado pela metade.
export function reorderNpcCards(db: Db, campaignId: string, orderedIds: string[], now = new Date().toISOString()): ReorderNpcCardsResult {
  return transaction(db, (): ReorderNpcCardsResult => {
    if (!campaignExists(db, campaignId)) return { status: 'campaign_not_found' }
    const currentIds = (db.prepare('SELECT id FROM npc_cards WHERE campaignId = ? ORDER BY sortOrder ASC, id ASC').all(campaignId) as { id: string }[]).map(
      (row) => row.id,
    )
    const expected = new Set(currentIds)
    const sameSet = orderedIds.length === currentIds.length && new Set(orderedIds).size === orderedIds.length && orderedIds.every((id) => expected.has(id))
    if (!sameSet) return { status: 'set_mismatch', currentIds }
    orderedIds.forEach((id, index) => {
      db.prepare('UPDATE npc_cards SET sortOrder = ?, updatedAt = ? WHERE id = ? AND campaignId = ?').run(index, now, id, campaignId)
    })
    return { status: 'ok', cards: selectSummaries(db, campaignId) }
  })
}

export type DeleteNpcCardResult = { status: 'deleted' } | { status: 'not_found' } | { status: 'not_archived' }

// Exclusão definitiva: só depois de arquivada. As revisões saem em cascata (somente com esta ação explícita).
export function deleteArchivedNpcCard(db: Db, campaignId: string, cardId: string): DeleteNpcCardResult {
  return transaction(db, (): DeleteNpcCardResult => {
    const current = selectCard(db, campaignId, cardId)
    if (!current) return { status: 'not_found' }
    if (!current.archived) return { status: 'not_archived' }
    db.prepare('DELETE FROM npc_cards WHERE id = ? AND campaignId = ?').run(cardId, campaignId)
    return { status: 'deleted' }
  })
}

// Revisões de uma ficha (sem os textos), da mais nova para a mais antiga. null quando a ficha não existe nesta campanha.
export function listNpcCardRevisions(db: Db, campaignId: string, cardId: string): NpcCardRevisionInfo[] | null {
  if (!selectCard(db, campaignId, cardId)) return null
  const rows = db
    .prepare(
      `SELECT id, cardId, version, origin, name, color, createdAt FROM npc_card_revisions
       WHERE cardId = ? AND campaignId = ? ORDER BY version DESC`,
    )
    .all(cardId, campaignId) as unknown as NpcCardRevisionInfo[]
  return rows.map((row) => ({ ...row, version: Number(row.version) }))
}

export function getNpcCardRevision(db: Db, campaignId: string, cardId: string, version: number): NpcCardRevision | null {
  const row = db
    .prepare(
      `SELECT id, cardId, version, origin, name, color, description, role, appearance, personality, relations, notes, tags, createdAt
       FROM npc_card_revisions WHERE cardId = ? AND campaignId = ? AND version = ?`,
    )
    .get(cardId, campaignId, version) as unknown as
    | (Omit<NpcCardRevision, 'tags' | 'version'> & { tags: string; version: number })
    | undefined
  if (!row) return null
  return { ...row, version: Number(row.version), tags: parseTags(row.tags) }
}

export type RestoreNpcCardResult =
  | { status: 'restored'; card: NpcCard; restoredFromVersion: number }
  | { status: 'unchanged'; card: NpcCard }
  | { status: 'not_found' }
  | { status: 'source_not_found' }
  | { status: 'conflict'; currentVersion: number }

// Restaura o conteúdo de uma versão antiga como NOVA versão (origem restore). Nenhuma revisão antiga é alterada.
export function restoreNpcCardRevision(
  db: Db,
  campaignId: string,
  cardId: string,
  sourceVersion: number,
  expectedVersion: number,
  now = new Date().toISOString(),
): RestoreNpcCardResult {
  return transaction(db, (): RestoreNpcCardResult => {
    const current = selectCard(db, campaignId, cardId)
    if (!current) return { status: 'not_found' }
    if (current.version !== expectedVersion) return { status: 'conflict', currentVersion: current.version }
    const source = getNpcCardRevision(db, campaignId, cardId, sourceVersion)
    if (!source) return { status: 'source_not_found' }
    const values: NpcCardContent = {
      name: source.name,
      color: source.color,
      description: source.description,
      role: source.role,
      appearance: source.appearance,
      personality: source.personality,
      relations: source.relations,
      notes: source.notes,
      tags: source.tags,
    }
    if (sameContent(values, contentOf(current))) return { status: 'unchanged', card: current }
    return { status: 'restored', card: writeContentVersion(db, current, values, 'restore', now), restoredFromVersion: sourceVersion }
  })
}
