import { existsSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance } from 'fastify'
import { isValidCampaignId } from './campaignInput.js'
import {
  parseRestoreSummaryBody,
  parseSaveSummaryBody,
  parseVersionParam,
  SUMMARY_BODY_LIMIT_BYTES,
} from './campaignSummaryInput.js'
import { campaignExists } from './db/campaignRepository.js'
import { openDatabase } from './db/connection.js'
import {
  getCampaignSummary,
  getCampaignSummaryRevision,
  listCampaignSummaryRevisions,
  restoreCampaignSummaryRevision,
  saveCampaignSummary,
} from './db/campaignSummaryRepository.js'

// Rotas do Campaign Summary. buildApp chama registerCampaignSummaryRoutes; as regras de erro seguem as demais rotas:
// 400 para entrada inválida, 404 para campanha ou versão inexistente, 409 para versão desatualizada, 503 sem banco e 500 genérico.
// Mensagens genéricas: caminhos, tabelas e detalhes do banco ficam apenas nos logs internos.
const MSG_DB_UNAVAILABLE = 'Banco de dados indisponível no momento.'
const MSG_INVALID_CAMPAIGN_ID = 'Identificador de campanha inválido.'
const MSG_CAMPAIGN_NOT_FOUND = 'Campanha não encontrada.'
const MSG_REVISION_NOT_FOUND = 'Versão do Campaign Summary não encontrada nesta campanha.'
const MSG_CONFLICT = 'Este Campaign Summary foi alterado em outra operação. Recarregue e tente novamente.'
const MSG_READ_ERROR = 'Erro interno ao consultar o Campaign Summary.'
const MSG_SAVE_ERROR = 'Erro interno ao salvar o Campaign Summary.'
const MSG_RESTORE_ERROR = 'Erro interno ao restaurar o Campaign Summary.'

interface CampaignParams {
  campaignId: string
}

interface RevisionParams {
  campaignId: string
  version: string
}

