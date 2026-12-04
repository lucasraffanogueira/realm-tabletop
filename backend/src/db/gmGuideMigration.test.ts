// Testes da migração 0006 (GM Guides) em bancos temporários: aplicação sobre a 0005, integridade, gatilhos,
// cascatas, isolamento entre campanhas, imutabilidade das revisões e reversão completa em caso de falha.
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createCampaign } from './campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './connection.js'
import { migrations, runMigrations, type Migration } from './migrations.js'
import { createTestSandbox } from './writeGuard.js'

const tempDir = createTestSandbox('realm-tabletop-gm-guides-migration-test-')
let counter = 0

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

function newPath(): string {
  counter += 1
  const path = join(tempDir, `gm-mig-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH, 'O teste nunca pode usar o banco principal')
  return path
}

type Db = ReturnType<typeof openDatabase>

// Banco na versão 0005 (como o banco real hoje), com uma campanha e um guia-sombra para os testes de cascata.
function databaseAt0005(): { path: string; db: Db } {
  const path = newPath()
  const db = openDatabase(path)
  runMigrations(db, migrations.slice(0, 5))
  return { path, db }
}

function insertGuide(db: Db, id: string, campaignId: string, archived = false) {
  const now = '2026-11-21T12:00:00.000Z'
  db.prepare(
    `INSERT INTO gm_guides (id, campaignId, title, description, content, tags, enabled, archivedAt, sortOrder, origin, sourceFileName, version, createdAt, updatedAt)
     VALUES (?, ?, ?, '', ?, '[]', 1, ?, 0, 'manual', NULL, 1, ?, ?)`,
  ).run(id, campaignId, `Guia ${id}`, 'Texto do guia', archived ? now : null, now, now)
  db.prepare(
    `INSERT INTO gm_guide_revisions (id, guideId, campaignId, version, origin, title, description, content, tags, createdAt)
     VALUES (?, ?, ?, 1, 'create', ?, '', 'Texto do guia', '[]', ?)`,
  ).run(`${id}-r1`, id, campaignId, `Guia ${id}`, now)
}

function count(db: Db, sql: string, ...params: string[]): number {
  return (db.prepare(sql).get(...params) as { n: number }).n
}

describe('0006: aplicação sobre a versão 0005', () => {
  // Estes testes medem somente a 0006: a sequência vai até ela (a 0007 tem testes próprios em npcCardMigration.test.ts).
  it('aplica somente a 0006 quando o banco está na 0005 e não reaplica nada depois', () => {
    const { db } = databaseAt0005()
    assert.deepEqual(runMigrations(db, migrations.slice(0, 6)), ['0006_create_gm_guides'])
    assert.deepEqual(runMigrations(db, migrations.slice(0, 6)), [])
    db.close()
  })

  it('cria as tabelas, o índice e os gatilhos esperados, sem alterar tabelas anteriores', () => {
    const { db } = databaseAt0005()
    const before = count(db, "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'")
    runMigrations(db, migrations.slice(0, 6))
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'gm_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name)
    assert.deepEqual(tables, ['gm_guide_revisions', 'gm_guides'])
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'") - before, 2)
    const triggers = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'gm_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name)
    assert.deepEqual(triggers, [
      'gm_guide_revisions_no_direct_delete',
      'gm_guide_revisions_no_update',
      'gm_guides_no_direct_delete_unarchived',
      'gm_revision_matches_guide_campaign',
    ])
    const index = count(db, "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'index' AND name = 'idx_gm_guides_campaign_order'")
    assert.equal(index, 1)
    db.close()
  })

  it('integridade e chaves estrangeiras continuam íntegras depois da migração', () => {
    const { db } = databaseAt0005()
    runMigrations(db)
    assert.equal((db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok')
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0)
    db.close()
  })

  it('reversão completa: uma falha dentro da 0006 não deixa tabela, registro nem gatilho parcial', () => {
    const { db } = databaseAt0005()
    const broken: Migration = {
      version: 6,
      name: '0006_create_gm_guides',
      up: `CREATE TABLE gm_guides (id TEXT PRIMARY KEY NOT NULL); CREATE TABLE gm_guide_revisions (id TEXT); SELECT nao_existe();`,
    }
    assert.throws(() => runMigrations(db, [...migrations.slice(0, 5), broken]))
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'gm_%'"), 0)
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM schema_migrations'), 5)
    db.close()
  })

  it('a identidade do banco é preservada pela 0006', () => {
    const { db } = databaseAt0005()
    const before = db.prepare('SELECT identityId AS id FROM database_identity').get() as { id: string } | undefined
    runMigrations(db)
    assert.equal((db.prepare('SELECT identityId AS id FROM database_identity').get() as { id: string } | undefined)?.id, before?.id)
    db.close()
  })
})

describe('0006: integridade e gatilhos', () => {
  it('título, conteúdo e ordem são validados pelo banco', () => {
    const { db } = databaseAt0005()
    runMigrations(db)
    const campaign = createCampaign(db, { name: 'C', description: null }).id
    const ins = (sql: string, ...params: string[]) => db.prepare(sql).run(...params)
    const base = `INSERT INTO gm_guides (id, campaignId, title, description, content, tags, enabled, archivedAt, sortOrder, origin, sourceFileName, version, createdAt, updatedAt)
      VALUES (?, ?, ?, '', ?, '[]', 1, NULL, 0, 'manual', NULL, 1, 'x', 'x')`
    assert.throws(() => ins(base, 'g1', campaign, '   ', 'texto'), /CHECK/)
    assert.throws(() => ins(base, 'g2', campaign, 'x'.repeat(301), 'texto'), /CHECK/)
    assert.throws(() => ins(base, 'g3', campaign, 'ok', ''), /CHECK/)
    assert.throws(() => ins(base, 'g4', campaign, 'ok', 'x'.repeat(1000001)), /CHECK/)
    assert.throws(() => ins(base.replace("'[]'", "'{}'"), 'g5', campaign, 'ok', 'texto'), /CHECK/)
    assert.throws(() => ins(base.replace("'manual'", "'outro'"), 'g6', campaign, 'ok', 'texto'), /CHECK/)
    db.close()
  })

  it('campanha inexistente não recebe guia (chave estrangeira)', () => {
    const { db } = databaseAt0005()
    runMigrations(db)
    assert.throws(() => insertGuide(db, 'orfao', 'campanha-que-nao-existe'), /FOREIGN KEY/)
    db.close()
  })

  it('guia não arquivado não pode ser apagado diretamente; arquivado pode', () => {
    const { db } = databaseAt0005()
    runMigrations(db)
    const campaign = createCampaign(db, { name: 'C', description: null }).id
    insertGuide(db, 'ativo', campaign, false)
    insertGuide(db, 'arquivado', campaign, true)
    assert.throws(() => db.prepare('DELETE FROM gm_guides WHERE id = ?').run('ativo'), /não está arquivado/)
    db.prepare('DELETE FROM gm_guides WHERE id = ?').run('arquivado')
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM gm_guide_revisions WHERE guideId = ?', 'arquivado'), 0, 'revisões saem junto com o guia')
    db.close()
  })

  it('revisões são imutáveis e não podem ser apagadas diretamente', () => {
    const { db } = databaseAt0005()
    runMigrations(db)
    const campaign = createCampaign(db, { name: 'C', description: null }).id
    insertGuide(db, 'g', campaign)
    assert.throws(() => db.prepare("UPDATE gm_guide_revisions SET content = 'x' WHERE guideId = 'g'").run(), /imutáveis/)
    assert.throws(() => db.prepare("DELETE FROM gm_guide_revisions WHERE guideId = 'g'").run(), /não podem ser apagadas/)
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM gm_guide_revisions WHERE guideId = 'g'"), 1)
    db.close()
  })

  it('revisão precisa pertencer à mesma campanha do guia', () => {
    const { db } = databaseAt0005()
    runMigrations(db)
    const campaignA = createCampaign(db, { name: 'A', description: null }).id
    const campaignB = createCampaign(db, { name: 'B', description: null }).id
    insertGuide(db, 'guia-a', campaignA)
    assert.throws(
      () =>
        db
          .prepare(
            `INSERT INTO gm_guide_revisions (id, guideId, campaignId, version, origin, title, description, content, tags, createdAt)
             VALUES ('cruzada', 'guia-a', ?, 2, 'update', 't', '', 'x', '[]', 'x')`,
          )
          .run(campaignB),
      /mesmo guia e à mesma campanha/,
    )
    db.close()
  })

  it('exclusão de campanha com guias e revisões funciona em cascata (guias não são gatilho de bloqueio)', () => {
    const { db } = databaseAt0005()
    runMigrations(db)
    const campaign = createCampaign(db, { name: 'Com guias', description: null }).id
    insertGuide(db, 'g1', campaign)
    insertGuide(db, 'g2', campaign, true)
    db.prepare('DELETE FROM campaigns WHERE id = ?').run(campaign)
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM gm_guides'), 0)
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM gm_guide_revisions'), 0)
    db.close()
  })

  it('isolamento: a campanha B não enxerga os guias da campanha A', () => {
    const { db } = databaseAt0005()
    runMigrations(db)
    const a = createCampaign(db, { name: 'A', description: null }).id
    const b = createCampaign(db, { name: 'B', description: null }).id
    insertGuide(db, 'da-a', a)
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM gm_guides WHERE campaignId = ?', b), 0)
    db.close()
  })

  it('reaplicar a migração num banco já atualizado não altera nada', () => {
    const { path, db } = databaseAt0005()
    runMigrations(db)
    const campaign = createCampaign(db, { name: 'C', description: null }).id
    insertGuide(db, 'g', campaign)
    db.close()
    const again = openDatabase(path)
    assert.deepEqual(runMigrations(again), [])
    assert.equal(count(again, 'SELECT COUNT(*) AS n FROM gm_guides'), 1)
    again.close()
  })
})
