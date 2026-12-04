// Rotas das sugestões de local (migração 0016). Base: /campaigns/:campaignId/tabletop
//   GET  /location-suggestions                  estado: provedor disponível, campanha ligada, propostas abertas
//   PUT  /location-suggestions  {enabled}       liga ou desliga a detecção (desligada por padrão)
//   POST /location-offers/:id/draft  {asNew?}   gera o rascunho com o Gemini (texto). Não cria nada.
//   POST /location-offers/:id/approve  {proposal, activate?, confirmSimilar?}  cria o cenário (validado no servidor)
//   POST /location-offers/:id/reject            recusa (um local novo recusado não volta a ser sugerido)
//   POST /location-offers/:id/return            volta a um cenário existente (só ativa; ninguém é movido)
//   POST /narrator/test/location-script         roteiro do simulador (só com REALM_NARRATOR_TEST_HOOKS=1)
// Sem a migração 0016: 409 com código de migração pendente. Nenhuma rota chama API de imagem.
import { existsSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { isValidCampaignId } from '../campaignInput.js'
import { campaignExists } from '../db/campaignRepository.js'
import { openDatabase } from '../db/connection.js'
import {
  type OfferRecord,
  createFromProposal,
  hasLocationTables,
  offerById,
  placeableCharactersOf,
  rejectOffer,
  returnToScenario,
  setDetectionEnabled,
} from '../db/locationSuggestions.js'
import { activeScenarioId } from '../db/tabletopRepository.js'
import { listScenarios, scenarioById } from '../db/tabletopScenarios.js'
import { draftOffer, locationStatus, SimulatedLocationText, type LocationRuntime } from './locationDetection.js'
import { namesSimilar, readProposal, validateProposal } from './locationAi.js'
import { analyzeLayout } from './layout.js'

// Nome de cada personagem (e de cada NPC candidata): a análise liga a frase da narração ao personagem certo.
function namesById(db: DatabaseSync, campaignId: string): Record<string, string> {
  return Object.fromEntries(placeableCharactersOf(db, campaignId).map((c) => [c.id, c.name]))
}

export const LOCATION_PENDING_CODE = 'location_migration_pending'
const MSG_DB = 'O banco de dados não está disponível. Nada foi alterado.'
const MSG_PENDING = 'As sugestões de local ainda não estão disponíveis neste banco (migração 0016 pendente). Nada foi alterado.'
const MSG_NO_CAMPAIGN = 'Campanha não encontrada.'
const MSG_NO_OFFER = 'Sugestão não encontrada nesta campanha.'
const MSG_UNAVAILABLE = 'O narrador não está configurado para sugerir locais (Gemini sem chave ou desligada). Nada foi criado.'
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

export interface LocationRoutesRuntime extends LocationRuntime {
  testHooks: boolean
  simulatedLocation: SimulatedLocationText | null
}

type Params = { campaignId: string }
type OfferParams = { campaignId: string; offerId: string }

const asObject = (value: unknown): Record<string, unknown> | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null)

export function offerView(offer: OfferRecord, scenarioName: string | null = null) {
  return {
    id: offer.id,
    kind: offer.kind,
    status: offer.status,
    name: offer.name,
    narrativeLocation: offer.narrativeLocation,
    environment: offer.environment,
    reason: offer.reason,
    scenarioId: offer.scenarioId,
    scenarioName,
    createdAt: offer.createdAt,
    updatedAt: offer.updatedAt,
    draft: offer.draft,
  }
}

// Nomes dos cenários da campanha (inclusive arquivados), para mostrar "Parece ser o cenário X".
function scenarioNames(databasePath: string, campaignId: string): Map<string, string> {
  const db = openDatabase(databasePath)
  try {
    return new Map(listScenarios(db, campaignId, { includeArchived: true }).scenarios.map((s) => [s.id, s.name]))
  } finally {
    db.close()
  }
}

