// Repositório da Character Sheet (COMANDO 075). Todas as consultas filtram pela campanha. Gravações usam BEGIN IMMEDIATE.
// A ficha inteira é gravada de uma vez, com expectedVersion: uma gravação com versão antiga responde conflito e nada muda.
// Sem alteração de conteúdo, a versão não sobe e nenhuma revisão é criada. Revisões são snapshots JSON completos e imutáveis.
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  canonicalSheetContent,
  type CharacterSheetFieldType,
  type SaveCharacterSheetInput,
  type SheetFieldInput,
  type SheetSectionInput,
} from '../characterSheetInput.js'
import { campaignExists } from './campaignRepository.js'

export interface SheetFieldRecord {
  id: string
  label: string
  fieldType: CharacterSheetFieldType
  value: string
  sortOrder: number
}

export interface SheetSectionRecord {
  id: string
  title: string
  sortOrder: number
  fields: SheetFieldRecord[]
}

export interface CharacterSheetRecord {
  campaignId: string
  // 0 quando a campanha ainda não tem ficha gravada.
  version: number
  updatedAt: string | null
  sections: SheetSectionRecord[]
}

export interface CharacterSheetRevisionSummary {
  version: number
  origin: 'save' | 'restore'
  createdAt: string
  sectionCount: number
  fieldCount: number
}

export interface CharacterSheetRevisionRecord {
  version: number
  origin: 'save' | 'restore'
  createdAt: string
  sections: SheetSectionRecord[]
}

const TABLES = ['character_sheets', 'character_sheet_sections', 'character_sheet_fields', 'character_sheet_revisions'] as const

