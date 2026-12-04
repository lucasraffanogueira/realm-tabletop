// A aparência do protagonista vem do Character Data (aparência, roupas, equipamento), no token e no snapshot, mesmo quando ele
// está cadastrado como NPC com o nome da campanha. Tudo em pasta temporária.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { rmSync } from 'node:fs'
import { after, describe, it } from 'node:test'
import { createCampaign } from '../db/campaignRepository.js'
import { openDatabase, MAIN_DATABASE_PATH } from '../db/connection.js'
import { migrations, runMigrations } from '../db/migrations.js'
import { tokenPromptFacts } from '../db/tokenImages.js'
import { createTestSandbox } from '../db/writeGuard.js'

const tempDir = createTestSandbox('realm-tabletop-protagonist-')
const opened: Array<ReturnType<typeof openDatabase>> = []
after(() => {
  for (const db of opened) db.close()
  rmSync(tempDir, { recursive: true, force: true })
})
const NOW = '2026-11-25T12:00:00.000Z'

describe('aparência do protagonista (Character Data)', () => {
  it('o personagem com o nome da campanha, mesmo como NPC, usa as seções de aparência e roupas do Character Data', () => {
    const path = join(tempDir, 'p.sqlite')
    assert.notEqual(path, MAIN_DATABASE_PATH)
    const db = openDatabase(path)
    opened.push(db)
    runMigrations(db, migrations)
    const campaign = createCampaign(db, { name: 'Rafarum Bagarn', description: null }).id
    const insert = db.prepare('INSERT INTO character_data_sections (id, campaignId, title, content, sortOrder, enabled, version, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?)')
    insert.run(randomUUID(), campaign, 'Aparência', 'Elfo alto, cabelos prateados, olhos verdes.', 0, NOW, NOW)
    insert.run(randomUUID(), campaign, 'Roupas', 'Manto azul-noite com bordados dourados.', 1, NOW, NOW)
    insert.run(randomUUID(), campaign, 'Segredos', 'Não deve entrar no prompt visual.', 2, NOW, NOW)
    const hero = randomUUID()
    db.prepare("INSERT INTO tabletop_characters (id, campaignId, name, kind, color, icon, npcCardId, speed, createdAt, updatedAt) VALUES (?, ?, 'Rafarum Bagarn', 'npc', NULL, '', NULL, NULL, ?, ?)").run(hero, campaign, NOW, NOW)
    const facts = tokenPromptFacts(db, campaign, hero)
    assert.match(facts?.appearance ?? '', /cabelos prateados/)
    assert.match(facts?.clothing ?? '', /Manto azul-noite/)
    assert.doesNotMatch(JSON.stringify(facts), /Segredos|Não deve entrar/)
  })
})
