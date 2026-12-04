import { existsSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance } from 'fastify'
import { isValidCampaignId } from './campaignInput.js'
import { campaignExists } from './db/campaignRepository.js'
import { openDatabase } from './db/connection.js'
import {
  appendNarrativeEdit,
  countCompletedNarrativeRounds,
  createNarrativeMessage,
  getNarrativeMessage,
  hasNarrativeMessagesTable,
  NARRATIVE_SUMMARY_ROUND_INTERVAL,
  readNarrativePage,
  type NarrativePageMode,
} from './db/narrativeRepository.js'
import {
  NARRATIVE_BODY_LIMIT_BYTES,
  parseAfterSequence,
  parseBeforeSequence,
  parseCreateNarrativeMessage,
  parseLatestFlag,
  parseNarrativeEdit,
  parseNarrativeMessageId,
  parseNarrativePageLimit,
} from './narrativeInput.js'

// Rotas do histórico narrativo. Mensagens originais são imutáveis; edições são revisões; nada é truncado.
// Mensagens genéricas: caminhos e detalhes do banco ficam apenas nos logs.
// Código de erro legível por máquina (campo "code") apenas nas respostas que o frontend precisa distinguir.
export const NARRATIVE_MIGRATION_PENDING_CODE = 'narrative_migration_pending'
const MSG_DB_UNAVAILABLE = 'Banco de dados indisponível no momento.'
const MSG_MIGRATION_PENDING = 'O histórico narrativo ainda não está disponível neste banco (migração 0005 pendente). Nada foi alterado.'
const MSG_INVALID_CAMPAIGN_ID = 'Identificador de campanha inválido.'
const MSG_CAMPAIGN_NOT_FOUND = 'Campanha não encontrada.'
const MSG_MESSAGE_NOT_FOUND = 'Mensagem não encontrada nesta campanha.'
const MSG_READ_ERROR = 'Erro interno ao consultar o histórico narrativo.'
const MSG_WRITE_ERROR = 'Erro interno ao gravar no histórico narrativo.'
const MSG_ONE_POSITION_ONLY = 'Use somente um critério de posição: afterSequence, beforeSequence ou latest=true.'

interface CampaignParams {
  campaignId: string
}

interface MessageParams {
  campaignId: string
  messageId: string
}

interface ListQuery {
  afterSequence?: string
  beforeSequence?: string
  latest?: string
  limit?: string
}

type Opened = { ok: true; db: DatabaseSync } | { ok: false; status: number; error: string; code?: string }

// Abre o banco somente depois de confirmar que ele existe e já tem a migração 0005.
function openNarrativeDatabase(databasePath: string): Opened {
  if (!existsSync(databasePath)) return { ok: false, status: 503, error: MSG_DB_UNAVAILABLE }
  const db = openDatabase(databasePath)
  if (!hasNarrativeMessagesTable(db)) {
    db.close()
    return { ok: false, status: 503, error: MSG_MIGRATION_PENDING, code: NARRATIVE_MIGRATION_PENDING_CODE }
  }
  return { ok: true, db }
}

function unavailable(reply: { code: (status: number) => { send: (body: unknown) => unknown } }, opened: { status: number; error: string; code?: string }) {
  return reply.code(opened.status).send(opened.code ? { error: opened.error, code: opened.code } : { error: opened.error })
}

export interface NarrativeRouteOptions {
  // Chamado depois de salvar uma mensagem do jogador (COMANDO 079: checagem do Auto-Summary).
  onPlayerMessage?: (campaignId: string) => void
}

