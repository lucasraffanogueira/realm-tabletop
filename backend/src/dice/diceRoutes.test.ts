// Dados oficiais (COMANDO 079, itens 13-14): pedido, rolagem única, tipo errado, ignorar, rolagem livre e persistência.
// Banco temporário; o armazenamento de rolagens fica em diretório temporário (nunca em %APPDATA% real).
import assert from 'node:assert/strict'
import { rmSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { after, describe, it } from 'node:test'
import { createCampaign } from '../db/campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from '../db/connection.js'
import { migrations, runMigrations } from '../db/migrations.js'
import { createTestSandbox } from '../db/writeGuard.js'
import { buildApp } from '../app.js'
import { createNarratorRuntime } from '../narrativeTurnRoutes.js'
import { parseRollSpec, rollDice } from './diceEngine.js'
import { DiceStore } from './diceStore.js'

const sandbox = createTestSandbox('realm-tabletop-dice-')
const diceDirs: string[] = []
after(() => {
  rmSync(sandbox, { recursive: true, force: true })
  for (const dir of diceDirs) rmSync(dir, { recursive: true, force: true })
})
let counter = 0

function setup(): { path: string; campaignId: string } {
  counter += 1
  const path = join(sandbox, `dice-${counter}.sqlite`)
  if (path === MAIN_DATABASE_PATH) throw new Error('nunca o banco principal')
  const db = openDatabase(path)
  runMigrations(db, migrations)
  const campaignId = createCampaign(db, { name: 'Campanha de dados', description: null }).id
  db.close()
  return { path, campaignId }
}

// Aplicação com armazenamento de rolagens em diretório temporário (APPDATA simulado) e sem provedor de narração.
function appFor(path: string, dir: string) {
  const runtime = createNarratorRuntime({ provider: null, environment: { APPDATA: dir } })
  return buildApp({ databasePath: path, logger: false, narrator: runtime })
}

function tempDice(): string {
  const dir = mkdtempSync(join(tmpdir(), 'realm-dice-'))
  diceDirs.push(dir)
  return dir
}

function messagesOfKind(path: string, campaignId: string, kind: string): number {
  const db = openDatabase(path)
  try {
    return (db.prepare('SELECT COUNT(*) AS n FROM narrative_messages WHERE campaignId = ? AND kind = ?').get(campaignId, kind) as { n: number }).n
  } finally {
    db.close()
  }
}
describe('Dados: pedido e rolagem oficial', () => {
  it('cria pedido estruturado, lista e rola uma vez com o tipo certo', async () => {
    const { path, campaignId } = setup()
    const app = appFor(path, tempDice())
    const created = await app.inject({ method: 'POST', url: `/campaigns/${campaignId}/dice/requests`, payload: { faces: 20, modifier: 3, purpose: 'Furtividade', dc: 14 } })
    assert.equal(created.statusCode, 201)
    const requestId = created.json().request.id as string
    assert.equal(created.json().request.spec.faces, 20)

    const rolled = await app.inject({ method: 'POST', url: `/campaigns/${campaignId}/dice/requests/${requestId}/roll`, payload: { faces: 20, count: 1 } })
    assert.equal(rolled.statusCode, 200)
    const body = rolled.json()
    assert.equal(body.replayed, false)
    assert.ok(body.roll.dice[0] >= 1 && body.roll.dice[0] <= 20)
    assert.equal(body.roll.total, body.roll.dice[0] + 3, 'o modificador vem do pedido guardado, não do cliente')
    assert.equal(body.request.status, 'rolled')
    assert.equal(messagesOfKind(path, campaignId, 'roll'), 1, 'o resultado entra no histórico para o narrador')
    await app.close()
  })

  it('segundo clique ou outra aba não rola de novo: devolve o mesmo resultado', async () => {
    const { path, campaignId } = setup()
    const app = appFor(path, tempDice())
    const requestId = (await app.inject({ method: 'POST', url: `/campaigns/${campaignId}/dice/requests`, payload: { faces: 6, count: 3, purpose: 'Dano' } })).json().request.id
    const [a, b] = await Promise.all([
      app.inject({ method: 'POST', url: `/campaigns/${campaignId}/dice/requests/${requestId}/roll`, payload: { faces: 6, count: 3 } }),
      app.inject({ method: 'POST', url: `/campaigns/${campaignId}/dice/requests/${requestId}/roll`, payload: { faces: 6, count: 3 } }),
    ])
    assert.equal(a.statusCode, 200)
    assert.equal(b.statusCode, 200)
    assert.equal(a.json().roll.id, b.json().roll.id, 'um único sorteio')
    assert.deepEqual([a.json().replayed, b.json().replayed].sort(), [false, true])
    assert.equal(messagesOfKind(path, campaignId, 'roll'), 1)
    const again = await app.inject({ method: 'POST', url: `/campaigns/${campaignId}/dice/requests/${requestId}/roll`, payload: { faces: 6, count: 3 } })
    assert.equal(again.json().roll.id, a.json().roll.id)
    await app.close()
  })

  it('tipo de dado errado é recusado antes de sortear e o pedido continua aberto', async () => {
    const { path, campaignId } = setup()
    const app = appFor(path, tempDice())
    const requestId = (await app.inject({ method: 'POST', url: `/campaigns/${campaignId}/dice/requests`, payload: { faces: 20, purpose: 'Percepção' } })).json().request.id
    const wrong = await app.inject({ method: 'POST', url: `/campaigns/${campaignId}/dice/requests/${requestId}/roll`, payload: { faces: 6 } })
    assert.equal(wrong.statusCode, 409)
    assert.equal(wrong.json().code, 'wrong_die')
    const list = (await app.inject({ method: 'GET', url: `/campaigns/${campaignId}/dice` })).json()
    assert.equal(list.requests[0].status, 'open')
    assert.equal(list.rolls.length, 0, 'nada foi sorteado')
    const right = await app.inject({ method: 'POST', url: `/campaigns/${campaignId}/dice/requests/${requestId}/roll`, payload: { faces: 20 } })
    assert.equal(right.statusCode, 200)
    await app.close()
  })

  it('ignorar impede a rolagem depois; rolado não pode ser ignorado', async () => {
    const { path, campaignId } = setup()
    const app = appFor(path, tempDice())
    const ignoredId = (await app.inject({ method: 'POST', url: `/campaigns/${campaignId}/dice/requests`, payload: { faces: 20, purpose: 'Opcional' } })).json().request.id
    assert.equal((await app.inject({ method: 'POST', url: `/campaigns/${campaignId}/dice/requests/${ignoredId}/ignore` })).statusCode, 200)
    const late = await app.inject({ method: 'POST', url: `/campaigns/${campaignId}/dice/requests/${ignoredId}/roll`, payload: { faces: 20 } })
    assert.equal(late.statusCode, 409)
    assert.equal(late.json().code, 'ignored')

    const rolledId = (await app.inject({ method: 'POST', url: `/campaigns/${campaignId}/dice/requests`, payload: { faces: 8, purpose: 'Esquiva' } })).json().request.id
    await app.inject({ method: 'POST', url: `/campaigns/${campaignId}/dice/requests/${rolledId}/roll`, payload: { faces: 8 } })
    const tooLate = await app.inject({ method: 'POST', url: `/campaigns/${campaignId}/dice/requests/${rolledId}/ignore` })
    assert.equal(tooLate.statusCode, 409)
    await app.close()
  })

  it('rolagem livre é NÃO OFICIAL: não cumpre pedido nem vira histórico do narrador', async () => {
    const { path, campaignId } = setup()
    const app = appFor(path, tempDice())
    const requestId = (await app.inject({ method: 'POST', url: `/campaigns/${campaignId}/dice/requests`, payload: { faces: 20, purpose: 'Teste' } })).json().request.id
    const free = await app.inject({ method: 'POST', url: `/campaigns/${campaignId}/dice/free`, payload: { faces: 20, count: 1 } })
    assert.equal(free.statusCode, 201)
    assert.equal(free.json().roll.kind, 'free')
    const list = (await app.inject({ method: 'GET', url: `/campaigns/${campaignId}/dice` })).json()
    assert.equal(list.requests.find((r: { id: string }) => r.id === requestId).status, 'open', 'pedido oficial continua aberto')
    assert.equal(messagesOfKind(path, campaignId, 'roll'), 0)
    await app.close()
  })

  it('valida entrada: faces, quantidade, motivo e CD; campanha inexistente dá 404', async () => {
    const { path, campaignId } = setup()
    const app = appFor(path, tempDice())
    const url = `/campaigns/${campaignId}/dice/requests`
    assert.equal((await app.inject({ method: 'POST', url, payload: { faces: 7, purpose: 'x' } })).statusCode, 400)
    assert.equal((await app.inject({ method: 'POST', url, payload: { faces: 6, count: 21, purpose: 'x' } })).statusCode, 400)
    assert.equal((await app.inject({ method: 'POST', url, payload: { faces: 6, purpose: '   ' } })).statusCode, 400)
    assert.equal((await app.inject({ method: 'POST', url, payload: { faces: 20, purpose: 'x', dc: 61 } })).statusCode, 400)
    assert.equal((await app.inject({ method: 'POST', url: `/campaigns/00000000-0000-4000-8000-000000000000/dice/requests`, payload: { faces: 20, purpose: 'x' } })).statusCode, 404)
    assert.equal((await app.inject({ method: 'POST', url: `/campaigns/nao-e-uuid/dice/requests`, payload: { faces: 20, purpose: 'x' } })).statusCode, 400)
    await app.close()
  })
})

describe('Dados: persistência e distribuição', () => {
  it('o resultado sobrevive a reinício (novo armazenamento lendo o mesmo diretório)', () => {
    const dir = tempDice()
    const campaignId = '2f4c1a9e-7b3d-4e5f-8a6b-1c2d3e4f5a6b'
    const first = new DiceStore(dir)
    const request = first.createRequest(campaignId, { spec: parseRollSpec({ faces: 20 }), purpose: 'Persistência', dc: null, turnId: null })
    const attempt = first.rollRequest(campaignId, request.id, parseRollSpec({ faces: 20 }))
    assert.equal(attempt.status, 'rolled')
    const second = new DiceStore(dir)
    const again = second.rollRequest(campaignId, request.id, parseRollSpec({ faces: 20 }))
    assert.equal(again.status, 'rolled')
    if (again.status === 'rolled' && attempt.status === 'rolled') {
      assert.equal(again.replayed, true)
      assert.equal(again.roll.id, attempt.roll.id)
      assert.deepEqual(again.roll.dice, attempt.roll.dice)
    }
  })

  it('d100 e d20 em lotes: valores sempre dentro das faces (uso do motor com o gerador real)', () => {
    for (const faces of [20, 100] as const) {
      const spec = parseRollSpec({ faces, count: 4 })
      for (let i = 0; i < 500; i++) for (const v of rollDice(spec).dice) assert.ok(v >= 1 && v <= faces)
    }
  })
})
