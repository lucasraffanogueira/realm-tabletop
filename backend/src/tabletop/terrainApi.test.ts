// Fase 3 pela API: terreno editável e persistido por campanha, movimento validado pelo servidor (caminho, parede, custo,
// deslocamento, ocupação), colocação em célula bloqueada, rota, alcance, linha de visão, regra diagonal, resumo tático,
// isolamento entre campanhas e preservação dos dados na migração 0013.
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
import { createToken } from '../db/tabletopRepository.js'
import { MemoryMemoryStore } from '../memory/memoryStore.js'
import { createNarratorRuntime } from '../narrativeTurnRoutes.js'

const tempDir = createTestSandbox('realm-tabletop-terrain-api-')
after(() => rmSync(tempDir, { recursive: true, force: true }))
let counter = 0
const headers = { host: '127.0.0.1:3001' }

// Campanha com mapa VAZIO de 6x5 (sem terreno padrão), para desenhar os cenários.
function setup(upTo = migrations.length) {
  counter += 1
  const path = join(tempDir, `db-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH)
  const db = openDatabase(path)
  runMigrations(db, migrations.slice(0, upTo))
  const a = createCampaign(db, { name: 'Terreno A', description: null }).id
  const b = createCampaign(db, { name: 'Terreno B', description: null }).id
  db.close()
  return { path, a, b }
}

async function withApp<T>(path: string, run: (app: FastifyInstance) => Promise<T>): Promise<T> {
  const app = buildApp({ databasePath: path, logger: false, narrator: createNarratorRuntime({ provider: null, memory: { store: new MemoryMemoryStore(), summaryProvider: () => null, updateProvider: () => null } }) })
  await app.ready()
  try {
    return await run(app)
  } finally {
    await app.close()
  }
}

const mapTo = (app: FastifyInstance, campaign: string, body: object) => app.inject({ method: 'PUT', url: `/campaigns/${campaign}/tabletop/map`, headers, payload: body })
const cellsTo = (app: FastifyInstance, campaign: string, body: object) => app.inject({ method: 'PUT', url: `/campaigns/${campaign}/tabletop/cells`, headers, payload: body })
const view = async (app: FastifyInstance, campaign: string) => (await app.inject({ method: 'GET', url: `/campaigns/${campaign}/tabletop`, headers })).json() as {
  tabletop: { version: number; diagonalRule: string; cols: number; rows: number; persisted: boolean }
  tokens: Array<{ id: string; name: string; x: number; y: number; version: number; speed: number | null; npcCardId: string | null }>
  cells: Array<{ x: number; y: number; cell: string; terrain: string; walkable: boolean; moveCost: number; blocksSight: boolean; cover: string; elevation: number; overridden: boolean }>
}
const add = (app: FastifyInstance, campaign: string, payload: object) => app.inject({ method: 'POST', url: `/campaigns/${campaign}/tabletop/tokens`, headers, payload })
const move = (app: FastifyInstance, campaign: string, tokenId: string, payload: object) => app.inject({ method: 'POST', url: `/campaigns/${campaign}/tabletop/tokens/${tokenId}/move`, headers, payload })
const route = (app: FastifyInstance, campaign: string, query: string) => app.inject({ method: 'GET', url: `/campaigns/${campaign}/tabletop/route?${query}`, headers })
const los = (app: FastifyInstance, campaign: string, query: string) => app.inject({ method: 'GET', url: `/campaigns/${campaign}/tabletop/los?${query}`, headers })

// Desenha uma linha de células (lista de "x,y,terreno") no mapa. Terreno: wall, obstacle, tree, difficult, water, normal.
const paint = (app: FastifyInstance, campaign: string, version: number, entries: Array<[number, number, string]>) =>
  cellsTo(app, campaign, { expectedVersion: version, cells: entries.map(([x, y, terrain]) => ({ x, y, terrain })) })

describe('terreno editável e persistido', () => {
  it('o mapa devolve a grade inteira com o terreno de cada célula; editar um tipo aplica as regras daquele tipo', async () => {
    const { path, a, b } = setup()
    await withApp(path, async (app) => {
      await mapTo(app, a, { title: 'Teste', preset: 'vazio', cols: 6, rows: 5, expectedVersion: 0 })
      const first = await view(app, a)
      assert.equal(first.cells.length, 30)
      assert.equal(first.tabletop.diagonalRule, 'uniform')
      assert.ok(first.cells.every((c) => c.terrain === 'normal' && c.walkable && c.moveCost === 1))
      const v = first.tabletop.version
      const painted = await paint(app, a, v, [[2, 1, 'wall'], [3, 3, 'difficult']])
      assert.equal(painted.statusCode, 200)
      const now = await view(app, a)
      const wall = now.cells.find((c) => c.x === 2 && c.y === 1)!
      assert.deepEqual([wall.terrain, wall.walkable, wall.blocksSight, wall.overridden], ['wall', false, true, true])
      const hard = now.cells.find((c) => c.x === 3 && c.y === 3)!
      assert.deepEqual([hard.terrain, hard.walkable, hard.moveCost], ['difficult', true, 2])
      assert.equal(now.cells.find((c) => c.x === 0 && c.y === 0)!.overridden, false, 'as outras continuam no padrão')
      // isolamento: a outra campanha não vê nada disso
      await mapTo(app, b, { title: 'Outra', preset: 'vazio', cols: 6, rows: 5, expectedVersion: 0 })
      assert.equal((await view(app, b)).cells.some((c) => c.overridden), false)
    })
    // persistência: outro app, mesmo banco
    await withApp(path, async (app) => {
      const again = await view(app, a)
      assert.equal(again.cells.find((c) => c.x === 2 && c.y === 1)!.terrain, 'wall')
    })
  })

  it('editar terreno com versão velha é recusado; campos fora do padrão são validados', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await mapTo(app, a, { title: 'Teste', preset: 'vazio', cols: 6, rows: 5, expectedVersion: 0 })
      const v = (await view(app, a)).tabletop.version
      assert.equal((await paint(app, a, v - 1, [[0, 0, 'wall']])).statusCode, 409)
      assert.equal((await cellsTo(app, a, { expectedVersion: v, cells: [{ x: 9, y: 0, terrain: 'wall' }] })).statusCode, 400, 'fora do mapa')
      assert.equal((await cellsTo(app, a, { expectedVersion: v, cells: [{ x: 0, y: 0, terrain: 'lava' }] })).statusCode, 400, 'tipo desconhecido')
      assert.equal((await cellsTo(app, a, { expectedVersion: v, cells: [{ x: 0, y: 0, moveCost: 0 }] })).statusCode, 400, 'custo 0')
      assert.equal((await cellsTo(app, a, { expectedVersion: v, cells: [{ x: 0, y: 0, moveCost: 12 }] })).statusCode, 400, 'custo acima de 9')
      assert.equal((await cellsTo(app, a, { expectedVersion: v, cells: [{ x: 0, y: 0, elevation: 4 }] })).statusCode, 400, 'altura acima de 3')
      assert.equal((await cellsTo(app, a, { expectedVersion: v, cells: [{ x: 0, y: 0, cover: 'magic' }] })).statusCode, 400, 'cobertura desconhecida')
      assert.equal((await cellsTo(app, a, { expectedVersion: v, cells: [{ x: 0, y: 0, label: 'x'.repeat(81) }] })).statusCode, 400, 'nome longo')
      assert.equal((await cellsTo(app, a, { expectedVersion: v, cells: [{ x: 0, y: 0 }, { x: 0, y: 0, terrain: 'wall' }] })).statusCode, 400, 'célula repetida')
      assert.equal((await cellsTo(app, a, { expectedVersion: v, cells: [] })).statusCode, 400)
      assert.equal((await cellsTo(app, a, { expectedVersion: v, cells: Array.from({ length: 401 }, (_, i) => ({ x: i % 6, y: 0, terrain: 'normal' })) })).statusCode, 400, 'mais de 400 de uma vez')
      assert.equal((await view(app, a)).cells.some((c) => c.overridden), false, 'nada foi gravado')
    })
  })

  it('restaurar o padrão remove a edição; ajustar só um campo mantém o resto do tipo', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await mapTo(app, a, { title: 'Teste', preset: 'vazio', cols: 6, rows: 5, expectedVersion: 0 })
      let v = (await view(app, a)).tabletop.version
      await paint(app, a, v, [[1, 1, 'wall']])
      v = (await view(app, a)).tabletop.version
      const reset = await cellsTo(app, a, { expectedVersion: v, cells: [{ x: 1, y: 1, reset: true }] })
      assert.equal(reset.statusCode, 200)
      assert.equal((await view(app, a)).cells.find((c) => c.x === 1 && c.y === 1)!.overridden, false)
      v = (await view(app, a)).tabletop.version
      await cellsTo(app, a, { expectedVersion: v, cells: [{ x: 4, y: 4, terrain: 'difficult', moveCost: 3 }] })
      const cell = (await view(app, a)).cells.find((c) => c.x === 4 && c.y === 4)!
      assert.deepEqual([cell.terrain, cell.moveCost], ['difficult', 3])
    })
  })

  it('não dá para bloquear uma célula onde há um token; a recusa não muda nada', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await mapTo(app, a, { title: 'Teste', preset: 'vazio', cols: 6, rows: 5, expectedVersion: 0 })
      const token = (await add(app, a, { name: 'Kael', kind: 'player', cell: 'B2' })).json() as { token: { id: string } }
      const v = (await view(app, a)).tabletop.version
      const blocked = await paint(app, a, v, [[1, 1, 'wall']])
      assert.equal(blocked.statusCode, 400)
      assert.match(blocked.json().error, /Kael está nela/)
      assert.equal((await view(app, a)).cells.find((c) => c.x === 1 && c.y === 1)!.walkable, true)
      assert.ok(token.token.id)
    })
  })
})

describe('primeira gravação de terreno (mapa ainda não gravado)', () => {
  it('o mapa sem linha no banco tem versão 0 e aceita a primeira edição de terreno com expectedVersion 0, sem conflito', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const before = await view(app, a)
      assert.equal(before.tabletop.persisted, false)
      assert.equal(before.tabletop.version, 0)
      const first = await cellsTo(app, a, { expectedVersion: 0, cells: [{ x: 1, y: 1, terrain: 'wall' }] })
      assert.equal(first.statusCode, 200, first.body)
      const after = await view(app, a)
      assert.equal(after.tabletop.persisted, true)
      // A linha nasce na versão 1 e a edição de terreno soma 1: o cliente recarrega esta versão do servidor.
      assert.equal(after.tabletop.version, 2)
      assert.equal(after.cells.find((c) => c.x === 1 && c.y === 1)!.terrain, 'wall')
    })
  })
})

describe('movimento validado pelo servidor', () => {
  it('parede entre o token e o destino: a rota contorna e o movimento é aceito, com o caminho e o custo', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await mapTo(app, a, { title: 'Teste', preset: 'vazio', cols: 6, rows: 5, expectedVersion: 0 })
      await paint(app, a, (await view(app, a)).tabletop.version, [[2, 0, 'wall'], [2, 1, 'wall'], [2, 2, 'wall'], [2, 3, 'wall']])
      const token = (await add(app, a, { name: 'Kael', kind: 'player', cell: 'A3' })).json() as { token: { id: string } }
      const preview = (await route(app, a, `from=A3&to=D3&tokenId=${token.token.id}`)).json() as { ok: boolean; cost: number; steps: Array<{ cell: string }> }
      assert.equal(preview.ok, true)
      assert.ok(preview.steps.every((s) => !['C1', 'C2', 'C3', 'C4'].includes(s.cell)), 'o caminho não atravessa a parede')
      assert.ok(preview.cost > 3, 'o desvio custa mais que a linha reta')
      const done = await move(app, a, token.token.id, { version: 1, cell: 'D3' })
      assert.equal(done.statusCode, 200)
      assert.equal(done.json().from, 'A3')
      assert.equal(done.json().route.cost, preview.cost)
      assert.equal(done.json().token.version, 2)
    })
  })

  it('parede que fecha a passagem: o servidor recusa com "no_route" e uma mensagem clara; nada muda', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await mapTo(app, a, { title: 'Teste', preset: 'vazio', cols: 6, rows: 5, expectedVersion: 0 })
      await paint(app, a, (await view(app, a)).tabletop.version, [[2, 0, 'wall'], [2, 1, 'wall'], [2, 2, 'wall'], [2, 3, 'wall'], [2, 4, 'wall']])
      const token = (await add(app, a, { name: 'Kael', kind: 'player', cell: 'A3' })).json() as { token: { id: string } }
      const refused = await move(app, a, token.token.id, { version: 1, cell: 'D3' })
      assert.equal(refused.statusCode, 409)
      assert.equal(refused.json().code, 'no_route')
      assert.match(refused.json().error, /Não há caminho até D3/)
      assert.equal((await view(app, a)).tokens.find((t) => t.name === 'Kael')!.x, 0, 'o token continua onde estava')
      const preview = (await route(app, a, `from=A3&to=D3&tokenId=${token.token.id}`)).json() as { ok: boolean; code: string; steps: unknown }
      assert.equal(preview.ok, false)
      assert.equal(preview.code, 'no_route')
      assert.equal(preview.steps, null)
    })
  })

  it('terreno difícil aumenta o custo da rota; o deslocamento do token bloqueia rota longa demais', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await mapTo(app, a, { title: 'Teste', preset: 'vazio', cols: 6, rows: 5, expectedVersion: 0 })
      await paint(app, a, (await view(app, a)).tabletop.version, [[1, 0, 'difficult'], [2, 0, 'difficult']])
      const token = (await add(app, a, { name: 'Lento', kind: 'npc', cell: 'A1', speed: 2 })).json() as { token: { id: string } }
      const info = (await route(app, a, `from=A1&to=D1&tokenId=${token.token.id}`)).json() as { ok: boolean; code: string; cost: number; speed: number }
      assert.equal(info.cost, 3, 'contorna o terreno difícil por B2-C2-D1: 1+1+1')
      assert.equal(info.ok, false)
      assert.equal(info.code, 'out_of_speed')
      assert.equal(info.speed, 2)
      const refused = await move(app, a, token.token.id, { version: 1, cell: 'D1' })
      assert.equal(refused.statusCode, 409)
      assert.equal(refused.json().code, 'out_of_speed')
      assert.match(refused.json().error, /custa 3 e o deslocamento é 2/)
      const ok = await move(app, a, token.token.id, { version: 1, cell: 'B1' })
      assert.equal(ok.statusCode, 200, 'um passo dentro do deslocamento passa')
    })
  })

  it('ocupação: destino ocupado e caminho que passa por outro token são recusados', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await mapTo(app, a, { title: 'Teste', preset: 'vazio', cols: 6, rows: 5, expectedVersion: 0 })
      const mover = (await add(app, a, { name: 'Kael', kind: 'player', cell: 'A1' })).json() as { token: { id: string } }
      await add(app, a, { name: 'Guarda', kind: 'enemy', cell: 'B1' })
      const onTop = await move(app, a, mover.token.id, { version: 1, cell: 'B1' })
      assert.equal(onTop.json().code, 'destination_occupied')
      const passing = await move(app, a, mover.token.id, { version: 1, cell: 'C1' })
      assert.equal(passing.statusCode, 200, 'há outro caminho, pela casa B2')
      assert.equal(passing.json().route.cells.some((c: { cell: string }) => c.cell === 'B1'), false, 'o caminho não passa pelo outro token')
      const out = await move(app, a, mover.token.id, { version: 2, cell: 'Z9' })
      assert.equal(out.statusCode, 400)
    })
  })

  it('colocar um token numa célula bloqueada é recusado; sem posição, ele vai para uma célula livre e transitável', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await mapTo(app, a, { title: 'Teste', preset: 'vazio', cols: 6, rows: 5, expectedVersion: 0 })
      await paint(app, a, (await view(app, a)).tabletop.version, [[3, 2, 'wall']])
      const bad = await add(app, a, { name: 'Intruso', kind: 'enemy', cell: 'D3' })
      assert.equal(bad.statusCode, 409)
      assert.equal(bad.json().code, 'cell_blocked')
      assert.match(bad.json().error, /é bloqueada/)
      const auto = (await add(app, a, { name: 'Novo', kind: 'npc' })).json() as { token: { x: number; y: number } }
      const grid = (await view(app, a)).cells.find((c) => c.x === auto.token.x && c.y === auto.token.y)!
      assert.equal(grid.walkable, true, 'a posição automática nunca é uma parede')
    })
  })

  it('a regra diagonal do mapa muda o custo: sem diagonal, o caminho diagonal fica mais caro', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await mapTo(app, a, { title: 'Teste', preset: 'vazio', cols: 6, rows: 5, expectedVersion: 0, diagonalRule: 'uniform' })
      const uniform = (await route(app, a, 'from=A1&to=C3')).json() as { cost: number }
      await mapTo(app, a, { title: 'Teste', preset: 'vazio', cols: 6, rows: 5, expectedVersion: (await view(app, a)).tabletop.version, diagonalRule: 'none' })
      const none = (await route(app, a, 'from=A1&to=C3')).json() as { cost: number; rule: string }
      assert.equal(uniform.cost, 2)
      assert.equal(none.cost, 4)
      assert.equal(none.rule, 'none')
      await mapTo(app, a, { title: 'Teste', preset: 'vazio', cols: 6, rows: 5, expectedVersion: (await view(app, a)).tabletop.version, diagonalRule: 'alternating' })
      const alt = (await route(app, a, 'from=A1&to=C3')).json() as { cost: number }
      assert.equal(alt.cost, 3, 'alternada: diagonal de 1, depois de 2')
    })
  })

  it('alcance percorrível: o que está atrás de um muro não entra, mesmo a poucas casas', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await mapTo(app, a, { title: 'Teste', preset: 'vazio', cols: 6, rows: 5, expectedVersion: 0 })
      await paint(app, a, (await view(app, a)).tabletop.version, [[2, 0, 'wall'], [2, 1, 'wall'], [2, 2, 'wall'], [2, 3, 'wall'], [2, 4, 'wall']])
      const token = (await add(app, a, { name: 'Kael', kind: 'player', cell: 'A3' })).json() as { token: { id: string } }
      const reach = (await app.inject({ method: 'GET', url: `/campaigns/${a}/tabletop/reach?tokenId=${token.token.id}&budget=4`, headers })).json() as { cells: Array<{ cell: string }> }
      assert.equal(reach.cells.some((c) => c.cell === 'D3'), false, 'o outro lado do muro não entra')
      assert.equal(reach.cells.some((c) => c.cell === 'B3'), true)
    })
  })
})

describe('linha de visão e cobertura pela API', () => {
  it('parede entre dois tokens: a visão é bloqueada e o servidor diz qual célula bloqueia', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await mapTo(app, a, { title: 'Teste', preset: 'vazio', cols: 6, rows: 5, expectedVersion: 0 })
      await paint(app, a, (await view(app, a)).tabletop.version, [[2, 2, 'wall']])
      await add(app, a, { name: 'Kael', kind: 'player', cell: 'A3' })
      await add(app, a, { name: 'Guarda', kind: 'enemy', cell: 'E3' })
      const result = (await los(app, a, 'from=A3&to=E3')).json() as { clear: boolean; blockedBy: { cell: string; reason: string } | null; summary: string; geometricDistance: number; travelDistance: number }
      assert.equal(result.clear, false)
      assert.equal(result.blockedBy?.cell, 'C3')
      assert.match(result.summary, /bloqueada em C3/)
      assert.equal(result.geometricDistance, 4, 'a distância geométrica é 4')
      assert.ok(result.travelDistance >= 4, 'a percorrível existe e não é zero: distância não garante visão nem o contrário')
    })
  })

  it('obstáculo não bloqueia visão mas dá cobertura; árvore dá meia cobertura; visão livre sem obstáculo', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await mapTo(app, a, { title: 'Teste', preset: 'vazio', cols: 6, rows: 5, expectedVersion: 0 })
      await paint(app, a, (await view(app, a)).tabletop.version, [[2, 2, 'obstacle']])
      const cover = (await los(app, a, 'from=A3&to=E3')).json() as { clear: boolean; cover: string; coverCells: string[] }
      assert.equal(cover.clear, true)
      assert.equal(cover.cover, 'three_quarters')
      assert.deepEqual(cover.coverCells, ['C3'])
      const free = (await los(app, a, 'from=A1&to=E1')).json() as { clear: boolean; cover: string }
      assert.deepEqual([free.clear, free.cover], [true, 'none'])
    })
  })

  it('o resumo para o narrador traz a linha de visão bloqueada e o terreno perto dos tokens, sem o mapa inteiro', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await mapTo(app, a, { title: 'Teste', preset: 'vazio', cols: 6, rows: 5, expectedVersion: 0 })
      await paint(app, a, (await view(app, a)).tabletop.version, [[2, 2, 'wall']])
      await add(app, a, { name: 'Kael', kind: 'player', cell: 'A3' })
      await add(app, a, { name: 'Guarda', kind: 'enemy', cell: 'E3' })
      const summary = (await app.inject({ method: 'GET', url: `/campaigns/${a}/tabletop/summary`, headers })).json() as { text: string }
      assert.match(summary.text, /Movimento: sem diagonal|Movimento: diagonal conta/)
      assert.match(summary.text, /Kael–Guarda: geométrica 4, percorrível/)
      assert.match(summary.text, /linha de visão BLOQUEADA em C3/)
      assert.match(summary.text, /C3 \(parede/, 'terreno perto dos tokens é citado')
      assert.equal(summary.text.includes('E5'), false, 'célula comum perto dos tokens não é listada uma a uma')
    })
  })
})

describe('mapa: regra diagonal e encolhimento', () => {
  it('encolher o mapa com terreno editado fora dele é recusado, sem perder nada', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await mapTo(app, a, { title: 'Teste', preset: 'vazio', cols: 6, rows: 5, expectedVersion: 0 })
      await paint(app, a, (await view(app, a)).tabletop.version, [[5, 4, 'wall']])
      const v = (await view(app, a)).tabletop.version
      const small = await mapTo(app, a, { title: 'Menor', preset: 'vazio', cols: 4, rows: 4, expectedVersion: v })
      assert.equal(small.statusCode, 409)
      assert.equal(small.json().code, 'cells_outside')
      assert.match(small.json().error, /F5/)
      assert.equal((await view(app, a)).cells.find((c) => c.x === 5 && c.y === 4)!.terrain, 'wall')
    })
  })
})

describe('migração 0013 preserva os dados existentes', () => {
  it('um banco na 0012 com token (mesmo sem linha de mapa) recebe a 0013 e a 0014 sem perder nada', async () => {
    const { path, a } = setup(12)
    const db = openDatabase(path)
    try {
      // Esquema da 0012 (sem diagonalRule nem speed): o token é inserido como o banco de antes o guardava.
      db.prepare("INSERT INTO tabletop_tokens (id, campaignId, name, kind, x, y, icon, version, createdAt, updatedAt) VALUES ('11111111-1111-4111-8111-111111111111', ?, 'Kael', 'player', 1, 1, 'K', 1, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')").run(a)
      const before = db.prepare('SELECT name, x, y, icon FROM tabletop_tokens WHERE campaignId = ?').all(a)
      assert.deepEqual(runMigrations(db), ['0013_create_tabletop_terrain', '0014_tabletop_scenarios', '0015_tabletop_images_and_snapshots', '0016_tabletop_location_suggestions', '0017_tabletop_token_scale_and_appearance', '0018_tabletop_token_back_image'])
      // Depois da 0014: o token é uma presença; nome, posição e ícone vêm do personagem (mesmo id, mesmos valores).
      assert.deepEqual(db.prepare('SELECT c.name, p.x, p.y, c.icon FROM tabletop_tokens p JOIN tabletop_characters c ON c.id = p.characterId WHERE c.campaignId = ?').all(a), before)
      assert.equal((db.prepare('SELECT speed FROM tabletop_characters WHERE campaignId = ?').get(a) as { speed: number | null }).speed, null)
    } finally {
      db.close()
    }
    await withApp(path, async (app) => {
      const v = await view(app, a)
      assert.equal(v.tokens[0].name, 'Kael')
      assert.equal(v.tabletop.diagonalRule, 'uniform', 'quem não escolheu segue com o comportamento de antes')
      assert.equal(v.cells.length, 16 * 12)
    })
  })
})