const FAILED_MESSAGE = 'O narrador não conseguiu gerar a proposta agora. Nada foi criado; tente de novo.'
const FAILED_CODE_MESSAGES: Record<string, string> = {
  invalid_response: 'A resposta do narrador não pôde ser lida. Nada foi criado; tente de novo.',
}

export function registerLocationSuggestionRoutes(app: FastifyInstance, databasePath: string, runtime: LocationRoutesRuntime): void {
  const base = '/campaigns/:campaignId/tabletop'

  // Abre o banco, valida campanha e migração, executa e fecha. Exceções viram 500 sem detalhes técnicos.
  async function withDb(
    request: { log: { error: (o: unknown, m: string) => void } },
    reply: FastifyReply,
    campaignId: string,
    work: (db: DatabaseSync, id: string) => unknown,
  ): Promise<unknown> {
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
    if (!existsSync(databasePath)) return reply.code(503).send({ error: MSG_DB })
    let db: DatabaseSync | null = null
    try {
      db = openDatabase(databasePath)
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_NO_CAMPAIGN })
      if (!hasLocationTables(db)) return reply.code(409).send({ error: MSG_PENDING, code: LOCATION_PENDING_CODE })
      return work(db, id)
    } catch (error) {
      request.log.error({ err: error }, 'Falha nas sugestões de local')
      return reply.code(500).send({ error: 'Não foi possível concluir. Nada foi alterado.' })
    } finally {
      db?.close()
    }
  }

  const offerIdOf = (reply: FastifyReply, value: string): string | null => {
    if (!UUID.test(value)) {
      void reply.code(400).send({ error: 'Identificador de sugestão inválido.' })
      return null
    }
    return value.toLowerCase()
  }

  app.get<{ Params: Params }>(`${base}/location-suggestions`, async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
    if (!existsSync(databasePath)) return reply.code(503).send({ error: MSG_DB })
    const db = openDatabase(databasePath)
    try {
      if (!campaignExists(db, campaignId.toLowerCase())) return reply.code(404).send({ error: MSG_NO_CAMPAIGN })
      if (!hasLocationTables(db)) return reply.code(409).send({ error: MSG_PENDING, code: LOCATION_PENDING_CODE })
    } finally {
      db.close()
    }
    const id = campaignId.toLowerCase()
    const status = locationStatus(databasePath, runtime, id)
    const names = scenarioNames(databasePath, id)
    return {
      available: status.available,
      enabled: status.enabled,
      offers: status.offers.map((o) => offerView(o, o.scenarioId ? (names.get(o.scenarioId) ?? null) : null)),
      // Quem entrou no mapa sem imagem de token e espera a pergunta "gerar ou subir".
      pendingTokens: status.pendingTokens,
    }
  })

  app.put<{ Params: Params }>(`${base}/location-suggestions`, async (request, reply) => {
    const data = asObject(request.body)
    if (!data || typeof data.enabled !== 'boolean') return reply.code(400).send({ error: 'Informe "enabled" como verdadeiro ou falso.' })
    const enabled = data.enabled
    return withDb(request, reply, request.params.campaignId, (db, id) => ({ enabled: setDetectionEnabled(db, id, enabled).enabled }))
  })

  app.post<{ Params: OfferParams; Body: { asNew?: boolean } }>(`${base}/location-offers/:offerId/draft`, async (request, reply) => {
    const oid = offerIdOf(reply, request.params.offerId)
    if (oid === null) return reply
    const pre = await withDb(request, reply, request.params.campaignId, (db, id) => (offerById(db, id, oid) ? id : reply.code(404).send({ error: MSG_NO_OFFER })))
    if (pre === undefined || typeof pre !== 'string') return reply
    const asNew = asObject(request.body)?.asNew === true
    try {
      const outcome = await draftOffer(runtime, databasePath, pre, oid, asNew)
      if (outcome.status === 'no_provider') return reply.code(409).send({ error: MSG_UNAVAILABLE, code: 'location_ai_unavailable' })
      if (outcome.status === 'not_found') return reply.code(404).send({ error: MSG_NO_OFFER })
      if (outcome.status === 'closed') return reply.code(409).send({ error: 'Esta sugestão já foi respondida.', code: 'offer_closed' })
      if (outcome.status === 'failed') return reply.code(502).send({ error: FAILED_CODE_MESSAGES[outcome.code] ?? FAILED_MESSAGE, code: 'location_ai_failed' })
      // architecture: confirmado (com fonte), inferido e lacunas. sources: as fontes usadas, só com rótulo (o texto não sai daqui).
      return {
        offer: offerView(outcome.offer),
        proposal: outcome.proposal,
        notices: outcome.notices,
        layout: outcome.layout,
        characters: outcome.characters,
        architecture: outcome.architecture,
        sources: outcome.sources,
      }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao gerar a proposta de local')
      return reply.code(500).send({ error: FAILED_MESSAGE, code: 'location_ai_failed' })
    }
  })

  app.post<{ Params: OfferParams }>(`${base}/location-offers/:offerId/approve`, async (request, reply) => {
    const oid = offerIdOf(reply, request.params.offerId)
    if (oid === null) return reply
    const data = asObject(request.body)
    if (!data) return reply.code(400).send({ error: 'Envie a proposta revisada.' })
    const proposalInput = asObject(data.proposal)
    if (!proposalInput) return reply.code(400).send({ error: 'Envie a proposta revisada.' })
    const activate = data.activate === true
    const confirmSimilar = data.confirmSimilar === true
    return withDb(request, reply, request.params.campaignId, (db, id) => {
      const offer = offerById(db, id, oid)
      if (!offer) return reply.code(404).send({ error: MSG_NO_OFFER })
      // Repetir a aprovação (clique duplo, nova tentativa) devolve o que já foi criado. Nada é criado de novo.
      if (offer.status === 'accepted' && offer.scenarioId !== null) {
        return { scenario: scenarioById(db, id, offer.scenarioId), offer: offerView(offerById(db, id, oid) as OfferRecord), alreadyCreated: true }
      }
      const existing = listScenarios(db, id, { includeArchived: true }).scenarios
      const checked = validateProposal(proposalInput, {
        characterIds: new Set(placeableCharactersOf(db, id).map((c) => c.id)),
        existingNames: existing.map((s) => s.name),
      })
      if (!checked.ok) return reply.code(422).send({ error: checked.errors[0], errors: checked.errors, code: 'invalid_proposal' })
      const similar = existing.filter((s) => namesSimilar(checked.proposal.name, s.name)).map((s) => s.name)
      if (similar.length > 0 && !confirmSimilar) {
        return reply.code(409).send({ error: 'Há um cenário com nome parecido. Confirme que é outro local para criar.', code: 'similar_name', similar })
      }
      // Avisos de geometria e fidelidade: informam, não bloqueiam (só os erros estruturais acima bloqueiam).
      const layout = analyzeLayout({ ...checked.proposal, narration: offer.excerpt, names: namesById(db, id) })
      const result = createFromProposal(db, id, oid, checked.proposal, activate)
      switch (result.status) {
        case 'created':
          return reply.code(201).send({ scenario: result.scenario, offer: offerView(offerById(db, id, oid) as OfferRecord), activeScenarioId: activeScenarioId(db, id), layout })
        case 'already_created':
          return { scenario: result.scenario, offer: offerView(offerById(db, id, oid) as OfferRecord), alreadyCreated: true }
        case 'closed':
          return reply.code(409).send({ error: 'Esta sugestão já foi respondida.', code: 'offer_closed' })
        case 'not_found':
          return reply.code(404).send({ error: MSG_NO_OFFER })
        case 'name_taken':
          return reply.code(409).send({ error: 'Já existe um cenário com este nome nesta campanha.', code: 'name_taken' })
        case 'character_not_found':
          return reply.code(422).send({ error: 'Um dos personagens não pertence a esta campanha. Nada foi criado.', code: 'character_not_found' })
        case 'invalid':
          return reply.code(422).send({ error: result.reason, code: 'invalid_proposal' })
      }
    })
  })

  // Pré-visualização: confere a proposta revisada SEM gravar nada. Erros estruturais bloqueiam a aprovação; os avisos
  // de geometria e fidelidade aparecem para o usuário corrigir antes de aplicar.
  app.post<{ Params: OfferParams }>(`${base}/location-offers/:offerId/check`, async (request, reply) => {
    const oid = offerIdOf(reply, request.params.offerId)
    if (oid === null) return reply
    const proposalInput = asObject(asObject(request.body)?.proposal)
    if (!proposalInput) return reply.code(400).send({ error: 'Envie a proposta revisada.' })
    return withDb(request, reply, request.params.campaignId, (db, id) => {
      const offer = offerById(db, id, oid)
      if (!offer) return reply.code(404).send({ error: MSG_NO_OFFER })
      const existing = listScenarios(db, id, { includeArchived: true }).scenarios
      const ctx = { characterIds: new Set(placeableCharactersOf(db, id).map((c) => c.id)), existingNames: existing.map((s) => s.name) }
      const checked = validateProposal(proposalInput, ctx)
      const lenient = readProposal(proposalInput, ctx, false)
      return { ok: checked.ok, errors: checked.ok ? [] : checked.errors, layout: analyzeLayout({ ...lenient.proposal, narration: offer.excerpt, names: namesById(db, id) }), notices: lenient.notices }
    })
  })

  app.post<{ Params: OfferParams }>(`${base}/location-offers/:offerId/reject`, async (request, reply) => {
    const oid = offerIdOf(reply, request.params.offerId)
    if (oid === null) return reply
    return withDb(request, reply, request.params.campaignId, (db, id) => {
      const result = rejectOffer(db, id, oid)
      if (result.status === 'not_found') return reply.code(404).send({ error: MSG_NO_OFFER })
      if (result.status === 'closed') return reply.code(409).send({ error: 'Esta sugestão já foi respondida.', code: 'offer_closed' })
      return { offer: offerView(result.offer) }
    })
  })

  app.post<{ Params: OfferParams }>(`${base}/location-offers/:offerId/return`, async (request, reply) => {
    const oid = offerIdOf(reply, request.params.offerId)
    if (oid === null) return reply
    return withDb(request, reply, request.params.campaignId, (db, id) => {
      const result = returnToScenario(db, id, oid)
      if (result.status === 'not_found') return reply.code(404).send({ error: MSG_NO_OFFER })
      if (result.status === 'closed') return reply.code(409).send({ error: 'Esta sugestão já foi respondida.', code: 'offer_closed' })
      if (result.status === 'archived') return reply.code(409).send({ error: 'Este cenário está arquivado. Desarquive-o antes de voltar a ele.', code: 'scenario_archived' })
      return { scenario: result.scenario, changed: result.changed, offer: offerView(offerById(db, id, oid) as OfferRecord) }
    })
  })

  // Roteiro do simulador: só com ganchos de teste ligados e o simulador de local ativo. Nenhuma chamada externa.
  if (runtime.testHooks && runtime.simulatedLocation !== null) {
    const simulated = runtime.simulatedLocation
    // "reset: true" limpa o roteiro antes de enfileirar (use no início de cada teste).
    app.post<{ Body: { detections?: unknown[]; proposals?: unknown[]; reset?: boolean } }>('/narrator/test/location-script', async (request) => {
      const body = asObject(request.body) ?? {}
      if (body.reset === true) simulated.clear()
      const detections = Array.isArray(body.detections) ? body.detections : []
      const proposals = Array.isArray(body.proposals) ? body.proposals : []
      simulated.script({ detections, proposals })
      return { queued: { detections: detections.length, proposals: proposals.length }, reset: body.reset === true }
    })
  }
}
