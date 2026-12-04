// Presença na cena atual: a narração continua no mesmo local e a IA (aqui, um dublê) diz quem entrou. Quem não está no mapa
// entra no cenário ativo (casa ocupada ou bloqueada vai para a vizinha livre); figurantes viram personagens com aparência;
// quem já está no mapa não é duplicado; quem fica sem imagem aparece como token pendente. Tudo em pasta temporária.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { rmSync } from 'node:fs'
import { after, describe, it } from 'node:test'
import { createCampaign } from '../db/campaignRepository.js'
import { openDatabase, MAIN_DATABASE_PATH } from '../db/connection.js'
import { migrations, runMigrations } from '../db/migrations.js'
import { pendingTokensOf } from '../db/locationSuggestions.js'
import { createScenario } from '../db/tabletopScenarios.js'
import { createTestSandbox } from '../db/writeGuard.js'
import { runPresence, type LocationTextProvider } from './locationDetection.js'
import { readPresence } from './scenePresence.js'

const tempDir = createTestSandbox('realm-tabletop-presence-')
after(() => rmSync(tempDir, { recursive: true, force: true }))
let counter = 0
const NOW = '2026-11-25T23:00:00.000Z'

function setup(): { path: string; campaign: string; scenario: string; card: string; hero: string } {
  counter += 1
  const path = join(tempDir, `presence-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH)
  const db = openDatabase(path)
  try {
    runMigrations(db, migrations)
    const campaign = createCampaign(db, { name: 'Campanha presença', description: null }).id
    const created = createScenario(db, campaign, { name: 'Clareira', description: '', narrativeLocation: '', environment: 'exterior', preset: 'vazio', cols: 10, rows: 10, metersPerCell: 1.5, diagonalRule: 'uniform' }, { activate: true }, NOW)
    assert.equal(created.status, 'created')
    const scenario = created.status === 'created' ? created.scenario.id : ''
    const card = randomUUID()
    db.prepare("INSERT INTO npc_cards (id, campaignId, name, color, sortOrder, archivedAt, version, createdAt, updatedAt) VALUES (?, ?, 'Aelindwe Silaren', '#6FCF97', 0, NULL, 1, ?, ?)").run(card, campaign, NOW, NOW)
    const hero = randomUUID()
    db.prepare("INSERT INTO tabletop_characters (id, campaignId, name, kind, color, icon, npcCardId, speed, createdAt, updatedAt) VALUES (?, ?, 'Rafarum', 'player', NULL, '', NULL, NULL, ?, ?)").run(hero, campaign, NOW, NOW)
    db.prepare('INSERT INTO tabletop_tokens (id, scenarioId, characterId, x, y, version, createdAt, updatedAt) VALUES (?, ?, ?, 5, 5, 1, ?, ?)').run(randomUUID(), scenario, hero, NOW, NOW)
    return { path, campaign, scenario, card, hero }
  } finally {
    db.close()
  }
}

const provider = (reply: unknown): LocationTextProvider => ({ label: 'dublê', generate: async () => ({ ok: true, text: JSON.stringify(reply) }) })

function tokensIn(path: string, scenario: string): Array<{ name: string; x: number; y: number; tokenPending: number }> {
  const db = openDatabase(path)
  try {
    return db
      .prepare('SELECT c.name, p.x, p.y, c.tokenPending FROM tabletop_tokens p JOIN tabletop_characters c ON c.id = p.characterId WHERE p.scenarioId = ? ORDER BY c.name')
      .all(scenario) as unknown as Array<{ name: string; x: number; y: number; tokenPending: number }>
  } finally {
    db.close()
  }
}

describe('presença na cena atual (mesmo local)', () => {
  it('a NPC da ficha e um lobo novo entram no mapa; a casa ocupada vai para a vizinha livre; o protagonista não é duplicado', async () => {
    const { path, campaign, scenario, card, hero } = setup()
    const placed = await runPresence(
      provider({
        present: [
          { characterId: `npc:${card}`, x: 2, y: 2 },
          { characterId: 'new:1', x: 5, y: 5 },
          { characterId: hero, x: 1, y: 1 },
        ],
        newCharacters: [{ id: 'new:1', name: 'Lobo 1', kind: 'enemy', appearance: 'Lobo cinzento de pelagem grossa.' }],
      }),
      path,
      campaign,
      'Aelindwe entra na clareira; um lobo surge ao lado de Rafarum.',
      NOW,
    )
    assert.deepEqual([...placed].sort(), ['Aelindwe Silaren', 'Lobo 1'])
    const rows = tokensIn(path, scenario)
    assert.deepEqual(
      rows.map((r) => r.name),
      ['Aelindwe Silaren', 'Lobo 1', 'Rafarum'],
      'o protagonista continua um só',
    )
    const wolf = rows.find((r) => r.name === 'Lobo 1')
    assert.notDeepEqual([wolf?.x, wolf?.y], [5, 5], 'a casa do protagonista estava ocupada: o lobo foi para a vizinha')
    assert.ok(Math.abs((wolf?.x ?? 0) - 5) <= 1 && Math.abs((wolf?.y ?? 0) - 5) <= 1, 'ao lado de onde a narração pôs')
    const db = openDatabase(path)
    try {
      assert.deepEqual(
        pendingTokensOf(db, campaign).map((p) => p.name),
        ['Aelindwe Silaren', 'Lobo 1'],
        'os dois entram sem imagem: a pergunta dos tokens fica pendente',
      )
    } finally {
      db.close()
    }
  })

  it('ninguém novo na cena: nada muda', async () => {
    const { path, campaign, scenario } = setup()
    const before = tokensIn(path, scenario)
    const placed = await runPresence(provider({ present: [], newCharacters: [] }), path, campaign, 'Rafarum observa a clareira em silêncio.', NOW)
    assert.deepEqual(placed, [])
    assert.deepEqual(tokensIn(path, scenario), before)
  })

  it('a leitura descarta ids desconhecidos, repetidos e figurantes sem posição', () => {
    const reading = readPresence(
      JSON.stringify({
        present: [
          { characterId: 'desconhecido', x: 1, y: 1 },
          { characterId: 'new:1', x: 1, y: 1 },
          { characterId: 'new:1', x: 2, y: 2 },
        ],
        newCharacters: [
          { id: 'new:1', name: 'Guarda', kind: 'npc', appearance: 'tabardo azul' },
          { id: 'new:2', name: 'Sem posição', kind: 'npc', appearance: '' },
        ],
      }),
      new Set<string>(),
    )
    assert.deepEqual(
      reading?.entries.map((e) => e.characterId),
      ['new:1'],
    )
    assert.deepEqual(
      reading?.newCharacters.map((n) => n.name),
      ['Guarda'],
    )
  })
})
