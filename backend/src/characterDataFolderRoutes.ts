// Pastas da Character Data (migração 0011): criar, renomear, ativar/desativar, excluir e reordenar/mover.
import { existsSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance } from 'fastify'
import { isValidCampaignId } from './campaignInput.js'
import { campaignExists } from './db/campaignRepository.js'
import { openDatabase } from './db/connection.js'
import {
  FolderUnavailableError,
  createCharacterDataFolder,
  deleteCharacterDataFolder,
  listCharacterDataFolders,
  reorderCharacterData,
  updateCharacterDataFolder,
} from './db/characterDataRepository.js'
import { FOLDER_ID_PATTERN, SECTION_TITLE_MAX_LENGTH } from './characterDataInput.js'

const MSG_DB = 'O banco de dados não está disponível.'
const MSG_ERROR = 'Não foi possível concluir a operação com as pastas. Nada foi alterado.'

function parseTitle(value: unknown): { ok: true; title: string } | { ok: false; error: string } {
  if (typeof value !== 'string') return { ok: false, error: 'O campo "title" deve ser texto.' }
  const title = value.trim()
  if (title.length === 0) return { ok: false, error: 'O nome da pasta não pode ser vazio.' }
  if (Array.from(title).length > SECTION_TITLE_MAX_LENGTH) return { ok: false, error: `O nome da pasta deve ter no máximo ${SECTION_TITLE_MAX_LENGTH} caracteres.` }
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(title)) return { ok: false, error: 'O nome contém caracteres inválidos.' }
  return { ok: true, title }
}

