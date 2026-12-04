// Estalagem de ponta a ponta (servidor é a autoridade): porta, balcão e escada gravados como terreno estruturado;
// a entrada alcança o balcão; a pessoa descrita atrás do balcão não aparece na porta; avisos não bloqueiam a aprovação,
// erros estruturais bloqueiam; a pré-visualização não grava nada. Ambiente temporário; nenhuma chamada externa.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { rmSync } from 'node:fs'
import { after, describe, it } from 'node:test'
import { buildApp } from '../app.js'
import { createCampaign } from '../db/campaignRepository.js'
import { openDatabase, MAIN_DATABASE_PATH } from '../db/connection.js'
import { migrations, runMigrations } from '../db/migrations.js'
import { applyDetection, setDetectionEnabled, openOffers, type DetectedLocation } from '../db/locationSuggestions.js'
import { createScenario } from '../db/tabletopScenarios.js'
import { createTestSandbox } from '../db/writeGuard.js'
import { createNarratorRuntime } from '../narrativeTurnRoutes.js'
import type { FeatureKind, ProposalFeature } from './locationAi.js'

const tempDir = createTestSandbox('realm-tabletop-estalagem-')
after(() => rmSync(tempDir, { recursive: true, force: true }))
let counter = 0
const NOW = '2026-11-24T21:00:00.000Z'

const f = (kind: FeatureKind, x: number, y: number, label = ''): ProposalFeature => ({ kind, x, y, label })

// 10 x 8: paredes na borda, porta ao sul (4,7), balcão em L à esquerda, escada no canto nordeste, mesas no salão.
function estalagemFeatures(): ProposalFeature[] {
  const out: ProposalFeature[] = []
  for (let x = 0; x < 10; x += 1) {
    // Norte: parede, com a janela no lugar da casa (5,0). Sul: parede, com a porta em (4,7).
    if (x !== 5) out.push(f('wall', x, 0))
    if (x !== 4) out.push(f('wall', x, 7))
    else out.push(f('door', x, 7))
  }
  for (let y = 1; y < 7; y += 1) out.push(f('wall', 0, y), f('wall', 9, y))
  out.push(f('window', 5, 0, 'Janela'), f('bar', 1, 2), f('bar', 2, 2), f('bar', 2, 3), f('stairs', 8, 1), f('decor', 4, 4, 'Tapete'), f('table', 5, 5), f('table', 7, 5))
  return out
}

