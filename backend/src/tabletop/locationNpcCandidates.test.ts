// Candidatas NPC: uma ficha de NPC sem personagem no Tabletop entra na proposta pelo id "npc:<ficha>". Só a APROVAÇÃO
// cria o personagem (reaproveitando o que já existe para a mesma ficha) e coloca o token no cenário. Fichas arquivadas,
// de outra campanha ou inexistentes são recusadas sem gravar nada. Tudo em pasta temporária; nenhum banco real é aberto.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { rmSync } from 'node:fs'
import { after, describe, it } from 'node:test'
import { createCampaign } from '../db/campaignRepository.js'
import { openDatabase, MAIN_DATABASE_PATH } from '../db/connection.js'
import { migrations, runMigrations } from '../db/migrations.js'
import { applyDetection, createFromProposal, npcCandidatesOf, offerById, placeableCharactersOf, type DetectedLocation } from '../db/locationSuggestions.js'
import { ensureNpcCharacter } from '../db/tabletopRepository.js'
import { tokenPromptFacts } from '../db/tokenImages.js'
import { readProposal } from './locationAi.js'
import { createTestSandbox } from '../db/writeGuard.js'
import type { ScenarioProposal } from './locationAi.js'

type Db = ReturnType<typeof openDatabase>
const tempDir = createTestSandbox('realm-tabletop-npc-candidates-')
const opened: Db[] = []
// No Windows, a pasta só some depois de fechar os bancos abertos pelos testes.
after(() => {
  for (const db of opened) db.close()
  rmSync(tempDir, { recursive: true, force: true })
})
let counter = 0
const NOW = '2026-11-25T10:00:00.000Z'

