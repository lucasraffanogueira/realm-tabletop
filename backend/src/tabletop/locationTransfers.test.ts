// Transferências de personagens: uma presença ATUAL por personagem; nenhuma cópia simultânea; mover transfere a MESMA
// presença (identidade e histórico preservados); quem não se desloca não é tocado; nada muda sem aprovação; recusa não
// altera dados; biblioteca não duplica cenário. Tudo em pasta temporária; nenhum banco real é aberto.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { rmSync } from 'node:fs'
import { after, describe, it } from 'node:test'
import { createCampaign } from '../db/campaignRepository.js'
import { openDatabase, MAIN_DATABASE_PATH } from '../db/connection.js'
import { migrations, runMigrations } from '../db/migrations.js'
import { applyDetection, createFromProposal, offerById, openOffers, rejectOffer, setDetectionEnabled, type DetectedLocation } from '../db/locationSuggestions.js'
import { createToken, presencesOfCharacter } from '../db/tabletopRepository.js'
import { createScenario, travelCharacter } from '../db/tabletopScenarios.js'
import { createTestSandbox } from '../db/writeGuard.js'
import { validateProposal, type ScenarioProposal } from './locationAi.js'

type Db = ReturnType<typeof openDatabase>
const tempDir = createTestSandbox('realm-tabletop-transfers-')
after(() => rmSync(tempDir, { recursive: true, force: true }))
let counter = 0
const NOW = '2026-11-24T20:00:00.000Z'

