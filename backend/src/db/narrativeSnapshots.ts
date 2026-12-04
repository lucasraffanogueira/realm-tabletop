// Snapshots narrativos (Fase 5): ilustrações ligadas a UMA rodada concluída da mesma campanha. Não são mapas.
// Uma rodada pode ter nenhum, um ou vários snapshots. Nenhuma rodada é obrigada a ter imagem.
// Os bytes ficam em arquivo (snapshots/<campanha>/<id>.<ext>); a tabela guarda o prompt usado, o modelo e os metadados.
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { tokenPromptFacts, type TokenPromptFacts } from './tokenImages.js'

export interface SnapshotRow {
  id: string
  campaignId: string
  turnId: string
  prompt: string
  provider: string
  model: string
  relativePath: string
  mimeType: string
  byteSize: number
  sha256: string
  pixelWidth: number
  pixelHeight: number
  createdAt: string
}

export function hasSnapshotTable(db: DatabaseSync): boolean {
  const row = db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'narrative_snapshots'").get()
  return row !== undefined
}

function snapshotOf(row: Record<string, unknown>): SnapshotRow {
  return {
    id: String(row.id),
    campaignId: String(row.campaignId),
    turnId: String(row.turnId),
    prompt: String(row.prompt),
    provider: String(row.provider),
    model: String(row.model),
    relativePath: String(row.relativePath),
    mimeType: String(row.mimeType),
    byteSize: Number(row.byteSize),
    sha256: String(row.sha256),
    pixelWidth: Number(row.pixelWidth),
    pixelHeight: Number(row.pixelHeight),
    createdAt: String(row.createdAt),
  }
}

const SNAPSHOT_COLUMNS = 'id, campaignId, turnId, prompt, provider, model, relativePath, mimeType, byteSize, sha256, pixelWidth, pixelHeight, createdAt'

export function listSnapshots(db: DatabaseSync, campaignId: string): SnapshotRow[] {
  return (db.prepare(`SELECT ${SNAPSHOT_COLUMNS} FROM narrative_snapshots WHERE campaignId = ? ORDER BY createdAt DESC, id DESC`).all(campaignId) as unknown as Array<Record<string, unknown>>).map(snapshotOf)
}

export function snapshotById(db: DatabaseSync, campaignId: string, id: string): SnapshotRow | null {
  const row = db.prepare(`SELECT ${SNAPSHOT_COLUMNS} FROM narrative_snapshots WHERE campaignId = ? AND id = ?`).get(campaignId, id) as unknown as Record<string, unknown> | undefined
  return row ? snapshotOf(row) : null
}

// Texto ATUAL de uma mensagem: a última revisão, se houver. Mensagens originais são imutáveis.
const CURRENT_TEXT = (alias: string) =>
  `COALESCE((SELECT r.content FROM narrative_message_revisions r WHERE r.messageId = ${alias}.id ORDER BY r.editNumber DESC LIMIT 1), ${alias}.content)`

export interface RoundText {
  turnId: string
  playerText: string
  gmText: string
  createdAt: string
}

// Rodada concluída da campanha. Rodada em andamento ou inexistente não gera snapshot.
export function completedRound(db: DatabaseSync, campaignId: string, turnId: string): { status: 'ok'; round: RoundText } | { status: 'not_completed' } | { status: 'not_found' } {
  const row = db
    .prepare(
      `SELECT t.id AS turnId, t.status AS status, t.createdAt AS createdAt,
              ${CURRENT_TEXT('p')} AS playerText, ${CURRENT_TEXT('g')} AS gmText
         FROM narrative_turns t
         JOIN narrative_messages p ON p.id = t.playerMessageId
         LEFT JOIN narrative_messages g ON g.id = t.responseMessageId
        WHERE t.campaignId = ? AND t.id = ?`,
    )
    .get(campaignId, turnId) as unknown as Record<string, unknown> | undefined
  if (!row) return { status: 'not_found' }
  if (row.status !== 'completed' || row.gmText === null || row.gmText === undefined) return { status: 'not_completed' }
  return {
    status: 'ok',
    round: { turnId: String(row.turnId), playerText: String(row.playerText), gmText: String(row.gmText), createdAt: String(row.createdAt) },
  }
}

export interface SceneFacts {
  location: string
  scenarioPrompt: string
  characters: Array<{ name: string; appearance: string }>
}

// Local do cenário ativo e personagens presentes nele, com aparência já estabelecida (ficha ou NPC). Sem inventar nada.
export function sceneFacts(db: DatabaseSync, campaignId: string): SceneFacts {
  const active = db
    .prepare('SELECT id, title, narrativeLocation, description FROM tabletops WHERE campaignId = ? AND active = 1')
    .get(campaignId) as unknown as { id: string; title: string; narrativeLocation: string; description: string } | undefined
  if (!active) return { location: '', scenarioPrompt: '', characters: [] }
  const visual = db.prepare('SELECT prompt FROM tabletop_scenario_visual WHERE scenarioId = ?').get(active.id) as unknown as { prompt: string } | undefined
  const presences = db
    .prepare(
      `SELECT c.id AS id, c.name AS name FROM tabletop_tokens t JOIN tabletop_characters c ON c.id = t.characterId
        WHERE t.scenarioId = ? ORDER BY c.name`,
    )
    .all(active.id) as unknown as Array<{ id: string; name: string }>
  const characters = presences.map((presence) => {
    const facts: TokenPromptFacts | null = tokenPromptFacts(db, campaignId, presence.id)
    const appearance = [facts?.species, facts?.appearance, facts?.clothing].filter((part) => part && part.length > 0).join('; ')
    return { name: presence.name, appearance }
  })
  const location = [active.title, active.narrativeLocation ? `local narrativo: ${active.narrativeLocation}` : '', active.description].filter((part) => part.length > 0).join('. ')
  return { location, scenarioPrompt: visual ? String(visual.prompt) : '', characters }
}

export function insertSnapshot(
  db: DatabaseSync,
  record: Omit<SnapshotRow, 'id' | 'createdAt'> & { id?: string },
  now = new Date().toISOString(),
): SnapshotRow {
  const id = record.id ?? randomUUID()
  db.prepare(
    `INSERT INTO narrative_snapshots (id, campaignId, turnId, prompt, provider, model, relativePath, mimeType, byteSize, sha256, pixelWidth, pixelHeight, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, record.campaignId, record.turnId, record.prompt, record.provider, record.model, record.relativePath, record.mimeType, record.byteSize, record.sha256, record.pixelWidth, record.pixelHeight, now)
  return { ...record, id, createdAt: now }
}

export function deleteSnapshot(db: DatabaseSync, campaignId: string, id: string): { status: 'deleted'; relativePath: string } | { status: 'not_found' } {
  const row = snapshotById(db, campaignId, id)
  if (row === null) return { status: 'not_found' }
  db.prepare('DELETE FROM narrative_snapshots WHERE campaignId = ? AND id = ?').run(campaignId, id)
  return { status: 'deleted', relativePath: row.relativePath }
}