function setup(): { path: string; campaign: string; app: ReturnType<typeof buildApp>; lia: string; brenn: string; offer: string } {
  counter += 1
  const path = join(tempDir, `estalagem-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH)
  const db = openDatabase(path)
  runMigrations(db, migrations)
  const campaign = createCampaign(db, { name: 'Estalagem', description: null }).id
  const acampamento = createScenario(db, campaign, { name: 'Acampamento', description: '', narrativeLocation: '', environment: 'exterior', preset: 'campo', cols: 12, rows: 10, metersPerCell: 1.5, diagonalRule: 'uniform' }, { activate: true }, NOW)
  assert.equal(acampamento.status, 'created')
  const lia = randomUUID()
  const brenn = randomUUID()
  for (const [id, name, kind] of [[lia, 'Lia', 'player'], [brenn, 'Brenn', 'npc']] as const) {
    db.prepare('INSERT INTO tabletop_characters (id, campaignId, name, kind, color, icon, npcCardId, speed, createdAt, updatedAt) VALUES (?, ?, ?, ?, NULL, ?, NULL, NULL, ?, ?)').run(id, campaign, name, kind, '◆', NOW, NOW)
  }
  setDetectionEnabled(db, campaign, true, NOW)
  // Narração que descreve exatamente os elementos do desenho do teste (porta, balcão, escada, mesas e janela): assim a
  // checagem de fidelidade à narração não acusa nada e o teste continua medindo rota e geometria.
  const NARRACAO_ESTALAGEM = 'A Estalagem da Gralha Dourada tem a porta ao sul, um balcão de carvalho à esquerda da porta, uma escada no canto nordeste, mesas e uma janela ao norte.'
  const detected: DetectedLocation = { turnId: null, name: 'Estalagem da Gralha Dourada', narrativeLocation: 'Vila', environment: 'interior', reason: 'x', excerpt: NARRACAO_ESTALAGEM, matchScenarioId: null }
  const outcome = applyDetection(db, campaign, detected, [], acampamento.status === 'created' ? acampamento.scenario.id : null, NOW)
  assert.equal(outcome.status, 'offered')
  const offer = outcome.status === 'offered' ? outcome.offer.id : ''
  db.close()
  const runtime = createNarratorRuntime({ provider: null, environment: { APPDATA: join(tempDir, `appdata-${counter}`) } })
  const app = buildApp({ databasePath: path, logger: false, narrator: runtime })
  return { path, campaign, app, lia, brenn, offer }
}

const proposal = (lia: string, brenn: string, over: Record<string, unknown> = {}) => ({
  name: 'Estalagem da Gralha Dourada',
  description: 'Salão de madeira escura com balcão de carvalho à esquerda e escada no canto.',
  narrativeLocation: 'Vila Brume',
  environment: 'interior',
  preset: 'vazio',
  cols: 10,
  rows: 8,
  metersPerCell: 1.5,
  diagonalRule: 'uniform',
  features: estalagemFeatures(),
  placements: [
    { characterId: lia, x: 2, y: 1, mode: 'move', reference: { relation: 'behind', target: 'bar', confidence: 'confirmed', text: 'atrás do balcão' } },
    { characterId: brenn, x: 2, y: 6, mode: 'move', reference: { relation: 'left_of_entrance', target: 'door', confidence: 'confirmed', text: 'à esquerda da entrada' } },
  ],
  narrativeElements: ['door', 'bar', 'stairs'],
  visualPrompt: 'Salão de estalagem, balcão de carvalho à esquerda, escada ao fundo.',
  ...over,
})

describe('Estalagem: porta, balcão e escada', () => {
  it('a pré-visualização mostra o desenho validado sem gravar nada', async () => {
    const s = setup()
    try {
      const before = await countRows(s.path)
      const res = await s.app.inject({ method: 'POST', url: `/campaigns/${s.campaign}/tabletop/location-offers/${s.offer}/check`, payload: { proposal: proposal(s.lia, s.brenn) } })
      assert.equal(res.statusCode, 200)
      assert.equal(res.json().ok, true)
      assert.deepEqual(res.json().layout.notices.filter((n: { severity: string }) => n.severity === 'aviso'), [], 'sem avisos: a entrada alcança o balcão e a escada')
      assert.deepEqual(await countRows(s.path), before, 'a pré-visualização não grava nada')
    } finally {
      await s.app.close()
    }
  })

  it('o personagem descrito atrás do balcão NÃO aparece na porta: a pré-visualização avisa e a aprovação informa', async () => {
    const s = setup()
    try {
      const wrong = proposal(s.lia, s.brenn, {
        placements: [
          { characterId: s.lia, x: 2, y: 1, mode: 'move', reference: { relation: 'behind', target: 'bar', confidence: 'confirmed', text: 'atrás do balcão' } },
          { characterId: s.brenn, x: 4, y: 7, mode: 'move', reference: { relation: 'behind', target: 'bar', confidence: 'confirmed', text: 'atrás do balcão' } },
        ],
      })
      const check = await s.app.inject({ method: 'POST', url: `/campaigns/${s.campaign}/tabletop/location-offers/${s.offer}/check`, payload: { proposal: wrong } })
      assert.ok(check.json().layout.notices.some((n: { code: string }) => n.code === 'posicao-incoerente'), 'a porta não é atrás do balcão')
      const approve = await s.app.inject({ method: 'POST', url: `/campaigns/${s.campaign}/tabletop/location-offers/${s.offer}/approve`, payload: { proposal: wrong, activate: true } })
      assert.equal(approve.statusCode, 201, 'aviso não bloqueia: o usuário decide')
      assert.ok(approve.json().layout.notices.some((n: { code: string }) => n.code === 'posicao-incoerente'), 'o aviso também vem junto da aprovação')
    } finally {
      await s.app.close()
    }
  })

  it('aprovação grava porta, balcão e escada como terreno estruturado, e a entrada alcança o balcão', async () => {
    const s = setup()
    try {
      const approve = await s.app.inject({ method: 'POST', url: `/campaigns/${s.campaign}/tabletop/location-offers/${s.offer}/approve`, payload: { proposal: proposal(s.lia, s.brenn), activate: true } })
      assert.equal(approve.statusCode, 201, approve.body)
      const scenarioId = approve.json().scenario.id as string
      const db = openDatabase(s.path)
      try {
        const cell = (x: number, y: number) => db.prepare('SELECT terrain, walkable, label FROM tabletop_cells WHERE scenarioId = ? AND x = ? AND y = ?').get(scenarioId, x, y) as unknown as { terrain: string; walkable: number; label: string } | undefined
        assert.deepEqual({ ...cell(1, 2) }, { terrain: 'obstacle', walkable: 0, label: 'Balcão' }, 'balcão é obstáculo físico')
        assert.deepEqual({ ...cell(8, 1) }, { terrain: 'normal', walkable: 1, label: 'Escada' }, 'escada é transitável, sem propriedade inventada')
        assert.deepEqual({ ...cell(4, 7) }, { terrain: 'normal', walkable: 1, label: 'Porta' }, 'porta é a entrada transitável')
        assert.deepEqual({ ...cell(4, 4) }, { terrain: 'normal', walkable: 1, label: 'Tapete' }, 'decoração não bloqueia a passagem')
        assert.deepEqual({ ...cell(5, 0) }, { terrain: 'wall', walkable: 0, label: 'Janela' }, 'janela é parede com rótulo, transparente à visão')
      } finally {
        db.close()
      }
      assert.deepEqual(approve.json().layout.notices.filter((n: { severity: string }) => n.severity === 'aviso'), [], 'a entrada alcança o balcão e a escada: nenhum aviso')
      const after = await s.app.inject({ method: 'GET', url: `/campaigns/${s.campaign}/tabletop/scenarios/${scenarioId}` })
      assert.equal(after.json().scenario.tokenCount, 2, 'as duas pessoas estão no cenário novo')
    } finally {
      await s.app.close()
    }
  })

  it('erro estrutural bloqueia: casa fora do mapa é recusada na pré-visualização e na aprovação, sem gravar', async () => {
    const s = setup()
    try {
      const broken = proposal(s.lia, s.brenn, { features: [...estalagemFeatures(), f('bar', 99, 99)] })
      const check = await s.app.inject({ method: 'POST', url: `/campaigns/${s.campaign}/tabletop/location-offers/${s.offer}/check`, payload: { proposal: broken } })
      assert.equal(check.json().ok, false)
      const before = await countRows(s.path)
      const approve = await s.app.inject({ method: 'POST', url: `/campaigns/${s.campaign}/tabletop/location-offers/${s.offer}/approve`, payload: { proposal: broken, activate: true } })
      assert.equal(approve.statusCode, 422)
      assert.deepEqual(await countRows(s.path), before, 'nada foi gravado')
      const db = openDatabase(s.path)
      try {
        assert.equal(openOffers(db, s.campaign).length, 1, 'a proposta segue aberta para correção')
      } finally {
        db.close()
      }
    } finally {
      await s.app.close()
    }
  })
})

// Contagens das tabelas de dados da campanha, para provar que uma operação não gravou nada.
async function countRows(path: string): Promise<string> {
  const db = openDatabase(path)
  try {
    return JSON.stringify(['tabletops', 'tabletop_tokens', 'tabletop_cells', 'tabletop_characters', 'tabletop_location_offers'].map((t) => [t, (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as unknown as { n: number }).n]))
  } finally {
    db.close()
  }
}
