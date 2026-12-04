// Assistente do Tabletop com as regras de movimento (Fase 3) e provedor FALSO (nenhuma chamada real): propostas inválidas
// (parede, deslocamento, ocupação, colocação em célula bloqueada) são recusadas na prévia; um plano velho é recusado
// inteiro na aplicação; o caminho válido por fora de uma parede é aceito e gravado.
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
import { createToken, getTabletopState, saveTabletopMap, setCells } from '../db/tabletopRepository.js'
import { MemoryMemoryStore } from '../memory/memoryStore.js'
import type { UpdateProvider } from '../memory/autoUpdate.js'
import { createNarratorRuntime } from '../narrativeTurnRoutes.js'
import { cellLabel } from '../tabletop/tabletopGrid.js'

const tempDir = createTestSandbox('realm-tabletop-tt-move-assistant-')
after(() => rmSync(tempDir, { recursive: true, force: true }))
let counter = 0
const headers = { host: '127.0.0.1:3001' }

function fake(answers: string[]): UpdateProvider {
  return {
    label: 'modelo-falso',
    extract: async () => {
      const next = answers.shift()
      return next === undefined ? { ok: false, code: 'network_error', message: 'sem resposta' } : { ok: true, text: next }
    },
  }
}

// Mapa vazio 6x5 com as células pintadas (terreno) e tokens semeados.
function setup(walls: Array<[number, number]>, tokens: Array<{ name: string; x: number; y: number; speed?: number | null }>) {
  counter += 1
  const path = join(tempDir, `db-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH)
  const db = openDatabase(path)
  runMigrations(db, migrations)
  const campaign = createCampaign(db, { name: 'Movimento', description: null }).id
  saveTabletopMap(db, campaign, { title: 'Teste', preset: 'vazio', cols: 6, rows: 5, expectedVersion: 0 })
  if (walls.length > 0) {
    const r = setCells(db, campaign, 1, walls.map(([x, y]) => ({ x, y, terrain: 'wall' as const })))
    if (r.status !== 'saved') throw new Error('falha ao pintar paredes')
  }
  const ids: Record<string, string> = {}
  for (const t of tokens) {
    const r = createToken(db, campaign, { name: t.name, kind: 'npc', x: t.x, y: t.y, color: null, icon: '', npcCardId: null, speed: t.speed ?? null })
    if (r.status !== 'created') throw new Error(`falha ao criar ${t.name}`)
    ids[t.name] = r.token.id
  }
  db.close()
  return { path, campaign, ids }
}

async function withApp<T>(path: string, provider: UpdateProvider, run: (app: FastifyInstance) => Promise<T>): Promise<T> {
  const runtime = createNarratorRuntime({ provider: null, memory: { store: new MemoryMemoryStore(), summaryProvider: () => null, updateProvider: () => provider } })
  const app = buildApp({ databasePath: path, logger: false, narrator: runtime })
  await app.ready()
  try {
    return await run(app)
  } finally {
    await app.close()
  }
}

const plan = (app: FastifyInstance, campaign: string) => app.inject({ method: 'POST', url: `/campaigns/${campaign}/assistants/tabletop/plan`, headers, payload: { instruction: 'mova' } })
const apply = (app: FastifyInstance, campaign: string, payload: object) => app.inject({ method: 'POST', url: `/campaigns/${campaign}/assistants/tabletop/apply`, headers, payload })
const snapshot = (path: string, campaign: string) => {
  const db = openDatabase(path)
  const state = getTabletopState(db, campaign)
  db.close()
  return state.tokens.map((t) => `${t.name}@${cellLabel(t.x, t.y)}v${t.version}`).sort().join(' | ')
}

interface PlanBody { items: Array<{ status: string; reason: string | null; summary: string }>; operations: unknown[]; expected: { tabletop: number; tokens: Record<string, number> } }

describe('assistente do Tabletop: propostas de movimento recusadas pelo servidor', () => {
  it('mover através de uma parede é recusado na prévia, com o motivo; nada é gravado', async () => {
    // Parede fechando a coluna C inteira: não há caminho de A3 até D3.
    const { path, campaign, ids } = setup([[2, 0], [2, 1], [2, 2], [2, 3], [2, 4]], [{ name: 'Kael', x: 0, y: 2 }])
    const before = snapshot(path, campaign)
    await withApp(path, fake([JSON.stringify({ operations: [{ op: 'move_token', tokenId: ids.Kael, cell: 'D3' }] })]), async (app) => {
      const body = (await plan(app, campaign)).json() as PlanBody
      assert.equal(body.items[0].status, 'rejected')
      assert.match(body.items[0].reason ?? '', /Não há caminho até D3/)
      assert.equal(body.operations.length, 0)
      const applied = await apply(app, campaign, { operations: [{ op: 'move_token', tokenId: ids.Kael, x: 3, y: 2 }], expected: { tabletop: body.expected.tabletop, tokens: {} }, confirm: true })
      assert.equal(applied.statusCode, 400, 'uma proposta inválida nunca é aplicada, mesmo copiada à mão')
      assert.equal(snapshot(path, campaign), before)
    })
  })

  it('mover além do deslocamento do token é recusado com o custo e o limite', async () => {
    const { path, campaign, ids } = setup([], [{ name: 'Lento', x: 0, y: 0, speed: 2 }])
    await withApp(path, fake([JSON.stringify({ operations: [{ op: 'move_token', tokenId: ids.Lento, cell: 'E1' }] })]), async (app) => {
      const body = (await plan(app, campaign)).json() as PlanBody
      assert.equal(body.items[0].status, 'rejected')
      assert.match(body.items[0].reason ?? '', /custa 4 e o deslocamento é 2/)
    })
  })

  it('colocar um token numa célula bloqueada é recusado; a posição automática nunca cai numa parede', async () => {
    const { path, campaign } = setup([[3, 2]], [])
    await withApp(path, fake([JSON.stringify({ operations: [{ op: 'create_token', name: 'Intruso', kind: 'enemy', cell: 'D3' }, { op: 'create_token', name: 'Vigia', kind: 'marker' }] })]), async (app) => {
      const body = (await plan(app, campaign)).json() as PlanBody
      assert.equal(body.items[0].status, 'rejected')
      assert.match(body.items[0].reason ?? '', /é bloqueada/)
      assert.equal(body.items[1].status, 'ok')
      const applied = await apply(app, campaign, { operations: body.operations, expected: body.expected, confirm: true })
      assert.equal(applied.statusCode, 200)
      const db = openDatabase(path)
      const vigia = getTabletopState(db, campaign).tokens.find((t) => t.name === 'Vigia')!
      db.close()
      assert.notDeepEqual([vigia.x, vigia.y], [3, 2])
    })
  })

  it('caminho válido por fora de uma parede: a proposta é aceita e, confirmada, grava o movimento', async () => {
    const { path, campaign, ids } = setup([[2, 0], [2, 1], [2, 2], [2, 3]], [{ name: 'Kael', x: 0, y: 2 }])
    await withApp(path, fake([JSON.stringify({ operations: [{ op: 'move_token', tokenId: ids.Kael, cell: 'D3' }] })]), async (app) => {
      const body = (await plan(app, campaign)).json() as PlanBody
      assert.equal(body.items[0].status, 'ok')
      assert.match(body.items[0].summary, /caminho de custo \d+/)
      const applied = await apply(app, campaign, { operations: body.operations, expected: body.expected, confirm: true })
      assert.equal(applied.statusCode, 200)
      assert.equal(applied.json().moved, 1)
    })
    const db = openDatabase(path)
    const kael = getTabletopState(db, campaign).tokens.find((t) => t.name === 'Kael')!
    db.close()
    assert.deepEqual([kael.x, kael.y], [3, 2])
  })

  it('plano velho: se a parede for pintada depois da prévia, a aplicação é recusada inteira e nada muda', async () => {
    const { path, campaign, ids } = setup([], [{ name: 'Kael', x: 0, y: 2 }, { name: 'Outro', x: 5, y: 0 }])
    await withApp(path, fake([JSON.stringify({ operations: [{ op: 'move_token', tokenId: ids.Kael, cell: 'D3' }, { op: 'update_token', tokenId: ids.Outro, name: 'Outro2' }] })]), async (app) => {
      const body = (await plan(app, campaign)).json() as PlanBody
      assert.equal(body.items.every((i) => i.status === 'ok'), true)
      // Alguém pinta uma parede no caminho depois da prévia (muda a versão do mapa).
      const db = openDatabase(path)
      setCells(db, campaign, 1, [{ x: 2, y: 2, terrain: 'wall' }])
      db.close()
      const before = snapshot(path, campaign)
      const applied = await apply(app, campaign, { operations: body.operations, expected: body.expected, confirm: true })
      assert.equal(applied.statusCode, 409)
      assert.equal(applied.json().code, 'plan_stale')
      assert.equal(snapshot(path, campaign), before, 'nem o movimento nem a edição do outro token foram gravados')
    })
  })

  it('a aplicação revalida: um plano que, por dentro, ficou inválido é recusado com a operação que falhou', async () => {
    const { path, campaign, ids } = setup([], [{ name: 'Kael', x: 0, y: 2 }, { name: 'Guarda', x: 3, y: 2 }])
    await withApp(path, fake([JSON.stringify({ operations: [{ op: 'move_token', tokenId: ids.Kael, cell: 'C3' }] })]), async (app) => {
      const body = (await plan(app, campaign)).json() as PlanBody
      assert.equal(body.items[0].status, 'ok')
      // O plano continua válido para a versão da prévia, mas forjamos um destino ocupado pelo Guarda.
      const forged = await apply(app, campaign, { operations: [{ op: 'move_token', tokenId: ids.Kael, x: 3, y: 2 }], expected: body.expected, confirm: true })
      assert.equal(forged.statusCode, 400)
      assert.match(forged.json().error, /ocupada por Guarda/)
    })
  })
})
