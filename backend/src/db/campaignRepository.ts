import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { NewCampaignInput } from '../campaignInput.js'
import type { CampaignRecord } from './schema.js'

// Lista as campanhas da mais recentemente alterada para a mais antiga.
const LIST_CAMPAIGNS_SQL = `
  SELECT id, name, description, createdAt, updatedAt
  FROM campaigns
  ORDER BY updatedAt DESC, createdAt DESC, id ASC
`

const INSERT_CAMPAIGN_SQL = `
  INSERT INTO campaigns (id, name, description, createdAt, updatedAt)
  VALUES (?, ?, ?, ?, ?)
`

const FIND_CAMPAIGN_BY_ID_SQL = `
  SELECT id, name, description, createdAt, updatedAt
  FROM campaigns
  WHERE id = ?
`

// Mapeamento explícito: somente os cinco campos definidos aqui chegam às respostas HTTP.
function toCampaignRecord(row: Record<string, unknown>): CampaignRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    description: row.description === null ? null : String(row.description),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  }
}

export function listCampaigns(db: DatabaseSync): CampaignRecord[] {
  const rows = db.prepare(LIST_CAMPAIGNS_SQL).all() as unknown as Record<string, unknown>[]
  return rows.map(toCampaignRecord)
}

// Cria uma campanha. O ID e as datas são gerados aqui, no servidor, nunca vindos do cliente.
export function createCampaign(db: DatabaseSync, input: NewCampaignInput): CampaignRecord {
  const id = randomUUID()
  const now = new Date().toISOString()

  db.prepare(INSERT_CAMPAIGN_SQL).run(id, input.name, input.description, now, now)

  const row = db.prepare(FIND_CAMPAIGN_BY_ID_SQL).get(id) as unknown as Record<string, unknown> | undefined
  if (!row) {
    throw new Error('Campanha inserida não foi encontrada após a inserção')
  }
  return toCampaignRecord(row)
}

const DELETE_CAMPAIGN_SQL = `
  DELETE FROM campaigns
  WHERE id = ?
`

// Exclui somente a campanha com o ID informado, com a cascata do banco (mensagens, rodadas, guias, fichas e revisões).
// Retorna false se ela não existir. Esta função é a exclusão crua: as confirmações e a verificação ficam em
// campaignDeletion.ts (deleteCampaignWithProtection), que é o caminho usado pela API.
export function deleteCampaign(db: DatabaseSync, id: string): boolean {
  const result = db.prepare(DELETE_CAMPAIGN_SQL).run(id)
  return Number(result.changes) > 0
}

const CAMPAIGN_EXISTS_SQL = `
  SELECT 1 AS found
  FROM campaigns
  WHERE id = ?
`

// Verifica se a campanha existe, sem ler seus dados.
export function campaignExists(db: DatabaseSync, id: string): boolean {
  return db.prepare(CAMPAIGN_EXISTS_SQL).get(id) !== undefined
}