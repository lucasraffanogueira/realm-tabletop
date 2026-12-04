import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { CharacterDataFolderRecord, CharacterDataSectionRecord } from './schema.js'

export interface NewCharacterDataSection {
  campaignId: string
  title: string
  content?: string
  sortOrder?: number
  enabled?: boolean
  folderId?: string | null
}

// A migração 0011 pode estar pendente em um banco antigo: sem a coluna folderId tudo continua funcionando, só sem pastas.
export function foldersAvailable(db: DatabaseSync): boolean {
  const columns = db.prepare('PRAGMA table_info(character_data_sections)').all() as unknown as Array<{ name: string }>
  return columns.some((column) => column.name === 'folderId')
}

const BASE_COLUMNS = 's.id, s.campaignId, s.title, s.content, s.sortOrder, s.enabled, s.version, s.createdAt, s.updatedAt'
const FOLDER_COLUMNS = `${BASE_COLUMNS}, s.folderId AS folderId, COALESCE(f.enabled, 1) AS folderEnabled, f.sortOrder AS folderSortOrder`

function selectSql(db: DatabaseSync, where: string, order = ''): string {
  if (foldersAvailable(db)) {
    return `SELECT ${FOLDER_COLUMNS} FROM character_data_sections s LEFT JOIN character_data_folders f ON f.id = s.folderId WHERE ${where} ${order}`
  }
  return `SELECT ${BASE_COLUMNS} FROM character_data_sections s WHERE ${where} ${order}`
}

// Mapeamento explícito: o banco guarda booleanos como 0/1.
function toSectionRecord(row: Record<string, unknown>): CharacterDataSectionRecord {
  const record: CharacterDataSectionRecord = {
    id: String(row.id),
    campaignId: String(row.campaignId),
    title: String(row.title),
    content: String(row.content),
    sortOrder: Number(row.sortOrder),
    enabled: Number(row.enabled) === 1,
    version: Number(row.version),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  }
  if ('folderId' in row) {
    record.folderId = row.folderId === null || row.folderId === undefined ? null : String(row.folderId)
    record.folderEnabled = Number(row.folderEnabled) !== 0
    record.folderSortOrder = row.folderSortOrder === null || row.folderSortOrder === undefined ? null : Number(row.folderSortOrder)
  }
  return record
}

function findSection(db: DatabaseSync, id: string): CharacterDataSectionRecord | undefined {
  const row = db.prepare(selectSql(db, 's.id = ?')).get(id) as unknown as Record<string, unknown> | undefined
  return row ? toSectionRecord(row) : undefined
}

function folderBelongs(db: DatabaseSync, folderId: string, campaignId: string): boolean {
  return db.prepare('SELECT 1 AS ok FROM character_data_folders WHERE id = ? AND campaignId = ?').get(folderId, campaignId) !== undefined
}

export class FolderUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FolderUnavailableError'
  }
}

// Cria uma seção para uma campanha. ID e datas são gerados no servidor, em UTC.
export function createCharacterDataSection(db: DatabaseSync, input: NewCharacterDataSection): CharacterDataSectionRecord {
  const id = randomUUID()
  const now = new Date().toISOString()
  const folderId = input.folderId ?? null
  if (folderId !== null) {
    if (!foldersAvailable(db)) throw new FolderUnavailableError('Pastas ainda não estão disponíveis neste banco (migração 0011 pendente).')
    if (!folderBelongs(db, folderId, input.campaignId)) throw new FolderUnavailableError('Pasta não encontrada nesta campanha.')
  }
  const withFolder = foldersAvailable(db)
  if (withFolder) {
    db.prepare(
      'INSERT INTO character_data_sections (id, campaignId, title, content, sortOrder, enabled, version, createdAt, updatedAt, folderId) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)',
    ).run(id, input.campaignId, input.title, input.content ?? '', input.sortOrder ?? 0, input.enabled === false ? 0 : 1, now, now, folderId)
  } else {
    db.prepare(
      'INSERT INTO character_data_sections (id, campaignId, title, content, sortOrder, enabled, version, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)',
    ).run(id, input.campaignId, input.title, input.content ?? '', input.sortOrder ?? 0, input.enabled === false ? 0 : 1, now, now)
  }
  const section = findSection(db, id)
  if (!section) throw new Error('Seção inserida não foi encontrada após a inserção')
  return section
}

