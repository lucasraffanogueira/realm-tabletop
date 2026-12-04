// Rotas das pastas dos GM Guides (COMANDO 079, item 5). Só organização; nenhum guia é alterado por estas rotas.
import type { FastifyInstance } from 'fastify'
import { campaignExists } from './db/campaignRepository.js'
import { openDatabase } from './db/connection.js'
import { isValidCampaignId } from './campaignInput.js'
import type { GuideFolderStore } from './gmGuideFolders.js'

type Body = Record<string, unknown>

function bodyOf(body: unknown): Body {
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Body) : {}
}

export function registerGmGuideFolderRoutes(app: FastifyInstance, databasePath: string, store: GuideFolderStore): void {
  const exists = (campaignId: string): boolean => {
    const db = openDatabase(databasePath)
    try {
      return campaignExists(db, campaignId.toLowerCase())
    } finally {
      db.close()
    }
  }

  app.get<{ Params: { campaignId: string } }>('/campaigns/:campaignId/gm-guides/folders', async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
    if (!exists(campaignId)) return reply.code(404).send({ error: 'Campanha não encontrada.' })
    return store.read(campaignId)
  })

  app.post<{ Params: { campaignId: string }; Body: Body }>('/campaigns/:campaignId/gm-guides/folders', { bodyLimit: 4 * 1024 }, async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
    if (!exists(campaignId)) return reply.code(404).send({ error: 'Campanha não encontrada.' })
    const body = bodyOf(request.body)
    const result = store.createFolder(campaignId, typeof body.name === 'string' ? body.name : '')
    if (!result.ok) return reply.code(result.status).send({ error: result.error })
    return reply.code(201).send({ folder: result.value })
  })

  app.put<{ Params: { campaignId: string; folderId: string }; Body: Body }>('/campaigns/:campaignId/gm-guides/folders/:folderId/collapsed', { bodyLimit: 1024 }, async (request, reply) => {
    const { campaignId, folderId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
    if (!exists(campaignId)) return reply.code(404).send({ error: 'Campanha não encontrada.' })
    const body = bodyOf(request.body)
    if (typeof body.collapsed !== 'boolean') return reply.code(400).send({ error: 'Informe collapsed como true ou false.' })
    const result = store.setCollapsed(campaignId, folderId, body.collapsed)
    if (!result.ok) return reply.code(result.status).send({ error: result.error })
    return { folder: result.value }
  })

  app.delete<{ Params: { campaignId: string; folderId: string } }>('/campaigns/:campaignId/gm-guides/folders/:folderId', async (request, reply) => {
    const { campaignId, folderId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
    if (!exists(campaignId)) return reply.code(404).send({ error: 'Campanha não encontrada.' })
    const result = store.deleteFolder(campaignId, folderId)
    if (!result.ok) return reply.code(result.status).send({ error: result.error })
    return { ...result.value, state: store.read(campaignId) }
  })

  app.put<{ Params: { campaignId: string; guideId: string }; Body: Body }>('/campaigns/:campaignId/gm-guides/:guideId/folder', { bodyLimit: 1024 }, async (request, reply) => {
    const { campaignId, guideId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
    if (!exists(campaignId)) return reply.code(404).send({ error: 'Campanha não encontrada.' })
    const body = bodyOf(request.body)
    const folderId = body.folderId === null || body.folderId === undefined ? null : body.folderId
    if (folderId !== null && typeof folderId !== 'string') return reply.code(400).send({ error: 'Pasta inválida.' })
    if (!/^[A-Za-z0-9-]{1,80}$/.test(guideId)) return reply.code(400).send({ error: 'Identificador de guia inválido.' })
    const result = store.assign(campaignId, guideId, folderId)
    if (!result.ok) return reply.code(result.status).send({ error: result.error })
    return result.value
  })
}