function freshDb(): { db: Db; campaign: string } {
  counter += 1
  const path = join(tempDir, `npc-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH)
  const db = openDatabase(path)
  opened.push(db)
  runMigrations(db, migrations)
  const campaign = createCampaign(db, { name: 'Campanha NPC', description: null }).id
  return { db, campaign }
}

function npcCard(db: Db, campaign: string, name: string, archived = false): string {
  const id = randomUUID()
  db.prepare("INSERT INTO npc_cards (id, campaignId, name, color, sortOrder, archivedAt, version, createdAt, updatedAt) VALUES (?, ?, ?, '#6FCF97', 0, ?, 1, ?, ?)").run(
    id,
    campaign,
    name,
    archived ? NOW : null,
    NOW,
    NOW,
  )
  return id
}

const detected = (name: string): DetectedLocation => ({ turnId: null, name, narrativeLocation: 'Vila', environment: 'interior', reason: 'x', excerpt: 'y', matchScenarioId: null })

function openOffer(db: Db, campaign: string, name: string): string {
  const outcome = applyDetection(db, campaign, detected(name), [], null, NOW)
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

describe('candidatas NPC (fichas sem personagem no Tabletop)', () => {
  it('ficha sem personagem é candidata; com personagem, ou arquivada, fica de fora', () => {
    const { db, campaign } = freshDb()
    const alaror = npcCard(db, campaign, 'Grand Chancellor Alaror')
    const aelindwe = npcCard(db, campaign, 'Aelindwe Silaren')
    const arquivada = npcCard(db, campaign, 'Fantasma', true)
    // Aelindwe já tem personagem no Tabletop: não é candidata, mas continua na lista de personagens.
    db.prepare('INSERT INTO tabletop_characters (id, campaignId, name, kind, color, icon, npcCardId, speed, createdAt, updatedAt) VALUES (?, ?, ?, ?, NULL, ?, ?, NULL, ?, ?)').run(
      randomUUID(),
      campaign,
      'Aelindwe Silaren',
      'npc',
      '◆',
      aelindwe,
      NOW,
      NOW,
    )
    const candidates = npcCandidatesOf(db, campaign).map((c) => c.id)
    assert.deepEqual(candidates, [`npc:${alaror}`])
    assert.ok(!candidates.includes(`npc:${arquivada}`), 'ficha arquivada não é candidata')
    assert.equal(placeableCharactersOf(db, campaign).filter((c) => c.kind === 'npc').length, 2, 'uma candidata e um personagem existente')
  })

  it('aprovar a proposta com a NPC candidata cria o personagem da ficha e o token no cenário novo', () => {
    const { db, campaign } = freshDb()
    const alaror = npcCard(db, campaign, 'Grand Chancellor Alaror')
    const offerId = openOffer(db, campaign, 'Sala do Conselho')
    const result = createFromProposal(db, campaign, offerId, proposal('Sala do Conselho', [{ characterId: `npc:${alaror}`, x: 4, y: 3, mode: 'move', reference: null }]), true, NOW)
    assert.equal(result.status, 'created')
    const scenarioId = result.status === 'created' ? result.scenario.id : ''
    const character = db.prepare('SELECT id, name, kind FROM tabletop_characters WHERE campaignId = ? AND npcCardId = ?').get(campaign, alaror) as unknown as { id: string; name: string; kind: string }
    assert.equal(character.name, 'Grand Chancellor Alaror')
    assert.equal(character.kind, 'npc')
    const token = db.prepare('SELECT scenarioId, x, y FROM tabletop_tokens WHERE characterId = ?').get(character.id) as unknown as { scenarioId: string; x: number; y: number }
    assert.equal(token.scenarioId, scenarioId, 'o token está no cenário aprovado')
    assert.deepEqual([token.x, token.y], [4, 3], 'na casa proposta')
    assert.deepEqual(npcCandidatesOf(db, campaign), [], 'depois de criada, a ficha deixa de ser candidata')
  })

  it('a mesma ficha em duas propostas usa um único personagem (sem duplicar)', () => {
    const { db, campaign } = freshDb()
    const alaror = npcCard(db, campaign, 'Grand Chancellor Alaror')
    const first = createFromProposal(db, campaign, openOffer(db, campaign, 'Sala A'), proposal('Sala A', [{ characterId: `npc:${alaror}`, x: 1, y: 1, mode: 'move', reference: null }]), false, NOW)
    assert.equal(first.status, 'created')
    const second = createFromProposal(db, campaign, openOffer(db, campaign, 'Sala B'), proposal('Sala B', [{ characterId: `npc:${alaror}`, x: 5, y: 5, mode: 'move', reference: null }]), false, NOW)
    assert.equal(second.status, 'created')
    const rows = db.prepare('SELECT COUNT(*) AS n FROM tabletop_characters WHERE campaignId = ? AND npcCardId = ?').get(campaign, alaror) as unknown as { n: number }
    assert.equal(rows.n, 1, 'um único personagem para a ficha')
  })

  it('ficha arquivada, de outra campanha ou inexistente: a aprovação recusa e a sugestão continua aberta', () => {
    const { db, campaign } = freshDb()
    const other = createCampaign(db, { name: 'Outra campanha', description: null }).id
    const arquivada = npcCard(db, campaign, 'Fantasma', true)
    const deOutra = npcCard(db, other, 'Visitante')
    for (const characterId of [`npc:${arquivada}`, `npc:${deOutra}`, `npc:${randomUUID()}`]) {
      const offerId = openOffer(db, campaign, `Local ${characterId.slice(-6)}`)
      const result = createFromProposal(db, campaign, offerId, proposal(`Local ${characterId.slice(-6)}`, [{ characterId, x: 1, y: 1, mode: 'move', reference: null }]), false, NOW)
      assert.equal(result.status, 'character_not_found', characterId)
      assert.notEqual(offerById(db, campaign, offerId)?.status, 'accepted', 'a sugestão não foi aceita')
    }
    const tokens = db.prepare('SELECT COUNT(*) AS n FROM tabletop_tokens').get() as unknown as { n: number }
    assert.equal(tokens.n, 0, 'nenhum token foi criado')
  })
})

describe('personagem da ficha de NPC sem colocar no mapa (para subir ou gerar o token antes)', () => {
  it('cria o personagem da ficha sem presença em nenhum cenário; repetir devolve o mesmo personagem', () => {
    const { db, campaign } = freshDb()
    const alaror = npcCard(db, campaign, 'Grand Chancellor Alaror')
    const first = ensureNpcCharacter(db, campaign, alaror, NOW)
    assert.ok(first)
    assert.equal(first?.created, true)
    assert.equal(first?.name, 'Grand Chancellor Alaror')
    const second = ensureNpcCharacter(db, campaign, alaror, NOW)
    assert.equal(second?.id, first?.id, 'o mesmo personagem')
    assert.equal(second?.created, false)
    const row = db.prepare('SELECT kind, npcCardId FROM tabletop_characters WHERE id = ?').get(first?.id ?? '') as unknown as { kind: string; npcCardId: string }
    assert.equal(row.kind, 'npc')
    assert.equal(row.npcCardId, alaror)
    const tokens = db.prepare('SELECT COUNT(*) AS n FROM tabletop_tokens').get() as unknown as { n: number }
    assert.equal(tokens.n, 0, 'nada foi colocado no mapa')
    assert.deepEqual(npcCandidatesOf(db, campaign), [], 'a ficha já tem personagem: deixa de ser candidata')
  })

  it('ficha arquivada, de outra campanha ou inexistente: nada é criado (null)', () => {
    const { db, campaign } = freshDb()
    const other = createCampaign(db, { name: 'Outra campanha NPC', description: null }).id
    const arquivada = npcCard(db, campaign, 'Fantasma', true)
    const deOutra = npcCard(db, other, 'Visitante')
    assert.equal(ensureNpcCharacter(db, campaign, arquivada, NOW), null)
    assert.equal(ensureNpcCharacter(db, campaign, deOutra, NOW), null)
    assert.equal(ensureNpcCharacter(db, campaign, randomUUID(), NOW), null)
    const n = db.prepare('SELECT COUNT(*) AS n FROM tabletop_characters').get() as unknown as { n: number }
    assert.equal(n.n, 0, 'nenhum personagem foi criado')
  })
})

describe('figurantes criados pela narração (guarda, lobos)', () => {
  it('aprovar cria cada figurante com tipo, aparência e a pergunta do token pendente, e coloca o token na casa proposta', () => {
    const { db, campaign } = freshDb()
    const offerId = openOffer(db, campaign, 'Clareira')
    const base = proposal('Clareira', [
      { characterId: 'new:1', x: 3, y: 3, mode: 'move', reference: null },
      { characterId: 'new:2', x: 4, y: 3, mode: 'move', reference: null },
    ])
    const result = createFromProposal(
      db,
      campaign,
      offerId,
      {
        ...base,
        newCharacters: [
          { id: 'new:1', name: 'Lobo 1', kind: 'enemy', appearance: 'Lobo cinzento de pelagem grossa, olhos amarelos.' },
          { id: 'new:2', name: 'Lobo 2', kind: 'enemy', appearance: 'Lobo cinzento menor, com uma cicatriz no focinho.' },
        ],
      },
      true,
      NOW,
    )
    assert.equal(result.status, 'created')
    const rows = db
      .prepare('SELECT c.name, c.kind, c.appearance, c.tokenPending, p.x, p.y FROM tabletop_characters c JOIN tabletop_tokens p ON p.characterId = c.id WHERE c.campaignId = ? ORDER BY c.name')
      .all(campaign) as unknown as Array<{ name: string; kind: string; appearance: string; tokenPending: number; x: number; y: number }>
    assert.deepEqual(
      rows.map((r) => [r.name, r.kind, r.tokenPending, r.x, r.y]),
      [
        ['Lobo 1', 'enemy', 1, 3, 3],
        ['Lobo 2', 'enemy', 1, 4, 3],
      ],
    )
    assert.match(rows[0].appearance, /pelagem grossa/)
  })

  it('o prompt do token de um figurante usa a aparência que a narração descreveu', () => {
    const { db, campaign } = freshDb()
    const offerId = openOffer(db, campaign, 'Portão')
    const base = proposal('Portão', [{ characterId: 'new:guarda', x: 2, y: 1, mode: 'move', reference: null }])
    createFromProposal(db, campaign, offerId, { ...base, newCharacters: [{ id: 'new:guarda', name: 'Guarda do portão', kind: 'npc', appearance: 'Cota de malha, tabardo azul com o brasão da cidade, lança.' }] }, true, NOW)
    const id = (db.prepare("SELECT id FROM tabletop_characters WHERE name = 'Guarda do portão'").get() as unknown as { id: string }).id
    assert.match(tokenPromptFacts(db, campaign, id)?.appearance ?? '', /tabardo azul/)
  })

  it('a leitura do rascunho descarta figurante com id inválido e figurante sem posição', () => {
    const reading = readProposal(
      {
        name: 'Floresta',
        environment: 'exterior',
        preset: 'campo',
        cols: 16,
        rows: 16,
        metersPerCell: 1.5,
        features: [],
        placements: [{ characterId: 'new:1', x: 2, y: 2 }],
        newCharacters: [
          { id: 'new:1', name: 'Lobo 1', kind: 'enemy', appearance: 'cinza' },
          { id: 'new:2', name: 'Lobo 2', kind: 'enemy', appearance: 'sem posição' },
          { id: 'outro', name: 'Inválido', kind: 'npc', appearance: '' },
        ],
      },
      { characterIds: new Set<string>(), existingNames: [] },
      false,
    )
    assert.deepEqual(
      reading.proposal.newCharacters.map((n) => n.name),
      ['Lobo 1'],
    )
    assert.deepEqual(
      reading.proposal.placements.map((p) => p.characterId),
      ['new:1'],
    )
  })
})
