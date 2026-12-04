// Repositório dos GM Guides (tabelas gm_guides e gm_guide_revisions, migração 0006).
// Regras: toda leitura e escrita filtra pela campanha; escritas usam BEGIN IMMEDIATE; a versão (version) conta alterações
// de conteúdo (título, descrição, etiquetas e texto) e é conferida antes de gravar (controle otimista, conflito 409).
// Ativação, ordem e arquivamento não criam revisão e não mudam a versão. Nada é truncado.
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { campaignExists } from './campaignRepository.js'

export const GM_GUIDE_TITLE_MAX = 300
export const GM_GUIDE_DESCRIPTION_MAX = 2000
export const GM_GUIDE_CONTENT_MAX = 1_000_000

export type GmGuideOrigin = 'manual' | 'import_txt' | 'import_md'
export type GmGuideRevisionOrigin = 'create' | 'update' | 'restore' | 'import'

export interface GmGuideSummary {
  id: string
  campaignId: string
  title: string
  description: string
  tags: string[]
  enabled: boolean
  archived: boolean
  archivedAt: string | null
  sortOrder: number
  origin: GmGuideOrigin
  sourceFileName: string | null
  version: number
  contentCharacters: number
  createdAt: string
  updatedAt: string
}

export interface GmGuide extends GmGuideSummary {
  content: string
}

export interface GmGuideRevisionInfo {
  id: string
  guideId: string
  version: number
  origin: GmGuideRevisionOrigin
  title: string
  contentCharacters: number
  createdAt: string
}

export interface GmGuideRevision extends GmGuideRevisionInfo {
  description: string
  tags: string[]
  content: string
}

export interface NewGmGuide {
  title: string
  description: string
  content: string
  tags: string[]
  enabled: boolean
  origin: GmGuideOrigin
  sourceFileName: string | null
}

export interface GmGuidePatch {
  title?: string
  description?: string
  content?: string
  tags?: string[]
}

type Db = DatabaseSync

interface SummaryRow {
  id: string
  campaignId: string
  title: string
  description: string
  tags: string
  enabled: number
  archivedAt: string | null
  sortOrder: number
  origin: GmGuideOrigin
  sourceFileName: string | null
  version: number
  contentCharacters: number
  createdAt: string
  updatedAt: string
}

const SUMMARY_COLUMNS = `id, campaignId, title, description, tags, enabled, archivedAt, sortOrder, origin, sourceFileName,
  version, length(content) AS contentCharacters, createdAt, updatedAt`

// Verifica se o banco já tem os GM Guides (migração 0006). Não altera nada.
export function hasGmGuidesTable(db: Db): boolean {
  return db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'gm_guides'").get() !== undefined
}

