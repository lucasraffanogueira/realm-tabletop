// Rotas dos GM Guides. Toda rota confere a campanha e o guia antes de agir; nenhuma acessa guia de outra campanha.
// Sem migração 0006 no banco: 503 com código gm_guides_migration_pending (nunca cria banco ou tabela silenciosamente).
import { existsSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance } from 'fastify'
import { isValidCampaignId } from './campaignInput.js'
import { campaignExists } from './db/campaignRepository.js'
import { openDatabase } from './db/connection.js'
import {
  createGmGuide,
  deleteArchivedGmGuide,
  getGmGuide,
  getGmGuideRevision,
  hasGmGuidesTable,
  listActiveGmGuides,
  listGmGuideRevisions,
  listGmGuides,
  reorderGmGuides,
  restoreGmGuideRevision,
  setGmGuideState,
  updateGmGuideContent,
} from './db/gmGuideRepository.js'
import { buildActiveGuideContext, renderGuideContextText } from './gmGuideContext.js'
import {
  GM_GUIDE_BODY_LIMIT_BYTES,
  parseCreateGmGuide,
  parseDeleteConfirmation,
  parseGmGuideOrder,
  parseGmGuideState,
  parseGuideId,
  parseImportGmGuide,
  parsePatchGmGuide,
  parseRestoreRequest,
  parseRevisionVersion,
} from './gmGuideInput.js'

export const GM_GUIDES_MIGRATION_PENDING_CODE = 'gm_guides_migration_pending'
const MSG_DB_UNAVAILABLE = 'Banco de dados indisponível no momento.'
const MSG_MIGRATION_PENDING = 'Os GM Guides ainda não estão disponíveis neste banco (migração 0006 pendente). Nada foi alterado.'
const MSG_INVALID_CAMPAIGN_ID = 'Identificador de campanha inválido.'
const MSG_CAMPAIGN_NOT_FOUND = 'Campanha não encontrada.'
const MSG_GUIDE_NOT_FOUND = 'Guia não encontrado nesta campanha.'
const MSG_READ_ERROR = 'Erro interno ao consultar os GM Guides.'
const MSG_WRITE_ERROR = 'Erro interno ao gravar os GM Guides. Nada foi alterado.'
const MSG_CONFLICT = 'Este guia foi alterado em outra operação. Recarregue e tente novamente.'

interface CampaignParams {
  campaignId: string
}

interface GuideParams {
  campaignId: string
  guideId: string
}

interface RevisionParams {
  campaignId: string
  guideId: string
  version: string
}

type Opened = { ok: true; db: DatabaseSync } | { ok: false; status: number; error: string; code?: string }

function openGmDatabase(databasePath: string): Opened {
  if (!existsSync(databasePath)) return { ok: false, status: 503, error: MSG_DB_UNAVAILABLE }
  const db = openDatabase(databasePath)
  if (!hasGmGuidesTable(db)) {
    db.close()
    return { ok: false, status: 503, error: MSG_MIGRATION_PENDING, code: GM_GUIDES_MIGRATION_PENDING_CODE }
  }
  return { ok: true, db }
}

function unavailable(reply: { code: (status: number) => { send: (body: unknown) => unknown } }, opened: { status: number; error: string; code?: string }) {
  return reply.code(opened.status).send(opened.code ? { error: opened.error, code: opened.code } : { error: opened.error })
}