// Confere se a migração 0008 está aplicada. Só leitura.
export function hasCharacterSheetTables(db: DatabaseSync): boolean {
  const placeholders = TABLES.map(() => '?').join(', ')
  const rows = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${placeholders})`)
    .all(...TABLES) as unknown as Array<{ name: string }>
  return rows.length === TABLES.length
}

// Estado guardado, com as datas de criação de cada item (usadas para preservar createdAt quando o item continua existindo).
interface StoredItemIds {
  sectionCreatedAt: Map<string, string>
  fieldCreatedAt: Map<string, string>
}

interface StoredSheet {
  version: number
  updatedAt: string | null
  sections: SheetSectionRecord[]
  ids: StoredItemIds
}

function readStoredSheet(db: DatabaseSync, campaignId: string): StoredSheet {
  const header = db
    .prepare('SELECT version, updatedAt FROM character_sheets WHERE campaignId = ?')
    .get(campaignId) as unknown as { version: number; updatedAt: string } | undefined
  const sectionRows = db
    .prepare('SELECT id, title, sortOrder, createdAt FROM character_sheet_sections WHERE campaignId = ? ORDER BY sortOrder ASC, id ASC')
    .all(campaignId) as unknown as Array<{ id: string; title: string; sortOrder: number; createdAt: string }>
  const fieldRows = db
    .prepare(
      'SELECT id, sectionId, label, fieldType, value, sortOrder, createdAt FROM character_sheet_fields WHERE campaignId = ? ORDER BY sectionId ASC, sortOrder ASC, id ASC',
    )
    .all(campaignId) as unknown as Array<{
    id: string
    sectionId: string
    label: string
    fieldType: CharacterSheetFieldType
    value: string
    sortOrder: number
    createdAt: string
  }>

  const ids: StoredItemIds = { sectionCreatedAt: new Map(), fieldCreatedAt: new Map() }
  const fieldsBySection = new Map<string, SheetFieldRecord[]>()
  for (const row of fieldRows) {
    ids.fieldCreatedAt.set(row.id, row.createdAt)
    const list = fieldsBySection.get(row.sectionId) ?? []
    list.push({ id: row.id, label: row.label, fieldType: row.fieldType, value: row.value, sortOrder: Number(row.sortOrder) })
    fieldsBySection.set(row.sectionId, list)
  }
  const sections: SheetSectionRecord[] = sectionRows.map((row) => {
    ids.sectionCreatedAt.set(row.id, row.createdAt)
    return {
      id: row.id,
      title: row.title,
      sortOrder: Number(row.sortOrder),
      fields: fieldsBySection.get(row.id) ?? [],
    }
  })

  return {
    version: header ? Number(header.version) : 0,
    updatedAt: header ? header.updatedAt : null,
    sections,
    ids,
  }
}

function toRecord(campaignId: string, stored: StoredSheet): CharacterSheetRecord {
  return { campaignId, version: stored.version, updatedAt: stored.updatedAt, sections: stored.sections }
}

// Escolhe o identificador de um item: reaproveita o id enviado somente se ele já existe nesta campanha e ainda não foi usado.
function pickId(candidate: string | undefined, existing: Map<string, string>, used: Set<string>): string {
  if (candidate !== undefined && existing.has(candidate) && !used.has(candidate)) {
    used.add(candidate)
    return candidate
  }
  let id = randomUUID()
  while (existing.has(id) || used.has(id)) id = randomUUID()
  used.add(id)
  return id
}

interface NormalizedSection {
  id: string
  createdAt: string
  title: string
  sortOrder: number
  fields: Array<{ id: string; createdAt: string; label: string; fieldType: CharacterSheetFieldType; value: string; sortOrder: number }>
}

function normalizeIncoming(sections: SheetSectionInput[], stored: StoredSheet, now: string): NormalizedSection[] {
  const usedSections = new Set<string>()
  const usedFields = new Set<string>()
  return sections.map((section, sectionIndex) => {
    const sectionId = pickId(section.id, stored.ids.sectionCreatedAt, usedSections)
    return {
      id: sectionId,
      createdAt: stored.ids.sectionCreatedAt.get(sectionId) ?? now,
      title: section.title,
      sortOrder: sectionIndex,
      fields: section.fields.map((field: SheetFieldInput, fieldIndex) => {
        const fieldId = pickId(field.id, stored.ids.fieldCreatedAt, usedFields)
        return {
          id: fieldId,
          createdAt: stored.ids.fieldCreatedAt.get(fieldId) ?? now,
          label: field.label,
          fieldType: field.fieldType,
          value: field.value,
          sortOrder: fieldIndex,
        }
      }),
    }
  })
}

// Compara conteúdo ignorando identificadores. Igual ao atual: nada é gravado.
function sameContent(normalized: NormalizedSection[], stored: StoredSheet): boolean {
  return canonicalSheetContent(normalized) === canonicalSheetContent(stored.sections)
}

function withImmediateTransaction<T>(db: DatabaseSync, work: () => T): T {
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

export type SaveCharacterSheetResult =
  | { status: 'saved' | 'unchanged'; sheet: CharacterSheetRecord }
  | { status: 'campaign_not_found' }
  | { status: 'conflict'; currentVersion: number }

// Grava a ficha inteira. Chamada dentro de transação. Retorna 'saved' (nova versão) ou 'unchanged' (conteúdo igual).
function writeSheet(
  db: DatabaseSync,
  campaignId: string,
  stored: StoredSheet,
  sections: SheetSectionInput[],
  origin: 'save' | 'restore',
): { status: 'saved' | 'unchanged'; sheet: CharacterSheetRecord } {
  const now = new Date().toISOString()
  const normalized = normalizeIncoming(sections, stored, now)
  if (sameContent(normalized, stored)) {
    return { status: 'unchanged', sheet: toRecord(campaignId, stored) }
  }

  const newVersion = stored.version + 1
  if (stored.version === 0) {
    db.prepare('INSERT INTO character_sheets (campaignId, version, createdAt, updatedAt) VALUES (?, ?, ?, ?)').run(
      campaignId,
      newVersion,
      now,
      now,
    )
  } else {
    const result = db
      .prepare('UPDATE character_sheets SET version = ?, updatedAt = ? WHERE campaignId = ? AND version = ?')
      .run(newVersion, now, campaignId, stored.version)
    if (Number(result.changes) !== 1) throw new Error('Versão da ficha mudou durante a gravação')
  }

  db.prepare('DELETE FROM character_sheet_fields WHERE campaignId = ?').run(campaignId)
  db.prepare('DELETE FROM character_sheet_sections WHERE campaignId = ?').run(campaignId)

  const insertSection = db.prepare(
    'INSERT INTO character_sheet_sections (id, campaignId, title, sortOrder, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)',
  )
  const insertField = db.prepare(
    'INSERT INTO character_sheet_fields (id, sectionId, campaignId, label, fieldType, value, sortOrder, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
  for (const section of normalized) {
    insertSection.run(section.id, campaignId, section.title, section.sortOrder, section.createdAt, now)
    for (const field of section.fields) {
      insertField.run(field.id, section.id, campaignId, field.label, field.fieldType, field.value, field.sortOrder, field.createdAt, now)
    }
  }

  const snapshot = JSON.stringify({
    sections: normalized.map((section) => ({
      id: section.id,
      title: section.title,
      sortOrder: section.sortOrder,
      fields: section.fields.map((field) => ({
        id: field.id,
        label: field.label,
        fieldType: field.fieldType,
        value: field.value,
        sortOrder: field.sortOrder,
      })),
    })),
  })
  db.prepare(
    'INSERT INTO character_sheet_revisions (id, campaignId, version, origin, snapshot, createdAt) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(randomUUID(), campaignId, newVersion, origin, snapshot, now)

  return { status: 'saved', sheet: getCharacterSheet(db, campaignId) }
}

export function getCharacterSheet(db: DatabaseSync, campaignId: string): CharacterSheetRecord {
  return toRecord(campaignId, readStoredSheet(db, campaignId))
}

export function saveCharacterSheet(db: DatabaseSync, campaignId: string, input: SaveCharacterSheetInput): SaveCharacterSheetResult {
  return withImmediateTransaction(db, (): SaveCharacterSheetResult => {
    if (!campaignExists(db, campaignId)) return { status: 'campaign_not_found' }
    const stored = readStoredSheet(db, campaignId)
    if (stored.version !== input.expectedVersion) return { status: 'conflict', currentVersion: stored.version }
    return writeSheet(db, campaignId, stored, input.sections, 'save')
  })
}

export type RestoreCharacterSheetResult =
  | { status: 'restored' | 'unchanged'; sheet: CharacterSheetRecord; restoredFromVersion: number }
  | { status: 'campaign_not_found' }
  | { status: 'source_not_found' }
  | { status: 'conflict'; currentVersion: number }

// Restaura uma revisão como nova versão. O histórico anterior não é alterado.
export function restoreCharacterSheetRevision(
  db: DatabaseSync,
  campaignId: string,
  sourceVersion: number,
  expectedVersion: number,
): RestoreCharacterSheetResult {
  return withImmediateTransaction(db, (): RestoreCharacterSheetResult => {
    if (!campaignExists(db, campaignId)) return { status: 'campaign_not_found' }
    const source = getCharacterSheetRevision(db, campaignId, sourceVersion)
    if (!source) return { status: 'source_not_found' }
    const stored = readStoredSheet(db, campaignId)
    if (stored.version !== expectedVersion) return { status: 'conflict', currentVersion: stored.version }
    const result = writeSheet(db, campaignId, stored, source.sections as SheetSectionInput[], 'restore')
    return result.status === 'saved'
      ? { status: 'restored', sheet: result.sheet, restoredFromVersion: sourceVersion }
      : { status: 'unchanged', sheet: result.sheet, restoredFromVersion: sourceVersion }
  })
}

function parseSnapshot(text: string): SheetSectionRecord[] {
  const parsed = JSON.parse(text) as { sections: Array<{ id: string; title: string; sortOrder: number; fields: SheetFieldRecord[] }> }
  return parsed.sections.map((section) => ({
    id: section.id,
    title: section.title,
    sortOrder: section.sortOrder,
    fields: section.fields.map((field) => ({
      id: field.id,
      label: field.label,
      fieldType: field.fieldType,
      value: field.value,
      sortOrder: field.sortOrder,
    })),
  }))
}

export function listCharacterSheetRevisions(db: DatabaseSync, campaignId: string): CharacterSheetRevisionSummary[] {
  const rows = db
    .prepare('SELECT version, origin, createdAt, snapshot FROM character_sheet_revisions WHERE campaignId = ? ORDER BY version DESC')
    .all(campaignId) as unknown as Array<{ version: number; origin: 'save' | 'restore'; createdAt: string; snapshot: string }>
  return rows.map((row) => {
    const sections = parseSnapshot(row.snapshot)
    return {
      version: Number(row.version),
      origin: row.origin,
      createdAt: row.createdAt,
      sectionCount: sections.length,
      fieldCount: sections.reduce((total, section) => total + section.fields.length, 0),
    }
  })
}

export function getCharacterSheetRevision(db: DatabaseSync, campaignId: string, version: number): CharacterSheetRevisionRecord | null {
  const row = db
    .prepare('SELECT version, origin, createdAt, snapshot FROM character_sheet_revisions WHERE campaignId = ? AND version = ?')
    .get(campaignId, version) as unknown as { version: number; origin: 'save' | 'restore'; createdAt: string; snapshot: string } | undefined
  if (!row) return null
  return { version: Number(row.version), origin: row.origin, createdAt: row.createdAt, sections: parseSnapshot(row.snapshot) }
}

// Contagens usadas pela exclusão da campanha. Sem a migração 0008, tudo é zero.
export function countCharacterSheetItems(db: DatabaseSync, campaignId: string): { sections: number; fields: number; version: number } {
  if (!hasCharacterSheetTables(db)) return { sections: 0, fields: 0, version: 0 }
  const sections = db.prepare('SELECT COUNT(*) AS n FROM character_sheet_sections WHERE campaignId = ?').get(campaignId) as unknown as { n: number }
  const fields = db.prepare('SELECT COUNT(*) AS n FROM character_sheet_fields WHERE campaignId = ?').get(campaignId) as unknown as { n: number }
  const header = db.prepare('SELECT version FROM character_sheets WHERE campaignId = ?').get(campaignId) as unknown as { version: number } | undefined
  return { sections: Number(sections.n), fields: Number(fields.n), version: header ? Number(header.version) : 0 }
}