function transaction<T>(db: Db, work: () => T): T {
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

function toSummary(row: SummaryRow): GmGuideSummary {
  return {
    id: row.id,
    campaignId: row.campaignId,
    title: row.title,
    description: row.description,
    tags: parseTags(row.tags),
    enabled: row.enabled === 1,
    archived: row.archivedAt !== null,
    archivedAt: row.archivedAt,
    sortOrder: row.sortOrder,
    origin: row.origin,
    sourceFileName: row.sourceFileName,
    version: row.version,
    contentCharacters: Number(row.contentCharacters),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function selectSummaries(db: Db, campaignId: string): GmGuideSummary[] {
  const rows = db
    .prepare(`SELECT ${SUMMARY_COLUMNS} FROM gm_guides WHERE campaignId = ? ORDER BY sortOrder ASC, id ASC`)
    .all(campaignId) as unknown as SummaryRow[]
  return rows.map(toSummary)
}

function selectGuide(db: Db, campaignId: string, guideId: string): GmGuide | null {
  const row = db
    .prepare(`SELECT ${SUMMARY_COLUMNS}, content FROM gm_guides WHERE id = ? AND campaignId = ?`)
    .get(guideId, campaignId) as unknown as (SummaryRow & { content: string }) | undefined
  if (!row) return null
  return { ...toSummary(row), content: row.content }
}

function insertRevision(
  db: Db,
  revision: {
    guideId: string
    campaignId: string
    version: number
    origin: GmGuideRevisionOrigin
    title: string
    description: string
    content: string
    tags: string[]
    createdAt: string
  },
): void {
  db.prepare(
    `INSERT INTO gm_guide_revisions (id, guideId, campaignId, version, origin, title, description, content, tags, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    revision.guideId,
    revision.campaignId,
    revision.version,
    revision.origin,
    revision.title,
    revision.description,
    revision.content,
    JSON.stringify(revision.tags),
    revision.createdAt,
  )
}

export function listGmGuides(db: Db, campaignId: string): GmGuideSummary[] {
  return selectSummaries(db, campaignId)
}

export function getGmGuide(db: Db, campaignId: string, guideId: string): GmGuide | null {
  return selectGuide(db, campaignId, guideId)
}

// Guias ativos: habilitados e não arquivados, na ordem configurada. É a base do contexto futuro do Gemini.
export function listActiveGmGuides(db: Db, campaignId: string): GmGuide[] {
  const rows = db
    .prepare(
      `SELECT ${SUMMARY_COLUMNS}, content FROM gm_guides
       WHERE campaignId = ? AND enabled = 1 AND archivedAt IS NULL
       ORDER BY sortOrder ASC, id ASC`,
    )
    .all(campaignId) as unknown as (SummaryRow & { content: string })[]
  return rows.map((row) => ({ ...toSummary(row), content: row.content }))
}

export type CreateGmGuideResult = { status: 'created'; guide: GmGuide } | { status: 'campaign_not_found' }

export function createGmGuide(db: Db, campaignId: string, input: NewGmGuide, now = new Date().toISOString()): CreateGmGuideResult {
  return transaction(db, () => {
    if (!campaignExists(db, campaignId)) return { status: 'campaign_not_found' } as const
    const next = db.prepare('SELECT COALESCE(MAX(sortOrder), -1) + 1 AS n FROM gm_guides WHERE campaignId = ?').get(campaignId) as {
      n: number
    }
    const id = randomUUID()
    db.prepare(
      `INSERT INTO gm_guides (id, campaignId, title, description, content, tags, enabled, archivedAt, sortOrder, origin, sourceFileName, version, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 1, ?, ?)`,
    ).run(
      id,
      campaignId,
      input.title,
      input.description,
      input.content,
      JSON.stringify(input.tags),
      input.enabled ? 1 : 0,
      Number(next.n),
      input.origin,
      input.sourceFileName,
      now,
      now,
    )
    insertRevision(db, {
      guideId: id,
      campaignId,
      version: 1,
      origin: input.origin === 'manual' ? 'create' : 'import',
      title: input.title,
      description: input.description,
      content: input.content,
      tags: input.tags,
      createdAt: now,
    })
    return { status: 'created', guide: selectGuide(db, campaignId, id) as GmGuide } as const
  })
}

export type UpdateGmGuideResult =
  | { status: 'updated' | 'unchanged'; guide: GmGuide }
  | { status: 'not_found' }
  | { status: 'conflict'; currentVersion: number }

// Grava um novo conteúdo com a próxima versão e uma revisão. Usado por edição e por restauração.
function writeContentVersion(
  db: Db,
  current: GmGuide,
  values: { title: string; description: string; content: string; tags: string[] },
  origin: GmGuideRevisionOrigin,
  now: string,
): GmGuide {
  const nextVersion = current.version + 1
  const result = db
    .prepare(
      `UPDATE gm_guides SET title = ?, description = ?, content = ?, tags = ?, version = ?, updatedAt = ?
       WHERE id = ? AND campaignId = ? AND version = ?`,
    )
    .run(
      values.title,
      values.description,
      values.content,
      JSON.stringify(values.tags),
      nextVersion,
      now,
      current.id,
      current.campaignId,
      current.version,
    )
  if (Number(result.changes) !== 1) throw new Error('Versão do guia alterada durante a gravação.')
  insertRevision(db, {
    guideId: current.id,
    campaignId: current.campaignId,
    version: nextVersion,
    origin,
    ...values,
    createdAt: now,
  })
  return selectGuide(db, current.campaignId, current.id) as GmGuide
}

function sameTags(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((tag, index) => tag === b[index])
}

export function updateGmGuideContent(
  db: Db,
  campaignId: string,
  guideId: string,
  expectedVersion: number,
  patch: GmGuidePatch,
  now = new Date().toISOString(),
): UpdateGmGuideResult {
  return transaction(db, (): UpdateGmGuideResult => {
    const current = selectGuide(db, campaignId, guideId)
    if (!current) return { status: 'not_found' }
    if (current.version !== expectedVersion) return { status: 'conflict', currentVersion: current.version }
    const values = {
      title: patch.title ?? current.title,
      description: patch.description ?? current.description,
      content: patch.content ?? current.content,
      tags: patch.tags ?? current.tags,
    }
    const changed =
      values.title !== current.title ||
      values.description !== current.description ||
      values.content !== current.content ||
      !sameTags(values.tags, current.tags)
    if (!changed) return { status: 'unchanged', guide: current }
    return { status: 'updated', guide: writeContentVersion(db, current, values, 'update', now) }
  })
}

export type SetGmGuideStateResult = { status: 'updated'; guide: GmGuide } | { status: 'not_found' }

// Ativar/desativar e arquivar/desarquivar. Não cria revisão e não muda a versão.
export function setGmGuideState(
  db: Db,
  campaignId: string,
  guideId: string,
  change: { enabled?: boolean; archived?: boolean },
  now = new Date().toISOString(),
): SetGmGuideStateResult {
  return transaction(db, (): SetGmGuideStateResult => {
    const current = selectGuide(db, campaignId, guideId)
    if (!current) return { status: 'not_found' }
    const enabled = change.enabled ?? current.enabled
    const archivedAt = change.archived === undefined ? current.archivedAt : change.archived ? (current.archivedAt ?? now) : null
    if (enabled === current.enabled && archivedAt === current.archivedAt) return { status: 'updated', guide: current }
    db.prepare('UPDATE gm_guides SET enabled = ?, archivedAt = ?, updatedAt = ? WHERE id = ? AND campaignId = ?').run(
      enabled ? 1 : 0,
      archivedAt,
      now,
      guideId,
      campaignId,
    )
    return { status: 'updated', guide: selectGuide(db, campaignId, guideId) as GmGuide }
  })
}

export type ReorderGmGuidesResult =
  | { status: 'ok'; guides: GmGuideSummary[] }
  | { status: 'set_mismatch'; currentIds: string[] }
  | { status: 'campaign_not_found' }

// orderedIds deve conter exatamente os guias da campanha (inclusive arquivados): nada é reordenado pela metade.
export function reorderGmGuides(db: Db, campaignId: string, orderedIds: string[], now = new Date().toISOString()): ReorderGmGuidesResult {
  return transaction(db, (): ReorderGmGuidesResult => {
    if (!campaignExists(db, campaignId)) return { status: 'campaign_not_found' }
    const currentIds = (db.prepare('SELECT id FROM gm_guides WHERE campaignId = ? ORDER BY sortOrder ASC, id ASC').all(campaignId) as { id: string }[]).map(
      (row) => row.id,
    )
    const expected = new Set(currentIds)
    const sameSet = orderedIds.length === currentIds.length && new Set(orderedIds).size === orderedIds.length && orderedIds.every((id) => expected.has(id))
    if (!sameSet) return { status: 'set_mismatch', currentIds }
    orderedIds.forEach((id, index) => {
      db.prepare('UPDATE gm_guides SET sortOrder = ?, updatedAt = ? WHERE id = ? AND campaignId = ?').run(index, now, id, campaignId)
    })
    return { status: 'ok', guides: selectSummaries(db, campaignId) }
  })
}

export type DeleteGmGuideResult = { status: 'deleted' } | { status: 'not_found' } | { status: 'not_archived' }

// Exclusão definitiva: só depois de arquivado. As revisões saem em cascata (somente com esta ação explícita).
export function deleteArchivedGmGuide(db: Db, campaignId: string, guideId: string): DeleteGmGuideResult {
  return transaction(db, (): DeleteGmGuideResult => {
    const current = selectGuide(db, campaignId, guideId)
    if (!current) return { status: 'not_found' }
    if (!current.archived) return { status: 'not_archived' }
    db.prepare('DELETE FROM gm_guides WHERE id = ? AND campaignId = ?').run(guideId, campaignId)
    return { status: 'deleted' }
  })
}

// Lista de revisões de um guia (sem o texto), da mais nova para a mais antiga. null quando o guia não existe nesta campanha.
export function listGmGuideRevisions(db: Db, campaignId: string, guideId: string): GmGuideRevisionInfo[] | null {
  if (!selectGuide(db, campaignId, guideId)) return null
  const rows = db
    .prepare(
      `SELECT id, guideId, version, origin, title, length(content) AS contentCharacters, createdAt
       FROM gm_guide_revisions WHERE guideId = ? AND campaignId = ? ORDER BY version DESC`,
    )
    .all(guideId, campaignId) as unknown as {
    id: string
    guideId: string
    version: number
    origin: GmGuideRevisionOrigin
    title: string
    contentCharacters: number
    createdAt: string
  }[]
  return rows.map((row) => ({ ...row, contentCharacters: Number(row.contentCharacters) }))
}

export function getGmGuideRevision(db: Db, campaignId: string, guideId: string, version: number): GmGuideRevision | null {
  const row = db
    .prepare(
      `SELECT id, guideId, version, origin, title, description, tags, content, length(content) AS contentCharacters, createdAt
       FROM gm_guide_revisions WHERE guideId = ? AND campaignId = ? AND version = ?`,
    )
    .get(guideId, campaignId, version) as unknown as
    | {
        id: string
        guideId: string
        version: number
        origin: GmGuideRevisionOrigin
        title: string
        description: string
        tags: string
        content: string
        contentCharacters: number
        createdAt: string
      }
    | undefined
  if (!row) return null
  return { ...row, tags: parseTags(row.tags), contentCharacters: Number(row.contentCharacters) }
}

export type RestoreGmGuideResult =
  | { status: 'restored'; guide: GmGuide; restoredFromVersion: number }
  | { status: 'unchanged'; guide: GmGuide }
  | { status: 'not_found' }
  | { status: 'source_not_found' }
  | { status: 'conflict'; currentVersion: number }

// Restaura o texto de uma versão antiga como NOVA versão (origem restore). Nenhuma revisão antiga é alterada.
export function restoreGmGuideRevision(
  db: Db,
  campaignId: string,
  guideId: string,
  sourceVersion: number,
  expectedVersion: number,
  now = new Date().toISOString(),
): RestoreGmGuideResult {
  return transaction(db, (): RestoreGmGuideResult => {
    const current = selectGuide(db, campaignId, guideId)
    if (!current) return { status: 'not_found' }
    if (current.version !== expectedVersion) return { status: 'conflict', currentVersion: current.version }
    const source = getGmGuideRevision(db, campaignId, guideId, sourceVersion)
    if (!source) return { status: 'source_not_found' }
    const same =
      source.title === current.title &&
      source.description === current.description &&
      source.content === current.content &&
      sameTags(source.tags, current.tags)
    if (same) return { status: 'unchanged', guide: current }
    const guide = writeContentVersion(
      db,
      current,
      { title: source.title, description: source.description, content: source.content, tags: source.tags },
      'restore',
      now,
    )
    return { status: 'restored', guide, restoredFromVersion: sourceVersion }
  })
}