// Lista as seções da campanha (soltas e em pastas) em ordem estável.
export function listCharacterDataSections(db: DatabaseSync, campaignId: string): CharacterDataSectionRecord[] {
  const rows = db.prepare(selectSql(db, 's.campaignId = ?', 'ORDER BY s.sortOrder ASC, s.createdAt ASC, s.id ASC')).all(campaignId) as unknown as Record<string, unknown>[]
  return rows.map(toSectionRecord)
}

// Exclui somente a seção indicada, e apenas se ela pertencer à campanha informada.
export function deleteCharacterDataSection(db: DatabaseSync, sectionId: string, campaignId: string): boolean {
  const result = db.prepare('DELETE FROM character_data_sections WHERE id = ? AND campaignId = ?').run(sectionId, campaignId)
  return Number(result.changes) > 0
}

export interface CharacterDataSectionUpdate {
  sectionId: string
  campaignId: string
  expectedVersion: number
  // folderId: undefined = não mexe; null = tira da pasta; string = move para a pasta.
  patch: { title?: string; content?: string; sortOrder?: number; enabled?: boolean; folderId?: string | null }
}

export type UpdateCharacterDataSectionResult =
  | { status: 'updated'; section: CharacterDataSectionRecord }
  | { status: 'not_found' }
  | { status: 'folder_not_found' }
  | { status: 'version_conflict'; currentVersion: number }

