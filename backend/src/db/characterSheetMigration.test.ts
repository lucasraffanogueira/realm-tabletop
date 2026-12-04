// Migração 0008 (Character Sheet) em bancos TEMPORÁRIOS: aplicação sobre a 0007 com dados, preservação das tabelas
// anteriores, gatilhos e restrições no próprio banco, cascata da campanha e reversão quando a migração falha (COMANDO 075).
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createCampaign } from './campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './connection.js'
import { createGmGuide } from './gmGuideRepository.js'
import { countCharacterSheetItems, hasCharacterSheetTables } from './characterSheetRepository.js'
import { migrations, runMigrations, type Migration } from './migrations.js'
import { createTestSandbox } from './writeGuard.js'

const tempDir = createTestSandbox('realm-tabletop-character-sheet-migration-test-')
let counter = 0

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

function newPath(): string {
  counter += 1
  const path = join(tempDir, `character-sheet-migration-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH, 'O teste nunca pode usar o banco principal')
  return path
}

type Db = ReturnType<typeof openDatabase>

const upTo = (version: number): Migration[] => migrations.filter((m) => m.version <= version)

const DATA_TABLES = [
  'campaigns',
  'character_data_sections',
  'campaign_summaries',
  'narrative_messages',
  'gm_guides',
  'gm_guide_revisions',
  'npc_cards',
  'npc_card_revisions',
  'database_identity',
]

function dataSignature(db: Db): Record<string, string> {
  const out: Record<string, string> = {}
  for (const table of DATA_TABLES) {
    // A coluna folderId (0011) é aditiva: o conteúdo anterior é o que precisa permanecer idêntico.
    const rows = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map((row) => { const { folderId: _folderId, ...rest } = row as Record<string, unknown>; return rest })
    out[table] = createHash('sha256').update(JSON.stringify(rows)).digest('hex')
  }
  return out
}

// Banco na 0007 com dados de outras áreas (Character Data, GM Guide e NPC Card) em duas campanhas.
function databaseAt0007(): { path: string; campaignA: string; campaignB: string } {
  const path = newPath()
  const db = openDatabase(path)
  runMigrations(db, upTo(7))
  const campaignA = createCampaign(db, { name: 'AA', description: null }).id
  const campaignB = createCampaign(db, { name: 'Campanha B', description: null }).id
  db.prepare(
    `INSERT INTO character_data_sections (id, campaignId, title, content, sortOrder, enabled, version, createdAt, updatedAt)
     VALUES ('11111111-1111-4111-8111-111111111111', ?, 'Seção', 'conteúdo', 0, 1, 1, '2026-11-21T00:00:00.000Z', '2026-11-21T00:00:00.000Z')`,
  ).run(campaignA)
  createGmGuide(db, campaignB, {
    title: 'Guia de B',
    description: '',
    content: 'texto',
    tags: [],
    enabled: true,
    origin: 'manual',
    sourceFileName: null,
  })
  db.prepare(
    `INSERT INTO npc_cards (id, campaignId, name, color, sortOrder, archivedAt, version, createdAt, updatedAt)
     VALUES ('22222222-2222-4222-8222-222222222222', ?, 'NPC A', '#E0B25A', 0, NULL, 1, '2026-11-21T12:00:00.000Z', '2026-11-21T12:00:00.000Z')`,
  ).run(campaignA)
  db.close()
  return { path, campaignA, campaignB }
}

const SECTION = '33333333-3333-4333-8333-333333333333'
const FIELD = '44444444-4444-4444-8444-444444444444'

describe('0008: aplicação sobre a 0007 com dados', () => {
  it('aplica a 0008, preserva as tabelas anteriores (hash por tabela) e mantém integridade', () => {
    const { path } = databaseAt0007()
    const db = openDatabase(path)
    const before = dataSignature(db)
    assert.deepEqual(runMigrations(db), ['0008_create_character_sheets', '0009_create_narrative_turns', '0010_allow_campaign_deletion_with_history', '0011_character_data_folders', '0012_create_tabletop', '0013_create_tabletop_terrain', '0014_tabletop_scenarios', '0015_tabletop_images_and_snapshots', '0016_tabletop_location_suggestions', '0017_tabletop_token_scale_and_appearance', '0018_tabletop_token_back_image'])
    assert.deepEqual(dataSignature(db), before, 'nenhuma tabela anterior pode mudar com a 0008')
    assert.equal((db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok')
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0)
    db.close()
  })

  it('cria as quatro tabelas vazias: os bancos existentes não ganham ficha, seção, campo nem revisão', () => {
    const { path } = databaseAt0007()
    const db = openDatabase(path)
    runMigrations(db)
    assert.equal(hasCharacterSheetTables(db), true)
    for (const table of ['character_sheets', 'character_sheet_sections', 'character_sheet_fields', 'character_sheet_revisions']) {
      assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n, 0, table)
    }
    db.close()
  })

  it('a contagem da exclusão usa as tabelas da 0008 e é zero para qualquer campanha existente', () => {
    const { path, campaignA } = databaseAt0007()
    const db = openDatabase(path)
    runMigrations(db)
    assert.deepEqual(countCharacterSheetItems(db, campaignA), { sections: 0, fields: 0, version: 0 })
    db.close()
  })

  it('sem a 0008 aplicada: hasCharacterSheetTables é falso e a contagem é zero, sem criar nada', () => {
    const { path, campaignA } = databaseAt0007()
    const db = openDatabase(path)
    assert.equal(hasCharacterSheetTables(db), false)
    assert.deepEqual(countCharacterSheetItems(db, campaignA), { sections: 0, fields: 0, version: 0 })
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'character_sheet%'").all()
    assert.equal(tables.length, 0, 'a leitura não pode criar tabelas')
    db.close()
  })
})

describe('0008: gatilhos e restrições no próprio banco', () => {
  function seededSheet(): { path: string; campaignA: string; campaignB: string } {
    const data = databaseAt0007()
    const db = openDatabase(data.path)
    runMigrations(db)
    db.prepare(
      `INSERT INTO character_sheets (campaignId, version, createdAt, updatedAt) VALUES (?, 1, '2026-11-21T00:00:00.000Z', '2026-11-21T00:00:00.000Z')`,
    ).run(data.campaignA)
    db.prepare(
      `INSERT INTO character_sheet_sections (id, campaignId, title, sortOrder, createdAt, updatedAt) VALUES (?, ?, 'Seção A', 0, '2026-11-21T00:00:00.000Z', '2026-11-21T00:00:00.000Z')`,
    ).run(SECTION, data.campaignA)
    db.prepare(
      `INSERT INTO character_sheet_fields (id, sectionId, campaignId, label, fieldType, value, sortOrder, createdAt, updatedAt) VALUES (?, ?, ?, 'Campo', 'text', 'v', 0, '2026-11-21T00:00:00.000Z', '2026-11-21T00:00:00.000Z')`,
    ).run(FIELD, SECTION, data.campaignA)
    db.close()
    return data
  }

  it('um campo não pode apontar para seção de outra campanha (inserção e atualização)', () => {
    const { path, campaignB } = seededSheet()
    const db = openDatabase(path)
    assert.throws(
      () =>
        db
          .prepare(
            `INSERT INTO character_sheet_fields (id, sectionId, campaignId, label, fieldType, value, sortOrder, createdAt, updatedAt) VALUES (?, ?, ?, 'X', 'text', '', 1, 'a', 'a')`,
          )
          .run('55555555-5555-4555-8555-555555555555', SECTION, campaignB),
      /mesma campanha/,
    )
    assert.throws(
      () => db.prepare(`UPDATE character_sheet_fields SET campaignId = ? WHERE id = ?`).run(campaignB, FIELD),
      /mesma campanha/,
    )
    db.close()
  })

  it('restrições de valor: boolean só aceita vazio/true/false; fieldType e version são validados', () => {
    const { path, campaignA } = seededSheet()
    const db = openDatabase(path)
    const insert = (fieldType: string, value: string) =>
      db
        .prepare(
          `INSERT INTO character_sheet_fields (id, sectionId, campaignId, label, fieldType, value, sortOrder, createdAt, updatedAt) VALUES (?, ?, ?, 'X', ?, ?, 2, 'a', 'a')`,
        )
        .run(randomUUID(), SECTION, campaignA, fieldType, value)
    assert.throws(() => insert('boolean', 'sim'))
    assert.throws(() => insert('list', ''))
    assert.throws(() => insert('number', 'x'.repeat(41)))
    assert.throws(() => db.prepare(`INSERT INTO character_sheets (campaignId, version, createdAt, updatedAt) VALUES (?, 0, 'a', 'a')`).run(randomUUID()))
    assert.doesNotThrow(() => insert('boolean', 'false'))
    db.close()
  })

  it('revisões são imutáveis: UPDATE e DELETE direto são bloqueados', () => {
    const { path, campaignA } = seededSheet()
    const db = openDatabase(path)
    db.prepare(
      `INSERT INTO character_sheet_revisions (id, campaignId, version, origin, snapshot, createdAt) VALUES ('66666666-6666-4666-8666-666666666666', ?, 1, 'save', '{"sections":[]}', 'a')`,
    ).run(campaignA)
    assert.throws(() => db.prepare(`UPDATE character_sheet_revisions SET origin = 'restore' WHERE id = '66666666-6666-4666-8666-666666666666'`).run(), /imutáveis/)
    assert.throws(() => db.prepare(`DELETE FROM character_sheet_revisions WHERE id = '66666666-6666-4666-8666-666666666666'`).run(), /não podem ser apagadas/)
    assert.throws(
      () => db.prepare(`INSERT INTO character_sheet_revisions (id, campaignId, version, origin, snapshot, createdAt) VALUES ('77777777-7777-4777-8777-777777777777', ?, 2, 'save', 'não é json', 'a')`).run(campaignA),
    )
    db.close()
  })

  it('cascata da campanha remove ficha, seções, campos e revisões; a outra campanha continua intacta', () => {
    const { path, campaignA, campaignB } = seededSheet()
    const db = openDatabase(path)
    const before = dataSignature(db)
    db.prepare('DELETE FROM campaigns WHERE id = ?').run(campaignA)
    for (const table of ['character_sheets', 'character_sheet_sections', 'character_sheet_fields', 'character_sheet_revisions']) {
      assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE campaignId = ?`).get(campaignA) as { n: number }).n, 0, table)
    }
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM gm_guides WHERE campaignId = ?').get(campaignB) as { n: number }).n, 1)
    assert.equal(dataSignature(db).gm_guides, before.gm_guides, 'a outra campanha segue intacta')
    assert.notEqual(dataSignature(db).campaigns, before.campaigns)
    db.close()
  })
})

