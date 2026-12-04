// Sugestões de local (migração 0016): detecção pela narração, consulta à biblioteca, proposta do Gemini (simulada),
// aprovação com geometria validada, retorno a cenário antigo, recusa, nomes parecidos, isolamento entre campanhas,
// persistência após reiniciar e migração pendente. Tudo em pasta temporária; nenhuma chamada externa; nenhuma imagem.
import assert from 'node:assert/strict'
import { readFileSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { after, describe, it } from 'node:test'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../app.js'
import { createCampaign } from '../db/campaignRepository.js'
import { openDatabase, MAIN_DATABASE_PATH } from '../db/connection.js'
import { migrations, runMigrations } from '../db/migrations.js'
import { openOffers, trackerOf, setDetectionEnabled } from '../db/locationSuggestions.js'
import { createScenario, setScenarioVisualPrompt, scenarioById } from '../db/tabletopScenarios.js'
import { createTestSandbox } from '../db/writeGuard.js'
import { createNarratorRuntime } from '../narrativeTurnRoutes.js'
import { SimulatedLocationText, draftOffer, runDetection } from './locationDetection.js'
import { extractJsonObject, locationKey, namesSimilar, parseDetection, readProposal, validateProposal } from './locationAi.js'

const tempDir = createTestSandbox('realm-tabletop-locations-')
after(() => rmSync(tempDir, { recursive: true, force: true }))
let counter = 0

interface Fixture {
  path: string
  a: string
  b: string
  pc: string
  npc: string
  appData: string
}

function addCharacter(db: ReturnType<typeof openDatabase>, campaignId: string, name: string, kind: 'player' | 'npc'): string {
  const id = randomUUID()
  const now = new Date().toISOString()
  db.prepare('INSERT INTO tabletop_characters (id, campaignId, name, kind, color, icon, npcCardId, speed, createdAt, updatedAt) VALUES (?, ?, ?, ?, NULL, ?, NULL, NULL, ?, ?)').run(id, campaignId, name, kind, '◆', now, now)
  return id
}

function setup(upTo = migrations.length): Fixture {
  counter += 1
  const path = join(tempDir, `db-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH)
  const db = openDatabase(path)
  runMigrations(db, migrations.slice(0, upTo))
  const a = createCampaign(db, { name: 'Campanha A', description: null }).id
  const b = createCampaign(db, { name: 'Campanha B', description: null }).id
  const pc = upTo >= 16 ? addCharacter(db, a, 'Aria', 'player') : ''
  const npc = upTo >= 16 ? addCharacter(db, a, 'Brenn', 'npc') : ''
  db.close()
  const appData = join(tempDir, `appdata-${counter}`)
  mkdirSync(appData, { recursive: true })
  return { path, a, b, pc, npc, appData }
}

function runtimeFor(appData: string, sim: SimulatedLocationText) {
  return createNarratorRuntime({ provider: null, environment: { APPDATA: appData }, simulatedLocation: sim })
}

async function withApp<T>(fixture: Fixture, sim: SimulatedLocationText, run: (app: FastifyInstance) => Promise<T>): Promise<T> {
  const app = buildApp({ databasePath: fixture.path, logger: false, narrator: runtimeFor(fixture.appData, sim) })
  await app.ready()
  try {
    return await run(app)
  } finally {
    await app.close()
  }
}

const count = (path: string, sql: string, ...params: string[]): number => {
  const db = openDatabase(path)
  try {
    return Number((db.prepare(sql).get(...params) as unknown as { n: number }).n)
  } finally {
    db.close()
  }
}

const detection = (over: Record<string, unknown>) => ({
  locationChanged: true,
  locationName: 'Taverna do Javali',
  narrativeLocation: 'Vila Brume, rua do porto',
  matchScenarioId: null,
  environment: 'interior',
  reason: 'Os personagens entraram na taverna.',
  ...over,
})

const proposalFor = (pc: string, npc: string, over: Record<string, unknown> = {}) => ({
  name: 'Mercado da Praça',
  description: 'Barracas, carroças e um poço no centro.',
  narrativeLocation: 'Centro de Vila Brume',
  environment: 'exterior',
  preset: 'campo',
  cols: 12,
  rows: 10,
  metersPerCell: 1.5,
  diagonalRule: 'uniform',
  features: [
    { kind: 'wall', x: 2, y: 2, label: '' },
    { kind: 'door', x: 0, y: 3, label: '' },
    { kind: 'tree', x: 9, y: 1, label: '' },
  ],
  placements: [
    { characterId: pc, x: 1, y: 1, mode: 'move' },
    { characterId: npc, x: 5, y: 5, mode: 'move' },
  ],
  visualPrompt: 'Mercado ao ar livre ao amanhecer, barracas coloridas.',
  ...over,
})

describe('Funções puras de detecção e proposta', () => {
  it('compara nomes sem se deixar enganar por acento, caixa, ordem ou palavras de ligação', () => {
    assert.equal(namesSimilar('Taverna do Javali', 'Taverna do Javali Velha'), true)
    assert.equal(namesSimilar('Porto de Vila', 'Vila do Porto'), true)
    assert.equal(namesSimilar('FERREIRO', 'ferreiro'), true)
    assert.equal(namesSimilar('Floresta Negra', 'Torre Negra'), false)
    assert.equal(namesSimilar('Porto Velho', 'Porto Novo'), false)
    assert.equal(locationKey('Vila do Porto'), locationKey('Porto da Vila'))
  })

  it('lê a detecção mesmo cercada de texto e descarta id que não está na lista', () => {
    const ids = new Set(['11111111-1111-4111-8111-111111111111'])
    const ok = parseDetection('Claro:\n{"locationChanged": true, "locationName": "Mercado", "matchScenarioId": "outro", "environment": "exterior", "reason": "x"}', ids)
    assert.ok(ok)
    assert.equal(ok.matchScenarioId, null)
    assert.equal(ok.environment, 'exterior')
    assert.equal(parseDetection('sem JSON nenhum', ids), null)
    assert.equal(parseDetection('{"locationChanged": true, "locationName": ""}', ids), null)
    assert.equal(extractJsonObject('"texto solto"'), null)
  })

  it('aprovação estrita recusa geometria inválida e nomes repetidos; o rascunho descarta e avisa', () => {
    const ctx = { characterIds: new Set(['p1', 'n1']), existingNames: ['Taverna do Javali'] }
    const good = { name: 'Mercado', environment: 'exterior', preset: 'campo', cols: 12, rows: 10, metersPerCell: 1.5, features: [{ kind: 'wall', x: 2, y: 2 }, { kind: 'door', x: 0, y: 3 }], placements: [{ characterId: 'p1', x: 1, y: 1, mode: 'move' }] }
    const valid = validateProposal(good, ctx)
    assert.equal(valid.ok, true)
    if (valid.ok) assert.equal(valid.proposal.features[1]?.label, 'Porta')
    const cases: Array<[string, Record<string, unknown>]> = [
      ['fora do mapa', { features: [{ kind: 'wall', x: 12, y: 0 }] }],
      ['célula repetida', { features: [{ kind: 'wall', x: 2, y: 2 }, { kind: 'tree', x: 2, y: 2 }] }],
      ['personagem sobre parede', { placements: [{ characterId: 'p1', x: 2, y: 2 }] }],
      ['personagem fora do mapa', { placements: [{ characterId: 'p1', x: 12, y: 1 }] }],
      ['personagem de outra campanha', { placements: [{ characterId: 'zz', x: 1, y: 1 }] }],
      ['personagem duas vezes', { placements: [{ characterId: 'p1', x: 1, y: 1 }, { characterId: 'p1', x: 3, y: 3 }] }],
      ['duas pessoas na mesma casa', { placements: [{ characterId: 'p1', x: 1, y: 1 }, { characterId: 'n1', x: 1, y: 1 }] }],
      ['colunas abaixo do mínimo', { cols: 3 }],
      ['escala zero', { metersPerCell: 0 }],
      ['nome de cenário existente', { name: 'taverna do javali' }],
      ['tipo desconhecido', { features: [{ kind: 'lava', x: 1, y: 1 }] }],
    ]
    for (const [label, patch] of cases) {
      const result = validateProposal({ ...good, ...patch }, ctx)
      assert.equal(result.ok, false, `deve recusar: ${label}`)
    }
    const lenient = readProposal({ ...good, cols: 99, features: [{ kind: 'wall', x: 99, y: 0 }, { kind: 'wall', x: 1, y: 1 }], placements: [{ characterId: 'zz', x: 0, y: 0 }] }, ctx, false)
    assert.equal(lenient.proposal.cols, 40)
    assert.equal(lenient.proposal.features.length, 1)
    assert.ok(lenient.notices.some((n) => n.includes('Elemento descartado')))
    assert.ok(lenient.notices.some((n) => n.includes('Posição descartada')))
    assert.ok(lenient.notices.some((n) => n.includes('Colunas')), 'o aviso aparece em vez de um ajuste silencioso')
  })
})

describe('Simulador de local: roteiro não vaza entre testes', () => {
  it('clear() esvazia o roteiro pendente: a próxima proposta não consome um roteiro antigo', async () => {
    const sim = new SimulatedLocationText()
    sim.script({ proposals: [{ name: 'Antiga' }] })
    sim.clear()
    const outcome = await sim.generate('[PROPOSTA DE CENÁRIO]\nx', 'y')
    assert.equal(outcome.ok, false, 'sem roteiro depois do reset')
    assert.deepEqual(sim.calls, ['proposal'])
  })
})

describe('Detecção, propostas e cenários (banco temporário)', () => {
  it('fica desligada por padrão: nenhuma consulta ao modelo sem a campanha ligar', async () => {
    const fx = setup()
    const sim = new SimulatedLocationText()
    const runtime = runtimeFor(fx.appData, sim)
    const outcome = await runDetection(runtime, fx.path, fx.a, null, 'Os heróis entraram na taverna.')
    assert.equal(outcome.status, 'disabled')
    assert.deepEqual(sim.calls, [])
    const db = openDatabase(fx.path)
    try {
      assert.equal(trackerOf(db, fx.a).enabled, false)
    } finally {
      db.close()
    }
  })

  it('novo local: oferece uma proposta, sem repetir a oferta nas rodadas seguintes no mesmo local', async () => {
    const fx = setup()
    const sim = new SimulatedLocationText()
    const runtime = runtimeFor(fx.appData, sim)
    await withApp(fx, sim, async (app) => {
      const on = await app.inject({ method: 'PUT', url: `/campaigns/${fx.a}/tabletop/location-suggestions`, payload: { enabled: true } })
      assert.equal(on.statusCode, 200)
      const status = await app.inject({ method: 'GET', url: `/campaigns/${fx.a}/tabletop/location-suggestions` })
      assert.equal(status.json().enabled, true)
      assert.equal(status.json().available, true)
    })
    sim.script({ detections: [detection({})] })
    const first = await runDetection(runtime, fx.path, fx.a, null, 'Os heróis entram na Taverna do Javali e pedem cerveja.')
    assert.equal(first.status, 'applied')
    if (first.status === 'applied' && first.result.status === 'offered') assert.equal(first.result.offer.kind, 'new')
    // Mesmo local nas rodadas seguintes: o modelo é consultado, mas nenhuma proposta nova aparece.
    sim.script({ detections: [detection({ locationName: 'Taverna do Javali' }), detection({ locationName: 'taverna do javali' })] })
    const again = await runDetection(runtime, fx.path, fx.a, null, 'Os heróis seguem bebendo.')
    const again2 = await runDetection(runtime, fx.path, fx.a, null, 'A noite avança.')
    assert.equal(again.status === 'applied' && again.result.status === 'unchanged' ? 'same' : 'other', 'same')
    assert.equal(again2.status === 'applied' && again2.result.status === 'unchanged' ? 'same' : 'other', 'same')
    const db = openDatabase(fx.path)
    try {
      const open = openOffers(db, fx.a)
      assert.equal(open.length, 1)
      assert.equal(open[0]?.name, 'Taverna do Javali')
    } finally {
      db.close()
    }
    assert.equal(sim.calls.filter((c) => c === 'detection').length, 3)
  })

  it('local já cadastrado: oferece o retorno, e voltar preserva geometria, presenças e prompt visual', async () => {
    const fx = setup()
    const sim = new SimulatedLocationText()
    const runtime = runtimeFor(fx.appData, sim)
    const db = openDatabase(fx.path)
    let acampamento = ''
    let porto = ''
    try {
      setDetectionEnabled(db, fx.a, true)
      acampamento = (createScenario(db, fx.a, scenario('Acampamento', 'interior'), { activate: true }) as { scenario: { id: string } }).scenario.id
      porto = (createScenario(db, fx.a, scenario('Porto Velho', 'exterior'), { activate: false }) as { scenario: { id: string } }).scenario.id
      setScenarioVisualPrompt(db, fx.a, porto, 'Cais de madeira ao entardecer.')
      db.prepare("INSERT INTO tabletop_cells (scenarioId, x, y, terrain, walkable, moveCost, blocksSight, cover, elevation, label, updatedAt) VALUES (?, 1, 1, 'wall', 0, 0, 1, 'full', 0, 'Muro', ?)").run(porto, new Date().toISOString())
      db.prepare("INSERT INTO tabletop_tokens (id, scenarioId, characterId, x, y, version, createdAt, updatedAt) VALUES (?, ?, ?, 0, 0, 1, ?, ?)").run(randomUUID(), porto, fx.pc, new Date().toISOString(), new Date().toISOString())
    } finally {
      db.close()
    }
    sim.script({ detections: [detection({ locationName: 'Cais de Vila Brume', matchScenarioId: porto, narrativeLocation: 'Porto Velho' })] })
    const outcome = await runDetection(runtime, fx.path, fx.a, null, 'O grupo chega ao porto.')
    assert.equal(outcome.status === 'applied' && outcome.result.status === 'offered' ? outcome.result.offer.kind : 'none', 'return')
    const before = { cells: count(fx.path, 'SELECT COUNT(*) AS n FROM tabletop_cells WHERE scenarioId = ?', porto), tokens: count(fx.path, 'SELECT COUNT(*) AS n FROM tabletop_tokens WHERE scenarioId = ?', porto) }
    const offerId = openOffersOf(fx.path, fx.a)[0]?.id ?? ''
    await withApp(fx, sim, async (app) => {
      const res = await app.inject({ method: 'POST', url: `/campaigns/${fx.a}/tabletop/location-offers/${offerId}/return` })
      assert.equal(res.statusCode, 200)
      assert.equal(res.json().changed, true)
      assert.equal(res.json().scenario.active, true)
      assert.equal(res.json().scenario.visualPrompt, 'Cais de madeira ao entardecer.')
      const acampamentoView = await app.inject({ method: 'GET', url: `/campaigns/${fx.a}/tabletop/scenarios/${acampamento}` })
      assert.equal(acampamentoView.json().scenario.active, false)
    })
    assert.equal(count(fx.path, 'SELECT COUNT(*) AS n FROM tabletop_cells WHERE scenarioId = ?', porto), before.cells)
    assert.equal(count(fx.path, 'SELECT COUNT(*) AS n FROM tabletop_tokens WHERE scenarioId = ?', porto), before.tokens)
    // Nenhum personagem foi movido: a presença continua onde estava.
    const check = openDatabase(fx.path)
    try {
      assert.equal(scenarioById(check, fx.a, porto)?.active, true)
    } finally {
      check.close()
    }
  })

  it('nomes semelhantes: reconhece "Taverna do Javali Velha" como o local já cadastrado e não cria duplicata', async () => {
    const fx = setup()
    const sim = new SimulatedLocationText()
    const runtime = runtimeFor(fx.appData, sim)
    const db = openDatabase(fx.path)
    try {
      setDetectionEnabled(db, fx.a, true)
      createScenario(db, fx.a, scenario('Acampamento', 'interior'), { activate: true })
      createScenario(db, fx.a, scenario('Taverna do Javali', 'interior'), { activate: false })
    } finally {
      db.close()
    }
    sim.script({ detections: [detection({ locationName: 'Taverna do Javali Velha', matchScenarioId: null })] })
    const outcome = await runDetection(runtime, fx.path, fx.a, null, 'Eles entram numa taverna parecida.')
    assert.equal(outcome.status === 'applied' && outcome.result.status === 'offered' ? outcome.result.offer.kind : 'none', 'return')
    const offer = openOffersOf(fx.path, fx.a)[0]
    assert.ok(offer?.reason.startsWith('Parece com "Taverna do Javali"'))
  })

  it('recusa: um local novo recusado não volta a ser sugerido automaticamente', async () => {
    const fx = setup()
    const sim = new SimulatedLocationText()
    const runtime = runtimeFor(fx.appData, sim)
    const db = openDatabase(fx.path)
    try {
      setDetectionEnabled(db, fx.a, true)
    } finally {
      db.close()
    }
    sim.script({ detections: [detection({ locationName: 'Ruína Antiga' }), detection({ locationName: 'Mercado Central' }), detection({ locationName: 'Ruína Antiga' })] })
    await runDetection(runtime, fx.path, fx.a, null, 'Chegam à ruína.')
    const ruina = openOffersOf(fx.path, fx.a)[0]
    assert.equal(ruina?.name, 'Ruína Antiga')
    await withApp(fx, sim, async (app) => {
      const res = await app.inject({ method: 'POST', url: `/campaigns/${fx.a}/tabletop/location-offers/${ruina?.id}/reject` })
      assert.equal(res.statusCode, 200)
      assert.equal(res.json().offer.status, 'rejected')
      // Repetir a recusa não faz nada novo.
      const again = await app.inject({ method: 'POST', url: `/campaigns/${fx.a}/tabletop/location-offers/${ruina?.id}/reject` })
      assert.equal(again.statusCode, 409)
    })
    await runDetection(runtime, fx.path, fx.a, null, 'Vão ao mercado.')
    assert.deepEqual(openOffersOf(fx.path, fx.a).map((o) => o.name), ['Mercado Central'])
    const back = await runDetection(runtime, fx.path, fx.a, null, 'Voltam à ruína.')
    assert.equal(back.status === 'applied' && back.result.status === 'suppressed' ? 'suppressed' : 'other', 'suppressed')
    // A narração saiu do Mercado: a oferta do Mercado fica obsoleta e é substituída. Não há proposta aberta.
    assert.deepEqual(openOffersOf(fx.path, fx.a).map((o) => o.name), [])
  })

  it('rascunho do Gemini, revisão e aprovação: cria cenário, geometria e presenças em uma transação; repetir não duplica', async () => {
    const fx = setup()
    const sim = new SimulatedLocationText()
    const runtime = runtimeFor(fx.appData, sim)
    const db = openDatabase(fx.path)
    try {
      setDetectionEnabled(db, fx.a, true)
    } finally {
      db.close()
    }
    sim.script({ detections: [detection({ locationName: 'Mercado da Praça', narrativeLocation: 'Centro' })] })
    await runDetection(runtime, fx.path, fx.a, null, 'Entram no mercado.')
    const offer = openOffersOf(fx.path, fx.a)[0]
    assert.ok(offer)
    sim.script({ proposals: [proposalFor(fx.pc, fx.npc)] })
    await withApp(fx, sim, async (app) => {
      const drafted = await app.inject({ method: 'POST', url: `/campaigns/${fx.a}/tabletop/location-offers/${offer.id}/draft`, payload: {} })
      assert.equal(drafted.statusCode, 200)
      assert.equal(drafted.json().offer.status, 'drafted')
      assert.equal(drafted.json().proposal.features.length, 3)
      assert.equal(count(fx.path, 'SELECT COUNT(*) AS n FROM tabletops WHERE campaignId = ?', fx.a), 0, 'o rascunho não cria cenário')
      const approved = await app.inject({
        method: 'POST',
        url: `/campaigns/${fx.a}/tabletop/location-offers/${offer.id}/approve`,
        payload: { proposal: proposalFor(fx.pc, fx.npc, { name: 'Mercado da Praça Central' }), activate: true },
      })
      assert.equal(approved.statusCode, 201, approved.body)
      const scenarioId = approved.json().scenario.id as string
      assert.equal(approved.json().scenario.active, true)
      assert.equal(approved.json().offer.status, 'accepted')
      assert.equal(approved.json().scenario.visualPrompt, 'Mercado ao ar livre ao amanhecer, barracas coloridas.')
      const repeated = await app.inject({
        method: 'POST',
        url: `/campaigns/${fx.a}/tabletop/location-offers/${offer.id}/approve`,
        payload: { proposal: proposalFor(fx.pc, fx.npc, { name: 'Outro nome' }), activate: true },
      })
      assert.equal(repeated.statusCode, 200)
      assert.equal(repeated.json().alreadyCreated, true)
      assert.equal(repeated.json().scenario.id, scenarioId)
    })
    assert.equal(count(fx.path, 'SELECT COUNT(*) AS n FROM tabletops WHERE campaignId = ?', fx.a), 1)
    const created = openScenarioId(fx.path, fx.a)
    assert.equal(count(fx.path, 'SELECT COUNT(*) AS n FROM tabletop_cells WHERE scenarioId = ?', created), 3)
    assert.equal(count(fx.path, 'SELECT COUNT(*) AS n FROM tabletop_tokens WHERE scenarioId = ?', created), 2)
    assert.equal(count(fx.path, "SELECT COUNT(*) AS n FROM tabletop_cells WHERE scenarioId = ? AND label = 'Porta' AND walkable = 1", created), 1)
    assert.equal(count(fx.path, "SELECT COUNT(*) AS n FROM tabletop_cells WHERE scenarioId = ? AND terrain = 'wall' AND walkable = 0", created), 1)
    assert.equal(openOffersOf(fx.path, fx.a).length, 0)
  })

  it('validação da geometria no servidor: erros são recusados e nada é criado', async () => {
    const fx = setup()
    const sim = new SimulatedLocationText()
    const runtime = runtimeFor(fx.appData, sim)
    const db = openDatabase(fx.path)
    try {
      setDetectionEnabled(db, fx.a, true)
    } finally {
      db.close()
    }
    sim.script({ detections: [detection({ locationName: 'Forja' })] })
    await runDetection(runtime, fx.path, fx.a, null, 'Entram na forja.')
    const offer = openOffersOf(fx.path, fx.a)[0]
    await withApp(fx, sim, async (app) => {
      const url = `/campaigns/${fx.a}/tabletop/location-offers/${offer?.id}/approve`
      const outOfMap = await app.inject({ method: 'POST', url, payload: { proposal: proposalFor(fx.pc, fx.npc, { name: 'Forja', features: [{ kind: 'wall', x: 99, y: 0, label: '' }] }) } })
      assert.equal(outOfMap.statusCode, 422)
      assert.equal(outOfMap.json().code, 'invalid_proposal')
      const onWall = await app.inject({ method: 'POST', url, payload: { proposal: proposalFor(fx.pc, fx.npc, { name: 'Forja', placements: [{ characterId: fx.pc, x: 2, y: 2 }] }) } })
      assert.equal(onWall.statusCode, 422)
      const stranger = await app.inject({ method: 'POST', url, payload: { proposal: proposalFor(randomUUID(), fx.npc, { name: 'Forja' }) } })
      assert.equal(stranger.statusCode, 422)
      const tooSmall = await app.inject({ method: 'POST', url, payload: { proposal: proposalFor(fx.pc, fx.npc, { name: 'Forja', cols: 2 }) } })
      assert.equal(tooSmall.statusCode, 422)
      const noName = await app.inject({ method: 'POST', url, payload: { proposal: proposalFor(fx.pc, fx.npc, { name: '  ' }) } })
      assert.equal(noName.statusCode, 422)
    })
    assert.equal(count(fx.path, 'SELECT COUNT(*) AS n FROM tabletops WHERE campaignId = ?', fx.a), 0)
    assert.equal(openOffersOf(fx.path, fx.a).length, 1, 'a sugestão continua aberta para correção')
  })

  it('nome parecido com um cenário existente exige confirmação antes de criar', async () => {
    const fx = setup()
    const sim = new SimulatedLocationText()
    const runtime = runtimeFor(fx.appData, sim)
    const db = openDatabase(fx.path)
    try {
      setDetectionEnabled(db, fx.a, true)
      createScenario(db, fx.a, scenario('Acampamento', 'interior'), { activate: true })
      createScenario(db, fx.a, scenario('Taverna do Javali', 'interior'), { activate: false })
    } finally {
      db.close()
    }
    // A biblioteca casa "Taverna do Javali Velha" com a taverna existente: a sugestão é de retorno.
    // O usuário escolhe "Criar novo local" (asNew): aí o nome parecido exige confirmação antes de criar.
    sim.script({ detections: [detection({ locationName: 'Taverna do Javali Velha' })] })
    await runDetection(runtime, fx.path, fx.a, null, 'Entram em outra taverna.')
    const offer = openOffersOf(fx.path, fx.a)[0]
    assert.equal(offer?.kind, 'return')
    assert.equal(offer?.reason.startsWith('Parece com "Taverna do Javali"'), true)
    sim.script({ proposals: [proposalFor(fx.pc, fx.npc, { name: 'Taverna do Javali Velha' })] })
    await withApp(fx, sim, async (app) => {
      const draft = await app.inject({ method: 'POST', url: `/campaigns/${fx.a}/tabletop/location-offers/${offer?.id}/draft`, payload: { asNew: true } })
      assert.equal(draft.statusCode, 200)
      const url = `/campaigns/${fx.a}/tabletop/location-offers/${offer?.id}/approve`
      const proposal = proposalFor(fx.pc, fx.npc, { name: 'Taverna do Javali Velha' })
      const blocked = await app.inject({ method: 'POST', url, payload: { proposal } })
      assert.equal(blocked.statusCode, 409)
      assert.equal(blocked.json().code, 'similar_name')
      assert.deepEqual(blocked.json().similar, ['Taverna do Javali'])
      const confirmed = await app.inject({ method: 'POST', url, payload: { proposal, confirmSimilar: true } })
      assert.equal(confirmed.statusCode, 201)
    })
    assert.equal(count(fx.path, 'SELECT COUNT(*) AS n FROM tabletops WHERE campaignId = ?', fx.a), 3)
  })

  it('isolamento entre campanhas: a campanha B não vê, não responde e não ativa nada da campanha A', async () => {
    const fx = setup()
    const sim = new SimulatedLocationText()
    const runtime = runtimeFor(fx.appData, sim)
    const db = openDatabase(fx.path)
    let porto = ''
    try {
      setDetectionEnabled(db, fx.a, true)
      porto = (createScenario(db, fx.a, scenario('Porto Velho', 'exterior'), { activate: true }) as { scenario: { id: string } }).scenario.id
    } finally {
      db.close()
    }
    sim.script({ detections: [detection({ locationName: 'Ilha Esquecida' })] })
    await runDetection(runtime, fx.path, fx.a, null, 'Chegam à ilha.')
    const offer = openOffersOf(fx.path, fx.a)[0]
    await withApp(fx, sim, async (app) => {
      const seen = await app.inject({ method: 'GET', url: `/campaigns/${fx.b}/tabletop/location-suggestions` })
      assert.equal(seen.json().offers.length, 0)
      const foreignReject = await app.inject({ method: 'POST', url: `/campaigns/${fx.b}/tabletop/location-offers/${offer?.id}/reject` })
      assert.equal(foreignReject.statusCode, 404)
      const foreignReturn = await app.inject({ method: 'POST', url: `/campaigns/${fx.b}/tabletop/location-offers/${offer?.id}/return` })
      assert.equal(foreignReturn.statusCode, 404)
      const foreignApprove = await app.inject({ method: 'POST', url: `/campaigns/${fx.b}/tabletop/location-offers/${offer?.id}/approve`, payload: { proposal: proposalFor(fx.pc, fx.npc) } })
      assert.equal(foreignApprove.statusCode, 404)
      const foreignScenario = await app.inject({ method: 'GET', url: `/campaigns/${fx.b}/tabletop/scenarios/${porto}` })
      assert.equal(foreignScenario.statusCode, 404)
      const foreignDraft = await app.inject({ method: 'POST', url: `/campaigns/${fx.b}/tabletop/location-offers/${offer?.id}/draft`, payload: {} })
      assert.equal(foreignDraft.statusCode, 404)
    })
    assert.equal(openOffersOf(fx.path, fx.a).length, 1, 'a sugestão da campanha A segue aberta')
    assert.equal(openOffersOf(fx.path, fx.b).length, 0)
  })

  it('persistência: sugestões, tracker e cenários continuam depois de reiniciar o servidor', async () => {
    const fx = setup()
    const sim = new SimulatedLocationText()
    const runtime = runtimeFor(fx.appData, sim)
    const db = openDatabase(fx.path)
    try {
      setDetectionEnabled(db, fx.a, true)
    } finally {
      db.close()
    }
    sim.script({ detections: [detection({ locationName: 'Torre do Sino' })] })
    await runDetection(runtime, fx.path, fx.a, null, 'Sobem a torre.')
    const before = openOffersOf(fx.path, fx.a).map((o) => o.id)
    // "Reinício": novo processo (novo app e nova conexão), sem nenhum estado em memória reaproveitado.
    const restarted = new SimulatedLocationText()
    await withApp(fx, restarted, async (app) => {
      const res = await app.inject({ method: 'GET', url: `/campaigns/${fx.a}/tabletop/location-suggestions` })
      assert.equal(res.statusCode, 200)
      assert.equal(res.json().enabled, true)
      assert.deepEqual(res.json().offers.map((o: { id: string }) => o.id), before)
    })
  })

  it('sem Gemini configurada: a detecção não roda e a criação informa indisponível, sem gravar nada', async () => {
    const fx = setup()
    const sim = new SimulatedLocationText()
    const db = openDatabase(fx.path)
    try {
      setDetectionEnabled(db, fx.a, true)
    } finally {
      db.close()
    }
    // Uma sugestão já existe (criada com o simulador). Depois, o app roda SEM provedor de texto.
    sim.script({ detections: [detection({ locationName: 'Praça Seca' })] })
    await runDetection(runtimeFor(fx.appData, sim), fx.path, fx.a, null, 'Entram na praça.')
    const offer = openOffersOf(fx.path, fx.a)[0]
    assert.ok(offer)
    const semProvedor = createNarratorRuntime({ provider: null, environment: { APPDATA: fx.appData } })
    assert.equal((await runDetection(semProvedor, fx.path, fx.a, null, 'Seguem pela praça.')).status, 'no_provider')
    const app = buildApp({ databasePath: fx.path, logger: false, narrator: semProvedor })
    await app.ready()
    try {
      const draft = await app.inject({ method: 'POST', url: `/campaigns/${fx.a}/tabletop/location-offers/${offer.id}/draft`, payload: {} })
      assert.equal(draft.statusCode, 409)
      assert.equal(draft.json().code, 'location_ai_unavailable')
      const status = await app.inject({ method: 'GET', url: `/campaigns/${fx.a}/tabletop/location-suggestions` })
      assert.equal(status.json().available, false)
    } finally {
      await app.close()
    }
    assert.equal(openOffersOf(fx.path, fx.a)[0]?.status, 'pending', 'a sugestão continua pendente, sem rascunho')
    assert.equal(count(fx.path, 'SELECT COUNT(*) AS n FROM tabletops WHERE campaignId = ?', fx.a), 0)
  })

  it('falha do modelo: resposta ilegível não cria proposta nem altera o cenário ativo', async () => {
    const fx = setup()
    const sim = new SimulatedLocationText()
    const runtime = runtimeFor(fx.appData, sim)
    const db = openDatabase(fx.path)
    try {
      setDetectionEnabled(db, fx.a, true)
    } finally {
      db.close()
    }
    sim.script({ detections: ['texto solto sem objeto'] })
    const outcome = await runDetection(runtime, fx.path, fx.a, null, 'Algo acontece.')
    assert.equal(outcome.status, 'failed')
    assert.equal(count(fx.path, 'SELECT COUNT(*) AS n FROM tabletop_location_offers WHERE campaignId = ?', fx.a), 0)
  })

  it('migração 0016 pendente: as rotas respondem 409 com código próprio e nada é alterado', async () => {
    const fx = setup(15)
    const sim = new SimulatedLocationText()
    await withApp(fx, sim, async (app) => {
      const get = await app.inject({ method: 'GET', url: `/campaigns/${fx.a}/tabletop/location-suggestions` })
      assert.equal(get.statusCode, 409)
      assert.equal(get.json().code, 'location_migration_pending')
      const put = await app.inject({ method: 'PUT', url: `/campaigns/${fx.a}/tabletop/location-suggestions`, payload: { enabled: true } })
      assert.equal(put.statusCode, 409)
    })
  })

  it('nenhum caminho das sugestões chama a API de imagem', () => {
    const files = ['locationAi.ts', 'locationDetection.ts', 'locationSuggestionRoutes.ts', '../db/locationSuggestions.ts']
    for (const file of files) {
      const source = readFileSync(fileURLToPath(new URL(`./${file}`, import.meta.url)), 'utf8')
      assert.equal(/imageAi|geminiImage|generationRoutes|imageRoutes/.test(source), false, `${file} não pode depender da IA de imagem`)
    }
  })
})

function scenario(name: string, environment: 'interior' | 'exterior') {
  return {
    name,
    description: '',
    narrativeLocation: '',
    environment,
    preset: environment === 'interior' ? 'masmorra' : 'campo',
    cols: 12,
    rows: 10,
    metersPerCell: 1.5,
    diagonalRule: 'uniform' as const,
  }
}

function openOffersOf(path: string, campaignId: string) {
  const db = openDatabase(path)
  try {
    return openOffers(db, campaignId)
  } finally {
    db.close()
  }
}

function openScenarioId(path: string, campaignId: string): string {
  const db = openDatabase(path)
  try {
    return String((db.prepare('SELECT id FROM tabletops WHERE campaignId = ?').get(campaignId) as unknown as { id: string }).id)
  } finally {
    db.close()
  }
}

// Rascunho pelo serviço (sem HTTP): garante que o modelo é chamado com o papel de proposta.
describe('Rascunho direto pelo serviço', () => {
  it('draftOffer chama o provedor de proposta e não cria cenário', async () => {
    const fx = setup()
    const sim = new SimulatedLocationText()
    const runtime = runtimeFor(fx.appData, sim)
    const db = openDatabase(fx.path)
    try {
      setDetectionEnabled(db, fx.a, true)
    } finally {
      db.close()
    }
    sim.script({ detections: [detection({ locationName: 'Moinho' })] })
    await runDetection(runtime, fx.path, fx.a, null, 'Vão ao moinho.')
    const offer = openOffersOf(fx.path, fx.a)[0]
    sim.script({ proposals: [proposalFor(fx.pc, fx.npc, { name: 'Moinho' })] })
    const outcome = await draftOffer(runtime, fx.path, fx.a, offer?.id ?? '', false)
    assert.equal(outcome.status, 'drafted')
    if (outcome.status === 'drafted') assert.equal(outcome.proposal.name, 'Moinho')
    assert.equal(sim.calls.at(-1), 'proposal')
    assert.equal(count(fx.path, 'SELECT COUNT(*) AS n FROM tabletops WHERE campaignId = ?', fx.a), 0)
  })
})
