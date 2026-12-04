// Rotas de dados (COMANDO 079, itens 13-14). Sorteio sempre no backend; o corpo do cliente nunca define o resultado.
import type { FastifyInstance } from 'fastify'
import { campaignExists } from '../db/campaignRepository.js'
import { openDatabase } from '../db/connection.js'
import { createNarrativeMessage } from '../db/narrativeRepository.js'
import { isValidCampaignId } from '../campaignInput.js'
import { DiceSpecError, parseRollSpec, type RandomInt, type RollSpec } from './diceEngine.js'
import { DICE_DC_MAX, DICE_DC_MIN, DICE_PURPOSE_MAX_CHARACTERS, describeRoll, DiceStore } from './diceStore.js'

type Body = Record<string, unknown>

function bodyOf(body: unknown): Body {
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Body) : {}
}

function specOf(body: Body): RollSpec {
  return parseRollSpec({ faces: body.faces, count: body.count, modifier: body.modifier, mode: body.mode })
}

export function registerDiceRoutes(app: FastifyInstance, databasePath: string, store: DiceStore, options: { random?: RandomInt } = {}): void {
  const open = () => openDatabase(databasePath)

  // Campanha precisa existir. Resposta 404 genérica, sem vazar nada.
  const withCampaign = (campaignId: string): boolean => {
    const db = open()
    try {
      return campaignExists(db, campaignId.toLowerCase())
    } finally {
      db.close()
    }
  }

  app.get<{ Params: { campaignId: string } }>('/campaigns/:campaignId/dice', async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
    if (!withCampaign(campaignId)) return reply.code(404).send({ error: 'Campanha não encontrada.' })
    return { requests: store.listRequests(campaignId).slice(-50), rolls: store.listRolls(campaignId, 30) }
  })

  // Pedido estruturado de rolagem (feito pelo mestre/narrador ou pela interface). Não sorteia nada.
  app.post<{ Params: { campaignId: string }; Body: Body }>('/campaigns/:campaignId/dice/requests', { bodyLimit: 8 * 1024 }, async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
    if (!withCampaign(campaignId)) return reply.code(404).send({ error: 'Campanha não encontrada.' })
    const body = bodyOf(request.body)
    let spec: RollSpec
    try {
      spec = specOf(body)
    } catch (error) {
      if (error instanceof DiceSpecError) return reply.code(400).send({ error: error.message })
      throw error
    }
    const purpose = typeof body.purpose === 'string' ? body.purpose.trim() : ''
    if (purpose.length === 0 || purpose.length > DICE_PURPOSE_MAX_CHARACTERS) {
      return reply.code(400).send({ error: `Informe o motivo do teste (até ${DICE_PURPOSE_MAX_CHARACTERS} caracteres).` })
    }
    const dc = body.dc === undefined || body.dc === null ? null : body.dc
    if (dc !== null && (typeof dc !== 'number' || !Number.isInteger(dc) || dc < DICE_DC_MIN || dc > DICE_DC_MAX)) {
      return reply.code(400).send({ error: `CD inválida. Use um inteiro de ${DICE_DC_MIN} a ${DICE_DC_MAX}, ou deixe vazio.` })
    }
    const turnId = typeof body.turnId === 'string' && body.turnId.length > 0 ? body.turnId : null
    const created = store.createRequest(campaignId, { spec, purpose, dc: dc as number | null, turnId })
    return reply.code(201).send({ request: created })
  })

  // Rolagem oficial de um pedido. O cliente confirma o tipo; o backend sorteia uma única vez (idempotente).
  app.post<{ Params: { campaignId: string; requestId: string }; Body: Body }>('/campaigns/:campaignId/dice/requests/:requestId/roll', async (request, reply) => {
    const { campaignId, requestId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
    if (!withCampaign(campaignId)) return reply.code(404).send({ error: 'Campanha não encontrada.' })
    const body = bodyOf(request.body)
    let confirmed: RollSpec
    try {
      confirmed = parseRollSpec({ faces: body.faces, count: body.count, mode: body.mode })
    } catch (error) {
      if (error instanceof DiceSpecError) return reply.code(400).send({ error: error.message })
      throw error
    }
    const attempt = store.rollRequest(campaignId, requestId, confirmed, options.random)
    if (attempt.status === 'not_found') return reply.code(404).send({ error: 'Pedido de rolagem não encontrado.' })
    if (attempt.status === 'ignored') return reply.code(409).send({ error: 'Este pedido foi ignorado e não pode mais ser rolado.', code: 'ignored' })
    if (attempt.status === 'mismatch') {
      // Rejeitado antes do sorteio: o pedido continua aberto para o dado correto.
      return reply.code(409).send({ error: `Este teste pede ${attempt.expected.count}d${attempt.expected.faces}. Escolha o dado indicado.`, code: 'wrong_die', expected: attempt.expected })
    }
    if (!attempt.replayed) {
      // Registra o resultado factual no histórico, para o narrador ler na próxima rodada.
      const db = open()
      try {
        createNarrativeMessage(db, campaignId.toLowerCase(), {
          role: 'player',
          kind: 'roll',
          authorName: null,
          content: describeRoll(attempt.roll, attempt.request.purpose),
          replyToId: null,
          regeneratesId: null,
        })
      } finally {
        db.close()
      }
    }
    return { request: attempt.request, roll: attempt.roll, replayed: attempt.replayed }
  })

  app.post<{ Params: { campaignId: string; requestId: string } }>('/campaigns/:campaignId/dice/requests/:requestId/ignore', async (request, reply) => {
    const { campaignId, requestId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
    if (!withCampaign(campaignId)) return reply.code(404).send({ error: 'Campanha não encontrada.' })
    const result = store.ignoreRequest(campaignId, requestId)
    if (result.status === 'not_found') return reply.code(404).send({ error: 'Pedido de rolagem não encontrado.' })
    if (result.status === 'already_rolled') return reply.code(409).send({ error: 'Este pedido já foi rolado.', code: 'already_rolled' })
    return { status: 'ignored' }
  })

  // Rolagem livre: NÃO OFICIAL. Não cumpre pedido e não altera resultados oficiais.
  app.post<{ Params: { campaignId: string }; Body: Body }>('/campaigns/:campaignId/dice/free', { bodyLimit: 8 * 1024 }, async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
    if (!withCampaign(campaignId)) return reply.code(404).send({ error: 'Campanha não encontrada.' })
    let spec: RollSpec
    try {
      spec = specOf(bodyOf(request.body))
    } catch (error) {
      if (error instanceof DiceSpecError) return reply.code(400).send({ error: error.message })
      throw error
    }
    return reply.code(201).send({ roll: store.freeRoll(campaignId, spec, options.random) })
  })
}
