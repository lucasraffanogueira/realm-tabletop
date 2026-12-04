// Rotas da Character Sheet (COMANDO 075). Toda rota confere a campanha antes de agir; nenhuma acessa ficha de outra campanha.
// Sem a migração 0008 no banco: 503 com código character_sheet_migration_pending (nunca cria tabela silenciosamente).
import { existsSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance } from 'fastify'
import { isValidCampaignId } from './campaignInput.js'
import { campaignExists } from './db/campaignRepository.js'
import { openDatabase } from './db/connection.js'
import {
  getCharacterSheet,
  getCharacterSheetRevision,
  hasCharacterSheetTables,
  listCharacterSheetRevisions,
  restoreCharacterSheetRevision,
  saveCharacterSheet,
} from './db/characterSheetRepository.js'
import { renderCharacterSheetContextText } from './characterSheetContext.js'
import {
  CHARACTER_SHEET_LIMITS,
  parseCharacterSheetRestore,
  parseCharacterSheetRevisionVersion,
  parseSaveCharacterSheet,
} from './characterSheetInput.js'

export const CHARACTER_SHEET_MIGRATION_PENDING_CODE = 'character_sheet_migration_pending'
export const CHARACTER_SHEET_CONFLICT_CODE = 'character_sheet_conflict'
const MSG_DB_UNAVAILABLE = 'Banco de dados indisponível no momento.'
const MSG_MIGRATION_PENDING = 'A Character Sheet ainda não está disponível neste banco (migração 0008 pendente). Nada foi alterado.'
const MSG_INVALID_CAMPAIGN_ID = 'Identificador de campanha inválido.'
const MSG_CAMPAIGN_NOT_FOUND = 'Campanha não encontrada.'
const MSG_READ_ERROR = 'Erro interno ao consultar a Character Sheet.'
const MSG_WRITE_ERROR = 'Erro interno ao gravar a Character Sheet. Nada foi alterado.'
const MSG_CONFLICT = 'Esta ficha foi alterada em outra janela ou operação. Recarregue a ficha antes de salvar.'
const MSG_REVISION_NOT_FOUND = 'Versão não encontrada para esta ficha.'
const MSG_INVALID_VERSION = 'A versão deve ser um número inteiro maior que zero.'

interface CampaignParams {
  campaignId: string
}

interface RevisionParams {
  campaignId: string
  version: string
}

type Opened = { ok: true; db: DatabaseSync } | { ok: false; status: number; error: string; code?: string }

function openSheetDatabase(databasePath: string): Opened {
  if (!existsSync(databasePath)) return { ok: false, status: 503, error: MSG_DB_UNAVAILABLE }
  const db = openDatabase(databasePath)
  if (!hasCharacterSheetTables(db)) {
    db.close()
    return { ok: false, status: 503, error: MSG_MIGRATION_PENDING, code: CHARACTER_SHEET_MIGRATION_PENDING_CODE }
  }
  return { ok: true, db }
}

function unavailable(reply: { code: (status: number) => { send: (body: unknown) => unknown } }, opened: { status: number; error: string; code?: string }) {
  return reply.code(opened.status).send(opened.code ? { error: opened.error, code: opened.code } : { error: opened.error })
}

