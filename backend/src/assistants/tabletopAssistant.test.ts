// Assistente do Tabletop com provedor FALSO (nenhuma chamada real): a prévia não grava, aplicar só com confirmação, validação
// contra o mapa (limites, célula ocupada, ids, duplicata), simulação em ordem, versões, atomicidade e o contexto do narrador.
import { createTestSandbox } from '../db/writeGuard.js'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../app.js'
import { createCampaign } from '../db/campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from '../db/connection.js'
import { migrations, runMigrations } from '../db/migrations.js'
import { createNpcCard } from '../db/npcCardRepository.js'
import { createToken, getTabletop, type TabletopTokenRecord } from '../db/tabletopRepository.js'
import { MemoryMemoryStore } from '../memory/memoryStore.js'
import type { UpdateProvider } from '../memory/autoUpdate.js'
import { createNarratorRuntime } from '../narrativeTurnRoutes.js'
import { cellLabel } from '../tabletop/tabletopGrid.js'

const tempDir = createTestSandbox('realm-tabletop-tt-assistant-')
after(() => rmSync(tempDir, { recursive: true, force: true }))
let counter = 0
const headers = { host: '127.0.0.1:3001' }

function fake(answers: string[], calls: Array<{ system: string; user: string }> = []): UpdateProvider {
  return {
    label: 'modelo-falso',
    extract: async (system, user) => {
      calls.push({ system, user })
      const next = answers.shift()
      return next === undefined ? { ok: false, code: 'network_error', message: 'sem resposta' } : { ok: true, text: next }
    },
  }
}

