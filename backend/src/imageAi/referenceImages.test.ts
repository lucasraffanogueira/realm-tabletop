// Fotos de referência do Snapshot: as photoplays dos personagens que estão no cenário ativo (protagonista e NPCs com retrato)
// vão junto com o pedido ao modelo, cada uma com o nome. Quem não tem foto não entra. Tudo em pasta temporária.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createCampaign } from '../db/campaignRepository.js'
import { openDatabase, MAIN_DATABASE_PATH } from '../db/connection.js'
import { migrations, runMigrations } from '../db/migrations.js'
import { createScenario } from '../db/tabletopScenarios.js'
import { createTestSandbox } from '../db/writeGuard.js'
import { imageRequestParts } from './geminiImage.js'
import { collectReferenceImages } from './referenceImages.js'

const tempDir = createTestSandbox('realm-tabletop-refs-')
const opened: Array<ReturnType<typeof openDatabase>> = []
after(() => {
  for (const db of opened) db.close()
  rmSync(tempDir, { recursive: true, force: true })
})
const NOW = '2026-11-25T12:00:00.000Z'
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])

describe('fotos de referência do snapshot', () => {
  it('sem fotos, o pedido continua só com o texto; com fotos, cada uma vem com o nome do personagem', () => {
    assert.deepEqual(imageRequestParts('cena'), [{ text: 'cena' }])
    const parts = imageRequestParts('cena', [{ name: 'Aelindwe', mimeType: 'image/png', base64: 'AAAA' }]) as Array<Record<string, unknown>>
    assert.equal(parts.length, 3)
    assert.match(String(parts[0].text), /cena/)
    assert.equal(parts[1].text, 'Referência de Aelindwe:')
    assert.deepEqual(parts[2], { inlineData: { mimeType: 'image/png', data: 'AAAA' } })
  })

  it('o protagonista usa a photoplay do jogador e o NPC usa o retrato da ficha; quem não tem foto fica de fora', () => {
    const path = join(tempDir, 'r.sqlite')
    assert.notEqual(path, MAIN_DATABASE_PATH)
    const db = openDatabase(path)
    opened.push(db)
    runMigrations(db, migrations)
    const campaign = createCampaign(db, { name: 'Rafarum Bagarn', description: null }).id
    const created = createScenario(db, campaign, { name: 'Salão', description: '', narrativeLocation: '', environment: 'interior', preset: 'vazio', cols: 8, rows: 8, metersPerCell: 1.5, diagonalRule: 'uniform' }, { activate: true }, NOW)
    assert.equal(created.status, 'created')
    const scenario = created.status === 'created' ? created.scenario.id : ''
    const card = randomUUID()
    db.prepare("INSERT INTO npc_cards (id, campaignId, name, color, sortOrder, archivedAt, version, createdAt, updatedAt) VALUES (?, ?, 'Aelindwe', '#6FCF97', 0, NULL, 1, ?, ?)").run(card, campaign, NOW, NOW)
    const put = (name: string, kind: string, npcCardId: string | null, x: number) => {
      const id = randomUUID()
      db.prepare("INSERT INTO tabletop_characters (id, campaignId, name, kind, color, icon, npcCardId, speed, createdAt, updatedAt) VALUES (?, ?, ?, ?, NULL, '', ?, NULL, ?, ?)").run(id, campaign, name, kind, npcCardId, NOW, NOW)
      db.prepare('INSERT INTO tabletop_tokens (id, scenarioId, characterId, x, y, version, createdAt, updatedAt) VALUES (?, ?, ?, ?, 1, 1, ?, ?)').run(randomUUID(), scenario, id, x, NOW, NOW)
    }
    put('Rafarum Bagarn', 'npc', null, 1)
    put('Aelindwe', 'npc', card, 2)
    put('Guarda sem foto', 'npc', null, 3)
    const appData = join(tempDir, 'appdata')
    const portraits = join(appData, 'RealmTabletop', 'portraits')
    mkdirSync(portraits, { recursive: true })
    writeFileSync(join(portraits, `${campaign}-player.png`), PNG)
    writeFileSync(join(portraits, `npc-${campaign}-${card}.png`), PNG)
    const refs = collectReferenceImages(db, appData, campaign)
    assert.deepEqual(refs.map((r) => r.name).sort(), ['Aelindwe', 'Rafarum Bagarn'])
    assert.equal(refs[0].mimeType, 'image/png')
    assert.deepEqual(collectReferenceImages(db, undefined, campaign), [], 'sem pasta da aplicação, nada é lido')
  })
})