export function registerCharacterSheetRoutes(app: FastifyInstance, databasePath: string): void {
  app.get<{ Params: CampaignParams }>('/campaigns/:campaignId/character-sheet', async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    let db: DatabaseSync | null = null
    try {
      const opened = openSheetDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      return { sheet: getCharacterSheet(db, id), limits: CHARACTER_SHEET_LIMITS }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao consultar a Character Sheet')
      return reply.code(500).send({ error: MSG_READ_ERROR })
    } finally {
      db?.close()
    }
  })

  // Texto de contexto somente leitura para o narrador futuro. Não chama nenhuma IA.
  app.get<{ Params: CampaignParams }>('/campaigns/:campaignId/character-sheet/context', async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    let db: DatabaseSync | null = null
    try {
      const opened = openSheetDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      const sheet = getCharacterSheet(db, id)
      return { version: sheet.version, contextText: renderCharacterSheetContextText(sheet) }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao montar o contexto da Character Sheet')
      return reply.code(500).send({ error: MSG_READ_ERROR })
    } finally {
      db?.close()
    }
  })

  // Gravação da ficha inteira. expectedVersion protege contra sobrescrita entre janelas.
  app.put<{ Params: CampaignParams }>('/campaigns/:campaignId/character-sheet', { bodyLimit: CHARACTER_SHEET_LIMITS.bodyLimitBytes }, async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    const parsed = parseSaveCharacterSheet(request.body)
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error })
    let db: DatabaseSync | null = null
    try {
      const opened = openSheetDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const result = saveCharacterSheet(db, campaignId.toLowerCase(), parsed.value)
      if (result.status === 'campaign_not_found') return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      if (result.status === 'conflict') {
        return reply.code(409).send({ error: MSG_CONFLICT, code: CHARACTER_SHEET_CONFLICT_CODE, currentVersion: result.currentVersion })
      }
      return { sheet: result.sheet, changed: result.status === 'saved' }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao gravar a Character Sheet')
      return reply.code(500).send({ error: MSG_WRITE_ERROR })
    } finally {
      db?.close()
    }
  })

  app.get<{ Params: CampaignParams }>('/campaigns/:campaignId/character-sheet/revisions', async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    let db: DatabaseSync | null = null
    try {
      const opened = openSheetDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      return { revisions: listCharacterSheetRevisions(db, id) }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao listar revisões da Character Sheet')
      return reply.code(500).send({ error: MSG_READ_ERROR })
    } finally {
      db?.close()
    }
  })

  app.get<{ Params: RevisionParams }>('/campaigns/:campaignId/character-sheet/revisions/:version', async (request, reply) => {
    const { campaignId, version } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    const parsedVersion = parseCharacterSheetRevisionVersion(version)
    if (!parsedVersion.ok) return reply.code(400).send({ error: MSG_INVALID_VERSION })
    let db: DatabaseSync | null = null
    try {
      const opened = openSheetDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      const revision = getCharacterSheetRevision(db, id, parsedVersion.value)
      if (!revision) return reply.code(404).send({ error: MSG_REVISION_NOT_FOUND })
      return { revision }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao consultar revisão da Character Sheet')
      return reply.code(500).send({ error: MSG_READ_ERROR })
    } finally {
      db?.close()
    }
  })

  // Restaura o conteúdo de uma versão antiga como nova versão. O histórico não é alterado.
  app.post<{ Params: RevisionParams }>(
    '/campaigns/:campaignId/character-sheet/revisions/:version/restore',
    { bodyLimit: CHARACTER_SHEET_LIMITS.bodyLimitBytes },
    async (request, reply) => {
      const { campaignId, version } = request.params
      if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
      const parsedVersion = parseCharacterSheetRevisionVersion(version)
      if (!parsedVersion.ok) return reply.code(400).send({ error: MSG_INVALID_VERSION })
      const parsed = parseCharacterSheetRestore(request.body)
      if (!parsed.ok) return reply.code(400).send({ error: parsed.error })
      let db: DatabaseSync | null = null
      try {
        const opened = openSheetDatabase(databasePath)
        if (!opened.ok) return unavailable(reply, opened)
        db = opened.db
        const result = restoreCharacterSheetRevision(db, campaignId.toLowerCase(), parsedVersion.value, parsed.value.expectedVersion)
        if (result.status === 'campaign_not_found') return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
        if (result.status === 'source_not_found') return reply.code(404).send({ error: MSG_REVISION_NOT_FOUND })
        if (result.status === 'conflict') {
          return reply.code(409).send({ error: MSG_CONFLICT, code: CHARACTER_SHEET_CONFLICT_CODE, currentVersion: result.currentVersion })
        }
        return { sheet: result.sheet, changed: result.status === 'restored', restoredFromVersion: result.restoredFromVersion }
      } catch (error) {
        request.log.error({ err: error }, 'Falha ao restaurar revisão da Character Sheet')
        return reply.code(500).send({ error: MSG_WRITE_ERROR })
      } finally {
        db?.close()
      }
    },
  )
}