// Atualização atômica: só altera a seção quando id, campaignId e version correspondem aos dados guardados.
export function updateCharacterDataSection(db: DatabaseSync, input: CharacterDataSectionUpdate): UpdateCharacterDataSectionResult {
  db.exec('BEGIN IMMEDIATE;')
  try {
    const current = db.prepare('SELECT version FROM character_data_sections WHERE id = ? AND campaignId = ?').get(input.sectionId, input.campaignId) as
      | { version: number }
      | undefined
    if (!current) {
      db.exec('ROLLBACK;')
      return { status: 'not_found' }
    }
    const currentVersion = Number(current.version)
    if (currentVersion !== input.expectedVersion) {
      db.exec('ROLLBACK;')
      return { status: 'version_conflict', currentVersion }
    }

    const moving = input.patch.folderId !== undefined
    const withFolder = foldersAvailable(db)
    if (moving) {
      if (!withFolder || (input.patch.folderId !== null && !folderBelongs(db, input.patch.folderId as string, input.campaignId))) {
        db.exec('ROLLBACK;')
        return { status: 'folder_not_found' }
      }
    }

    const now = new Date().toISOString()
    const result = db
      .prepare(
        `UPDATE character_data_sections
         SET title = COALESCE(?, title), content = COALESCE(?, content), sortOrder = COALESCE(?, sortOrder), enabled = COALESCE(?, enabled),
             version = version + 1, updatedAt = ?
         WHERE id = ? AND campaignId = ? AND version = ?`,
      )
      .run(
        input.patch.title ?? null,
        input.patch.content ?? null,
        input.patch.sortOrder ?? null,
        input.patch.enabled === undefined ? null : input.patch.enabled ? 1 : 0,
        now,
        input.sectionId,
        input.campaignId,
        input.expectedVersion,
      )
    if (Number(result.changes) !== 1) {
      db.exec('ROLLBACK;')
      return { status: 'version_conflict', currentVersion }
    }
    if (moving) {
      db.prepare('UPDATE character_data_sections SET folderId = ? WHERE id = ? AND campaignId = ?').run(input.patch.folderId ?? null, input.sectionId, input.campaignId)
    }

    const section = findSection(db, input.sectionId) as CharacterDataSectionRecord
    db.exec('COMMIT;')
    return { status: 'updated', section }
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
}

// ---------------------------------------------------------------- Pastas

function toFolderRecord(row: Record<string, unknown>): CharacterDataFolderRecord {
  return {
    id: String(row.id),
    campaignId: String(row.campaignId),
    title: String(row.title),
    sortOrder: Number(row.sortOrder),
    enabled: Number(row.enabled) === 1,
    version: Number(row.version),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  }
}

const FOLDER_SELECT = 'SELECT id, campaignId, title, sortOrder, enabled, version, createdAt, updatedAt FROM character_data_folders'

export function listCharacterDataFolders(db: DatabaseSync, campaignId: string): CharacterDataFolderRecord[] {
  if (!foldersAvailable(db)) return []
  const rows = db.prepare(`${FOLDER_SELECT} WHERE campaignId = ? ORDER BY sortOrder ASC, createdAt ASC, id ASC`).all(campaignId) as unknown as Record<string, unknown>[]
  return rows.map(toFolderRecord)
}

export function createCharacterDataFolder(db: DatabaseSync, input: { campaignId: string; title: string; sortOrder?: number; enabled?: boolean }): CharacterDataFolderRecord {
  if (!foldersAvailable(db)) throw new FolderUnavailableError('Pastas ainda não estão disponíveis neste banco (migração 0011 pendente).')
  const id = randomUUID()
  const now = new Date().toISOString()
  // Sem ordem informada, a pasta nova vai para o fim.
  const next = (db.prepare('SELECT COALESCE(MAX(sortOrder), -1) + 1 AS n FROM character_data_folders WHERE campaignId = ?').get(input.campaignId) as { n: number }).n
  db.prepare('INSERT INTO character_data_folders (id, campaignId, title, sortOrder, enabled, version, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, 1, ?, ?)').run(
    id,
    input.campaignId,
    input.title,
    input.sortOrder ?? Number(next),
    input.enabled === false ? 0 : 1,
    now,
    now,
  )
  const row = db.prepare(`${FOLDER_SELECT} WHERE id = ?`).get(id) as unknown as Record<string, unknown>
  return toFolderRecord(row)
}

export type UpdateFolderResult =
  | { status: 'updated'; folder: CharacterDataFolderRecord }
  | { status: 'not_found' }
  | { status: 'version_conflict'; currentVersion: number }

export function updateCharacterDataFolder(
  db: DatabaseSync,
  input: { folderId: string; campaignId: string; expectedVersion: number; patch: { title?: string; enabled?: boolean } },
): UpdateFolderResult {
  db.exec('BEGIN IMMEDIATE;')
  try {
    const current = db.prepare('SELECT version FROM character_data_folders WHERE id = ? AND campaignId = ?').get(input.folderId, input.campaignId) as { version: number } | undefined
    if (!current) {
      db.exec('ROLLBACK;')
      return { status: 'not_found' }
    }
    if (Number(current.version) !== input.expectedVersion) {
      db.exec('ROLLBACK;')
      return { status: 'version_conflict', currentVersion: Number(current.version) }
    }
    db.prepare('UPDATE character_data_folders SET title = COALESCE(?, title), enabled = COALESCE(?, enabled), version = version + 1, updatedAt = ? WHERE id = ? AND campaignId = ?').run(
      input.patch.title ?? null,
      input.patch.enabled === undefined ? null : input.patch.enabled ? 1 : 0,
      new Date().toISOString(),
      input.folderId,
      input.campaignId,
    )
    const row = db.prepare(`${FOLDER_SELECT} WHERE id = ?`).get(input.folderId) as unknown as Record<string, unknown>
    db.exec('COMMIT;')
    return { status: 'updated', folder: toFolderRecord(row) }
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
}

// Exclui a pasta. 'keep': as seções saem da pasta e ficam soltas (nada de conteúdo se perde). 'delete': as seções vão junto.
export function deleteCharacterDataFolder(
  db: DatabaseSync,
  folderId: string,
  campaignId: string,
  sections: 'keep' | 'delete',
): { status: 'deleted'; sectionsAffected: number } | { status: 'not_found' } {
  db.exec('BEGIN IMMEDIATE;')
  try {
    if (!folderBelongs(db, folderId, campaignId)) {
      db.exec('ROLLBACK;')
      return { status: 'not_found' }
    }
    const count = Number((db.prepare('SELECT COUNT(*) AS n FROM character_data_sections WHERE folderId = ? AND campaignId = ?').get(folderId, campaignId) as { n: number }).n)
    if (sections === 'delete') db.prepare('DELETE FROM character_data_sections WHERE folderId = ? AND campaignId = ?').run(folderId, campaignId)
    else db.prepare('UPDATE character_data_sections SET folderId = NULL WHERE folderId = ? AND campaignId = ?').run(folderId, campaignId)
    db.prepare('DELETE FROM character_data_folders WHERE id = ? AND campaignId = ?').run(folderId, campaignId)
    db.exec('COMMIT;')
    return { status: 'deleted', sectionsAffected: count }
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
}

export interface ReorderInput {
  // IDs de pastas na nova ordem.
  folders: string[]
  // Grupos de seções: folderId null = soltas. Cada seção listada passa a pertencer ao grupo, na posição indicada.
  groups: Array<{ folderId: string | null; sectionIds: string[] }>
}

// Reordena/move em uma transação. Tudo precisa pertencer à campanha; qualquer ID estranho recusa sem gravar nada.
// Organização não altera o conteúdo: a versão das seções NÃO muda (uma edição aberta não gera conflito por causa disso).
export function reorderCharacterData(db: DatabaseSync, campaignId: string, input: ReorderInput): { status: 'ok' } | { status: 'invalid'; reason: string } {
  if (!foldersAvailable(db)) return { status: 'invalid', reason: 'Pastas ainda não estão disponíveis neste banco (migração 0011 pendente).' }
  db.exec('BEGIN IMMEDIATE;')
  try {
    const folderIds = new Set((db.prepare('SELECT id FROM character_data_folders WHERE campaignId = ?').all(campaignId) as unknown as Array<{ id: string }>).map((r) => r.id))
    const sectionIds = new Set((db.prepare('SELECT id FROM character_data_sections WHERE campaignId = ?').all(campaignId) as unknown as Array<{ id: string }>).map((r) => r.id))
    const seenFolders = new Set<string>()
    for (const id of input.folders) {
      if (!folderIds.has(id) || seenFolders.has(id)) {
        db.exec('ROLLBACK;')
        return { status: 'invalid', reason: 'Lista de pastas inválida (pasta desconhecida ou repetida).' }
      }
      seenFolders.add(id)
    }
    const seenSections = new Set<string>()
    for (const group of input.groups) {
      if (group.folderId !== null && !folderIds.has(group.folderId)) {
        db.exec('ROLLBACK;')
        return { status: 'invalid', reason: 'Grupo com pasta desconhecida.' }
      }
      for (const id of group.sectionIds) {
        if (!sectionIds.has(id) || seenSections.has(id)) {
          db.exec('ROLLBACK;')
          return { status: 'invalid', reason: 'Lista de seções inválida (seção desconhecida ou repetida).' }
        }
        seenSections.add(id)
      }
    }
    const folderUpdate = db.prepare('UPDATE character_data_folders SET sortOrder = ? WHERE id = ? AND campaignId = ?')
    input.folders.forEach((id, index) => folderUpdate.run(index, id, campaignId))
    const sectionUpdate = db.prepare('UPDATE character_data_sections SET sortOrder = ?, folderId = ? WHERE id = ? AND campaignId = ?')
    for (const group of input.groups) group.sectionIds.forEach((id, index) => sectionUpdate.run(index, group.folderId, id, campaignId))
    db.exec('COMMIT;')
    return { status: 'ok' }
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
}

