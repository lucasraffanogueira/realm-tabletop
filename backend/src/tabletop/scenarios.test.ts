// Tabletop Fase 4: biblioteca de cenários, dimensões e escala, transições entre cenários (taverna -> porto -> taverna),
// isolamento entre campanhas, imagem de cenário, metadados visuais, migração 0013 -> 0014 e resumo para o narrador.
// Tudo em pastas temporárias: nenhum banco real é aberto.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../app.js'
import { removeCampaignFiles } from '../campaignFiles.js'
import { createCampaign } from '../db/campaignRepository.js'
import { openDatabase, MAIN_DATABASE_PATH } from '../db/connection.js'
import { migrations, runMigrations } from '../db/migrations.js'
import { narratorScenarioLines } from '../db/tabletopScenarios.js'
import { createTestSandbox } from '../db/writeGuard.js'
import { createNarratorRuntime } from '../narrativeTurnRoutes.js'

const tempDir = createTestSandbox('realm-tabletop-scenarios-')
after(() => rmSync(tempDir, { recursive: true, force: true }))
let counter = 0
const LOCAL = { host: '127.0.0.1:3001' }

// Cabeçalho PNG mínimo com a dimensão pedida (o servidor lê só o cabeçalho).
function png(width: number, height: number): Buffer {
  const head = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0)
  head.writeUInt32BE(13, 8)
  head.write('IHDR', 12, 'ascii')
  head.writeUInt32BE(width, 16)
  head.writeUInt32BE(height, 20)
  return head
}
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x10, 0x00, 0x10, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01])
function webp(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(22, 4)
  buf.write('WEBP', 8, 'ascii')
  buf.write('VP8 ', 12, 'ascii')
  buf.writeUInt32LE(10, 16)
  buf[23] = 0x9d
  buf[24] = 0x01
  buf[25] = 0x2a
  buf.writeUInt16LE(width, 26)
  buf.writeUInt16LE(height, 28)
  return buf
}

