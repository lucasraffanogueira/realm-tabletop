// Tabletop (Fase 1): grade e coordenadas, mapa padrão sem gravar, tokens (criar, mover, editar, remover), limites,
// uma célula por token, controle de versão, isolamento entre campanhas, cascata na exclusão, migração pendente e resumo para a IA.
import { createTestSandbox } from '../db/writeGuard.js'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../app.js'
import { createCampaign, deleteCampaign } from '../db/campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from '../db/connection.js'
import { migrations, runMigrations } from '../db/migrations.js'
import { createNpcCard } from '../db/npcCardRepository.js'
import {
  cellLabel,
  columnLetters,
  distanceOrthogonal,
  distanceWithDiagonals,
  firstFreeCell,
  inBounds,
  parseCellLabel,
  summarizeTabletop,
} from './tabletopGrid.js'

const tempDir = createTestSandbox('realm-tabletop-tabletop-')
after(() => rmSync(tempDir, { recursive: true, force: true }))
let counter = 0

function setup(upTo = migrations.length) {
  counter += 1
  const path = join(tempDir, `db-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH)
  const db = openDatabase(path)
  runMigrations(db, migrations.slice(0, upTo))
  const a = createCampaign(db, { name: 'Campanha A', description: null }).id
  const b = createCampaign(db, { name: 'Campanha B', description: null }).id
  db.close()
  return { path, a, b }
}

async function withApp<T>(path: string, run: (app: FastifyInstance) => Promise<T>): Promise<T> {
  const app = buildApp({ databasePath: path, logger: false })
  await app.ready()
  try {
    return await run(app)
  } finally {
    await app.close()
  }
}

interface Token { id: string; name: string; kind: string; x: number; y: number; version: number; color: string | null; icon: string; npcCardId: string | null }
interface TabletopView { tabletop: { version: number; persisted: boolean; cols: number; rows: number; preset: string; title: string }; tokens: Token[] }

const getView = async (app: FastifyInstance, c: string) => (await app.inject({ method: 'GET', url: `/campaigns/${c}/tabletop` })).json() as TabletopView
const addToken = (app: FastifyInstance, c: string, payload: object) => app.inject({ method: 'POST', url: `/campaigns/${c}/tabletop/tokens`, payload })
const rows = (path: string, sql: string) => {
  const db = openDatabase(path)
  const out = db.prepare(sql).all() as unknown as Array<Record<string, unknown>>
  db.close()
  return out
}

describe('grade e coordenadas (funções puras)', () => {
  it('rótulos: A1 é o canto de trás; colunas passam de Z para AA', () => {
    assert.equal(cellLabel(0, 0), 'A1')
    assert.equal(cellLabel(2, 3), 'C4')
    assert.equal(columnLetters(25), 'Z')
    assert.equal(columnLetters(26), 'AA')
    assert.equal(columnLetters(39), 'AN')
    assert.equal(cellLabel(39, 39), 'AN40')
  })

  it('lê o rótulo de volta e recusa o que não é célula', () => {
    assert.deepEqual(parseCellLabel('c4'), { x: 2, y: 3 })
    assert.deepEqual(parseCellLabel(' AN40 '), { x: 39, y: 39 })
    for (const bad of ['', 'A0', '4C', 'C', '7', 'AAA1', 'C-4', 'C4 D5']) assert.equal(parseCellLabel(bad), null, bad)
    for (let x = 0; x < 40; x += 1) assert.deepEqual(parseCellLabel(cellLabel(x, x)), { x, y: x })
  })

  it('distâncias e limites', () => {
    assert.equal(distanceWithDiagonals(0, 0, 3, 4), 4)
    assert.equal(distanceOrthogonal(0, 0, 3, 4), 7)
    assert.equal(inBounds(15, 11, 16, 12), true)
    assert.equal(inBounds(16, 0, 16, 12), false)
    assert.equal(inBounds(-1, 0, 16, 12), false)
    assert.equal(inBounds(1.5, 0, 16, 12), false)
  })

  it('a primeira célula livre sai do centro em espiral e respeita as ocupadas', () => {
    assert.deepEqual(firstFreeCell(5, 5, new Set()), { x: 2, y: 2 })
    assert.notDeepEqual(firstFreeCell(5, 5, new Set(['2,2'])), { x: 2, y: 2 })
    const all = new Set<string>()
    for (let y = 0; y < 4; y += 1) for (let x = 0; x < 4; x += 1) all.add(`${x},${y}`)
    assert.equal(firstFreeCell(4, 4, all), null)
  })

  it('o resumo para a IA traz posições, distâncias e a legenda das coordenadas', () => {
    const s = summarizeTabletop({ title: 'Taverna', preset: 'masmorra', cols: 16, rows: 12 }, [
      { id: '1', name: 'Kael', kind: 'player', x: 2, y: 3 },
      { id: '2', name: 'Guarda', kind: 'enemy', x: 5, y: 3 },
    ])
    assert.equal(s.map.lastCell, 'P12')
    assert.equal(s.tokens[0].cell, 'C4')
    assert.deepEqual(s.distances, [{ from: 'Kael', to: 'Guarda', withDiagonals: 3, orthogonal: 3 }])
    assert.match(s.text, /Kael \(Jogador\) em C4/)
    assert.match(s.text, /A1 é o canto de trás/)
  })
})

describe('API do Tabletop', () => {
  it('sem alterações devolve o mapa padrão e NÃO grava nada', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const view = await getView(app, a)
      assert.equal(view.tabletop.persisted, false)
      assert.equal(view.tabletop.version, 0)
      assert.deepEqual([view.tabletop.cols, view.tabletop.rows, view.tabletop.preset], [16, 12, 'campo'])
      assert.deepEqual(view.tokens, [])
      assert.equal(rows(path, 'SELECT * FROM tabletops').length, 0, 'ler não cria linha')
    })
  })

  it('cria token em célula escolhida ("C4" ou x,y), mostra a posição e persiste', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const res = await addToken(app, a, { name: 'Kael', kind: 'player', cell: 'C4', icon: 'K', color: '#39c9e5' })
      assert.equal(res.statusCode, 201)
      const { token } = res.json() as { token: Token }
      assert.deepEqual([token.x, token.y, token.kind, token.color, token.icon, token.version], [2, 3, 'player', '#39C9E5', 'K', 1])
      const second = await addToken(app, a, { name: 'Marcador', kind: 'marker', x: 0, y: 0 })
      assert.equal(second.statusCode, 201)
      const view = await getView(app, a)
      assert.equal(view.tabletop.persisted, true, 'a primeira alteração grava o mapa padrão')
      assert.deepEqual(view.tokens.map((t) => [t.name, t.x, t.y]), [['Kael', 2, 3], ['Marcador', 0, 0]])
    })
    // reabrir a aplicação (novo app, mesmo banco): tudo continua
    await withApp(path, async (app) => {
      assert.equal((await getView(app, a)).tokens.length, 2)
    })
  })

  it('sem posição, o servidor escolhe a célula livre mais perto do centro', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const first = ((await addToken(app, a, { name: 'A', kind: 'npc' })).json() as { token: Token }).token
      const second = ((await addToken(app, a, { name: 'B', kind: 'npc' })).json() as { token: Token }).token
      assert.deepEqual([first.x, first.y], [7, 5], 'centro de 16×12')
      assert.notDeepEqual([second.x, second.y], [first.x, first.y])
    })
  })

  it('uma célula por token: criar ou mover para célula ocupada é recusado (409) e nada muda', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const kael = ((await addToken(app, a, { name: 'Kael', kind: 'player', cell: 'B2' })).json() as { token: Token }).token
      const occupied = await addToken(app, a, { name: 'Intruso', kind: 'enemy', cell: 'B2' })
      assert.equal(occupied.statusCode, 409)
      assert.equal(occupied.json().code, 'cell_occupied')
      assert.match(occupied.json().error, /Kael/)
      const other = ((await addToken(app, a, { name: 'Guarda', kind: 'enemy', cell: 'D2' })).json() as { token: Token }).token
      const move = await app.inject({ method: 'POST', url: `/campaigns/${a}/tabletop/tokens/${other.id}/move`, payload: { version: other.version, cell: 'B2' } })
      assert.equal(move.statusCode, 409)
      const view = await getView(app, a)
      assert.deepEqual(view.tokens.map((t) => [t.name, t.x, t.y]), [['Kael', 1, 1], ['Guarda', 3, 1]])
      assert.equal(kael.id, view.tokens[0].id)
    })
  })

  it('mover atualiza a posição e a versão; versão velha dá conflito; fora do mapa dá 400; mesma célula não muda nada', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const token = ((await addToken(app, a, { name: 'Kael', kind: 'player', cell: 'A1' })).json() as { token: Token }).token
      const url = `/campaigns/${a}/tabletop/tokens/${token.id}/move`
      const moved = await app.inject({ method: 'POST', url, payload: { version: 1, x: 4, y: 2 } })
      assert.equal(moved.statusCode, 200)
      assert.equal(moved.json().from, 'A1')
      assert.deepEqual([moved.json().token.x, moved.json().token.y, moved.json().token.version], [4, 2, 2])
      const stale = await app.inject({ method: 'POST', url, payload: { version: 1, x: 5, y: 5 } })
      assert.equal(stale.statusCode, 409)
      assert.equal(stale.json().code, 'version_conflict')
      assert.equal(stale.json().currentVersion, 2)
      assert.equal((await app.inject({ method: 'POST', url, payload: { version: 2, x: 16, y: 0 } })).statusCode, 400)
      assert.equal((await app.inject({ method: 'POST', url, payload: { version: 2, cell: 'Z99' } })).statusCode, 400)
      const same = await app.inject({ method: 'POST', url, payload: { version: 2, x: 4, y: 2 } })
      assert.equal(same.statusCode, 400)
      assert.equal(same.json().code, 'same_cell')
      assert.deepEqual((await getView(app, a)).tokens.map((t) => [t.x, t.y]), [[4, 2]])
    })
  })

  it('edita nome, tipo, cor e ícone; remove; recusa dados inválidos', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const token = ((await addToken(app, a, { name: 'Kael', kind: 'player', cell: 'A1' })).json() as { token: Token }).token
      const url = `/campaigns/${a}/tabletop/tokens/${token.id}`
      const ok = await app.inject({ method: 'PATCH', url, payload: { version: 1, name: '  Kael, o Cinzento ', kind: 'npc', color: '#abc', icon: '⚔' } })
      assert.equal(ok.statusCode, 200)
      assert.deepEqual([ok.json().token.name, ok.json().token.kind, ok.json().token.color, ok.json().token.icon, ok.json().token.version], ['Kael, o Cinzento', 'npc', '#ABC', '⚔', 2])
      assert.equal((await app.inject({ method: 'PATCH', url, payload: { version: 2, name: '   ' } })).statusCode, 400)
      assert.equal((await app.inject({ method: 'PATCH', url, payload: { version: 2, kind: 'dragon' } })).statusCode, 400)
      assert.equal((await app.inject({ method: 'PATCH', url, payload: { version: 2, color: 'vermelho' } })).statusCode, 400)
      assert.equal((await app.inject({ method: 'PATCH', url, payload: { version: 2, icon: 'abcde' } })).statusCode, 400)
      assert.equal((await app.inject({ method: 'PATCH', url, payload: { version: 2, x: 3 } })).statusCode, 400, 'posição só pelo move')
      assert.equal((await app.inject({ method: 'PATCH', url, payload: { version: 1, name: 'Velho' } })).statusCode, 409)
      assert.equal((await app.inject({ method: 'DELETE', url })).statusCode, 204)
      assert.equal((await app.inject({ method: 'DELETE', url })).statusCode, 404)
      assert.deepEqual((await getView(app, a)).tokens, [])
    })
  })

  it('troca o mapa (preset e tamanho); reduzir deixando token fora é recusado sem mover nem apagar nada', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const put = (payload: object) => app.inject({ method: 'PUT', url: `/campaigns/${a}/tabletop/map`, payload })
      const first = await put({ title: 'Masmorra de Teste', preset: 'masmorra', cols: 20, rows: 14, expectedVersion: 0 })
      assert.equal(first.statusCode, 200)
      assert.deepEqual([first.json().tabletop.cols, first.json().tabletop.rows, first.json().tabletop.version], [20, 14, 1])
      await addToken(app, a, { name: 'Longe', kind: 'npc', cell: 'S10' })
      const tooSmall = await put({ title: 'Pequeno', preset: 'campo', cols: 10, rows: 10, expectedVersion: 1 })
      assert.equal(tooSmall.statusCode, 409)
      assert.equal(tooSmall.json().code, 'tokens_outside')
      assert.match(tooSmall.json().error, /Longe/)
      assert.equal((await put({ title: 'X', preset: 'campo', cols: 20, rows: 14, expectedVersion: 0 })).statusCode, 409, 'versão velha')
      assert.equal((await put({ title: 'X', preset: 'lava', cols: 20, rows: 14, expectedVersion: 1 })).statusCode, 400, 'preset desconhecido')
      assert.equal((await put({ title: 'X', preset: 'campo', cols: 3, rows: 14, expectedVersion: 1 })).statusCode, 400)
      assert.equal((await put({ title: 'X', preset: 'campo', cols: 20, rows: 41, expectedVersion: 1 })).statusCode, 400)
      const view = await getView(app, a)
      assert.deepEqual([view.tabletop.title, view.tabletop.cols, view.tokens[0].x], ['Masmorra de Teste', 20, 18])
    })
  })

  it('vínculo com ficha de NPC: só da própria campanha; ao excluir a ficha o token continua, sem vínculo', async () => {
    const { path, a, b } = setup()
    const db = openDatabase(path)
    const mine = createNpcCard(db, a, { name: 'Lira', color: null, description: '', role: '', appearance: '', personality: '', relations: '', notes: '', tags: [], enabled: true })
    const theirs = createNpcCard(db, b, { name: 'Outra', color: null, description: '', role: '', appearance: '', personality: '', relations: '', notes: '', tags: [], enabled: true })
    db.close()
    if (mine.status !== 'created' || theirs.status !== 'created') throw new Error('falha ao criar fichas de teste')
    await withApp(path, async (app) => {
      const foreign = await addToken(app, a, { name: 'Lira', kind: 'npc', npcCardId: theirs.card.id })
      assert.equal(foreign.statusCode, 404, 'ficha de outra campanha')
      const linked = ((await addToken(app, a, { name: 'Lira', kind: 'npc', npcCardId: mine.card.id })).json() as { token: Token }).token
      assert.equal(linked.npcCardId, mine.card.id)
    })
    const db2 = openDatabase(path)
    // O banco só deixa excluir ficha arquivada (regra das NPC Cards).
    db2.prepare("UPDATE npc_cards SET archivedAt = '2026-11-24T00:00:00.000Z' WHERE id = ?").run(mine.card.id)
    db2.prepare('DELETE FROM npc_cards WHERE id = ?').run(mine.card.id)
    db2.close()
    await withApp(path, async (app) => {
      const view = await getView(app, a)
      assert.equal(view.tokens.length, 1)
      assert.equal(view.tokens[0].npcCardId, null)
    })
  })

  it('campanhas não se misturam; excluir a campanha leva mapa e tokens junto', async () => {
    const { path, a, b } = setup()
    await withApp(path, async (app) => {
      await addToken(app, a, { name: 'DaA', kind: 'player', cell: 'A1' })
      await addToken(app, b, { name: 'DaB', kind: 'player', cell: 'A1' })
      assert.deepEqual((await getView(app, a)).tokens.map((t) => t.name), ['DaA'])
      assert.deepEqual((await getView(app, b)).tokens.map((t) => t.name), ['DaB'])
      const daB = (await getView(app, b)).tokens[0]
      const cross = await app.inject({ method: 'POST', url: `/campaigns/${a}/tabletop/tokens/${daB.id}/move`, payload: { version: 1, cell: 'C3' } })
      assert.equal(cross.statusCode, 404, 'token de outra campanha não é alcançável')
    })
    const db = openDatabase(path)
    deleteCampaign(db, a)
    db.close()
    const tokensOf = (campaign: string) => rows(path, `SELECT p.id FROM tabletop_tokens p JOIN tabletop_characters c ON c.id = p.characterId WHERE c.campaignId = '${campaign}'`)
    assert.equal(tokensOf(a).length, 0)
    assert.equal(rows(path, `SELECT * FROM tabletops WHERE campaignId = '${a}'`).length, 0)
    assert.equal(tokensOf(b).length, 1, 'a outra campanha continua')
  })

  it('limite de 100 tokens e mapa cheio', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      assert.equal((await app.inject({ method: 'PUT', url: `/campaigns/${a}/tabletop/map`, payload: { title: 'Grande', preset: 'vazio', cols: 11, rows: 10, expectedVersion: 0 } })).statusCode, 200)
      for (let i = 0; i < 100; i += 1) assert.equal((await addToken(app, a, { name: `T${i}`, kind: 'marker' })).statusCode, 201)
      const over = await addToken(app, a, { name: 'T100', kind: 'marker' })
      assert.equal(over.statusCode, 409)
      assert.equal(over.json().code, 'limit_reached')
    })
  })

  it('resumo para a IA pela API', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await addToken(app, a, { name: 'Kael', kind: 'player', cell: 'C4' })
      await addToken(app, a, { name: 'Goblin', kind: 'enemy', cell: 'F4' })
      const summary = (await app.inject({ method: 'GET', url: `/campaigns/${a}/tabletop/summary` })).json() as { text: string; distances: Array<{ withDiagonals: number }> }
      assert.equal(summary.distances[0].withDiagonals, 3)
      assert.match(summary.text, /Goblin \(Inimigo\) em F4/)
    })
  })

  it('campos extras, JSON inválido, id malformado e campanha inexistente', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      assert.equal((await addToken(app, a, { name: 'X', kind: 'npc', campaignId: 'outra' })).statusCode, 400)
      assert.equal((await addToken(app, a, { name: 'X', kind: 'npc', x: 1 })).statusCode, 400, 'x sem y')
      assert.equal((await addToken(app, a, { name: 'X', kind: 'npc', x: 1.5, y: 1 })).statusCode, 400)
      assert.equal((await app.inject({ method: 'POST', url: `/campaigns/${a}/tabletop/tokens`, payload: 'texto', headers: { 'content-type': 'text/plain' } })).statusCode >= 400, true)
      assert.equal((await app.inject({ method: 'DELETE', url: `/campaigns/${a}/tabletop/tokens/nao-e-uuid` })).statusCode, 400)
      assert.equal((await app.inject({ method: 'GET', url: '/campaigns/99999999-9999-4999-8999-999999999999/tabletop' })).statusCode, 404)
      assert.equal((await app.inject({ method: 'GET', url: '/campaigns/xyz/tabletop' })).statusCode, 400)
    })
  })
})

describe('migração 0012', () => {
  it('sem a migração (banco na 0011) as rotas avisam e nada é criado', async () => {
    const { path, a } = setup(11)
    await withApp(path, async (app) => {
      const res = await app.inject({ method: 'GET', url: `/campaigns/${a}/tabletop` })
      assert.equal(res.statusCode, 409)
      assert.equal(res.json().code, 'tabletop_migration_pending')
      const post = await addToken(app, a, { name: 'X', kind: 'npc' })
      assert.equal(post.statusCode, 409)
    })
    assert.equal(rows(path, "SELECT name FROM sqlite_master WHERE name LIKE 'tabletop%'").length, 0)
  })

  it('aplicar a 0012 não altera nenhuma tabela existente e é segura de repetir', () => {
    const { path, a } = setup(11)
    const snapshot = () => {
      const db = openDatabase(path)
      const out: Record<string, unknown> = {}
      for (const t of ['campaigns', 'character_data_sections', 'character_data_folders', 'npc_cards', 'gm_guides', 'narrative_messages']) out[t] = db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()
      db.close()
      return JSON.stringify(out)
    }
    const before = snapshot()
    const db = openDatabase(path)
    assert.deepEqual(runMigrations(db), ['0012_create_tabletop', '0013_create_tabletop_terrain', '0014_tabletop_scenarios', '0015_tabletop_images_and_snapshots', '0016_tabletop_location_suggestions', '0017_tabletop_token_scale_and_appearance', '0018_tabletop_token_back_image'])
    assert.deepEqual(runMigrations(db), [])
    db.close()
    assert.equal(snapshot(), before)
    assert.ok(a)
  })

  it('o banco recusa duas presenças no mesmo lugar, personagem repetido no mesmo cenário, coordenadas fora de 0–39 e tipo inválido', () => {
    const { path, a } = setup()
    const db = openDatabase(path)
    const scenario = '11111111-1111-4111-8111-111111111111'
    db.exec(`INSERT INTO tabletops (id, campaignId, title, preset, cols, rows, active, version, createdAt, updatedAt) VALUES ('${scenario}', '${a}', 'Cenário', 'vazio', 16, 12, 1, 1, 'a', 'a')`)
    const character = db.prepare("INSERT INTO tabletop_characters (id, campaignId, name, kind, icon, createdAt, updatedAt) VALUES (?, ?, ?, ?, '', 'a', 'a')")
    character.run('c1', a, 'A', 'npc')
    character.run('c2', a, 'B', 'npc')
    const presence = db.prepare("INSERT INTO tabletop_tokens (id, scenarioId, characterId, x, y, version, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, 1, 'a', 'a')")
    presence.run('t1', scenario, 'c1', 1, 1)
    assert.throws(() => presence.run('t2', scenario, 'c2', 1, 1), /UNIQUE/)
    assert.throws(() => presence.run('t3', scenario, 'c1', 2, 2), /UNIQUE/)
    assert.throws(() => presence.run('t4', scenario, 'c2', 40, 1), /CHECK/)
    assert.throws(() => character.run('c3', a, 'D', 'dragao'), /CHECK/)
    db.close()
  })
})