export function registerGmGuideRoutes(app: FastifyInstance, databasePath: string): void {
  // Lista (sem o texto integral) de todos os guias da campanha, ativos e arquivados, na ordem configurada.
  app.get<{ Params: CampaignParams }>('/campaigns/:campaignId/gm-guides', async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    let db: DatabaseSync | null = null
    try {
      const opened = openGmDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      return { guides: listGmGuides(db, id) }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao listar GM Guides')
      return reply.code(500).send({ error: MSG_READ_ERROR })
    } finally {
      db?.close()
    }
  })

  // Conjunto ativo na ordem de prioridade, com o texto integral e o texto de contexto (sem chamar nenhuma IA).
  app.get<{ Params: CampaignParams }>('/campaigns/:campaignId/gm-guides/active', async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    let db: DatabaseSync | null = null
    try {
      const opened = openGmDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      const context = buildActiveGuideContext(id, listActiveGmGuides(db, id))
      return { ...context, contextText: renderGuideContextText(context) }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao montar o conjunto ativo de GM Guides')
      return reply.code(500).send({ error: MSG_READ_ERROR })
    } finally {
      db?.close()
    }
  })

  app.post<{ Params: CampaignParams }>('/campaigns/:campaignId/gm-guides', { bodyLimit: GM_GUIDE_BODY_LIMIT_BYTES }, async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    const parsed = parseCreateGmGuide(request.body)
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error })
    let db: DatabaseSync | null = null
    try {
      const opened = openGmDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const result = createGmGuide(db, campaignId.toLowerCase(), { ...parsed.value, origin: 'manual', sourceFileName: null })
      if (result.status === 'campaign_not_found') return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      return reply.code(201).send({ guide: result.guide })
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao criar GM Guide')
      return reply.code(500).send({ error: MSG_WRITE_ERROR })
    } finally {
      db?.close()
    }
  })

  // Importação de um arquivo .txt ou .md já lido pelo navegador. Cria um guia novo; nunca substitui outro.
  app.post<{ Params: CampaignParams }>('/campaigns/:campaignId/gm-guides/import', { bodyLimit: GM_GUIDE_BODY_LIMIT_BYTES }, async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    const parsed = parseImportGmGuide(request.body)
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error })
    let db: DatabaseSync | null = null
    try {
      const opened = openGmDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const origin = parsed.value.format === 'md' ? 'import_md' : 'import_txt'
      const result = createGmGuide(db, campaignId.toLowerCase(), {
        title: parsed.value.title,
        description: parsed.value.description,
        content: parsed.value.content,
        tags: [],
        enabled: true,
        origin,
        sourceFileName: parsed.value.fileName,
      })
      if (result.status === 'campaign_not_found') return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      return reply.code(201).send({ guide: result.guide, bomRemoved: parsed.value.bomRemoved })
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao importar GM Guide')
      return reply.code(500).send({ error: MSG_WRITE_ERROR })
    } finally {
      db?.close()
    }
  })

  // Reordenação: a lista precisa conter exatamente os guias da campanha. Divergência responde 409 com a lista atual.
  app.put<{ Params: CampaignParams }>('/campaigns/:campaignId/gm-guides/order', { bodyLimit: GM_GUIDE_BODY_LIMIT_BYTES }, async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    const parsed = parseGmGuideOrder(request.body)
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error })
    let db: DatabaseSync | null = null
    try {
      const opened = openGmDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const result = reorderGmGuides(db, campaignId.toLowerCase(), parsed.value)
      if (result.status === 'campaign_not_found') return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      if (result.status === 'set_mismatch') {
        return reply.code(409).send({
          error: 'A lista de guias mudou. Recarregue e reordene.',
          currentIds: result.currentIds,
        })
      }
      return { guides: result.guides }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao reordenar GM Guides')
      return reply.code(500).send({ error: MSG_WRITE_ERROR })
    } finally {
      db?.close()
    }
  })

  app.get<{ Params: GuideParams }>('/campaigns/:campaignId/gm-guides/:guideId', async (request, reply) => {
    const { campaignId, guideId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    const parsedId = parseGuideId(guideId)
    if (!parsedId.ok) return reply.code(400).send({ error: parsedId.error })
    let db: DatabaseSync | null = null
    try {
      const opened = openGmDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      const guide = getGmGuide(db, id, parsedId.value)
      if (!guide) return reply.code(404).send({ error: MSG_GUIDE_NOT_FOUND })
      return { guide }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao consultar GM Guide')
      return reply.code(500).send({ error: MSG_READ_ERROR })
    } finally {
      db?.close()
    }
  })

  // Alterações de conteúdo (título, descrição, etiquetas, texto). expectedVersion protege contra sobrescrita.
  app.patch<{ Params: GuideParams }>('/campaigns/:campaignId/gm-guides/:guideId', { bodyLimit: GM_GUIDE_BODY_LIMIT_BYTES }, async (request, reply) => {
    const { campaignId, guideId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    const parsedId = parseGuideId(guideId)
    if (!parsedId.ok) return reply.code(400).send({ error: parsedId.error })
    const parsed = parsePatchGmGuide(request.body)
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error })
    let db: DatabaseSync | null = null
    try {
      const opened = openGmDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      const result = updateGmGuideContent(db, id, parsedId.value, parsed.value.expectedVersion, parsed.value.patch)
      if (result.status === 'not_found') return reply.code(404).send({ error: MSG_GUIDE_NOT_FOUND })
      if (result.status === 'conflict') return reply.code(409).send({ error: MSG_CONFLICT, currentVersion: result.currentVersion })
      return { guide: result.guide, changed: result.status === 'updated' }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao alterar GM Guide')
      return reply.code(500).send({ error: MSG_WRITE_ERROR })
    } finally {
      db?.close()
    }
  })

  // Ativar/desativar e arquivar/desarquivar. Não cria revisão e não muda a versão.
  app.patch<{ Params: GuideParams }>('/campaigns/:campaignId/gm-guides/:guideId/state', async (request, reply) => {
    const { campaignId, guideId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    const parsedId = parseGuideId(guideId)
    if (!parsedId.ok) return reply.code(400).send({ error: parsedId.error })
    const parsed = parseGmGuideState(request.body)
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error })
    let db: DatabaseSync | null = null
    try {
      const opened = openGmDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      const result = setGmGuideState(db, id, parsedId.value, parsed.value)
      if (result.status === 'not_found') return reply.code(404).send({ error: MSG_GUIDE_NOT_FOUND })
      return { guide: result.guide }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao alterar estado do GM Guide')
      return reply.code(500).send({ error: MSG_WRITE_ERROR })
    } finally {
      db?.close()
    }
  })

  // Exclusão definitiva: só para guia arquivado e com o título exato digitado de novo.
  app.delete<{ Params: GuideParams }>('/campaigns/:campaignId/gm-guides/:guideId', async (request, reply) => {
    const { campaignId, guideId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    const parsedId = parseGuideId(guideId)
    if (!parsedId.ok) return reply.code(400).send({ error: parsedId.error })
    const parsed = parseDeleteConfirmation(request.body)
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error })
    let db: DatabaseSync | null = null
    try {
      const opened = openGmDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      const guide = getGmGuide(db, id, parsedId.value)
      if (!guide) return reply.code(404).send({ error: MSG_GUIDE_NOT_FOUND })
      if (!guide.archived) {
        return reply.code(409).send({ error: 'Arquive o guia antes de excluí-lo definitivamente. Nada foi apagado.' })
      }
      if (parsed.value.confirmTitle !== guide.title) {
        return reply.code(400).send({ error: 'O título digitado não confere com o título do guia. Nada foi apagado.' })
      }
      const result = deleteArchivedGmGuide(db, id, parsedId.value)
      if (result.status === 'not_found') return reply.code(404).send({ error: MSG_GUIDE_NOT_FOUND })
      if (result.status === 'not_archived') {
        return reply.code(409).send({ error: 'Arquive o guia antes de excluí-lo definitivamente. Nada foi apagado.' })
      }
      return reply.code(204).send()
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao excluir GM Guide')
      return reply.code(500).send({ error: MSG_WRITE_ERROR })
    } finally {
      db?.close()
    }
  })

  app.get<{ Params: GuideParams }>('/campaigns/:campaignId/gm-guides/:guideId/revisions', async (request, reply) => {
    const { campaignId, guideId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    const parsedId = parseGuideId(guideId)
    if (!parsedId.ok) return reply.code(400).send({ error: parsedId.error })
    let db: DatabaseSync | null = null
    try {
      const opened = openGmDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      const revisions = listGmGuideRevisions(db, id, parsedId.value)
      if (revisions === null) return reply.code(404).send({ error: MSG_GUIDE_NOT_FOUND })
      return { revisions }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao listar revisões de GM Guide')
      return reply.code(500).send({ error: MSG_READ_ERROR })
    } finally {
      db?.close()
    }
  })

  app.get<{ Params: RevisionParams }>('/campaigns/:campaignId/gm-guides/:guideId/revisions/:version', async (request, reply) => {
    const { campaignId, guideId, version } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    const parsedId = parseGuideId(guideId)
    if (!parsedId.ok) return reply.code(400).send({ error: parsedId.error })
    const parsedVersion = parseRevisionVersion(version)
    if (!parsedVersion.ok) return reply.code(400).send({ error: parsedVersion.error })
    let db: DatabaseSync | null = null
    try {
      const opened = openGmDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      const revision = getGmGuideRevision(db, id, parsedId.value, parsedVersion.value)
      if (!revision) return reply.code(404).send({ error: 'Versão não encontrada para este guia.' })
      return { revision }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao consultar revisão de GM Guide')
      return reply.code(500).send({ error: MSG_READ_ERROR })
    } finally {
      db?.close()
    }
  })

  // Restaura uma versão antiga como nova versão. O histórico não é alterado.
  app.post<{ Params: RevisionParams }>(
    '/campaigns/:campaignId/gm-guides/:guideId/revisions/:version/restore',
    { bodyLimit: GM_GUIDE_BODY_LIMIT_BYTES },
    async (request, reply) => {
      const { campaignId, guideId, version } = request.params
      if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
      const parsedId = parseGuideId(guideId)
      if (!parsedId.ok) return reply.code(400).send({ error: parsedId.error })
      const parsedVersion = parseRevisionVersion(version)
      if (!parsedVersion.ok) return reply.code(400).send({ error: parsedVersion.error })
      const parsed = parseRestoreRequest(request.body)
      if (!parsed.ok) return reply.code(400).send({ error: parsed.error })
      let db: DatabaseSync | null = null
      try {
        const opened = openGmDatabase(databasePath)
        if (!opened.ok) return unavailable(reply, opened)
        db = opened.db
        const id = campaignId.toLowerCase()
        if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
        const result = restoreGmGuideRevision(db, id, parsedId.value, parsedVersion.value, parsed.value.expectedVersion)
        if (result.status === 'not_found') return reply.code(404).send({ error: MSG_GUIDE_NOT_FOUND })
        if (result.status === 'source_not_found') return reply.code(404).send({ error: 'Versão não encontrada para este guia.' })
        if (result.status === 'conflict') return reply.code(409).send({ error: MSG_CONFLICT, currentVersion: result.currentVersion })
        if (result.status === 'unchanged') return { guide: result.guide, changed: false, restoredFromVersion: parsedVersion.value }
        return { guide: result.guide, changed: true, restoredFromVersion: result.restoredFromVersion }
      } catch (error) {
        request.log.error({ err: error }, 'Falha ao restaurar revisão de GM Guide')
        return reply.code(500).send({ error: MSG_WRITE_ERROR })
      } finally {
        db?.close()
      }
    },
  )
}