function setup(upTo = migrations.length) {
  counter += 1
  const path = join(tempDir, `db-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH)
  const db = openDatabase(path)
  runMigrations(db, migrations.slice(0, upTo))
  const a = createCampaign(db, { name: 'Campanha A', description: null }).id
  const b = createCampaign(db, { name: 'Campanha B', description: null }).id
  db.close()
  const appData = join(tempDir, `appdata-${counter}`)
  mkdirSync(appData, { recursive: true })
  return { path, a, b, appData }
}

async function withApp<T>(path: string, appData: string, run: (app: FastifyInstance) => Promise<T>): Promise<T> {
  const app = buildApp({ databasePath: path, logger: false, narrator: createNarratorRuntime({ provider: null, environment: { APPDATA: appData } }) })
  await app.ready()
  try {
    return await run(app)
  } finally {
    await app.close()
  }
}

type Json = Record<string, unknown>
const T = (c: string) => `/campaigns/${c}/tabletop`

async function call(app: FastifyInstance, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, headers?: Record<string, string>) {
  const res = await app.inject({ method, url, payload: payload as never, headers })
  return { status: res.statusCode, body: res.body.length > 0 && res.headers['content-type']?.toString().includes('json') ? (res.json() as Json) : (res.body as unknown as Json), raw: res }
}

async function createScenario(app: FastifyInstance, c: string, body: Json) {
  const res = await call(app, 'POST', `${T(c)}/scenarios`, body)
  assert.equal(res.status, 201, JSON.stringify(res.body))
  return (res.body as { scenario: { id: string; version: number; active: boolean } }).scenario
}

async function view(app: FastifyInstance, c: string) {
  return (await call(app, 'GET', T(c))).body as {
    tabletop: { id: string; version: number; cols: number; rows: number; metersPerCell: number }
    tokens: Array<{ id: string; characterId: string; name: string; x: number; y: number; version: number }>
    cells: Array<{ x: number; y: number; terrain: string; walkable: boolean }>
  }
}

async function addToken(app: FastifyInstance, c: string, body: Json) {
  const res = await call(app, 'POST', `${T(c)}/tokens`, body)
  assert.equal(res.status, 201, JSON.stringify(res.body))
  return (res.body as { token: { id: string; characterId: string } }).token
}

const terrainOf = (state: { cells: Array<{ x: number; y: number; terrain: string; walkable: boolean }> }) =>
  state.cells.filter((cell) => cell.terrain !== 'normal').map((cell) => `${cell.x},${cell.y}:${cell.terrain}`)

describe('biblioteca de cenários', () => {
  it('cria vários cenários com dimensões, escala e ambiente próprios; o primeiro vira ativo; nome repetido (sem acento nem caixa) é recusado', async () => {
    const { path, a, appData } = setup()
    await withApp(path, appData, async (app) => {
      const taverna = await createScenario(app, a, { name: 'Taverna do Cervo', environment: 'interior', preset: 'vazio', cols: 12, rows: 10, metersPerCell: 1.5, narrativeLocation: 'Vila de Brumas' })
      const porto = await createScenario(app, a, { name: 'Porto de Brumas', environment: 'exterior', preset: 'campo', cols: 20, rows: 14, metersPerCell: 3 })
      assert.equal(taverna.active, true, 'o primeiro cenário da campanha vira o ativo')
      assert.equal(porto.active, false, 'criar não troca de cenário sozinho')
      const dup = await call(app, 'POST', `${T(a)}/scenarios`, { name: 'taverna DO cervo', environment: 'interior', preset: 'vazio', cols: 8, rows: 8, metersPerCell: 1.5 })
      assert.equal(dup.status, 409)
      assert.equal((dup.body as Json).code, 'name_taken')
      const list = (await call(app, 'GET', `${T(a)}/scenarios`)).body as { activeScenarioId: string; scenarios: Array<{ id: string; widthMeters: number; heightMeters: number; environmentLabel: string }> }
      assert.equal(list.activeScenarioId, taverna.id)
      const portoView = list.scenarios.find((s) => s.id === porto.id)!
      assert.deepEqual([portoView.widthMeters, portoView.heightMeters, portoView.environmentLabel], [60, 42, 'Externo'], 'área = colunas × escala, linhas × escala')
    })
  })

  it('pesquisa acha por nome, descrição e local (sem acento); arquivados ficam fora da lista padrão', async () => {
    const { path, a, appData } = setup()
    await withApp(path, appData, async (app) => {
      const pousada = await createScenario(app, a, { name: 'Estalagem Pôr-do-Sol', environment: 'interior', preset: 'vazio', cols: 10, rows: 10, metersPerCell: 1.5, description: 'Lareira grande e um balcão de carvalho', narrativeLocation: 'Estrada do Vale' })
      await createScenario(app, a, { name: 'Ponte Velha', environment: 'exterior', preset: 'campo', cols: 16, rows: 6, metersPerCell: 1.5 })
      const byName = (await call(app, 'GET', `${T(a)}/scenarios?q=por-do-sol`)).body as { scenarios: Array<{ id: string }> }
      assert.deepEqual(byName.scenarios.map((s) => s.id), [pousada.id])
      const byDescription = (await call(app, 'GET', `${T(a)}/scenarios?q=CARVALHO`)).body as { scenarios: Array<{ id: string }> }
      assert.deepEqual(byDescription.scenarios.map((s) => s.id), [pousada.id])
      const byPlace = (await call(app, 'GET', `${T(a)}/scenarios?q=vale`)).body as { scenarios: Array<{ id: string }> }
      assert.deepEqual(byPlace.scenarios.map((s) => s.id), [pousada.id])
      // O ativo não arquiva; trocamos o ativo e então arquivamos a ponte.
      const ponte = (await call(app, 'GET', `${T(a)}/scenarios`)).body as { scenarios: Array<{ id: string; name: string }> }
      const bridge = ponte.scenarios.find((s) => s.name === 'Ponte Velha')!
      assert.equal((await call(app, 'POST', `${T(a)}/scenarios/${pousada.id}/archive`)).status, 409, 'o cenário ativo não arquiva')
      assert.equal((await call(app, 'POST', `${T(a)}/scenarios/${bridge.id}/archive`)).status, 200)
      const padrao = (await call(app, 'GET', `${T(a)}/scenarios`)).body as { scenarios: Array<{ id: string }> }
      assert.equal(padrao.scenarios.some((s) => s.id === bridge.id), false, 'arquivado some da lista padrão')
      const comArquivados = (await call(app, 'GET', `${T(a)}/scenarios?archived=1`)).body as { scenarios: Array<{ id: string; archived: boolean }> }
      assert.equal(comArquivados.scenarios.find((s) => s.id === bridge.id)?.archived, true)
      assert.equal((await call(app, 'POST', `${T(a)}/scenarios/${bridge.id}/activate`)).status, 409, 'arquivado não ativa')
      assert.equal((await call(app, 'POST', `${T(a)}/scenarios/${bridge.id}/unarchive`)).status, 200)
      assert.equal((await call(app, 'POST', `${T(a)}/scenarios/${bridge.id}/activate`)).status, 200)
    })
  })

  it('excluir exige o nome exato, não apaga o ativo e leva presenças e terreno junto, mas o personagem continua na campanha', async () => {
    const { path, a, appData } = setup()
    await withApp(path, appData, async (app) => {
      const main = await createScenario(app, a, { name: 'Acampamento', environment: 'exterior', preset: 'vazio', cols: 8, rows: 8, metersPerCell: 1 })
      const trash = await createScenario(app, a, { name: 'Descarte', environment: 'interior', preset: 'vazio', cols: 6, rows: 6, metersPerCell: 1 })
      assert.equal((await call(app, 'POST', `${T(a)}/scenarios/${trash.id}/activate`)).status, 200)
      const lira = await addToken(app, a, { name: 'Lira', kind: 'npc', x: 1, y: 1 })
      assert.equal((await call(app, 'POST', `${T(a)}/scenarios/${main.id}/activate`)).status, 200)
      assert.equal((await call(app, 'DELETE', `${T(a)}/scenarios/${trash.id}`, { confirmName: 'descarte' })).status, 400, 'nome diferente não exclui')
      assert.equal((await call(app, 'DELETE', `${T(a)}/scenarios/${trash.id}`)).status, 400, 'sem confirmação não exclui')
      assert.equal((await call(app, 'DELETE', `${T(a)}/scenarios/${trash.id}`, { confirmName: 'Descarte' })).status, 204)
      const list = (await call(app, 'GET', `${T(a)}/scenarios`)).body as { scenarios: Array<{ id: string }> }
      assert.deepEqual(list.scenarios.map((s) => s.id), [main.id])
      const characters = (await call(app, 'GET', `${T(a)}/characters`)).body as { characters: Array<{ id: string; presentIn: string[] }> }
      const liraNow = characters.characters.find((c) => c.id === lira.characterId)
      assert.ok(liraNow, 'o personagem continua na campanha')
      assert.deepEqual(liraNow.presentIn, [], 'mas não tem mais presença em nenhum mapa')
      assert.equal((await call(app, 'POST', `${T(a)}/scenarios/${main.id}/archive`)).status, 409, 'o ativo não arquiva')
    })
  })

  it('o histórico registra as visitas, mais recentes primeiro', async () => {
    const { path, a, appData } = setup()
    await withApp(path, appData, async (app) => {
      const one = await createScenario(app, a, { name: 'Um', environment: 'interior', preset: 'vazio', cols: 6, rows: 6, metersPerCell: 1 })
      const two = await createScenario(app, a, { name: 'Dois', environment: 'interior', preset: 'vazio', cols: 6, rows: 6, metersPerCell: 1 })
      await call(app, 'POST', `${T(a)}/scenarios/${two.id}/activate`)
      await call(app, 'POST', `${T(a)}/scenarios/${one.id}/activate`)
      const visits = (await call(app, 'GET', `${T(a)}/history`)).body as { visits: Array<{ name: string }> }
      assert.deepEqual(visits.visits.map((v) => v.name), ['Um', 'Dois', 'Um'], 'criar o primeiro conta como visita; reativar o ativo não registra de novo')
    })
  })
})

describe('dimensões e escala', () => {
  it('cada cenário tem colunas e linhas próprias; reduzir com personagem ou casa editada fora é recusado, sem mover nada', async () => {
    const { path, a, appData } = setup()
    await withApp(path, appData, async (app) => {
      const scenario = await createScenario(app, a, { name: 'Salão', environment: 'interior', preset: 'vazio', cols: 12, rows: 10, metersPerCell: 1.5 })
      const kael = await addToken(app, a, { name: 'Kael', kind: 'player', x: 9, y: 2 })
      const v = await view(app, a)
      await call(app, 'PUT', `${T(a)}/cells`, { expectedVersion: v.tabletop.version, cells: [{ x: 10, y: 8, terrain: 'wall' }] })
      const before = await view(app, a)
      const shrink = await call(app, 'PATCH', `${T(a)}/scenarios/${scenario.id}`, { expectedVersion: scenario.version + 1, cols: 8 })
      assert.equal(shrink.status, 409)
      assert.equal((shrink.body as Json).code, 'tokens_outside')
      const shrinkRows = await call(app, 'PATCH', `${T(a)}/scenarios/${scenario.id}`, { expectedVersion: scenario.version + 1, rows: 8, cols: 12 })
      assert.equal(shrinkRows.status, 409, 'célula editada na linha 9 não cabe em 9 linhas')
      assert.equal((shrinkRows.body as Json).code, 'cells_outside')
      const after = await view(app, a)
      assert.deepEqual(after.tokens.map((t) => [t.id, t.x, t.y]), before.tokens.map((t) => [t.id, t.x, t.y]), 'nenhuma posição mudou')
      assert.equal(after.tokens[0].id, kael.id)
      const grown = await call(app, 'PATCH', `${T(a)}/scenarios/${scenario.id}`, { expectedVersion: scenario.version + 1, cols: 14, rows: 12 })
      assert.equal(grown.status, 200, 'aumentar é permitido')
      assert.equal((grown.body as { scenario: { cols: number; rows: number; version: number } }).scenario.cols, 14)
    })
  })

  it('a escala aceita de 0,1 a 1000 metros por casa, e a área acompanha; valores fora são recusados', async () => {
    const { path, a, appData } = setup()
    await withApp(path, appData, async (app) => {
      const scenario = await createScenario(app, a, { name: 'Vale', environment: 'regional', preset: 'campo', cols: 20, rows: 20, metersPerCell: 1.5 })
      const tiny = await call(app, 'PATCH', `${T(a)}/scenarios/${scenario.id}`, { expectedVersion: scenario.version, metersPerCell: 0.05 })
      assert.equal(tiny.status, 400)
      const ok = await call(app, 'PATCH', `${T(a)}/scenarios/${scenario.id}`, { expectedVersion: scenario.version, metersPerCell: 100 })
      assert.equal(ok.status, 200)
      const scenarioNow = (ok.body as { scenario: { metersPerCell: number; widthMeters: number; environmentLabel: string } }).scenario
      assert.deepEqual([scenarioNow.metersPerCell, scenarioNow.widthMeters, scenarioNow.environmentLabel], [100, 2000, 'Regional'])
      const badEnv = await call(app, 'PATCH', `${T(a)}/scenarios/${scenario.id}`, { expectedVersion: scenario.version + 1, environment: 'subterrâneo' })
      assert.equal(badEnv.status, 400)
    })
  })

  it('versão antiga ao editar o cenário responde 409 e nada muda', async () => {
    const { path, a, appData } = setup()
    await withApp(path, appData, async (app) => {
      const scenario = await createScenario(app, a, { name: 'Sala', environment: 'interior', preset: 'vazio', cols: 6, rows: 6, metersPerCell: 1 })
      assert.equal((await call(app, 'PATCH', `${T(a)}/scenarios/${scenario.id}`, { expectedVersion: 1, description: 'primeira' })).status, 200)
      const stale = await call(app, 'PATCH', `${T(a)}/scenarios/${scenario.id}`, { expectedVersion: 1, description: 'segunda' })
      assert.equal(stale.status, 409)
      assert.equal((stale.body as Json).code, 'version_conflict')
    })
  })
})

describe('transições entre cenários: taverna, porto e volta', () => {
  it('sair da taverna, visitar o porto e voltar recupera o mesmo cenário, com o estado preservado (critério final)', async () => {
    const { path, a, appData } = setup()
    await withApp(path, appData, async (app) => {
      const taverna = await createScenario(app, a, { name: 'Taverna', environment: 'interior', preset: 'vazio', cols: 12, rows: 10, metersPerCell: 1.5, narrativeLocation: 'Vila de Brumas' })
      const porto = await createScenario(app, a, { name: 'Porto', environment: 'exterior', preset: 'vazio', cols: 16, rows: 12, metersPerCell: 3 })
      const kael = await addToken(app, a, { name: 'Kael', kind: 'player', x: 1, y: 1 })
      const lira = await addToken(app, a, { name: 'Lira', kind: 'npc', x: 8, y: 2 })
      const v0 = await view(app, a)
      const wallsPaint = await call(app, 'PUT', `${T(a)}/cells`, { expectedVersion: v0.tabletop.version, cells: [{ x: 5, y: 0, terrain: 'wall' }, { x: 5, y: 1, terrain: 'wall' }, { x: 5, y: 2, terrain: 'difficult', moveCost: 3 }] })
      assert.equal(wallsPaint.status, 200)
      const beforeLeaving = await view(app, a)
      const tavernaVersion = beforeLeaving.tabletop.version
      const tavernaTerrain = terrainOf(beforeLeaving)
      const tavernaCharacters = ((await call(app, 'GET', `${T(a)}/characters`)).body as { characters: unknown[] }).characters.length

      // 1) Kael sai da taverna e vai ao porto (sem deixar cópia), e o porto vira o ativo.
      const leave = await call(app, 'POST', `${T(a)}/travel`, { characterId: kael.characterId, toScenarioId: porto.id, x: 3, y: 3, leaveBehind: false, activate: true })
      assert.equal(leave.status, 200, JSON.stringify(leave.body))
      const atPort = await view(app, a)
      assert.equal(atPort.tabletop.id, porto.id)
      const kaelAtPort = atPort.tokens.find((t) => t.characterId === kael.characterId)!
      assert.deepEqual([kaelAtPort.id, kaelAtPort.x, kaelAtPort.y], [kael.id, 3, 3], 'mesma presença (mesmo id), agora no porto')
      assert.equal(atPort.tokens.some((t) => t.characterId === kael.characterId && t.id !== kael.id), false, 'nenhuma cópia')

      // 2) Estando no porto, a taverna continua exatamente como estava (ativa-la mostra o mesmo cenário).
      const back = await call(app, 'POST', `${T(a)}/scenarios/${taverna.id}/activate`)
      assert.equal(back.status, 200)
      const inTavern = await view(app, a)
      assert.equal(inTavern.tabletop.id, taverna.id, 'é o mesmo cenário')
      assert.equal(inTavern.tabletop.version, tavernaVersion, 'o mapa não mudou de versão')
      assert.deepEqual(terrainOf(inTavern), tavernaTerrain, 'o terreno é o mesmo')
      assert.equal(inTavern.tokens.some((t) => t.characterId === kael.characterId), false, 'Kael saiu deste mapa')
      assert.deepEqual(inTavern.tokens.map((t) => [t.name, t.x, t.y]), [['Lira', 8, 2]], 'Lira continua onde estava')

      // 3) Volta de Kael para a taverna, na mesma casa de antes.
      await call(app, 'POST', `${T(a)}/scenarios/${porto.id}/activate`)
      const returnTrip = await call(app, 'POST', `${T(a)}/travel`, { characterId: kael.characterId, toScenarioId: taverna.id, x: 1, y: 1, leaveBehind: false, activate: true })
      assert.equal(returnTrip.status, 200, JSON.stringify(returnTrip.body))
      const final = await view(app, a)
      assert.equal(final.tabletop.id, taverna.id, 'voltou ao mesmo cenário')
      assert.equal(final.tabletop.version, tavernaVersion, 'versão do mapa preservada')
      assert.deepEqual(terrainOf(final), tavernaTerrain, 'terreno preservado')
      assert.deepEqual(final.tokens.map((t) => [t.name, t.x, t.y]).sort(), [['Kael', 1, 1], ['Lira', 8, 2]].sort(), 'Kael e Lira de volta às posições')
      assert.equal(final.tokens.find((t) => t.characterId === kael.characterId)?.id, kael.id, 'presença de Kael é a mesma de antes')
      const characters = ((await call(app, 'GET', `${T(a)}/characters`)).body as { characters: unknown[] }).characters.length
      assert.equal(characters, tavernaCharacters, 'nenhum personagem foi duplicado')
      const list = (await call(app, 'GET', `${T(a)}/scenarios`)).body as { scenarios: unknown[] }
      assert.equal(list.scenarios.length, 2, 'continuam só dois cenários')
      assert.equal(lira.characterId !== kael.characterId, true)
    })
  })

  it('quem se desloca SAI do local anterior: presença atual única, sem cópia; "deixar uma cópia" é recusado', async () => {
    const { path, a, appData } = setup()
    await withApp(path, appData, async (app) => {
      const taverna = await createScenario(app, a, { name: 'Taverna', environment: 'interior', preset: 'vazio', cols: 10, rows: 8, metersPerCell: 1.5 })
      const porto = await createScenario(app, a, { name: 'Porto', environment: 'exterior', preset: 'vazio', cols: 10, rows: 8, metersPerCell: 3 })
      const lira = await addToken(app, a, { name: 'Lira', kind: 'npc', x: 4, y: 4 })
      const copy = await call(app, 'POST', `${T(a)}/travel`, { characterId: lira.characterId, toScenarioId: porto.id, x: 2, y: 2, leaveBehind: true })
      assert.equal(copy.status, 409, 'cópia simultânea não existe mais')
      assert.equal((copy.body as { code: string }).code, 'no_simultaneous_copies')
      const trip = await call(app, 'POST', `${T(a)}/travel`, { characterId: lira.characterId, toScenarioId: porto.id, x: 2, y: 2 })
      assert.equal(trip.status, 200)
      assert.equal((trip.body as { travel: { leftBehind: boolean } }).travel.leftBehind, false, 'o padrão é mover: sai do local anterior')
      const characters = (await call(app, 'GET', `${T(a)}/characters`)).body as { characters: Array<{ id: string; presentIn: string[] }> }
      const liraEntity = characters.characters.find((c) => c.id === lira.characterId)!
      assert.equal(characters.characters.length, 1, 'uma só entidade')
      assert.deepEqual(liraEntity.presentIn, [porto.id], 'uma única presença atual, no porto')
      await call(app, 'POST', `${T(a)}/scenarios/${taverna.id}/activate`)
      assert.equal((await view(app, a)).tokens.find((t) => t.characterId === lira.characterId), undefined, 'a taverna não tem mais a Lira')
    })
  })

  it('transferências recusadas trazem o motivo: mesmo cenário, destino arquivado, fora do limite e personagem fora do mapa ativo', async () => {
    const { path, a, appData } = setup()
    await withApp(path, appData, async (app) => {
      const taverna = await createScenario(app, a, { name: 'Taverna', environment: 'interior', preset: 'vazio', cols: 8, rows: 8, metersPerCell: 1.5 })
      const porto = await createScenario(app, a, { name: 'Porto', environment: 'exterior', preset: 'vazio', cols: 8, rows: 8, metersPerCell: 3 })
      const kael = await addToken(app, a, { name: 'Kael', kind: 'player', x: 0, y: 0 })
      const same = await call(app, 'POST', `${T(a)}/travel`, { characterId: kael.characterId, toScenarioId: taverna.id })
      assert.equal((same.body as Json).code, 'same_scenario')
      await call(app, 'POST', `${T(a)}/scenarios/${porto.id}/archive`)
      const archived = await call(app, 'POST', `${T(a)}/travel`, { characterId: kael.characterId, toScenarioId: porto.id })
      assert.equal((archived.body as Json).code, 'destination_archived')
      await call(app, 'POST', `${T(a)}/scenarios/${porto.id}/unarchive`)
      const outside = await call(app, 'POST', `${T(a)}/travel`, { characterId: kael.characterId, toScenarioId: porto.id, x: 9, y: 9 })
      assert.equal((outside.body as Json).code, 'out_of_bounds')
      const notHere = await addToken(app, a, { name: 'Guarda', kind: 'enemy', x: 5, y: 5 })
      const moved = await call(app, 'POST', `${T(a)}/travel`, { characterId: notHere.characterId, toScenarioId: porto.id, x: 0, y: 0, leaveBehind: false, activate: false })
      assert.equal(moved.status, 200, 'Guarda sai da taverna para o porto, sem ativar o porto')
      const stillHere = await call(app, 'POST', `${T(a)}/travel`, { characterId: notHere.characterId, toScenarioId: porto.id, x: 1, y: 1 })
      assert.equal((stillHere.body as Json).code, 'not_in_active', 'a taverna está ativa e Guarda já não está nela')
    })
  })

  it('sem cenário ativo, transferir é recusado com motivo (409 no_active)', async () => {
    const { path, a, appData } = setup()
    await withApp(path, appData, async (app) => {
      const res = await call(app, 'POST', `${T(a)}/travel`, { characterId: '11111111-1111-4111-8111-111111111111', toScenarioId: '22222222-2222-4222-8222-222222222222' })
      assert.equal(res.status, 409)
      assert.equal((res.body as Json).code, 'no_active')
    })
  })
})

describe('isolamento entre campanhas', () => {
  it('um cenário de outra campanha responde 404 em tudo, e as listas não se misturam', async () => {
    const { path, a, b, appData } = setup()
    await withApp(path, appData, async (app) => {
      const scenarioA = await createScenario(app, a, { name: 'Só da A', environment: 'interior', preset: 'vazio', cols: 6, rows: 6, metersPerCell: 1 })
      const scenarioB = await createScenario(app, b, { name: 'Só da B', environment: 'interior', preset: 'vazio', cols: 6, rows: 6, metersPerCell: 1 })
      const kaelA = await addToken(app, a, { name: 'Kael', kind: 'player', x: 0, y: 0 })
      assert.equal((await call(app, 'GET', `${T(b)}/scenarios/${scenarioA.id}`)).status, 404)
      assert.equal((await call(app, 'PATCH', `${T(b)}/scenarios/${scenarioA.id}`, { expectedVersion: 1, name: 'x' })).status, 404)
      assert.equal((await call(app, 'POST', `${T(b)}/scenarios/${scenarioA.id}/activate`)).status, 404)
      assert.equal((await call(app, 'DELETE', `${T(b)}/scenarios/${scenarioA.id}`, { confirmName: 'Só da A' })).status, 404)
      assert.equal((await call(app, 'POST', `${T(b)}/travel`, { characterId: kaelA.characterId, toScenarioId: scenarioB.id })).status, 404, 'personagem da A não existe na B')
      const listB = (await call(app, 'GET', `${T(b)}/scenarios`)).body as { scenarios: Array<{ id: string }> }
      assert.deepEqual(listB.scenarios.map((s) => s.id), [scenarioB.id])
      const listA = (await call(app, 'GET', `${T(a)}/scenarios`)).body as { scenarios: Array<{ id: string }> }
      assert.deepEqual(listA.scenarios.map((s) => s.id), [scenarioA.id])
      const viewB = await view(app, b)
      assert.equal(viewB.tokens.length, 0, 'o mapa da B não tem o Kael da A')
    })
  })
})

describe('imagem do cenário (camada visual)', () => {
  it('aceita PNG, JPEG e WebP pelos bytes; recusa SVG, executável com nome de PNG e imagem grande demais', async () => {
    const { path, a, appData } = setup()
    await withApp(path, appData, async (app) => {
      const scenario = await createScenario(app, a, { name: 'Arte', environment: 'interior', preset: 'vazio', cols: 10, rows: 8, metersPerCell: 1.5 })
      const asPng = { ...LOCAL, 'content-type': 'image/png' }
      const svg = await call(app, 'PUT', `${T(a)}/scenarios/${scenario.id}/art`, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), asPng)
      assert.equal(svg.status, 415)
      const exe = await call(app, 'PUT', `${T(a)}/scenarios/${scenario.id}/art`, Buffer.from('MZ\u0090\u0000\u0003\u0000\u0000\u0000'), asPng)
      assert.equal(exe.status, 415, 'executável renomeado como PNG é recusado pelo conteúdo')
      const huge = await call(app, 'PUT', `${T(a)}/scenarios/${scenario.id}/art`, png(13000, 100), asPng)
      assert.equal(huge.status, 413)
      const okPng = await call(app, 'PUT', `${T(a)}/scenarios/${scenario.id}/art`, png(800, 600), asPng)
      assert.equal(okPng.status, 201, JSON.stringify(okPng.body))
      assert.equal((okPng.body as { art: { mimeType: string; pixelWidth: number } }).art.mimeType, 'image/png')
      const okJpeg = await call(app, 'PUT', `${T(a)}/scenarios/${scenario.id}/art`, JPEG, { ...LOCAL, 'content-type': 'image/jpeg' })
      assert.equal(okJpeg.status, 201)
      const okWebp = await call(app, 'PUT', `${T(a)}/scenarios/${scenario.id}/art`, webp(640, 480), { ...LOCAL, 'content-type': 'image/webp' })
      assert.equal(okWebp.status, 201, JSON.stringify(okWebp.body))
      assert.equal((okWebp.body as { art: { mimeType: string } }).art.mimeType, 'image/webp')
    })
  })

  it('a arte não altera células, presenças ou regras; trocar a arte preserva o alinhamento escolhido', async () => {
    const { path, a, appData } = setup()
    await withApp(path, appData, async (app) => {
      const scenario = await createScenario(app, a, { name: 'Mapa com arte', environment: 'interior', preset: 'vazio', cols: 10, rows: 8, metersPerCell: 1.5 })
      await addToken(app, a, { name: 'Kael', kind: 'player', x: 2, y: 2 })
      await call(app, 'PUT', `${T(a)}/cells`, { expectedVersion: (await view(app, a)).tabletop.version, cells: [{ x: 4, y: 4, terrain: 'wall' }] })
      const before = await view(app, a)
      const first = await call(app, 'PUT', `${T(a)}/scenarios/${scenario.id}/art`, png(800, 600), { ...LOCAL, 'content-type': 'image/png' })
      const art1 = (first.body as { art: { version: number; scale: number; originX: number } }).art
      assert.equal(art1.version, 1)
      const aligned = await call(app, 'PATCH', `${T(a)}/scenarios/${scenario.id}/art`, { expectedVersion: 1, originX: -12.5, originY: 4, scale: 0.42, opacity: 0.6, visible: false })
      assert.equal(aligned.status, 200, JSON.stringify(aligned.body))
      const stale = await call(app, 'PATCH', `${T(a)}/scenarios/${scenario.id}/art`, { expectedVersion: 1, scale: 1 })
      assert.equal(stale.status, 409)
      const replaced = await call(app, 'PUT', `${T(a)}/scenarios/${scenario.id}/art`, JPEG, { ...LOCAL, 'content-type': 'image/jpeg' })
      const art2 = (replaced.body as { art: { version: number; originX: number; originY: number; scale: number; opacity: number; visible: boolean; mimeType: string; pixelWidth: number } }).art
      assert.equal(art2.mimeType, 'image/jpeg')
      // A troca recalcula escala e origem para a largura da imagem enviada (padrão: largura do mapa de 10 + 8 casas, origem em −8 x 32);
      // opacidade e visibilidade escolhidas são mantidas.
      assert.deepEqual([art2.originX, art2.originY, art2.scale, art2.opacity, art2.visible], [-(8 * 32), 0, ((10 + 8) * 32) / art2.pixelWidth, 0.6, false], 'troca recalcula; opacidade e visibilidade preservadas')
      assert.equal(art2.version, 3, 'troca conta como nova versão da imagem')
      const after = await view(app, a)
      assert.deepEqual(after.tokens.map((t) => [t.name, t.x, t.y]), before.tokens.map((t) => [t.name, t.x, t.y]))
      assert.deepEqual(terrainOf(after), terrainOf(before))
      const folder = join(appData, 'RealmTabletop', 'scenario-art', a)
      const files = readdirSync(folder)
      assert.deepEqual(files, [`${scenario.id}.jpg`], 'só o arquivo novo; o PNG antigo saiu')
    })
  })

  it('GET serve a imagem com nosniff e CSP; DELETE tira arquivo e registro; excluir a campanha leva a pasta da arte', async () => {
    const { path, a, appData } = setup()
    await withApp(path, appData, async (app) => {
      const scenario = await createScenario(app, a, { name: 'Servida', environment: 'interior', preset: 'vazio', cols: 6, rows: 6, metersPerCell: 1 })
      await call(app, 'PUT', `${T(a)}/scenarios/${scenario.id}/art`, png(300, 200), { ...LOCAL, 'content-type': 'image/png' })
      const served = await app.inject({ method: 'GET', url: `${T(a)}/scenarios/${scenario.id}/art`, headers: LOCAL })
      assert.equal(served.statusCode, 200)
      assert.equal(served.headers['content-type'], 'image/png')
      assert.equal(served.headers['x-content-type-options'], 'nosniff')
      assert.match(String(served.headers['content-security-policy']), /default-src 'none'/)
      const removed = await call(app, 'DELETE', `${T(a)}/scenarios/${scenario.id}/art`, undefined, LOCAL)
      assert.equal(removed.status, 204)
      assert.equal((await app.inject({ method: 'GET', url: `${T(a)}/scenarios/${scenario.id}/art`, headers: LOCAL })).statusCode, 404)
      assert.equal(existsSync(join(appData, 'RealmTabletop', 'scenario-art', a, `${scenario.id}.png`)), false)
      await call(app, 'PUT', `${T(a)}/scenarios/${scenario.id}/art`, png(300, 200), { ...LOCAL, 'content-type': 'image/png' })
    })
    const result = removeCampaignFiles(join(appData, 'RealmTabletop'), a)
    assert.ok(result.removed.some((path) => path.endsWith(a.toLowerCase())), 'a pasta da arte da campanha sai junto')
    assert.equal(existsSync(join(appData, 'RealmTabletop', 'scenario-art', a)), false)
  })
})

describe('metadados visuais (sem geração de imagem)', () => {
  it('prompt do cenário e prompt mestre da campanha são guardados; os slots de provedor e modelo ficam vazios', async () => {
    const { path, a, appData } = setup()
    await withApp(path, appData, async (app) => {
      const scenario = await createScenario(app, a, { name: 'Prompt', environment: 'interior', preset: 'vazio', cols: 6, rows: 6, metersPerCell: 1 })
      const set = await call(app, 'PUT', `${T(a)}/scenarios/${scenario.id}/visual`, { prompt: 'Taverna de madeira escura, lareira acesa, luz quente' })
      assert.equal(set.status, 200)
      assert.match(String((set.body as Json).generation), /metadado/)
      const read = (await call(app, 'GET', `${T(a)}/scenarios/${scenario.id}`)).body as { scenario: { visualPrompt: string } }
      assert.equal(read.scenario.visualPrompt, 'Taverna de madeira escura, lareira acesa, luz quente')
      const master = await call(app, 'PUT', `${T(a)}/visual-settings`, { masterPrompt: 'Estilo aquarela, paleta quente' })
      assert.equal(master.status, 200)
      const masterBody = master.body as Json
      assert.equal(masterBody.masterPrompt, 'Estilo aquarela, paleta quente', 'alias do mapa')
      assert.equal(masterBody.mapPrompt, 'Estilo aquarela, paleta quente')
      assert.equal(masterBody.tokenPrompt, '')
      assert.equal(masterBody.snapshotPrompt, '')
      assert.equal(masterBody.promptColumnsReady, true)
      assert.equal(masterBody.imageProvider, null)
      assert.equal(masterBody.imageModel, null)
      assert.equal((await call(app, 'PUT', `${T(a)}/scenarios/${scenario.id}/visual`, { prompt: 'x'.repeat(4001) })).status, 400)
    })
  })
})

describe('migração 0014 sobre dados da 0013', () => {
  it('campanha com mapa, tokens e terreno vira cenário ativo com os mesmos dados; token sem linha de mapa também é preservado', async () => {
    const { path, a, b } = setup(13)
    const db = openDatabase(path)
    try {
      db.prepare("INSERT INTO tabletops (campaignId, title, preset, cols, rows, diagonalRule, version, createdAt, updatedAt) VALUES (?, 'Mapa antigo', 'masmorra', 9, 7, 'alternating', 4, 'a', 'a')").run(a)
      db.prepare("INSERT INTO tabletop_tokens (id, campaignId, name, kind, x, y, icon, version, speed, createdAt, updatedAt) VALUES ('33333333-3333-4333-8333-333333333333', ?, 'Kael', 'player', 2, 3, 'K', 2, 4, 'a', 'a')").run(a)
      db.prepare("INSERT INTO tabletop_cells (campaignId, x, y, terrain, walkable, moveCost, blocksSight, cover, elevation, label, updatedAt) VALUES (?, 1, 1, 'wall', 0, 0, 1, 'full', 0, 'Pilar', 'a')").run(a)
      db.prepare("INSERT INTO tabletop_tokens (id, campaignId, name, kind, x, y, icon, version, createdAt, updatedAt) VALUES ('44444444-4444-4444-8444-444444444444', ?, 'Órfão', 'npc', 0, 0, '', 1, 'a', 'a')").run(b)
      assert.deepEqual(runMigrations(db), ['0014_tabletop_scenarios', '0015_tabletop_images_and_snapshots', '0016_tabletop_location_suggestions', '0017_tabletop_token_scale_and_appearance', '0018_tabletop_token_back_image'])
      const scenarios = db.prepare('SELECT id, campaignId, title, preset, cols, rows, environment, metersPerCell, diagonalRule, active, version FROM tabletops ORDER BY campaignId').all() as Array<Record<string, unknown>>
      const forA = scenarios.find((s) => s.campaignId === a)!
      assert.deepEqual([forA.title, forA.preset, forA.cols, forA.rows, forA.environment, forA.metersPerCell, forA.diagonalRule, forA.active, forA.version], ['Mapa antigo', 'masmorra', 9, 7, 'interior', 1.5, 'alternating', 1, 4])
      const tokens = db.prepare('SELECT p.id, p.scenarioId, p.characterId, c.name, c.kind, c.speed, p.x, p.y, p.version FROM tabletop_tokens p JOIN tabletop_characters c ON c.id = p.characterId ORDER BY c.name').all() as Array<Record<string, unknown>>
      const kael = tokens.find((t) => t.name === 'Kael')!
      assert.deepEqual([kael.id, kael.characterId, kael.scenarioId, kael.x, kael.y, kael.speed, kael.version], ['33333333-3333-4333-8333-333333333333', '33333333-3333-4333-8333-333333333333', forA.id, 2, 3, 4, 2], 'o id do token antigo vira o id da presença e do personagem')
      const orphan = tokens.find((t) => t.name === 'Órfão')!
      const orphanScenario = scenarios.find((s) => s.campaignId === b)!
      assert.equal(orphan.scenarioId, orphanScenario.id, 'token sem linha de mapa ganhou um cenário padrão e não se perdeu')
      assert.equal(Number((db.prepare('SELECT COUNT(*) AS n FROM tabletop_cells WHERE scenarioId = ?').get(forA.id as string) as { n: number }).n), 1, 'terreno preservado')
      const cell = db.prepare('SELECT terrain, label FROM tabletop_cells WHERE scenarioId = ?').get(forA.id as string) as { terrain: string; label: string }
      assert.deepEqual([cell.terrain, cell.label], ['wall', 'Pilar'])
    } finally {
      db.close()
    }
  })
})

describe('resumo para o narrador', () => {
  it('cenário ativo com escala e dimensões, lista curta dos outros (sem mapas) e aviso de que só o jogador troca de cenário', async () => {
    const { path, a, appData } = setup()
    await withApp(path, appData, async (app) => {
      await createScenario(app, a, { name: 'Taverna do Cervo', environment: 'interior', preset: 'vazio', cols: 12, rows: 10, metersPerCell: 1.5, narrativeLocation: 'Vila de Brumas' })
      const porto = await createScenario(app, a, { name: 'Porto de Brumas', environment: 'exterior', preset: 'campo', cols: 20, rows: 14, metersPerCell: 3, narrativeLocation: 'Costa norte' })
      await addToken(app, a, { name: 'Kael', kind: 'player', x: 1, y: 1 })
      await call(app, 'POST', `${T(a)}/scenarios/${porto.id}/archive`)
      const db = openDatabase(path)
      try {
        const lines = narratorScenarioLines(db, a) ?? []
        const text = lines.join('\n')
        assert.match(text, /Cenário ativo: Taverna do Cervo \(interno\)/)
        assert.match(text, /cada casa representa 1\.5 m/)
        assert.match(text, /Vila de Brumas/)
        assert.doesNotMatch(text, /Porto de Brumas/, 'arquivado não aparece para o narrador')
        assert.doesNotMatch(text, /\b[A-Z]{1,2}\d{1,2}:/, 'nenhum mapa célula a célula')
        assert.ok(lines.length <= 10, 'resumo curto')
        assert.match(text, /Só o jogador troca de cenário/)
        assert.equal(narratorScenarioLines(db, '00000000-0000-4000-8000-000000000000'), null, 'sem cenário, nada')
      } finally {
        db.close()
      }
    })
  })
})
