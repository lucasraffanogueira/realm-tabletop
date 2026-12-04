import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { campaignExists } from './campaignRepository.js'
import type { CampaignSummaryRecord, CampaignSummaryRevisionRecord } from './schema.js'

// Repositório do Campaign Summary (tabelas campaign_summaries e campaign_summary_revisions, migração 0003).
//
// Regras:
// - Cada campanha tem no máximo um Summary atual. A versão 0 significa "ainda não existe Summary".
// - Salvar um conteúdo diferente do atual cria a versão seguinte e uma revisão completa, com origem 'manual'.
// - Salvar o mesmo conteúdo que já está guardado não altera nada: sem nova versão e sem nova revisão.
// - Toda gravação exige expectedVersion (a versão que o editor carregou). Se não bater, nada é alterado.
// - Restaurar uma versão antiga cria uma NOVA versão, com origem 'restore'. Nenhuma versão é apagada.
// - Cada escrita roda em BEGIN IMMEDIATE: ou tudo é gravado, ou nada é.
// - Antes de gravar, confere-se que a versão atual é igual à maior revisão guardada. Se não for, a escrita é recusada.

export type CampaignSummaryRevisionInfo = Omit<CampaignSummaryRevisionRecord, 'content'>

// Histórico inconsistente com o Summary atual. Nada é gravado; a rota responde com erro interno.
export class CampaignSummaryConsistencyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CampaignSummaryConsistencyError'
  }
}

export interface SaveCampaignSummaryInput {
  campaignId: string
  content: string
  expectedVersion: number
  // Origem da revisão (COMANDO 079): 'manual' por padrão; a consolidação automática grava 'automatic'.
  origin?: 'manual' | 'automatic'
}

export type SaveCampaignSummaryResult =
  | { status: 'created'; summary: CampaignSummaryRecord }
  | { status: 'updated'; summary: CampaignSummaryRecord }
  | { status: 'unchanged'; summary: CampaignSummaryRecord }
  | { status: 'version_conflict'; currentVersion: number }
  | { status: 'campaign_not_found' }

export interface RestoreCampaignSummaryInput {
  campaignId: string
  sourceVersion: number
  expectedVersion: number
}

export type RestoreCampaignSummaryResult =
  | { status: 'restored'; summary: CampaignSummaryRecord; restoredFromVersion: number }
  | { status: 'unchanged'; summary: CampaignSummaryRecord; restoredFromVersion: number }
  | { status: 'version_conflict'; currentVersion: number }
  | { status: 'revision_not_found' }
  | { status: 'campaign_not_found' }

type Row = Record<string, unknown>

const SUMMARY_COLUMNS = 'id, campaignId, content, version, createdAt, updatedAt'
const REVISION_COLUMNS = 'id, campaignId, version, content, origin, createdAt'
const REVISION_INFO_COLUMNS = 'id, campaignId, version, origin, createdAt'

const INSERT_SUMMARY_SQL = `
  INSERT INTO campaign_summaries (id, campaignId, content, version, createdAt, updatedAt)
  VALUES (?, ?, ?, ?, ?, ?)
`

// A atualização só ocorre se a versão guardada ainda for a esperada. Dentro de BEGIN IMMEDIATE isso já é garantido.
const UPDATE_SUMMARY_SQL = `
  UPDATE campaign_summaries
  SET content = ?, version = ?, updatedAt = ?
  WHERE campaignId = ? AND version = ?
`

const INSERT_REVISION_SQL = `
  INSERT INTO campaign_summary_revisions (id, campaignId, version, content, origin, createdAt)
  VALUES (?, ?, ?, ?, ?, ?)
`

function toSummary(row: Row): CampaignSummaryRecord {
  return {
    id: String(row.id),
    campaignId: String(row.campaignId),
    content: String(row.content),
    version: Number(row.version),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  }
}

function toRevision(row: Row): CampaignSummaryRevisionRecord {
  return {
    id: String(row.id),
    campaignId: String(row.campaignId),
    version: Number(row.version),
    content: String(row.content),
    origin: String(row.origin) as CampaignSummaryRevisionRecord['origin'],
    createdAt: String(row.createdAt),
  }
}

function toRevisionInfo(row: Row): CampaignSummaryRevisionInfo {
  return {
    id: String(row.id),
    campaignId: String(row.campaignId),
    version: Number(row.version),
    origin: String(row.origin) as CampaignSummaryRevisionRecord['origin'],
    createdAt: String(row.createdAt),
  }
}

// Summary atual da campanha, ou null se ainda não existe. Não confere se a campanha existe.
export function getCampaignSummary(db: DatabaseSync, campaignId: string): CampaignSummaryRecord | null {
  const row = db
    .prepare(`SELECT ${SUMMARY_COLUMNS} FROM campaign_summaries WHERE campaignId = ?`)
    .get(campaignId) as unknown as Row | undefined
  return row ? toSummary(row) : null
}

// Metadados das revisões, sem o conteúdo, da mais nova para a mais antiga.
export function listCampaignSummaryRevisions(db: DatabaseSync, campaignId: string): CampaignSummaryRevisionInfo[] {
  const rows = db
    .prepare(`SELECT ${REVISION_INFO_COLUMNS} FROM campaign_summary_revisions WHERE campaignId = ? ORDER BY version DESC`)
    .all(campaignId) as unknown as Row[]
  return rows.map(toRevisionInfo)
}

