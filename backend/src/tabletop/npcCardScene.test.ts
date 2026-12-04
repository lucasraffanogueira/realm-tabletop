// Fichas de NPC por cena, decididas pela IA de texto: só as fichas citadas vão à IA; liga quem entra na cena, desliga quem
// sai, deixa como está quem não é citado. Ficha arquivada não entra na conversa nem é tocada. Tudo em banco temporário;
// o banco real não é aberto.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { rmSync } from 'node:fs'
import { after, describe, it } from 'node:test'
import { createCampaign } from '../db/campaignRepository.js'
import { openDatabase, MAIN_DATABASE_PATH } from '../db/connection.js'
import { migrations, runMigrations } from '../db/migrations.js'
import { createTestSandbox } from '../db/writeGuard.js'
import type { LocationTextProvider } from './locationDetection.js'
import { buildNpcScenePrompt, mentionedCards, readNpcScene, runNpcScene, type NpcSceneCard } from './npcCardScene.js'

const tempDir = createTestSandbox('realm-tabletop-npc-scene-')
after(() => rmSync(tempDir, { recursive: true, force: true }))
let counter = 0
const NOW = '2026-11-26T12:00:00.000Z'

function freshDatabase(): { path: string; campaign: string } {
  counter += 1
  const path = join(tempDir, `scene-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH)
  const db = openDatabase(path)
  try {
    runMigrations(db, migrations)
    const campaign = createCampaign(db, { name: 'Campanha cenas', description: null }).id
    return { path, campaign }
  } finally {
    db.close()
  }
}

function addCard(
  path: string,
  campaign: string,
  name: string,
  options: { enabled?: boolean; archived?: boolean; role?: string; tags?: string[]; order: number },
): string {
  const db = openDatabase(path)
  try {
    const id = randomUUID()
    db.prepare(
      "INSERT INTO npc_cards (id, campaignId, name, color, role, tags, enabled, archivedAt, sortOrder, version, createdAt, updatedAt) VALUES (?, ?, ?, '#6FCF97', ?, ?, ?, ?, ?, 1, ?, ?)",
    ).run(
      id,
      campaign,
      name,
      options.role ?? '',
      JSON.stringify(options.tags ?? []),
      options.enabled === false ? 0 : 1,
      options.archived ? NOW : null,
      options.order,
      NOW,
      NOW,
    )
    return id
  } finally {
    db.close()
  }
}

function enabledOf(path: string, id: string): number {
  const db = openDatabase(path)
  try {
    return Number((db.prepare('SELECT enabled FROM npc_cards WHERE id = ?').get(id) as unknown as { enabled: number }).enabled)
  } finally {
    db.close()
  }
}

// Provedor de texto dublê: responde o que foi pedido e guarda o texto enviado para conferência.
function replying(value: unknown, sent: string[]): LocationTextProvider {
  return {
    label: 'dublê',
    generate: async (_system, user) => {
      sent.push(user)
      return { ok: true, text: JSON.stringify(value) }
    },
  }
}

const card = (id: string, options: Partial<NpcSceneCard> = {}): NpcSceneCard => ({ id, name: id, role: '', tags: [], enabled: true, ...options })

describe('fichas de NPC por cena (IA de texto)', () => {
  it('liga a ficha de quem entra na cena, desliga a de quem sai; quem não é citado não vai à IA e não muda; arquivada não é tocada', async () => {
    const { path, campaign } = freshDatabase()
    const mira = addCard(path, campaign, 'Mira', { enabled: false, role: 'taverneira', order: 0 })
    const torin = addCard(path, campaign, 'Torin', { enabled: true, role: 'guarda', order: 1 })
    const tomas = addCard(path, campaign, 'Tomas', { enabled: true, order: 2 })
    const velho = addCard(path, campaign, 'Velho Arquivado', { enabled: false, archived: true, order: 3 })
    const sent: string[] = []
    const delta = await runNpcScene(
      replying({ entered: [mira, velho, 'id-inventado'], left: [torin, 'id-inventado'] }, sent),
      path,
      campaign,
      'Eu vou até a Mira no balcão.',
      'Mira chega ao balcão com duas canecas; Torin sai pela porta dos fundos.',
      NOW,
    )
    assert.deepEqual(delta, { entered: [mira], left: [torin] })
    assert.equal(enabledOf(path, mira), 1)
    assert.equal(enabledOf(path, torin), 0)
    assert.equal(enabledOf(path, tomas), 1, 'não citado: não muda')
    assert.equal(enabledOf(path, velho), 0, 'arquivada: não é tocada')
    assert.equal(sent.length, 1)
    assert.ok(sent[0].includes('Mira') && sent[0].includes('Torin'), 'as fichas citadas vão à IA')
    assert.ok(!sent[0].includes('Tomas'), 'ficha não citada não vai à IA (economia)')
    assert.ok(!sent[0].includes('Velho Arquivado'), 'arquivada não vai à IA')
  })

  it('nenhuma ficha citada: a IA nem é chamada', async () => {
    const { path, campaign } = freshDatabase()
    const mira = addCard(path, campaign, 'Mira', { enabled: true, order: 0 })
    const sent: string[] = []
    const delta = await runNpcScene(replying({ entered: [], left: [mira] }, sent), path, campaign, 'Eu olho a rua.', 'A rua está vazia.', NOW)
    assert.deepEqual(delta, { entered: [], left: [] })
    assert.equal(sent.length, 0, 'sem menção não há chamada')
    assert.equal(enabledOf(path, mira), 1)
  })

  it('citada, mas a IA não muda nada ou o provedor falha: nada muda', async () => {
    const { path, campaign } = freshDatabase()
    const mira = addCard(path, campaign, 'Mira', { enabled: true, order: 0 })
    const none = await runNpcScene(replying({ entered: [], left: [] }, []), path, campaign, 'Eu converso com a Mira.', 'Mira fala sobre o tempo.', NOW)
    assert.deepEqual(none, { entered: [], left: [] })
    const failing: LocationTextProvider = { label: 'falha', generate: async () => ({ ok: false, code: 'unavailable', message: 'fora do ar' }) }
    const failed = await runNpcScene(failing, path, campaign, 'Eu converso com a Mira.', 'Mira fala sobre o tempo.', NOW)
    assert.deepEqual(failed, { entered: [], left: [] })
    assert.equal(enabledOf(path, mira), 1)
  })

  it('sem fichas ativas ou arquivadas, o provedor nem é chamado', async () => {
    const { path, campaign } = freshDatabase()
    addCard(path, campaign, 'Velho', { enabled: true, archived: true, order: 0 })
    const sent: string[] = []
    const delta = await runNpcScene(replying({ entered: ['x'], left: [] }, sent), path, campaign, 'Eu entro, o Velho aparece.', 'O Velho está lá.', NOW)
    assert.deepEqual(delta, { entered: [], left: [] })
    assert.equal(sent.length, 0)
  })

  it('a menção acha a ficha pelo nome, pelo papel e pela etiqueta, sem acento e no plural', () => {
    const cards = [
      card('mira', { name: 'Mira', role: 'taverneira' }),
      card('torin', { name: 'Torin Ferreiro', role: 'guarda do portão', tags: ['ferreiro'] }),
      card('tomas', { name: 'Tomas', role: 'mercador' }),
    ]
    assert.deepEqual(mentionedCards(cards, 'As taverneiras riem.').map((c) => c.id), ['mira'], 'papel no plural')
    assert.deepEqual(mentionedCards(cards, 'O ferreiro bate no ferro.').map((c) => c.id), ['torin'], 'etiqueta')
    assert.deepEqual(mentionedCards(cards, 'TORIN olha a rua.').map((c) => c.id), ['torin'], 'nome em maiúsculas')
    assert.deepEqual(mentionedCards(cards, 'Nada de pessoas aqui.').map((c) => c.id), [], 'nenhuma citação')
  })

  it('a leitura aceita entrar só para ficha desligada e sair só para ficha ligada; id fora das citadas e resposta inválida são descartados', () => {
    const cards = [card('a', { enabled: false }), card('b', { enabled: true })]
    assert.deepEqual(readNpcScene(JSON.stringify({ entered: ['a', 'b', 'zz', 'a'], left: ['a', 'b', 'b'] }), cards), { entered: ['a'], left: ['b'] })
    assert.equal(readNpcScene('isto não é JSON', cards), null)
  })

  it('o pedido à IA traz a regra de entrar e sair, a cena e as fichas citadas com papel e estado', () => {
    const prompt = buildNpcScenePrompt({
      sceneName: 'Taverna do Cervo',
      cards: [card('m1', { name: 'Mira', role: 'taverneira' })],
      action: 'Eu pergunto por Mira.',
      narration: 'Mira sorri.',
    })
    assert.ok(prompt.system.includes('"entered"') && prompt.system.includes('"left"'))
    assert.ok(prompt.system.includes('Quem não é mencionado'))
    assert.ok(prompt.user.includes('Cena atual: Taverna do Cervo'))
    assert.ok(prompt.user.includes('m1 | Mira | taverneira | ligada (em cena)'))
  })
})
