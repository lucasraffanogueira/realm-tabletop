// Exclusão de campanha (COMANDO 073-P, estendida pelos COMANDOS 074, 075 e pela decisão de 22/11/2026).
//
// Regra do usuário: excluir uma campanha exclui TUDO o que é dela: histórico narrativo (mensagens, rodadas, revisões),
// resumo, Character Data, Character Sheet, NPC Cards, GM Guides, rolagens, retratos e as preferências de memória.
//
// Regras, na mesma transação da exclusão (BEGIN IMMEDIATE), nesta ordem:
// 1. Migração 0010 aplicada: sem ela, o banco ainda tem o gatilho que impedia excluir campanhas com histórico. Com histórico
//    e sem a migração, a exclusão é recusada, sem apagar nada, com a instrução de aplicá-la.
// 2. Confirmação: a campanha só é excluída com o nome exato. Com GM Guides, NPC Cards ou Character Sheet, a quantidade
//    vista no aviso também é conferida. Qualquer divergência recusa a exclusão sem remover nada.
// 3. Exclusão da campanha: a cascata do banco remove mensagens, rodadas, guias, fichas e revisões. Se qualquer parte falhar,
//    a transação inteira é desfeita. Os arquivos fora do banco são removidos depois do commit (src/campaignFiles.ts).
//
// Nenhuma exclusão parcial: ou a campanha e tudo que pertence a ela saem juntos, ou nada sai.
import type { DatabaseSync } from 'node:sqlite'
import { countCharacterSheetItems } from './characterSheetRepository.js'
import { hasGmGuidesTable } from './gmGuideRepository.js'
import { countNpcCards, type NpcCardCounts } from './npcCardRepository.js'

// Versão da migração que remove o gatilho de bloqueio do histórico (ver migrations.ts, 0010).
export const CAMPAIGN_DELETION_MIGRATION_VERSION = 10

export interface GmGuideCounts {
  total: number
  archived: number
}

export type { NpcCardCounts }

export interface CharacterSheetCounts {
  sections: number
  fields: number
}

export interface NarrativeCounts {
  messages: number
  turns: number
}

export interface CampaignDeletionPreview {
  campaignId: string
  name: string
  gmGuides: GmGuideCounts
  npcCards: NpcCardCounts
  characterSheet: CharacterSheetCounts
  narrative: NarrativeCounts
  // false quando a migração 0010 ainda não está aplicada. Com histórico narrativo, a exclusão fica recusada até ela estar.
  migrationApplied: boolean
}

export interface DeletionConfirmation {
  confirmName?: string
  expectedGmGuideCount?: number
  expectedNpcCardCount?: number
  expectedCharacterSheetItemCount?: number
}

export class DeletionNeedsMigrationError extends Error {
  constructor() {
    super(
      'Esta campanha tem histórico narrativo. Para excluí-la por completo, o banco precisa da migração 0010 (exclusão de campanha com histórico). Nada foi excluído.',
    )
    this.name = 'DeletionNeedsMigrationError'
  }
}

export class NameConfirmationRequiredError extends Error {
  constructor() {
    super('Para excluir a campanha, digite o nome exato dela. Nada foi excluído.')
    this.name = 'NameConfirmationRequiredError'
  }
}

export class CharacterSheetConfirmationRequiredError extends Error {
  readonly characterSheetItemCount: number
  constructor(characterSheetItemCount: number) {
    super('Esta campanha tem itens na Character Sheet. Para excluí-la, confirme o nome exato e a quantidade de itens. Nada foi excluído.')
    this.name = 'CharacterSheetConfirmationRequiredError'
    this.characterSheetItemCount = characterSheetItemCount
  }
}

export class CharacterSheetCountChangedError extends Error {
  readonly currentCharacterSheetItemCount: number
  constructor(currentCharacterSheetItemCount: number) {
    super('A quantidade de itens da Character Sheet mudou desde a consulta. Revise o aviso antes de excluir. Nada foi excluído.')
    this.name = 'CharacterSheetCountChangedError'
    this.currentCharacterSheetItemCount = currentCharacterSheetItemCount
  }
}