describe('0008: reversão quando a migração falha', () => {
  it('uma falha na 0008 desfaz tudo: nenhuma tabela nova e a 0007 continua a última aplicada', () => {
    const { path } = databaseAt0007()
    const db = openDatabase(path)
    const broken: Migration[] = [...upTo(7), { version: 8, name: '0008_create_character_sheets', up: 'CREATE TABLE character_sheets (x INTEGER); SELECT * FROM nada;' }]
    assert.throws(() => runMigrations(db, broken))
    assert.equal(hasCharacterSheetTables(db), false)
    assert.equal((db.prepare("SELECT name FROM sqlite_master WHERE name = 'character_sheets'").all() as unknown[]).length, 0)
    const last = db.prepare('SELECT version, name FROM schema_migrations ORDER BY version DESC LIMIT 1').get() as { version: number; name: string }
    assert.equal(last.name, '0007_create_npc_cards')
    assert.deepEqual(runMigrations(db), ['0008_create_character_sheets', '0009_create_narrative_turns', '0010_allow_campaign_deletion_with_history', '0011_character_data_folders', '0012_create_tabletop', '0013_create_tabletop_terrain', '0014_tabletop_scenarios', '0015_tabletop_images_and_snapshots', '0016_tabletop_location_suggestions', '0017_tabletop_token_scale_and_appearance', '0018_tabletop_token_back_image'], 'uma nova execução aplica a 0008 e a 0009 corretamente')
    db.close()
  })
})
