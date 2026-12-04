import { createTestSandbox } from './writeGuard.js'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { after, describe, it } from 'node:test'
import { MAIN_DATABASE_PATH, openDatabase } from './connection.js'
import { runMigrations } from './migrations.js'
import type { CampaignRecord } from './schema.js'

// Todos os testes usam bancos temporários em uma pasta do sistema, nunca o banco principal.
const tempDir = createTestSandbox('realm-tabletop-test-')
let counter = 0

function newTempDbPath(): string {
  counter += 1
  const path = join(tempDir, `teste-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH, 'O teste nunca pode usar o banco principal')
  return path
}

function insertCampaign(db: DatabaseSync, name: string, description: string | null): string {
  const id = randomUUID()
  const now = new Date().toISOString()
  db.prepare('INSERT INTO campaigns (id, name, description, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)').run(
    id,
    name,
    description,
    now,
    now,
  )
  return id
}

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

describe('banco SQLite: persistência', () => {
  it('campanha continua armazenada após fechar e reabrir o banco', () => {
    const path = newTempDbPath()

    const db1 = openDatabase(path)
    runMigrations(db1)
    const id = insertCampaign(db1, 'Campanha de teste', 'Descrição de teste')
    db1.close()

    const db2 = openDatabase(path)
    const row = db2.prepare('SELECT * FROM campaigns WHERE id = ?').get(id) as CampaignRecord | undefined
    db2.close()

    assert.ok(row, 'a campanha deveria existir após reabrir o banco')
    assert.equal(row.id, id)
    assert.equal(row.name, 'Campanha de teste')
    assert.equal(row.description, 'Descrição de teste')
    assert.ok(row.createdAt.length > 0)
    assert.ok(row.updatedAt.length > 0)
  })

  it('executar a migração de novo não apaga dados nem reaplica migrações', () => {
    const path = newTempDbPath()

    const db1 = openDatabase(path)
    const firstRun = runMigrations(db1)
    insertCampaign(db1, 'Campanha que deve sobreviver', null)
    db1.close()

    const db2 = openDatabase(path)
    const secondRun = runMigrations(db2)
    const campaigns = (db2.prepare('SELECT COUNT(*) AS n FROM campaigns').get() as { n: number }).n
    const migrations = (db2.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get() as { n: number }).n
    db2.close()

    assert.deepEqual(firstRun, [
      '0001_create_campaigns',
      '0002_create_character_data_sections',
      '0003_create_campaign_summaries',
      '0004_create_database_identity',
      '0005_create_narrative_messages',
      '0006_create_gm_guides',
      '0007_create_npc_cards',
      '0008_create_character_sheets',
      '0009_create_narrative_turns',
      '0010_allow_campaign_deletion_with_history',
      '0011_character_data_folders',
      '0012_create_tabletop',
    '0013_create_tabletop_terrain',
    '0014_tabletop_scenarios',
    '0015_tabletop_images_and_snapshots',

    '0016_tabletop_location_suggestions',
      '0017_tabletop_token_scale_and_appearance',
      '0018_tabletop_token_back_image',
    ])
    assert.deepEqual(secondRun, [])
    assert.equal(campaigns, 1)
    assert.equal(migrations, 18)
  })

  it('descrição é opcional', () => {
    const path = newTempDbPath()
    const db = openDatabase(path)
    runMigrations(db)
    const id = insertCampaign(db, 'Sem descrição', null)
    const row = db.prepare('SELECT description FROM campaigns WHERE id = ?').get(id) as {
      description: string | null
    }
    db.close()
    assert.equal(row.description, null)
  })

  it('banco recusa campanha sem nome', () => {
    const path = newTempDbPath()
    const db = openDatabase(path)
    runMigrations(db)
    assert.throws(() => insertCampaign(db, '   ', null), /CHECK constraint failed/)
    db.close()
  })

  it('texto com SQL malicioso é guardado como texto, sem executar comandos', () => {
    const path = newTempDbPath()
    const db = openDatabase(path)
    runMigrations(db)
    const malicious = "'); DROP TABLE campaigns; --"
    const id = insertCampaign(db, malicious, null)
    const row = db.prepare('SELECT name FROM campaigns WHERE id = ?').get(id) as { name: string }
    const tableStillExists = db
      .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'campaigns'")
      .get() as { n: number }
    db.close()
    assert.equal(row.name, malicious)
    assert.equal(tableStillExists.n, 1)
  })
})