export function registerCampaignSummaryRoutes(app: FastifyInstance, databasePath: string): void {
  // Leitura do Summary atual. Sem Summary, a resposta traz summary: null (estado vazio, não é erro).
  app.get<{ Params: CampaignParams }>('/campaigns/:campaignId/summary', async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) {
      return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    }
    if (!existsSync(databasePath)) {
      request.log.error('Arquivo do banco de dados não encontrado')
      return reply.code(503).send({ error: MSG_DB_UNAVAILABLE })
    }

    let db: DatabaseSync | null = null
    try {
      db = openDatabase(databasePath)
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) {
        return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      }
      return { summary: getCampaignSummary(db, id) }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao consultar o Campaign Summary')
      return reply.code(500).send({ error: MSG_READ_ERROR })
    } finally {
      db?.close()
    }
  })

  // Gravação com expectedVersion. 201 cria o primeiro Summary; 200 atualiza ou não altera nada (changed: false).
  app.put<{ Params: CampaignParams }>(
    '/campaigns/:campaignId/summary',
    { bodyLimit: SUMMARY_BODY_LIMIT_BYTES },
    async (request, reply) => {
      const { campaignId } = request.params
      if (!isValidCampaignId(campaignId)) {
        return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
      }
      const parsed = parseSaveSummaryBody(request.body)
      if (!parsed.ok) {
        return reply.code(400).send({ error: parsed.error })
      }
      if (!existsSync(databasePath)) {
        request.log.error('Arquivo do banco de dados não encontrado')
        return reply.code(503).send({ error: MSG_DB_UNAVAILABLE })
      }

      let db: DatabaseSync | null = null
      try {
        db = openDatabase(databasePath)
        const result = saveCampaignSummary(db, {
          campaignId: campaignId.toLowerCase(),
          content: parsed.value.content,
          expectedVersion: parsed.value.expectedVersion,
        })
        if (result.status === 'campaign_not_found') {
          return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
        }
        if (result.status === 'version_conflict') {
          return reply.code(409).send({ error: MSG_CONFLICT, currentVersion: result.currentVersion })
        }
        if (result.status === 'created') {
          return reply.code(201).send({ summary: result.summary, changed: true })
        }
        if (result.status === 'updated') {
          return reply.code(200).send({ summary: result.summary, changed: true })
        }
        return reply.code(200).send({ summary: result.summary, changed: false })
      } catch (error) {
        request.log.error({ err: error }, 'Falha ao salvar o Campaign Summary')
        return reply.code(500).send({ error: MSG_SAVE_ERROR })
      } finally {
        db?.close()
      }
    },
  )

  // Histórico: somente metadados (sem o conteúdo), da versão mais nova para a mais antiga.
  app.get<{ Params: CampaignParams }>('/campaigns/:campaignId/summary/revisions', async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) {
      return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    }
    if (!existsSync(databasePath)) {
      request.log.error('Arquivo do banco de dados não encontrado')
      return reply.code(503).send({ error: MSG_DB_UNAVAILABLE })
    }

    let db: DatabaseSync | null = null
    try {
      db = openDatabase(databasePath)
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) {
        return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      }
      return { revisions: listCampaignSummaryRevisions(db, id) }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao listar o histórico do Campaign Summary')
      return reply.code(500).send({ error: MSG_READ_ERROR })
    } finally {
      db?.close()
    }
  })

  // Uma versão específica, com o conteúdo completo. Leitura apenas: não altera o Summary atual.
  app.get<{ Params: RevisionParams }>(
    '/campaigns/:campaignId/summary/revisions/:version',
    async (request, reply) => {
      const { campaignId, version } = request.params
      if (!isValidCampaignId(campaignId)) {
        return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
      }
      const parsedVersion = parseVersionParam(version)
      if (!parsedVersion.ok) {
        return reply.code(400).send({ error: parsedVersion.error })
      }
      if (!existsSync(databasePath)) {
        request.log.error('Arquivo do banco de dados não encontrado')
        return reply.code(503).send({ error: MSG_DB_UNAVAILABLE })
      }

      let db: DatabaseSync | null = null
      try {
        db = openDatabase(databasePath)
        const id = campaignId.toLowerCase()
        if (!campaignExists(db, id)) {
          return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
        }
        const revision = getCampaignSummaryRevision(db, id, parsedVersion.value)
        if (!revision) {
          return reply.code(404).send({ error: MSG_REVISION_NOT_FOUND })
        }
        return { revision }
      } catch (error) {
        request.log.error({ err: error }, 'Falha ao ler versão do Campaign Summary')
        return reply.code(500).send({ error: MSG_READ_ERROR })
      } finally {
        db?.close()
      }
    },
  )

  // Restauração: cria uma NOVA versão com o conteúdo da versão indicada (origem restore). Nada é apagado.
  app.post<{ Params: CampaignParams }>('/campaigns/:campaignId/summary/restore', async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) {
      return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    }
    const parsed = parseRestoreSummaryBody(request.body)
    if (!parsed.ok) {
      return reply.code(400).send({ error: parsed.error })
    }
    if (!existsSync(databasePath)) {
      request.log.error('Arquivo do banco de dados não encontrado')
      return reply.code(503).send({ error: MSG_DB_UNAVAILABLE })
    }

    let db: DatabaseSync | null = null
    try {
      db = openDatabase(databasePath)
      const result = restoreCampaignSummaryRevision(db, {
        campaignId: campaignId.toLowerCase(),
        sourceVersion: parsed.value.sourceVersion,
        expectedVersion: parsed.value.expectedVersion,
      })
      if (result.status === 'campaign_not_found') {
        return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      }
      if (result.status === 'revision_not_found') {
        return reply.code(404).send({ error: MSG_REVISION_NOT_FOUND })
      }
      if (result.status === 'version_conflict') {
        return reply.code(409).send({ error: MSG_CONFLICT, currentVersion: result.currentVersion })
      }
      if (result.status === 'restored') {
        return reply.code(200).send({
          summary: result.summary,
          changed: true,
          restoredFromVersion: result.restoredFromVersion,
        })
      }
      return reply.code(200).send({
        summary: result.summary,
        changed: false,
        restoredFromVersion: result.restoredFromVersion,
      })
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao restaurar o Campaign Summary')
      return reply.code(500).send({ error: MSG_RESTORE_ERROR })
    } finally {
      db?.close()
    }
  })
}