function freshDb(): { db: Db; campaign: string; path: string } {
  counter += 1
  const path = join(tempDir, `transfers-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH)
  const db = openDatabase(path)
  runMigrations(db, migrations)
  const campaign = createCampaign(db, { name: 'Campanha de transferências', description: null }).id
  return { db, campaign, path }
}

function character(db: Db, campaign: string, name: string, kind: 'player' | 'npc'): string {
  const id = randomUUID()
  db.prepare('INSERT INTO tabletop_characters (id, campaignId, name, kind, color, icon, npcCardId, speed, createdAt, updatedAt) VALUES (?, ?, ?, ?, NULL, ?, NULL, NULL, ?, ?)').run(id, campaign, name, kind, '◆', NOW, NOW)
  return id
}

function presence(db: Db, scenarioId: string, characterId: string, x: number, y: number): string {
  const id = randomUUID()
  db.prepare('INSERT INTO tabletop_tokens (id, scenarioId, characterId, x, y, version, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, 1, ?, ?)').run(id, scenarioId, characterId, x, y, NOW, NOW)
  return id
}

const scenarioInput = (name: string, environment: 'interior' | 'exterior' = 'interior') => ({
  name,
  description: '',
  narrativeLocation: '',
  environment,
  preset: environment === 'interior' ? 'masmorra' : 'campo',
  cols: 12,
  rows: 10,
  metersPerCell: 1.5,
  diagonalRule: 'uniform' as const,
})

function newScenario(db: Db, campaign: string, name: string, activate: boolean): string {
  const result = createScenario(db, campaign, scenarioInput(name), { activate }, NOW)
  assert.equal(result.status, 'created')
  return result.status === 'created' ? result.scenario.id : ''
}

const detected = (name: string): DetectedLocation => ({ turnId: null, name, narrativeLocation: 'Vila', environment: 'interior', reason: 'x', excerpt: 'y', matchScenarioId: null })

function openOffer(db: Db, campaign: string, name: string, activeId: string | null): string {
  const outcome = applyDetection(db, campaign, detected(name), [], activeId, NOW)
  assert.equal(outcome.status, 'offered')
  return outcome.status === 'offered' ? outcome.offer.id : ''
}

const proposal = (name: string, placements: ScenarioProposal['placements']): ScenarioProposal => ({
  name,
  description: 'Local de teste.',
  narrativeLocation: 'Vila',
  environment: 'interior',
  preset: 'masmorra',
  cols: 12,
  rows: 10,
  metersPerCell: 1.5,
  diagonalRule: 'uniform',
  features: [{ kind: 'wall', x: 2, y: 2, label: '' }],
  placements,
  narrativeElements: [],
  visualPrompt: '',
  newCharacters: [],
})

// Estado completo das presenças da campanha (ids, cenário e casa), para provar que nada mudou.
function presenceRows(db: Db, campaign: string): string {
  return JSON.stringify(db.prepare('SELECT p.id, p.scenarioId, p.characterId, p.x, p.y, p.version FROM tabletop_tokens p JOIN tabletop_characters c ON c.id = p.characterId WHERE c.campaignId = ? ORDER BY p.id').all(campaign))
}

// Dados da campanha que uma recusa NÃO pode alterar (tudo, exceto a própria sugestão).
function dataSnapshot(db: Db, campaign: string): string {
  const q = (sql: string) => JSON.stringify(db.prepare(sql).all(campaign))
  return [
    q('SELECT * FROM tabletops WHERE campaignId = ? ORDER BY id'),
    q('SELECT p.* FROM tabletop_tokens p JOIN tabletops t ON t.id = p.scenarioId WHERE t.campaignId = ? ORDER BY p.id'),
    q('SELECT c.* FROM tabletop_cells c JOIN tabletops t ON t.id = c.scenarioId WHERE t.campaignId = ? ORDER BY c.scenarioId, c.x, c.y'),
    q('SELECT * FROM tabletop_characters WHERE campaignId = ? ORDER BY id'),
    q('SELECT * FROM tabletop_campaign_visual WHERE campaignId = ? ORDER BY campaignId'),
    q('SELECT * FROM tabletop_location_tracker WHERE campaignId = ?'),
  ].join('\n')
}

describe('Uma presença atual por personagem: nenhuma cópia simultânea', () => {
  it('aprovar colocar um personagem que já está em outro cenário TRANSFERE a presença (mesmo id), sem criar cópia', () => {
    const { db, campaign } = freshDb()
    try {
      const acampamento = newScenario(db, campaign, 'Acampamento', true)
      const lia = character(db, campaign, 'Lia', 'player')
      const liaPresence = presence(db, acampamento, lia, 2, 3)
      const identityBefore = JSON.stringify(db.prepare('SELECT * FROM tabletop_characters WHERE id = ?').get(lia))
      const offerId = openOffer(db, campaign, 'Taverna', acampamento)
      const result = createFromProposal(db, campaign, offerId, proposal('Taverna', [{ characterId: lia, x: 1, y: 1, mode: 'move', reference: null }]), true, NOW)
      assert.equal(result.status, 'created')
      const taverna = result.status === 'created' ? result.scenario.id : ''
      const after = presencesOfCharacter(db, campaign, lia)
      assert.equal(after.length, 1, 'uma única presença atual')
      assert.equal(after[0]?.id, liaPresence, 'a presença é a mesma (histórico preservado)')
      assert.equal(after[0]?.scenarioId, taverna)
      assert.equal(JSON.stringify(db.prepare('SELECT * FROM tabletop_characters WHERE id = ?').get(lia)), identityBefore, 'identidade do personagem não muda')
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM tabletop_tokens WHERE scenarioId = ? AND characterId = ?').get(acampamento, lia) as unknown as { n: number }).n, 0, 'saiu do Acampamento')
      const visits = db.prepare('SELECT COUNT(*) AS n FROM tabletop_scenario_visits WHERE campaignId = ? AND scenarioId = ?').get(campaign, taverna) as unknown as { n: number }
      assert.ok(Number(visits.n) >= 1, 'a chegada fica registrada no histórico do cenário')
    } finally {
      db.close()
    }
  })

  it('leaveBehind (deixar uma cópia) é recusado para QUALQUER personagem; a transferência preserva a presença', () => {
    const { db, campaign } = freshDb()
    try {
      const acampamento = newScenario(db, campaign, 'Acampamento', true)
      const taverna = newScenario(db, campaign, 'Taverna', false)
      const brenn = character(db, campaign, 'Brenn', 'npc')
      const brennPresence = presence(db, acampamento, brenn, 6, 4)
      const before = presenceRows(db, campaign)
      const copy = travelCharacter(db, campaign, { characterId: brenn, toScenarioId: taverna, x: 1, y: 1, leaveBehind: true, activate: false }, NOW)
      assert.equal(copy.status, 'no_simultaneous_copies')
      assert.equal(presenceRows(db, campaign), before, 'nada mudou com a tentativa de cópia')
      const moved = travelCharacter(db, campaign, { characterId: brenn, toScenarioId: taverna, x: 1, y: 1, leaveBehind: false, activate: false }, NOW)
      assert.equal(moved.status, 'traveled')
      const after = presencesOfCharacter(db, campaign, brenn)
      assert.equal(after.length, 1)
      assert.equal(after[0]?.id, brennPresence, 'mesma presença')
      assert.equal(after[0]?.scenarioId, taverna)
    } finally {
      db.close()
    }
  })

  it('colocar no cenário ativo um personagem que está em outro cenário é recusado (protagonista e NPC)', () => {
    const { db, campaign } = freshDb()
    try {
      const acampamento = newScenario(db, campaign, 'Acampamento', true)
      const taverna = newScenario(db, campaign, 'Taverna', false)
      const lia = character(db, campaign, 'Lia', 'player')
      presence(db, taverna, lia, 2, 3)
      const denied = createToken(db, campaign, { name: 'Lia', kind: 'player', x: 4, y: 4, color: null, icon: '◆', npcCardId: null, characterId: lia }, NOW)
      assert.equal(denied.status, 'character_elsewhere', 'Lia já está na taverna: não ganha segunda presença')
      const brenn = character(db, campaign, 'Brenn', 'npc')
      presence(db, taverna, brenn, 6, 4)
      const deniedNpc = createToken(db, campaign, { name: 'Brenn', kind: 'npc', x: 5, y: 5, color: null, icon: '◆', npcCardId: null, characterId: brenn }, NOW)
      assert.equal(deniedNpc.status, 'character_elsewhere', 'NPC também não tem cópia simultânea')
      assert.equal(presencesOfCharacter(db, campaign, lia).length, 1)
      assert.equal(presencesOfCharacter(db, campaign, brenn).length, 1)
      void acampamento
    } finally {
      db.close()
    }
  })
})

describe('Quem não se desloca não é tocado', () => {
  it('um NPC que não foi escolhido continua onde está, com a mesma presença e as mesmas coordenadas', () => {
    const { db, campaign } = freshDb()
    try {
      const acampamento = newScenario(db, campaign, 'Acampamento', true)
      const brenn = character(db, campaign, 'Brenn', 'npc')
      const brennPresence = presence(db, acampamento, brenn, 6, 4)
      const offerId = openOffer(db, campaign, 'Taverna', acampamento)
      const result = createFromProposal(db, campaign, offerId, proposal('Taverna', []), true, NOW)
      assert.equal(result.status, 'created')
      const after = presencesOfCharacter(db, campaign, brenn)
      assert.equal(after.length, 1, 'continua em um único lugar')
      assert.equal(after[0]?.id, brennPresence)
      assert.equal(after[0]?.scenarioId, acampamento, 'não foi teletransportada')
      assert.equal(after[0]?.x, 6)
      assert.equal(after[0]?.y, 4)
    } finally {
      db.close()
    }
  })

  it('criar o cenário sem marcar ninguém não altera nenhuma presença', () => {
    const { db, campaign } = freshDb()
    try {
      const acampamento = newScenario(db, campaign, 'Acampamento', true)
      const lia = character(db, campaign, 'Lia', 'player')
      const brenn = character(db, campaign, 'Brenn', 'npc')
      presence(db, acampamento, lia, 2, 3)
      presence(db, acampamento, brenn, 6, 4)
      const before = presenceRows(db, campaign)
      const offerId = openOffer(db, campaign, 'Taverna', acampamento)
      const result = createFromProposal(db, campaign, offerId, proposal('Taverna', []), true, NOW)
      assert.equal(result.status, 'created')
      assert.equal(presenceRows(db, campaign), before, 'criar o cenário, por si só, não move ninguém')
    } finally {
      db.close()
    }
  })

  it('aprovar só o NPC não toca no protagonista, que continua no cenário anterior', () => {
    const { db, campaign } = freshDb()
    try {
      const acampamento = newScenario(db, campaign, 'Acampamento', true)
      const lia = character(db, campaign, 'Lia', 'player')
      const brenn = character(db, campaign, 'Brenn', 'npc')
      const liaPresence = presence(db, acampamento, lia, 2, 3)
      presence(db, acampamento, brenn, 6, 4)
      const offerId = openOffer(db, campaign, 'Taverna', acampamento)
      createFromProposal(db, campaign, offerId, proposal('Taverna', [{ characterId: brenn, x: 5, y: 5, mode: 'move', reference: null }]), true, NOW)
      const liaNow = presencesOfCharacter(db, campaign, lia)
      assert.equal(liaNow.length, 1)
      assert.equal(liaNow[0]?.id, liaPresence)
      assert.equal(liaNow[0]?.scenarioId, acampamento)
      assert.equal(liaNow[0]?.x, 2)
    } finally {
      db.close()
    }
  })
})

describe('Validação, aprovação explícita e recusa', () => {
  it('a aprovação aceita só o modo "move": "add" (cópia) é recusado', () => {
    const ctx = { characterIds: new Set(['p1']), existingNames: [] }
    const base = { name: 'X', environment: 'interior', preset: 'vazio', cols: 12, rows: 10, metersPerCell: 1.5, diagonalRule: 'uniform', features: [] }
    const copia = validateProposal({ ...base, placements: [{ characterId: 'p1', x: 1, y: 1, mode: 'add' }] }, ctx)
    assert.equal(copia.ok, false, 'cópia simultânea não existe')
    const semModo = validateProposal({ ...base, placements: [{ characterId: 'p1', x: 1, y: 1 }] }, ctx)
    assert.equal(semModo.ok, false, 'sem escolha explícita, nada é aplicado')
    const comMove = validateProposal({ ...base, placements: [{ characterId: 'p1', x: 1, y: 1, mode: 'move' }] }, ctx)
    assert.equal(comMove.ok, true)
  })

  it('recusar uma proposta não altera nenhum dado da campanha (só a própria sugestão)', () => {
    const { db, campaign } = freshDb()
    try {
      const acampamento = newScenario(db, campaign, 'Acampamento', true)
      const lia = character(db, campaign, 'Lia', 'player')
      presence(db, acampamento, lia, 2, 3)
      setDetectionEnabled(db, campaign, true, NOW)
      const offerId = openOffer(db, campaign, 'Taverna', acampamento)
      const before = dataSnapshot(db, campaign)
      const result = rejectOffer(db, campaign, offerId, NOW)
      assert.equal(result.status, 'rejected')
      assert.equal(dataSnapshot(db, campaign), before, 'cenários, presenças, células, personagens e rastreador ficaram iguais')
      assert.equal(openOffers(db, campaign).length, 0)
    } finally {
      db.close()
    }
  })

  it('o local que já existe não vira duplicata: a biblioteca devolve o cenário existente, sem criar outro', () => {
    const { db, campaign } = freshDb()
    try {
      const acampamento = newScenario(db, campaign, 'Acampamento', true)
      const taverna = newScenario(db, campaign, 'Taverna do Javali', false)
      const outcome = applyDetection(db, campaign, { ...detected('Taverna do Javali Velha'), matchScenarioId: null }, [
        { id: acampamento, name: 'Acampamento', narrativeLocation: '' },
        { id: taverna, name: 'Taverna do Javali', narrativeLocation: '' },
      ], acampamento, NOW)
      assert.equal(outcome.status, 'offered')
      assert.equal(outcome.status === 'offered' ? outcome.offer.kind : '', 'return')
      assert.equal(outcome.status === 'offered' ? outcome.offer.scenarioId : '', taverna)
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM tabletops WHERE campaignId = ?').get(campaign) as unknown as { n: number }).n, 2, 'nenhum cenário novo foi criado')
    } finally {
      db.close()
    }
  })
})