export class GmGuidesConfirmationRequiredError extends Error {
  readonly gmGuideCount: number
  constructor(gmGuideCount: number) {
    super('Esta campanha tem GM Guides. Para excluí-la, confirme o nome exato e a quantidade de guias. Nada foi excluído.')
    this.name = 'GmGuidesConfirmationRequiredError'
    this.gmGuideCount = gmGuideCount
  }
}

export class NpcCardsConfirmationRequiredError extends Error {
  readonly npcCardCount: number
  constructor(npcCardCount: number) {
    super('Esta campanha tem NPC Cards. Para excluí-la, confirme o nome exato e a quantidade de fichas. Nada foi excluído.')
    this.name = 'NpcCardsConfirmationRequiredError'
    this.npcCardCount = npcCardCount
  }
}

export class DeletionNameMismatchError extends Error {
  constructor() {
    super('O nome digitado não confere com o nome da campanha. Nada foi excluído.')
    this.name = 'DeletionNameMismatchError'
  }
}

export class GmGuidesCountChangedError extends Error {
  readonly currentGmGuideCount: number
  constructor(currentGmGuideCount: number) {
    super('A quantidade de GM Guides mudou desde a consulta. Revise o aviso antes de excluir. Nada foi excluído.')
    this.name = 'GmGuidesCountChangedError'
    this.currentGmGuideCount = currentGmGuideCount
  }
}

export class NpcCardsCountChangedError extends Error {
  readonly currentNpcCardCount: number
  constructor(currentNpcCardCount: number) {
    super('A quantidade de NPC Cards mudou desde a consulta. Revise o aviso antes de excluir. Nada foi excluído.')
    this.name = 'NpcCardsCountChangedError'
    this.currentNpcCardCount = currentNpcCardCount
  }
}

// Contagem de guias da campanha. Sem a tabela (banco na 0005), não há guias.
export function countGmGuides(db: DatabaseSync, campaignId: string): GmGuideCounts {
  if (!hasGmGuidesTable(db)) return { total: 0, archived: 0 }
  const row = db
    .prepare(
      `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN archivedAt IS NOT NULL THEN 1 ELSE 0 END), 0) AS archived
       FROM gm_guides WHERE campaignId = ?`,
    )
    .get(campaignId) as { total: number; archived: number }
  return { total: Number(row.total), archived: Number(row.archived) }
}

function tableExists(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined
}

// Histórico narrativo da campanha: mensagens e rodadas (turnos). Só leitura. Tabela ausente (banco antigo) conta zero.
export function countNarrativeHistory(db: DatabaseSync, campaignId: string): NarrativeCounts {
  const messages = tableExists(db, 'narrative_messages')
    ? Number((db.prepare('SELECT COUNT(*) AS n FROM narrative_messages WHERE campaignId = ?').get(campaignId) as { n: number }).n)
    : 0
  const turns = tableExists(db, 'narrative_turns')
    ? Number((db.prepare('SELECT COUNT(*) AS n FROM narrative_turns WHERE campaignId = ?').get(campaignId) as { n: number }).n)
    : 0
  return { messages, turns }
}

// true quando a migração informada já está registrada no banco.
export function isMigrationApplied(db: DatabaseSync, version: number): boolean {
  if (!tableExists(db, 'schema_migrations')) return false
  return db.prepare('SELECT 1 AS x FROM schema_migrations WHERE version = ?').get(version) !== undefined
}

// Leitura para o aviso de exclusão. Não altera nada. null quando a campanha não existe.
export function previewCampaignDeletion(db: DatabaseSync, campaignId: string): CampaignDeletionPreview | null {
  const campaign = db.prepare('SELECT name FROM campaigns WHERE id = ?').get(campaignId) as { name: string } | undefined
  if (!campaign) return null
  return {
    campaignId,
    name: campaign.name,
    gmGuides: countGmGuides(db, campaignId),
    npcCards: countNpcCards(db, campaignId),
    characterSheet: characterSheetCounts(db, campaignId),
    narrative: countNarrativeHistory(db, campaignId),
    migrationApplied: isMigrationApplied(db, CAMPAIGN_DELETION_MIGRATION_VERSION),
  }
}