// Uma revisão completa, com o conteúdo. Null se essa versão não existe nesta campanha.
export function getCampaignSummaryRevision(
  db: DatabaseSync,
  campaignId: string,
  version: number,
): CampaignSummaryRevisionRecord | null {
  const row = db
    .prepare(`SELECT ${REVISION_COLUMNS} FROM campaign_summary_revisions WHERE campaignId = ? AND version = ?`)
    .get(campaignId, version) as unknown as Row | undefined
  return row ? toRevision(row) : null
}

// Executa o trabalho dentro de uma transação imediata. Qualquer exceção desfaz tudo.
function inTransaction<T>(db: DatabaseSync, work: () => T): T {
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

function currentVersionOf(summary: CampaignSummaryRecord | null): number {
  return summary ? summary.version : 0
}

// Confere que a maior versão no histórico é a versão atual do Summary (0 quando não há Summary).
function assertHistoryMatches(db: DatabaseSync, campaignId: string, summary: CampaignSummaryRecord | null): void {
  const row = db
    .prepare('SELECT MAX(version) AS maxVersion FROM campaign_summary_revisions WHERE campaignId = ?')
    .get(campaignId) as unknown as { maxVersion: number | null } | undefined
  const highest = row && row.maxVersion !== null ? Number(row.maxVersion) : 0
  const expected = currentVersionOf(summary)
  if (highest !== expected) {
    throw new CampaignSummaryConsistencyError(
      `Histórico do Campaign Summary inconsistente: versão atual ${expected}, maior revisão ${highest}.`,
    )
  }
}

function requireSummary(db: DatabaseSync, campaignId: string): CampaignSummaryRecord {
  const summary = getCampaignSummary(db, campaignId)
  if (!summary) {
    throw new CampaignSummaryConsistencyError('O Summary gravado não foi encontrado após a gravação.')
  }
  return summary
}

function updateSummaryRow(
  db: DatabaseSync,
  campaignId: string,
  expectedVersion: number,
  content: string,
  nextVersion: number,
  now: string,
): void {
  const result = db.prepare(UPDATE_SUMMARY_SQL).run(content, nextVersion, now, campaignId, expectedVersion)
  if (Number(result.changes) !== 1) {
    throw new CampaignSummaryConsistencyError('O Summary não foi atualizado: a versão mudou durante a transação.')
  }
}

function insertRevision(
  db: DatabaseSync,
  campaignId: string,
  version: number,
  content: string,
  origin: CampaignSummaryRevisionRecord['origin'],
  now: string,
): void {
  db.prepare(INSERT_REVISION_SQL).run(randomUUID(), campaignId, version, content, origin, now)
}

// Grava o Summary da campanha com controle de versão.
// expectedVersion 0 cria o primeiro Summary. Outro valor só grava se for igual à versão atual.
export function saveCampaignSummary(db: DatabaseSync, input: SaveCampaignSummaryInput): SaveCampaignSummaryResult {
  return inTransaction(db, (): SaveCampaignSummaryResult => {
    if (!campaignExists(db, input.campaignId)) {
      return { status: 'campaign_not_found' }
    }

    const current = getCampaignSummary(db, input.campaignId)
    assertHistoryMatches(db, input.campaignId, current)

    const currentVersion = currentVersionOf(current)
    if (input.expectedVersion !== currentVersion) {
      return { status: 'version_conflict', currentVersion }
    }

    const now = new Date().toISOString()
    if (current === null) {
      db.prepare(INSERT_SUMMARY_SQL).run(randomUUID(), input.campaignId, input.content, 1, now, now)
      insertRevision(db, input.campaignId, 1, input.content, input.origin ?? 'manual', now)
      return { status: 'created', summary: requireSummary(db, input.campaignId) }
    }

    // Conteúdo igual ao atual: nada muda, nem a versão, nem o histórico.
    if (current.content === input.content) {
      return { status: 'unchanged', summary: current }
    }

    const nextVersion = current.version + 1
    updateSummaryRow(db, input.campaignId, current.version, input.content, nextVersion, now)
    insertRevision(db, input.campaignId, nextVersion, input.content, input.origin ?? 'manual', now)
    return { status: 'updated', summary: requireSummary(db, input.campaignId) }
  })
}

// Restaura uma versão antiga como uma NOVA versão (origem 'restore'). As versões anteriores permanecem.
export function restoreCampaignSummaryRevision(
  db: DatabaseSync,
  input: RestoreCampaignSummaryInput,
): RestoreCampaignSummaryResult {
  return inTransaction(db, (): RestoreCampaignSummaryResult => {
    if (!campaignExists(db, input.campaignId)) {
      return { status: 'campaign_not_found' }
    }

    const current = getCampaignSummary(db, input.campaignId)
    assertHistoryMatches(db, input.campaignId, current)

    const source = getCampaignSummaryRevision(db, input.campaignId, input.sourceVersion)
    if (!source) {
      return { status: 'revision_not_found' }
    }

    const currentVersion = currentVersionOf(current)
    if (input.expectedVersion !== currentVersion) {
      return { status: 'version_conflict', currentVersion }
    }
    if (current === null) {
      // Não ocorre: se há revisão, assertHistoryMatches já exigiu um Summary atual.
      throw new CampaignSummaryConsistencyError('Há revisões sem Summary atual.')
    }

    // Restaurar o texto que já está atual não cria versão.
    if (current.content === source.content) {
      return { status: 'unchanged', summary: current, restoredFromVersion: source.version }
    }

    const nextVersion = current.version + 1
    const now = new Date().toISOString()
    updateSummaryRow(db, input.campaignId, current.version, source.content, nextVersion, now)
    insertRevision(db, input.campaignId, nextVersion, source.content, 'restore', now)
    return {
      status: 'restored',
      summary: requireSummary(db, input.campaignId),
      restoredFromVersion: source.version,
    }
  })
}
