// Rotas dos assistentes de IA (Character Data, NPC e Tabletop). Cada assistente tem DUAS etapas separadas:
//   plan  -> uma chamada ao modelo; devolve a prévia validada; NÃO grava nada;
//   apply -> só depois da confirmação do usuário; recebe apenas operações tipadas, valida de novo e grava em transação.
// Cancelar é não chamar apply. O modelo nunca escreve no banco e nenhum JSON livre vira dado: só operações validadas.
// Independente do Auto-Update (usa o mesmo adaptador do modelo escolhido, sem depender das preferências de memória).
import { existsSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { isValidCampaignId } from '../campaignInput.js'
import { campaignExists } from '../db/campaignRepository.js'
import { getCampaignSummary } from '../db/campaignSummaryRepository.js'
import { openDatabase } from '../db/connection.js'
import { getNpcCard, listNpcCards, type NpcCard } from '../db/npcCardRepository.js'
import { hasTabletopTables } from '../db/tabletopRepository.js'
import type { NarratorRuntime } from '../narrativeTurnRoutes.js'
import { localOnly } from '../narratorSettingsRoutes.js'
import { applyCdOperations, buildCdUserText, CD_SYSTEM_TEXT, parseOperationsList, planCdOperations, readCdState, type CdExpected } from './characterDataAssistant.js'
import { applyTabletopOperations, buildTabletopUserText, planTabletopOperations, readTabletopState, TABLETOP_ASSISTANT_MAX_OPERATIONS, TABLETOP_SYSTEM_TEXT, type TabletopExpected } from './tabletopAssistant.js'
import { applyNpcOperations, buildNpcUserText, NPC_SYSTEM_TEXT, planNpcOperations, type NpcExpected, type NpcMode } from './npcAssistant.js'

const BODY_LIMIT = 6 * 1024 * 1024
const INSTRUCTION_MAX = 200_000
const CONTEXT_MESSAGES = 12

type Params = { campaignId: string }

function failureMessage(code: string, message: string): { status: number; body: Record<string, unknown> } {
  return { status: 502, body: { error: message, code } }
}

export function registerAssistantRoutes(app: FastifyInstance, databasePath: string, runtime: NarratorRuntime): void {
  async function withCampaign(reply: FastifyReply, campaignId: string, work: (db: DatabaseSync, id: string) => unknown | Promise<unknown>): Promise<unknown> {
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
    if (!existsSync(databasePath)) return reply.code(503).send({ error: 'O banco de dados não está disponível.' })
    const db = openDatabase(databasePath)
    try {
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: 'Campanha não encontrada.' })
      return await work(db, id)
    } finally {
      db.close()
    }
  }

  const unavailable = (reply: FastifyReply) =>
    reply.code(409).send({ error: 'O assistente precisa do narrador (Gemini) configurado e ligado nas Configurações do Narrador. Nada foi alterado.', code: 'assistant_unavailable' })

  // ------------------------------------------------------------ Character Data
  app.post<{ Params: Params }>('/campaigns/:campaignId/assistants/character-data/plan', { preHandler: localOnly, bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const body = request.body as { instruction?: unknown } | null
    if (typeof body?.instruction !== 'string' || body.instruction.trim().length === 0 || body.instruction.length > INSTRUCTION_MAX) {
      return reply.code(400).send({ error: 'Escreva as instruções para o assistente.' })
    }
    const instruction = body.instruction
    return withCampaign(reply, request.params.campaignId, async (db, id) => {
      const provider = runtime.memory.updateProvider()
      if (provider === null) return unavailable(reply)
      const state = readCdState(db, id)
      const startedAt = Date.now()
      const reply1 = await provider.extract(CD_SYSTEM_TEXT, buildCdUserText(state, instruction))
      if (!reply1.ok) {
        const f = failureMessage(reply1.code, 'Não foi possível obter a resposta do modelo. Nada foi alterado.')
        return reply.code(f.status).send(f.body)
      }
      const parsed = parseOperationsList(reply1.text)
      if (!parsed.ok) return reply.code(502).send({ error: `O modelo não devolveu um plano válido (${parsed.error}). Nada foi alterado.`, code: 'invalid_output' })
      const plan = planCdOperations(state, parsed.list)
      return { provider: provider.label, durationMs: Date.now() - startedAt, items: plan.items, operations: plan.operations, expected: plan.expected }
    })
  })

  app.post<{ Params: Params }>('/campaigns/:campaignId/assistants/character-data/apply', { preHandler: localOnly, bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const body = request.body as { operations?: unknown; expected?: unknown; confirm?: unknown } | null
    if (body?.confirm !== true) return reply.code(400).send({ error: 'Falta a confirmação do usuário.' })
    if (!Array.isArray(body.operations)) return reply.code(400).send({ error: 'Envie a lista "operations".' })
    const expected = (typeof body.expected === 'object' && body.expected !== null ? body.expected : { folders: {}, sections: {} }) as CdExpected
    const operations = body.operations as unknown[]
    return withCampaign(reply, request.params.campaignId, (db, id) => {
      const result = applyCdOperations(db, id, operations, expected)
      if (result.status === 'conflict') return reply.code(409).send({ error: result.reason, code: 'plan_stale' })
      if (result.status === 'invalid') return reply.code(400).send({ error: result.reason, code: 'plan_invalid' })
      return { applied: result.applied }
    })
  })

  // ------------------------------------------------------------ NPC Cards
  function fullCards(db: DatabaseSync, id: string): NpcCard[] {
    return listNpcCards(db, id).map((summary) => getNpcCard(db, id, summary.id) as NpcCard)
  }

  // Contexto da campanha para "atualizar pelo contexto": resumo + últimas mensagens (somente texto, sem nada oculto).
  function campaignContextText(db: DatabaseSync, id: string): string {
    const lines: string[] = []
    const summary = getCampaignSummary(db, id)
    if (summary && summary.content.trim().length > 0) lines.push('RESUMO DA CAMPANHA:', summary.content.trim())
    try {
      const rows = db.prepare('SELECT role, authorName, content FROM narrative_messages WHERE campaignId = ? ORDER BY sequence DESC LIMIT ?').all(id, CONTEXT_MESSAGES) as unknown as Array<{ role: string; authorName: string | null; content: string }>
      if (rows.length > 0) lines.push('', 'ÚLTIMAS MENSAGENS (da mais antiga para a mais recente):')
      for (const row of rows.reverse()) lines.push(`[${row.role === 'player' ? 'JOGADOR' : 'NARRADOR'}] ${row.content}`)
    } catch {
      /* sem histórico narrativo neste banco */
    }
    return lines.join('\n')
  }

  app.post<{ Params: Params }>('/campaigns/:campaignId/assistants/npc/plan', { preHandler: localOnly, bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const body = request.body as { mode?: unknown; instruction?: unknown; sourceText?: unknown; useCampaignContext?: unknown } | null
    const mode: NpcMode | null = body?.mode === 'create' || body?.mode === 'update' ? body.mode : null
    const instruction = typeof body?.instruction === 'string' ? body.instruction : ''
    const sourceText = typeof body?.sourceText === 'string' ? body.sourceText : ''
    const useContext = body?.useCampaignContext === true
    if (mode === null) return reply.code(400).send({ error: 'Escolha o modo: "create" ou "update".' })
    if (instruction.length > INSTRUCTION_MAX || sourceText.length > INSTRUCTION_MAX) return reply.code(400).send({ error: 'Texto grande demais.' })
    if (instruction.trim().length === 0 && sourceText.trim().length === 0 && !useContext) return reply.code(400).send({ error: 'Cole uma ficha, descreva o NPC ou use o contexto da campanha.' })
    return withCampaign(reply, request.params.campaignId, async (db, id) => {
      const provider = runtime.memory.updateProvider()
      if (provider === null) return unavailable(reply)
      const cards = fullCards(db, id)
      const source = [sourceText.trim(), useContext ? campaignContextText(db, id) : ''].filter((part) => part.length > 0).join('\n\n')
      const startedAt = Date.now()
      const answer = await provider.extract(NPC_SYSTEM_TEXT, buildNpcUserText(cards, mode, instruction, source))
      if (!answer.ok) {
        const f = failureMessage(answer.code, 'Não foi possível obter a resposta do modelo. Nada foi alterado.')
        return reply.code(f.status).send(f.body)
      }
      const parsed = parseOperationsList(answer.text)
      if (!parsed.ok) return reply.code(502).send({ error: `O modelo não devolveu um plano válido (${parsed.error}). Nada foi alterado.`, code: 'invalid_output' })
      const plan = planNpcOperations(cards, parsed.list)
      return { provider: provider.label, durationMs: Date.now() - startedAt, items: plan.items, operations: plan.operations, expected: plan.expected }
    })
  })

  // ------------------------------------------------------------ Tabletop
  app.post<{ Params: Params }>('/campaigns/:campaignId/assistants/tabletop/plan', { preHandler: localOnly, bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const body = request.body as { instruction?: unknown; useCampaignContext?: unknown } | null
    const instruction = typeof body?.instruction === 'string' ? body.instruction : ''
    const useContext = body?.useCampaignContext === true
    if (instruction.length > INSTRUCTION_MAX) return reply.code(400).send({ error: 'Texto grande demais.' })
    if (instruction.trim().length === 0 && !useContext) return reply.code(400).send({ error: 'Escreva as instruções ou use o contexto da campanha como fonte.' })
    return withCampaign(reply, request.params.campaignId, async (db, id) => {
      if (!hasTabletopTables(db)) return reply.code(409).send({ error: 'O Tabletop ainda não está disponível neste banco (migração 0012 pendente). Nada foi alterado.', code: 'tabletop_migration_pending' })
      const provider = runtime.memory.updateProvider()
      if (provider === null) return unavailable(reply)
      const state = readTabletopState(db, id)
      const startedAt = Date.now()
      const answer = await provider.extract(TABLETOP_SYSTEM_TEXT, buildTabletopUserText(state, instruction.trim().length > 0 ? instruction : 'Posicione os personagens conforme a cena descrita na fonte.', useContext ? campaignContextText(db, id) : ''))
      if (!answer.ok) {
        const f = failureMessage(answer.code, 'Não foi possível obter a resposta do modelo. Nada foi alterado.')
        return reply.code(f.status).send(f.body)
      }
      const parsed = parseOperationsList(answer.text)
      if (!parsed.ok) return reply.code(502).send({ error: `O modelo não devolveu um plano válido (${parsed.error}). Nada foi alterado.`, code: 'invalid_output' })
      if (parsed.list.length > TABLETOP_ASSISTANT_MAX_OPERATIONS) return reply.code(502).send({ error: `O modelo propôs mais de ${TABLETOP_ASSISTANT_MAX_OPERATIONS} operações. Nada foi alterado.`, code: 'invalid_output' })
      const plan = planTabletopOperations(state, parsed.list)
      return { provider: provider.label, durationMs: Date.now() - startedAt, items: plan.items, operations: plan.operations, expected: plan.expected }
    })
  })

  app.post<{ Params: Params }>('/campaigns/:campaignId/assistants/tabletop/apply', { preHandler: localOnly, bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const body = request.body as { operations?: unknown; expected?: unknown; confirm?: unknown } | null
    if (body?.confirm !== true) return reply.code(400).send({ error: 'Falta a confirmação do usuário.' })
    if (!Array.isArray(body.operations)) return reply.code(400).send({ error: 'Envie a lista "operations".' })
    const raw = typeof body.expected === 'object' && body.expected !== null ? (body.expected as Partial<TabletopExpected>) : {}
    const expected: TabletopExpected = { tabletop: typeof raw.tabletop === 'number' ? raw.tabletop : -1, tokens: typeof raw.tokens === 'object' && raw.tokens !== null ? raw.tokens : {} }
    const operations = body.operations as unknown[]
    return withCampaign(reply, request.params.campaignId, (db, id) => {
      const result = applyTabletopOperations(db, id, operations, expected)
      if (result.status === 'unavailable') return reply.code(409).send({ error: result.reason, code: 'tabletop_migration_pending' })
      if (result.status === 'conflict') return reply.code(409).send({ error: result.reason, code: 'plan_stale' })
      if (result.status === 'invalid') return reply.code(400).send({ error: result.reason, code: 'plan_invalid' })
      return { created: result.created, moved: result.moved, updated: result.updated }
    })
  })

  app.post<{ Params: Params }>('/campaigns/:campaignId/assistants/npc/apply', { preHandler: localOnly, bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const body = request.body as { operations?: unknown; expected?: unknown; confirm?: unknown } | null
    if (body?.confirm !== true) return reply.code(400).send({ error: 'Falta a confirmação do usuário.' })
    if (!Array.isArray(body.operations)) return reply.code(400).send({ error: 'Envie a lista "operations".' })
    const expected = (typeof body.expected === 'object' && body.expected !== null ? body.expected : { cards: {} }) as NpcExpected
    const operations = body.operations as unknown[]
    return withCampaign(reply, request.params.campaignId, (db, id) => {
      const result = applyNpcOperations(db, id, operations, expected)
      if (result.status === 'conflict') return reply.code(409).send({ error: result.reason, code: 'plan_stale' })
      if (result.status === 'invalid') return reply.code(400).send({ error: result.reason, code: 'plan_invalid' })
      return { created: result.created, updated: result.updated }
    })
  })
}