function setup(upTo = migrations.length) {
  counter += 1
  const path = join(tempDir, `db-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH)
  const db = openDatabase(path)
  runMigrations(db, migrations.slice(0, upTo))
  const campaign = createCampaign(db, { name: 'Assistente do mapa', description: null }).id
  let kael: TabletopTokenRecord | null = null
  let guarda: TabletopTokenRecord | null = null
  let npcId = ''
  if (upTo >= 12) {
    const r1 = createToken(db, campaign, { name: 'Kael', kind: 'player', x: 2, y: 3, color: null, icon: 'K', npcCardId: null })
    const r2 = createToken(db, campaign, { name: 'Guarda', kind: 'enemy', x: 6, y: 3, color: null, icon: '', npcCardId: null })
    if (r1.status !== 'created' || r2.status !== 'created') throw new Error('falha ao semear tokens')
    kael = r1.token
    guarda = r2.token
    const npc = createNpcCard(db, campaign, { name: 'Lira Valen', color: null, description: '', role: '', appearance: '', personality: '', relations: '', notes: '', tags: [], enabled: true })
    if (npc.status !== 'created') throw new Error('falha ao semear NPC')
    npcId = npc.card.id
  }
  db.close()
  return { path, campaign, kael: kael as TabletopTokenRecord, guarda: guarda as TabletopTokenRecord, npcId }
}

async function withApp<T>(path: string, provider: UpdateProvider | null, run: (app: FastifyInstance) => Promise<T>): Promise<T> {
  const runtime = createNarratorRuntime({ provider: null, memory: { store: new MemoryMemoryStore(), summaryProvider: () => null, updateProvider: () => provider } })
  const app = buildApp({ databasePath: path, logger: false, narrator: runtime })
  await app.ready()
  try {
    return await run(app)
  } finally {
    await app.close()
  }
}

const tokensOf = (path: string, campaign: string) => {
  const db = openDatabase(path)
  const out = getTabletop(db, campaign)
  db.close()
  return out
}
const plan = (app: FastifyInstance, campaign: string, payload: object = { instruction: 'organize' }) => app.inject({ method: 'POST', url: `/campaigns/${campaign}/assistants/tabletop/plan`, headers, payload })
const apply = (app: FastifyInstance, campaign: string, payload: object) => app.inject({ method: 'POST', url: `/campaigns/${campaign}/assistants/tabletop/apply`, headers, payload })

interface PlanBody { provider: string; items: Array<{ status: string; reason: string | null; summary: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null }>; operations: unknown[]; expected: unknown }

describe('assistente do Tabletop', () => {
  it('a prévia não grava nada; aplicar só com confirmação; cria, move e edita em uma transação', async () => {
    const { path, campaign, kael, guarda, npcId } = setup()
    const calls: Array<{ system: string; user: string }> = []
    const answer = JSON.stringify({
      operations: [
        { op: 'move_token', tokenId: kael.id, cell: 'D4' },
        { op: 'create_token', name: 'Lira Valen', kind: 'npc', cell: 'B2', npcCardId: npcId, icon: 'L' },
        { op: 'update_token', tokenId: guarda.id, name: 'Guarda da Torre', kind: 'enemy', color: '#f28b82' },
        { op: 'create_token', name: 'Porta', kind: 'marker' },
      ],
    })
    await withApp(path, fake([answer], calls), async (app) => {
      const before = tokensOf(path, campaign)
      const res = await plan(app, campaign, { instruction: 'aproxime o Kael e coloque a Lira perto' })
      assert.equal(res.statusCode, 200)
      const body = res.json() as PlanBody
      assert.deepEqual(body.items.map((i) => i.status), ['ok', 'ok', 'ok', 'ok'])
      assert.match(body.items[0].summary, /de C4 para D4 \(caminho de custo 1/)
      assert.deepEqual(body.items[0].after, { posição: 'D4', custo: 1, deslocamento: 'sem limite' })
      assert.match(calls[0].user, new RegExp(kael.id), 'o modelo recebe os ids reais')
      assert.match(calls[0].user, /nome="Kael" tipo=player célula=C4/)
      assert.match(calls[0].user, new RegExp(npcId), 'e as fichas de NPC para vincular')
      assert.deepEqual(tokensOf(path, campaign), before, 'a prévia não escreve nada')

      assert.equal((await apply(app, campaign, { operations: body.operations, expected: body.expected })).statusCode, 400, 'sem confirmação')
      assert.deepEqual(tokensOf(path, campaign), before)

      const done = await apply(app, campaign, { operations: body.operations, expected: body.expected, confirm: true })
      assert.equal(done.statusCode, 200)
      assert.deepEqual(done.json(), { created: 2, moved: 1, updated: 1 })
      const { tokens } = tokensOf(path, campaign)
      const by = (name: string) => tokens.find((t) => t.name === name)!
      assert.equal(cellLabel(by('Kael').x, by('Kael').y), 'D4')
      assert.equal(by('Lira Valen').npcCardId, npcId)
      assert.deepEqual([by('Guarda da Torre').kind, by('Guarda da Torre').color], ['enemy', '#F28B82'])
      const porta = by('Porta')
      assert.ok(porta.x >= 0 && porta.y >= 0, 'sem célula, o servidor escolheu uma livre')
      assert.equal(new Set(tokens.map((t) => `${t.x},${t.y}`)).size, tokens.length, 'nenhuma célula repetida')
    })
  })

  it('recusa célula ocupada, fora do mapa, id inventado, duplicata e operação desconhecida; o resto continua válido', async () => {
    const { path, campaign, kael } = setup()
    const answer = JSON.stringify({
      operations: [
        { op: 'move_token', tokenId: kael.id, cell: 'G4' },
        { op: 'move_token', tokenId: kael.id, cell: 'Z30' },
        { op: 'move_token', tokenId: '11111111-1111-4111-8111-111111111111', cell: 'A1' },
        { op: 'create_token', name: 'kael', kind: 'npc', cell: 'A1' },
        { op: 'delete_token', tokenId: kael.id },
        { op: 'create_token', name: 'Novo', kind: 'dragao', cell: 'A1' },
        { op: 'move_token', tokenId: kael.id, cell: 'A1' },
      ],
    })
    await withApp(path, fake([answer]), async (app) => {
      const body = (await plan(app, campaign)).json() as PlanBody
      assert.deepEqual(body.items.map((i) => i.status), ['rejected', 'rejected', 'rejected', 'rejected', 'rejected', 'rejected', 'ok'])
      assert.match(body.items[0].reason ?? '', /ocupada por Guarda/)
      assert.match(body.items[1].reason ?? '', /fora do mapa/)
      assert.match(body.items[2].reason ?? '', /id inexistente/)
      assert.match(body.items[3].reason ?? '', /duplicata/)
      assert.match(body.items[4].reason ?? '', /desconhecida/)
      assert.match(body.items[5].reason ?? '', /tipo inválido/)
      assert.equal(body.operations.length, 1)
    })
  })

  it('a simulação respeita a ordem: duas criações na mesma célula, e mover para célula que um passo anterior liberou', async () => {
    const { path, campaign, kael, guarda } = setup()
    const answer = JSON.stringify({
      operations: [
        { op: 'create_token', name: 'A', kind: 'npc', cell: 'J10' },
        { op: 'create_token', name: 'B', kind: 'npc', cell: 'J10' },
        { op: 'move_token', tokenId: guarda.id, cell: 'K10' },
        { op: 'move_token', tokenId: kael.id, cell: 'G4' },
      ],
    })
    await withApp(path, fake([answer]), async (app) => {
      const body = (await plan(app, campaign)).json() as PlanBody
      assert.deepEqual(body.items.map((i) => i.status), ['ok', 'rejected', 'ok', 'ok'])
      assert.match(body.items[1].reason ?? '', /ocupada por A/)
      const done = await apply(app, campaign, { operations: body.operations, expected: body.expected, confirm: true })
      assert.equal(done.statusCode, 200)
      const names = tokensOf(path, campaign).tokens.map((t) => `${t.name}:${cellLabel(t.x, t.y)}`).sort()
      assert.deepEqual(names, ['A:J10', 'Guarda:K10', 'Kael:G4'])
    })
  })

  it('plano velho (token mexido depois da prévia) é recusado inteiro e nada é gravado; plano adulterado também', async () => {
    const { path, campaign, kael } = setup()
    const answer = JSON.stringify({ operations: [{ op: 'move_token', tokenId: kael.id, cell: 'E5' }, { op: 'create_token', name: 'Extra', kind: 'marker', cell: 'A1' }] })
    await withApp(path, fake([answer]), async (app) => {
      const body = (await plan(app, campaign)).json() as PlanBody
      const db = openDatabase(path)
      db.prepare('UPDATE tabletop_tokens SET x = 9, version = version + 1 WHERE id = ?').run(kael.id)
      db.close()
      const stale = await apply(app, campaign, { operations: body.operations, expected: body.expected, confirm: true })
      assert.equal(stale.statusCode, 409)
      assert.equal(stale.json().code, 'plan_stale')
      const state = tokensOf(path, campaign)
      assert.equal(state.tokens.find((t) => t.id === kael.id)!.x, 9, 'sem sobrescrita silenciosa')
      assert.equal(state.tokens.some((t) => t.name === 'Extra'), false, 'a criação do mesmo plano também não foi aplicada')
      const forged = await apply(app, campaign, { operations: [{ op: 'move_token', tokenId: kael.id, x: 99, y: 99 }], expected: { tabletop: 1, tokens: {} }, confirm: true })
      assert.equal(forged.statusCode, 400)
      const sql = await apply(app, campaign, { operations: [{ op: 'sql', text: 'DROP TABLE campaigns' }], expected: { tabletop: 1, tokens: {} }, confirm: true })
      assert.equal(sql.statusCode, 400, 'JSON livre não vira escrita')
    })
  })

  it('falha no meio da aplicação desfaz tudo (atomicidade)', async () => {
    const { path, campaign, kael } = setup()
    const answer = JSON.stringify({ operations: [{ op: 'move_token', tokenId: kael.id, cell: 'E5' }, { op: 'create_token', name: 'Extra', kind: 'marker', cell: 'A1' }] })
    await withApp(path, fake([answer]), async (app) => {
      const body = (await plan(app, campaign)).json() as PlanBody
      // Sabota o banco: uma regra faz a segunda operação falhar depois da primeira já aplicada.
      const db = openDatabase(path)
      db.exec("CREATE TRIGGER sabota BEFORE INSERT ON tabletop_tokens WHEN NEW.name = 'Extra' BEGIN SELECT RAISE(ABORT, 'falha de teste'); END;")
      db.close()
      const res = await apply(app, campaign, { operations: body.operations, expected: body.expected, confirm: true })
      assert.ok(res.statusCode >= 400)
      const state = tokensOf(path, campaign)
      assert.deepEqual([state.tokens.find((t) => t.id === kael.id)!.x, state.tokens.length], [2, 2], 'o movimento da primeira operação foi desfeito')
    })
  })

  it('usar o contexto da campanha como fonte; sem instrução e sem contexto é erro; sem narrador é 409; saída inválida é 502', async () => {
    const { path, campaign } = setup()
    const calls: Array<{ system: string; user: string }> = []
    await withApp(path, fake([JSON.stringify({ operations: [] }), 'isto não é JSON', JSON.stringify({ operations: Array.from({ length: 31 }, () => ({ op: 'move_token' })) })], calls), async (app) => {
      assert.equal((await plan(app, campaign, {})).statusCode, 400)
      const ctx = await plan(app, campaign, { useCampaignContext: true })
      assert.equal(ctx.statusCode, 200)
      assert.deepEqual((ctx.json() as PlanBody).items, [])
      assert.match(calls[0].user, /Posicione os personagens conforme a cena/)
      assert.equal((await plan(app, campaign)).statusCode, 502)
      assert.equal((await plan(app, campaign)).statusCode, 502, 'mais de 30 operações')
    })
    await withApp(path, null, async (app) => {
      const res = await plan(app, campaign)
      assert.equal(res.statusCode, 409)
      assert.equal(res.json().code, 'assistant_unavailable')
    })
  })

  it('sem a migração 0012: 409 e nada muda; host de fora é bloqueado', async () => {
    const { path, campaign } = setup(11)
    await withApp(path, fake([]), async (app) => {
      const res = await plan(app, campaign)
      assert.equal(res.statusCode, 409)
      assert.equal(res.json().code, 'tabletop_migration_pending')
      const ap = await apply(app, campaign, { operations: [{ op: 'create_token' }], expected: { tabletop: 0, tokens: {} }, confirm: true })
      assert.equal(ap.statusCode, 409)
      const foreign = await app.inject({ method: 'POST', url: `/campaigns/${campaign}/assistants/tabletop/plan`, headers: { host: 'example.com' }, payload: { instruction: 'x' } })
      assert.equal(foreign.statusCode, 403)
    })
  })
})
