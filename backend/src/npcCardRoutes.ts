// Rotas das NPC Cards (COMANDO 074). Toda rota confere a campanha e a ficha antes de agir; nenhuma acessa ficha de outra campanha.
// Sem a migração 0007 no banco: 503 com código npc_cards_migration_pending (nunca cria banco ou tabela silenciosamente).
import { npcPortraitInfo, removeNpcPortraitFiles } from './npcPortraitRoutes.js'
import { existsSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance } from 'fastify'
import { isValidCampaignId } from './campaignInput.js'
import { campaignExists } from './db/campaignRepository.js'
import { openDatabase } from './db/connection.js'
import {
  createNpcCard,
  deleteArchivedNpcCard,
  getNpcCard,
  getNpcCardRevision,
  hasNpcCardsTable,
  listActiveNpcCards,
  listNpcCardRevisions,
  listNpcCards,
  reorderNpcCards,
  restoreNpcCardRevision,
  setNpcCardState,
  updateNpcCardContent,
} from './db/npcCardRepository.js'
import { buildActiveNpcContext, renderNpcContextText } from './npcCardContext.js'
import {
  NPC_CARD_BODY_LIMIT_BYTES,
  parseCreateNpcCard,
  parseNpcCardId,
  parseNpcCardOrder,
  parseNpcCardState,
  parseNpcDeleteConfirmation,
  parseNpcRestoreRequest,
  parseNpcRevisionVersion,
  parsePatchNpcCard,
} from './npcCardInput.js'

export const NPC_CARDS_MIGRATION_PENDING_CODE = 'npc_cards_migration_pending'
const MSG_DB_UNAVAILABLE = 'Banco de dados indisponível no momento.'
const MSG_MIGRATION_PENDING = 'As NPC Cards ainda não estão disponíveis neste banco (migração 0007 pendente). Nada foi alterado.'
const MSG_INVALID_CAMPAIGN_ID = 'Identificador de campanha inválido.'
const MSG_CAMPAIGN_NOT_FOUND = 'Campanha não encontrada.'
const MSG_CARD_NOT_FOUND = 'Ficha não encontrada nesta campanha.'
const MSG_READ_ERROR = 'Erro interno ao consultar as NPC Cards.'
const MSG_WRITE_ERROR = 'Erro interno ao gravar as NPC Cards. Nada foi alterado.'
const MSG_CONFLICT = 'Esta ficha foi alterada em outra operação. Recarregue e tente novamente.'
const MSG_NOT_ARCHIVED = 'Arquive a ficha antes de excluí-la definitivamente. Nada foi apagado.'
const MSG_NAME_MISMATCH = 'O nome digitado não confere com o nome da ficha. Nada foi apagado.'

interface CampaignParams {
  campaignId: string
}

interface CardParams {
  campaignId: string
  cardId: string
}

interface RevisionParams {
  campaignId: string
  cardId: string
  version: string
}

type Opened = { ok: true; db: DatabaseSync } | { ok: false; status: number; error: string; code?: string }

function openNpcDatabase(databasePath: string): Opened {
  if (!existsSync(databasePath)) return { ok: false, status: 503, error: MSG_DB_UNAVAILABLE }
  const db = openDatabase(databasePath)
  if (!hasNpcCardsTable(db)) {
    db.close()
    return { ok: false, status: 503, error: MSG_MIGRATION_PENDING, code: NPC_CARDS_MIGRATION_PENDING_CODE }
  }
  return { ok: true, db }
}

function unavailable(reply: { code: (status: number) => { send: (body: unknown) => unknown } }, opened: { status: number; error: string; code?: string }) {
  return reply.code(opened.status).send(opened.code ? { error: opened.error, code: opened.code } : { error: opened.error })
}