export function registerCharacterDataFolderRoutes(app: FastifyInstance, databasePath: string): void {
  // Executa uma operação com o banco aberto, já validando campanha e existência do arquivo.
  async function withCampaign<T>(
    request: { log: { error: (o: unknown, m: string) => void } },
    reply: { code: (n: number) => { send: (b?: unknown) => unknown } },
    campaignId: string,
    work: (db: DatabaseSync, id: string) => T,
  ): Promise<unknown> {
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
    if (!existsSync(databasePath)) return reply.code(503).send({ error: MSG_DB })
    let db: DatabaseSync | null = null
    try {
      db = openDatabase(databasePath)
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: 'Campanha não encontrada.' })
      return work(db, id)
    } catch (error) {
      if (error instanceof FolderUnavailableError) return reply.code(409).send({ error: error.message, code: 'folder_unavailable' })
      request.log.error({ err: error }, 'Falha nas pastas da Character Data')
      return reply.code(500).send({ error: MSG_ERROR })
    } finally {
      db?.close()
    }
  }

  app.get<{ Params: { campaignId: string } }>('/campaigns/:campaignId/character-data-folders', async (request, reply) =>
    withCampaign(request, reply, request.params.campaignId, (db, id) => ({ folders: listCharacterDataFolders(db, id) })),
  )

  app.post<{ Params: { campaignId: string } }>('/campaigns/:campaignId/character-data-folders', async (request, reply) => {
    const body = request.body
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return reply.code(400).send({ error: 'Envie um objeto JSON com o campo "title".' })
    const record = body as Record<string, unknown>
    for (const key of Object.keys(record)) if (key !== 'title' && key !== 'enabled') return reply.code(400).send({ error: 'Use apenas "title" e "enabled".' })
    const title = parseTitle(record.title)
    if (!title.ok) return reply.code(400).send({ error: title.error })
    if (record.enabled !== undefined && typeof record.enabled !== 'boolean') return reply.code(400).send({ error: 'O campo "enabled" deve ser verdadeiro ou falso.' })
    return withCampaign(request, reply, request.params.campaignId, (db, id) =>
      reply.code(201).send({ folder: createCharacterDataFolder(db, { campaignId: id, title: title.title, enabled: record.enabled as boolean | undefined }) }),
    )
  })

  app.patch<{ Params: { campaignId: string; folderId: string } }>('/campaigns/:campaignId/character-data-folders/:folderId', async (request, reply) => {
    if (!FOLDER_ID_PATTERN.test(request.params.folderId)) return reply.code(400).send({ error: 'Identificador de pasta inválido.' })
    const body = request.body
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return reply.code(400).send({ error: 'Envie "version" e ao menos um campo.' })
    const record = body as Record<string, unknown>
    for (const key of Object.keys(record)) if (!['version', 'title', 'enabled'].includes(key)) return reply.code(400).send({ error: 'Use apenas "version", "title" e "enabled".' })
    if (typeof record.version !== 'number' || !Number.isSafeInteger(record.version) || record.version < 1) return reply.code(400).send({ error: 'O campo "version" é obrigatório.' })
    const patch: { title?: string; enabled?: boolean } = {}
    if (record.title !== undefined) {
      const title = parseTitle(record.title)
      if (!title.ok) return reply.code(400).send({ error: title.error })
      patch.title = title.title
    }
    if (record.enabled !== undefined) {
      if (typeof record.enabled !== 'boolean') return reply.code(400).send({ error: 'O campo "enabled" deve ser verdadeiro ou falso.' })
      patch.enabled = record.enabled
    }
    if (Object.keys(patch).length === 0) return reply.code(400).send({ error: 'Envie "title" ou "enabled".' })
    const expectedVersion = record.version
    return withCampaign(request, reply, request.params.campaignId, (db, id) => {
      const result = updateCharacterDataFolder(db, { folderId: request.params.folderId.toLowerCase(), campaignId: id, expectedVersion, patch })
      if (result.status === 'not_found') return reply.code(404).send({ error: 'Pasta não encontrada nesta campanha.' })
      if (result.status === 'version_conflict') return reply.code(409).send({ error: 'Esta pasta foi alterada em outra operação. Recarregue e tente de novo.', currentVersion: result.currentVersion })
      return reply.code(200).send({ folder: result.folder })
    })
  })

  // sections=keep (padrão): as seções ficam soltas. sections=delete: as seções da pasta são excluídas junto (exige confirmação na UI).
  app.delete<{ Params: { campaignId: string; folderId: string }; Querystring: { sections?: string } }>(
    '/campaigns/:campaignId/character-data-folders/:folderId',
    async (request, reply) => {
      if (!FOLDER_ID_PATTERN.test(request.params.folderId)) return reply.code(400).send({ error: 'Identificador de pasta inválido.' })
      const mode = request.query.sections ?? 'keep'
      if (mode !== 'keep' && mode !== 'delete') return reply.code(400).send({ error: 'O parâmetro "sections" deve ser "keep" ou "delete".' })
      return withCampaign(request, reply, request.params.campaignId, (db, id) => {
        const result = deleteCharacterDataFolder(db, request.params.folderId.toLowerCase(), id, mode)
        if (result.status === 'not_found') return reply.code(404).send({ error: 'Pasta não encontrada nesta campanha.' })
        return reply.code(200).send({ deleted: true, sectionsAffected: result.sectionsAffected, sections: mode })
      })
    },
  )

  // Reordena pastas e seções e move seções entre pastas, em uma transação.
  app.put<{ Params: { campaignId: string } }>('/campaigns/:campaignId/character-data-order', async (request, reply) => {
    const body = request.body as { folders?: unknown; groups?: unknown } | null
    const idList = (value: unknown): string[] | null => (Array.isArray(value) && value.every((v) => typeof v === 'string' && FOLDER_ID_PATTERN.test(v)) ? (value as string[]).map((v) => v.toLowerCase()) : null)
    const folders = idList(body?.folders)
    if (folders === null || !Array.isArray(body?.groups)) return reply.code(400).send({ error: 'Envie "folders" (lista de IDs) e "groups" (lista de {folderId, sectionIds}).' })
    const groups: Array<{ folderId: string | null; sectionIds: string[] }> = []
    for (const raw of body.groups as unknown[]) {
      const group = raw as { folderId?: unknown; sectionIds?: unknown }
      const sectionIds = idList(group?.sectionIds)
      const folderOk = group?.folderId === null || (typeof group?.folderId === 'string' && FOLDER_ID_PATTERN.test(group.folderId))
      if (sectionIds === null || !folderOk) return reply.code(400).send({ error: 'Grupo inválido em "groups".' })
      groups.push({ folderId: group.folderId === null ? null : (group.folderId as string).toLowerCase(), sectionIds })
    }
    return withCampaign(request, reply, request.params.campaignId, (db, id) => {
      const result = reorderCharacterData(db, id, { folders, groups })
      if (result.status === 'invalid') return reply.code(400).send({ error: result.reason })
      return reply.code(200).send({ ok: true })
    })
  })
}