export function registerNarrativeRoutes(app: FastifyInstance, databasePath: string, options: NarrativeRouteOptions = {}): void {
  // Registra uma mensagem original (jogador ou narrador). Não há geração automática de texto.
  app.post<{ Params: CampaignParams }>(
    '/campaigns/:campaignId/narrative/messages',
    { bodyLimit: NARRATIVE_BODY_LIMIT_BYTES },
    async (request, reply) => {
      const { campaignId } = request.params
      if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
      const parsed = parseCreateNarrativeMessage(request.body)
      if (!parsed.ok) return reply.code(400).send({ error: parsed.error })

      let db: DatabaseSync | null = null
      try {
        const opened = openNarrativeDatabase(databasePath)
        if (!opened.ok) return unavailable(reply, opened)
        db = opened.db
        const result = createNarrativeMessage(db, campaignId.toLowerCase(), parsed.value)
        if (result.status === 'campaign_not_found') return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
        if (result.status === 'reply_target_not_found') {
          return reply.code(404).send({ error: 'A mensagem do jogador respondida não foi encontrada nesta campanha.' })
        }
        if (result.status === 'reply_target_not_player') {
          return reply.code(400).send({ error: 'A resposta do narrador precisa apontar para uma mensagem do jogador.' })
        }
        if (result.status === 'active_reply_exists') {
          return reply.code(409).send({
            error: 'Esta mensagem do jogador já tem resposta ativa. Para substituí-la, envie uma regeneração.',
            activeMessageId: result.activeMessageId,
          })
        }
        if (result.status === 'regeneration_target_not_found') {
          return reply.code(404).send({ error: 'A resposta a ser substituída não foi encontrada para este jogador nesta campanha.' })
        }
        if (result.status === 'regeneration_superseded') {
          return reply.code(409).send({
            error: 'Esta resposta já foi substituída por outra regeneração. Atualize o histórico.',
            currentActiveId: result.currentActiveId,
          })
        }
        if (result.message.role === 'player') options.onPlayerMessage?.(campaignId.toLowerCase())
        return reply.code(201).send({ message: result.message })
      } catch (error) {
        request.log.error({ err: error }, 'Falha ao registrar mensagem narrativa')
        return reply.code(500).send({ error: MSG_WRITE_ERROR })
      } finally {
        db?.close()
      }
    },
  )

  // Histórico em ordem crescente de sequência. Três modos de posição (no máximo um):
  //   afterSequence=N  -> mensagens mais recentes que N (padrão: N=0, desde o início);
  //   beforeSequence=N -> as `limit` mensagens imediatamente anteriores a N;
  //   latest=true      -> as `limit` mensagens mais recentes da campanha.
  // A resposta traz hasMore/nextAfterSequence (há mais recentes) e hasMoreBefore/nextBeforeSequence (há mais antigas).
  app.get<{ Params: CampaignParams; Querystring: ListQuery }>(
    '/campaigns/:campaignId/narrative/messages',
    async (request, reply) => {
      const { campaignId } = request.params
      if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
      const query = request.query
      const positions = [query.afterSequence, query.beforeSequence, query.latest].filter((v) => v !== undefined).length
      if (positions > 1) return reply.code(400).send({ error: MSG_ONE_POSITION_ONLY })
      const limit = parseNarrativePageLimit(query.limit)
      if (!limit.ok) return reply.code(400).send({ error: limit.error })

      let mode: NarrativePageMode
      if (query.beforeSequence !== undefined) {
        const before = parseBeforeSequence(query.beforeSequence)
        if (!before.ok) return reply.code(400).send({ error: before.error })
        mode = { kind: 'before', beforeSequence: before.value }
      } else if (query.latest !== undefined) {
        const latest = parseLatestFlag(query.latest)
        if (!latest.ok) return reply.code(400).send({ error: latest.error })
        mode = { kind: 'latest' }
      } else {
        const after = parseAfterSequence(query.afterSequence)
        if (!after.ok) return reply.code(400).send({ error: after.error })
        mode = { kind: 'after', afterSequence: after.value }
      }

      let db: DatabaseSync | null = null
      try {
        const opened = openNarrativeDatabase(databasePath)
        if (!opened.ok) return unavailable(reply, opened)
        db = opened.db
        const id = campaignId.toLowerCase()
        if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
        const page = readNarrativePage(db, id, mode, limit.value)
        return {
          messages: page.messages,
          hasMore: page.hasMore,
          nextAfterSequence: page.nextAfterSequence,
          hasMoreBefore: page.hasMoreBefore,
          nextBeforeSequence: page.nextBeforeSequence,
          latestSequence: page.latestSequence,
          pageLimit: limit.value,
        }
      } catch (error) {
        request.log.error({ err: error }, 'Falha ao listar o histórico narrativo')
        return reply.code(500).send({ error: MSG_READ_ERROR })
      } finally {
        db?.close()
      }
    },
  )

  // Uma mensagem com o texto atual, o número de edições e as revisões (o original continua disponível).
  app.get<{ Params: MessageParams }>('/campaigns/:campaignId/narrative/messages/:messageId', async (request, reply) => {
    const { campaignId, messageId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    const parsedId = parseNarrativeMessageId(messageId)
    if (!parsedId.ok) return reply.code(400).send({ error: parsedId.error })

    let db: DatabaseSync | null = null
    try {
      const opened = openNarrativeDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      const detail = getNarrativeMessage(db, id, parsedId.value)
      if (!detail) return reply.code(404).send({ error: MSG_MESSAGE_NOT_FOUND })
      return detail
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao consultar mensagem narrativa')
      return reply.code(500).send({ error: MSG_READ_ERROR })
    } finally {
      db?.close()
    }
  })

  // Nova revisão do texto de uma mensagem. O original permanece. expectedEditCount protege contra edição concorrente.
  app.post<{ Params: MessageParams }>(
    '/campaigns/:campaignId/narrative/messages/:messageId/edits',
    { bodyLimit: NARRATIVE_BODY_LIMIT_BYTES },
    async (request, reply) => {
      const { campaignId, messageId } = request.params
      if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
      const parsedId = parseNarrativeMessageId(messageId)
      if (!parsedId.ok) return reply.code(400).send({ error: parsedId.error })
      const parsed = parseNarrativeEdit(request.body)
      if (!parsed.ok) return reply.code(400).send({ error: parsed.error })

      let db: DatabaseSync | null = null
      try {
        const opened = openNarrativeDatabase(databasePath)
        if (!opened.ok) return unavailable(reply, opened)
        db = opened.db
        const id = campaignId.toLowerCase()
        if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
        const result = appendNarrativeEdit(db, id, parsedId.value, parsed.value)
        if (result.status === 'not_found') return reply.code(404).send({ error: MSG_MESSAGE_NOT_FOUND })
        if (result.status === 'edit_count_conflict') {
          return reply.code(409).send({
            error: 'Esta mensagem foi editada em outra operação. Recarregue e tente novamente.',
            currentEditCount: result.currentEditCount,
          })
        }
        if (result.status === 'unchanged') {
          return reply.code(200).send({ changed: false, editCount: result.editCount, currentContent: result.currentContent })
        }
        return reply.code(201).send({ changed: true, revision: result.revision, editCount: result.editCount })
      } catch (error) {
        request.log.error({ err: error }, 'Falha ao registrar edição narrativa')
        return reply.code(500).send({ error: MSG_WRITE_ERROR })
      } finally {
        db?.close()
      }
    },
  )

  // Contador de rodadas completas. Apenas leitura: nenhuma síntese é executada.
  app.get<{ Params: CampaignParams }>('/campaigns/:campaignId/narrative/rounds', async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })

    let db: DatabaseSync | null = null
    try {
      const opened = openNarrativeDatabase(databasePath)
      if (!opened.ok) return unavailable(reply, opened)
      db = opened.db
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      return { completedRounds: countCompletedNarrativeRounds(db, id), summaryIntervalRounds: NARRATIVE_SUMMARY_ROUND_INTERVAL }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao contar rodadas narrativas')
      return reply.code(500).send({ error: MSG_READ_ERROR })
    } finally {
      db?.close()
    }
  })
}