function characterSheetCounts(db: DatabaseSync, campaignId: string): CharacterSheetCounts {
  const counts = countCharacterSheetItems(db, campaignId)
  return { sections: counts.sections, fields: counts.fields }
}

// Exclui a campanha com as regras acima. Retorna false se ela não existir. Lança erro tipado quando recusa.
export function deleteCampaignWithProtection(db: DatabaseSync, campaignId: string, confirmation: DeletionConfirmation = {}): boolean {
  db.exec('BEGIN IMMEDIATE;')
  try {
    const campaign = db.prepare('SELECT name FROM campaigns WHERE id = ?').get(campaignId) as { name: string } | undefined
    if (!campaign) {
      db.exec('COMMIT;')
      return false
    }

    const narrative = countNarrativeHistory(db, campaignId)
    const hasHistory = narrative.messages > 0 || narrative.turns > 0
    if (hasHistory && !isMigrationApplied(db, CAMPAIGN_DELETION_MIGRATION_VERSION)) throw new DeletionNeedsMigrationError()

    const guides = countGmGuides(db, campaignId).total
    const npcs = countNpcCards(db, campaignId).total
    const sheetCounts = countCharacterSheetItems(db, campaignId)
    const sheetItems = sheetCounts.sections + sheetCounts.fields
    if (hasHistory || guides > 0 || npcs > 0 || sheetItems > 0) {
      if (confirmation.confirmName === undefined) {
        if (guides > 0) throw new GmGuidesConfirmationRequiredError(guides)
        if (npcs > 0) throw new NpcCardsConfirmationRequiredError(npcs)
        if (sheetItems > 0) throw new CharacterSheetConfirmationRequiredError(sheetItems)
        throw new NameConfirmationRequiredError()
      }
      if (guides > 0 && confirmation.expectedGmGuideCount === undefined) throw new GmGuidesConfirmationRequiredError(guides)
      if (npcs > 0 && confirmation.expectedNpcCardCount === undefined) throw new NpcCardsConfirmationRequiredError(npcs)
      if (sheetItems > 0 && confirmation.expectedCharacterSheetItemCount === undefined) {
        throw new CharacterSheetConfirmationRequiredError(sheetItems)
      }
      if (confirmation.confirmName !== campaign.name) throw new DeletionNameMismatchError()
      if (guides > 0 && confirmation.expectedGmGuideCount !== guides) throw new GmGuidesCountChangedError(guides)
      if (npcs > 0 && confirmation.expectedNpcCardCount !== npcs) throw new NpcCardsCountChangedError(npcs)
      if (sheetItems > 0 && confirmation.expectedCharacterSheetItemCount !== sheetItems) {
        throw new CharacterSheetCountChangedError(sheetItems)
      }
    }

    const result = db.prepare('DELETE FROM campaigns WHERE id = ?').run(campaignId)
    db.exec('COMMIT;')
    return Number(result.changes) > 0
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
}

export type ParsedConfirmation = { ok: true; value: DeletionConfirmation } | { ok: false; error: string }

// Corpo opcional da exclusão. Ausente ou vazio: sem confirmação (válido só para campanha sem histórico, guias nem fichas).
export function parseDeletionConfirmation(body: unknown): ParsedConfirmation {
  if (body === undefined || body === null) return { ok: true, value: {} }
  if (typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'Corpo da requisição inválido.' }
  const data = body as Record<string, unknown>
  const value: DeletionConfirmation = {}
  if (data.confirmName !== undefined) {
    if (typeof data.confirmName !== 'string') return { ok: false, error: 'confirmName deve ser texto.' }
    value.confirmName = data.confirmName
  }
  for (const key of ['expectedGmGuideCount', 'expectedNpcCardCount', 'expectedCharacterSheetItemCount'] as const) {
    const count = data[key]
    if (count === undefined) continue
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
      return { ok: false, error: `${key} deve ser um número inteiro maior ou igual a zero.` }
    }
    value[key] = count
  }
  return { ok: true, value }
}