// Trecho curto da descrição (texto simples, sem quebras) para o cartão da grade.
function shortExcerpt(text: string): string {
  const flat = text.replace(/[#*_`>\[\]]/g, '').replace(/\s+/g, ' ').trim()
  return Array.from(flat).length > 140 ? Array.from(flat).slice(0, 139).join('') + '…' : flat
}

export function registerNpcCardRoutes(app: FastifyInstance, databasePath: string, appData?: string): void {
  // Lista de todas as fichas da campanha (ativas, inativas e arquivadas), na ordem configurada, sem os textos longos.
  app.get<{ Params: CampaignParams }>('/campaigns/:campaignId/npc-cards', async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    let db: DatabaseSync | null = null
    try {
      const opened = openNpcDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      // Cada ficha da lista leva a situação do retrato (arquivo local) e um trecho curto da descrição para a grade.
      const excerptRows = db.prepare('SELECT id, description FROM npc_cards WHERE campaignId = ?').all(id) as unknown as Array<{ id: string; description: string }>
      const excerpts = new Map(excerptRows.map((row) => [row.id, shortExcerpt(String(row.description))]))
      return { cards: listNpcCards(db, id).map((card) => ({ ...card, excerpt: excerpts.get(card.id) ?? '', portrait: npcPortraitInfo(appData, id, card.id) })) }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao listar NPC Cards')
      return reply.code(500).send({ error: MSG_READ_ERROR })
    } finally {
      db?.close()
    }
  })

  // Fichas ativas com o texto de contexto para o narrador futuro (inclui a cor de cada NPC). Não chama nenhuma IA.
  app.get<{ Params: CampaignParams }>('/campaigns/:campaignId/npc-cards/active', async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    let db: DatabaseSync | null = null
    try {
      const opened = openNpcDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      const context = buildActiveNpcContext(id, listActiveNpcCards(db, id))
      return { ...context, contextText: renderNpcContextText(context) }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao montar o contexto das NPC Cards')
      return reply.code(500).send({ error: MSG_READ_ERROR })
    } finally {
      db?.close()
    }
  })

  app.post<{ Params: CampaignParams }>('/campaigns/:campaignId/npc-cards', { bodyLimit: NPC_CARD_BODY_LIMIT_BYTES }, async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    const parsed = parseCreateNpcCard(request.body)
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error })
    let db: DatabaseSync | null = null
    try {
      const opened = openNpcDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const result = createNpcCard(db, campaignId.toLowerCase(), parsed.value)
      if (result.status === 'campaign_not_found') return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      return reply.code(201).send({ card: result.card })
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao criar NPC Card')
      return reply.code(500).send({ error: MSG_WRITE_ERROR })
    } finally {
      db?.close()
    }
  })

  // Reordenação: a lista precisa conter exatamente as fichas da campanha. Divergência responde 409 com a lista atual.
  app.put<{ Params: CampaignParams }>('/campaigns/:campaignId/npc-cards/order', { bodyLimit: NPC_CARD_BODY_LIMIT_BYTES }, async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    const parsed = parseNpcCardOrder(request.body)
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error })
    let db: DatabaseSync | null = null
    try {
      const opened = openNpcDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const result = reorderNpcCards(db, campaignId.toLowerCase(), parsed.value)
      if (result.status === 'campaign_not_found') return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      if (result.status === 'set_mismatch') {
        return reply.code(409).send({ error: 'A lista de fichas mudou. Recarregue e reordene.', currentIds: result.currentIds })
      }
      return { cards: result.cards }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao reordenar NPC Cards')
      return reply.code(500).send({ error: MSG_WRITE_ERROR })
    } finally {
      db?.close()
    }
  })

  app.get<{ Params: CardParams }>('/campaigns/:campaignId/npc-cards/:cardId', async (request, reply) => {
    const { campaignId, cardId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    const parsedId = parseNpcCardId(cardId)
    if (!parsedId.ok) return reply.code(400).send({ error: parsedId.error })
    let db: DatabaseSync | null = null
    try {
      const opened = openNpcDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      const card = getNpcCard(db, id, parsedId.value)
      if (!card) return reply.code(404).send({ error: MSG_CARD_NOT_FOUND })
      return { card: { ...card, portrait: npcPortraitInfo(appData, id, card.id) } }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao consultar NPC Card')
      return reply.code(500).send({ error: MSG_READ_ERROR })
    } finally {
      db?.close()
    }
  })

  // Alterações de conteúdo. expectedVersion protege contra sobrescrita entre abas ou operações simultâneas.
  app.patch<{ Params: CardParams }>('/campaigns/:campaignId/npc-cards/:cardId', { bodyLimit: NPC_CARD_BODY_LIMIT_BYTES }, async (request, reply) => {
    const { campaignId, cardId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    const parsedId = parseNpcCardId(cardId)
    if (!parsedId.ok) return reply.code(400).send({ error: parsedId.error })
    const parsed = parsePatchNpcCard(request.body)
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error })
    let db: DatabaseSync | null = null
    try {
      const opened = openNpcDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      const result = updateNpcCardContent(db, id, parsedId.value, parsed.value.expectedVersion, parsed.value.patch)
      if (result.status === 'not_found') return reply.code(404).send({ error: MSG_CARD_NOT_FOUND })
      if (result.status === 'conflict') return reply.code(409).send({ error: MSG_CONFLICT, currentVersion: result.currentVersion })
      return { card: result.card, changed: result.status === 'updated' }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao alterar NPC Card')
      return reply.code(500).send({ error: MSG_WRITE_ERROR })
    } finally {
      db?.close()
    }
  })

  // Ativar/desativar e arquivar/desarquivar. Não cria revisão e não muda a versão.
  app.patch<{ Params: CardParams }>('/campaigns/:campaignId/npc-cards/:cardId/state', async (request, reply) => {
    const { campaignId, cardId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    const parsedId = parseNpcCardId(cardId)
    if (!parsedId.ok) return reply.code(400).send({ error: parsedId.error })
    const parsed = parseNpcCardState(request.body)
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error })
    let db: DatabaseSync | null = null
    try {
      const opened = openNpcDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      const result = setNpcCardState(db, id, parsedId.value, parsed.value)
      if (result.status === 'not_found') return reply.code(404).send({ error: MSG_CARD_NOT_FOUND })
      return { card: result.card }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao alterar estado da NPC Card')
      return reply.code(500).send({ error: MSG_WRITE_ERROR })
    } finally {
      db?.close()
    }
  })

  // Exclusão definitiva: só para ficha arquivada e com o nome exato digitado de novo.
  app.delete<{ Params: CardParams }>('/campaigns/:campaignId/npc-cards/:cardId', async (request, reply) => {
    const { campaignId, cardId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    const parsedId = parseNpcCardId(cardId)
    if (!parsedId.ok) return reply.code(400).send({ error: parsedId.error })
    const parsed = parseNpcDeleteConfirmation(request.body)
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error })
    let db: DatabaseSync | null = null
    try {
      const opened = openNpcDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      const card = getNpcCard(db, id, parsedId.value)
      if (!card) return reply.code(404).send({ error: MSG_CARD_NOT_FOUND })
      if (!card.archived) return reply.code(409).send({ error: MSG_NOT_ARCHIVED })
      if (parsed.value.confirmName !== card.name) return reply.code(400).send({ error: MSG_NAME_MISMATCH })
      const result = deleteArchivedNpcCard(db, id, parsedId.value)
      if (result.status === 'not_found') return reply.code(404).send({ error: MSG_CARD_NOT_FOUND })
      if (result.status === 'not_archived') return reply.code(409).send({ error: MSG_NOT_ARCHIVED })
      // Ficha excluída leva o retrato junto (arquivos gerenciados pela aplicação).
      removeNpcPortraitFiles(appData, id, parsedId.value)
      return reply.code(204).send()
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao excluir NPC Card')
      return reply.code(500).send({ error: MSG_WRITE_ERROR })
    } finally {
      db?.close()
    }
  })

  app.get<{ Params: CardParams }>('/campaigns/:campaignId/npc-cards/:cardId/revisions', async (request, reply) => {
    const { campaignId, cardId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    const parsedId = parseNpcCardId(cardId)
    if (!parsedId.ok) return reply.code(400).send({ error: parsedId.error })
    let db: DatabaseSync | null = null
    try {
      const opened = openNpcDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      const revisions = listNpcCardRevisions(db, id, parsedId.value)
      if (revisions === null) return reply.code(404).send({ error: MSG_CARD_NOT_FOUND })
      return { revisions }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao listar revisões de NPC Card')
      return reply.code(500).send({ error: MSG_READ_ERROR })
    } finally {
      db?.close()
    }
  })

  app.get<{ Params: RevisionParams }>('/campaigns/:campaignId/npc-cards/:cardId/revisions/:version', async (request, reply) => {
    const { campaignId, cardId, version } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    const parsedId = parseNpcCardId(cardId)
    if (!parsedId.ok) return reply.code(400).send({ error: parsedId.error })
    const parsedVersion = parseNpcRevisionVersion(version)
    if (!parsedVersion.ok) return reply.code(400).send({ error: parsedVersion.error })
    let db: DatabaseSync | null = null
    try {
      const opened = openNpcDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      const revision = getNpcCardRevision(db, id, parsedId.value, parsedVersion.value)
      if (!revision) return reply.code(404).send({ error: 'Versão não encontrada para esta ficha.' })
      return { revision }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao consultar revisão de NPC Card')
      return reply.code(500).send({ error: MSG_READ_ERROR })
    } finally {
      db?.close()
    }
  })

  // Restaura o conteúdo de uma versão antiga como nova versão. O histórico não é alterado.
  app.post<{ Params: RevisionParams }>(
    '/campaigns/:campaignId/npc-cards/:cardId/revisions/:version/restore',
    { bodyLimit: NPC_CARD_BODY_LIMIT_BYTES },
    async (request, reply) => {
      const { campaignId, cardId, version } = request.params
      if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
      const parsedId = parseNpcCardId(cardId)
      if (!parsedId.ok) return reply.code(400).send({ error: parsedId.error })
      const parsedVersion = parseNpcRevisionVersion(version)
      if (!parsedVersion.ok) return reply.code(400).send({ error: parsedVersion.error })
      const parsed = parseNpcRestoreRequest(request.body)
      if (!parsed.ok) return reply.code(400).send({ error: parsed.error })
      let db: DatabaseSync | null = null
      try {
        const opened = openNpcDatabase(databasePath)
        if (!opened.ok) return unavailable(reply, opened)
        db = opened.db
        const id = campaignId.toLowerCase()
        if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
        const result = restoreNpcCardRevision(db, id, parsedId.value, parsedVersion.value, parsed.value.expectedVersion)
        if (result.status === 'not_found') return reply.code(404).send({ error: MSG_CARD_NOT_FOUND })
        if (result.status === 'source_not_found') return reply.code(404).send({ error: 'Versão não encontrada para esta ficha.' })
        if (result.status === 'conflict') return reply.code(409).send({ error: MSG_CONFLICT, currentVersion: result.currentVersion })
        if (result.status === 'unchanged') return { card: result.card, changed: false, restoredFromVersion: parsedVersion.value }
        return { card: result.card, changed: true, restoredFromVersion: result.restoredFromVersion }
      } catch (error) {
        request.log.error({ err: error }, 'Falha ao restaurar revisão de NPC Card')
        return reply.code(500).send({ error: MSG_WRITE_ERROR })
      } finally {
        db?.close()
      }
    },
  )
}
