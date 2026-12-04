import { createTestSandbox } from './writeGuard.js'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { after, describe, it } from 'node:test'
import { createCampaign, deleteCampaign } from './campaignRepository.js'
import { createCharacterDataSection } from './characterDataRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './connection.js'
import {
  generateDatabaseIdentityId,
  normalizeIdentityId,
  readDatabaseIdentity,
  verifyDatabaseIdentity,
} from './databaseIdentity.js'
import { migrations, runMigrations, type Migration } from './migrations.js'

// Todos os bancos deste teste são TEMPORÁRIOS. O banco principal nunca é aberto aqui.
const tempDir = createTestSandbox('realm-tabletop-identity-test-')
after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

let counter = 0
function newPath(): string {
  counter += 1
  const path = join(tempDir, `identidade-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH, 'O teste nunca pode usar o banco principal')
  return path
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const agora = (): string => new Date().toISOString()

function freshDb(): DatabaseSync {
  const db = openDatabase(newPath())
  runMigrations(db)
  return db
}

// Banco na versão 0003: aplica somente as migrações 1 a 3.
function dbAtVersion3(path: string): DatabaseSync {
  const db = openDatabase(path)
  runMigrations(db, migrations.filter((m) => m.version <= 3))
  return db
}

function identityOf(db: DatabaseSync): string {
  const lookup = readDatabaseIdentity(db)
  if (lookup.status !== 'ok') throw new Error(`identidade nao encontrada: ${lookup.status}`)
  return lookup.identity.identityId
}

function insertIdentityRow(db: DatabaseSync, singleton: number, identityId: string): void {
  db.prepare('INSERT INTO database_identity (singleton, identityId, createdAt) VALUES (?, ?, ?)').run(
    singleton,
    identityId,
    agora(),
  )
}

function countIdentityRows(db: DatabaseSync): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM database_identity').get() as { n: number }).n
}

function fileHash(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

// Dados de negócio existentes, para comparar antes e depois da migração 0004.
function snapshot(db: DatabaseSync): unknown {
  const rows = (sql: string) => db.prepare(sql).all()
  return JSON.parse(
    JSON.stringify({
      campanhas: rows('SELECT id, name, description, createdAt, updatedAt FROM campaigns ORDER BY id'),
      secoes: rows(
        'SELECT id, campaignId, title, content, sortOrder, enabled, version FROM character_data_sections ORDER BY id',
      ),
      resumos: rows('SELECT id, campaignId, content, version FROM campaign_summaries ORDER BY id'),
      revisoes: rows('SELECT id, campaignId, version, content, origin FROM campaign_summary_revisions ORDER BY id'),
    }),
  )
}

// Em um banco da versão 0003: uma campanha com Character Data, Summary e uma revisão.
function seedVersion3(db: DatabaseSync): void {
  const campaign = createCampaign(db, { name: 'Campanha antiga', description: 'Descrição antiga' })
  createCharacterDataSection(db, {
    campaignId: campaign.id,
    title: 'Seção antiga',
    content: '# Ficha\nAção, coração ✨',
    sortOrder: 1,
  })
  db.prepare(
    'INSERT INTO campaign_summaries (id, campaignId, content, version, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(randomUUID(), campaign.id, 'Resumo antigo, com acentos.', 2, agora(), agora())
  db.prepare(
    'INSERT INTO campaign_summary_revisions (id, campaignId, version, content, origin, createdAt) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(randomUUID(), campaign.id, 1, 'Versão 1 antiga.', 'manual', agora())
}

describe('migração 0004: identidade do banco', () => {
  it('a 0004 cria a identidade; a última migração da lista é a 0012 (Tabletop)', () => {
    const identity = migrations.find((m) => m.version === 4)
    assert.equal(identity?.name, '0004_create_database_identity')
    const last = migrations[migrations.length - 1]
    assert.equal(last.version, 18)
    assert.equal(last.name, '0018_tabletop_token_back_image')
  })

  it('aplica 0001 a 0012 em banco novo e registra as doze versões', () => {
    const db = openDatabase(newPath())
    const applied = runMigrations(db)
    const versions = (db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: number }[]).map(
      (r) => Number(r.version),
    )
    db.close()
    assert.deepEqual(applied, [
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
    assert.deepEqual(versions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18])
  })

  it('aplica a 0004 e a 0005 em cópia temporária de um banco na versão 0003, sem alterar o original', () => {
    const original = newPath()
    const base = dbAtVersion3(original)
    seedVersion3(base)
    base.close()
    const originalHash = fileHash(original)

    const copy = newPath()
    copyFileSync(original, copy)
    const db = openDatabase(copy)
    const applied = runMigrations(db)
    const id = identityOf(db)
    db.close()

    assert.deepEqual(applied, ['0004_create_database_identity', '0005_create_narrative_messages', '0006_create_gm_guides', '0007_create_npc_cards', '0008_create_character_sheets', '0009_create_narrative_turns', '0010_allow_campaign_deletion_with_history', '0011_character_data_folders', '0012_create_tabletop', '0013_create_tabletop_terrain', '0014_tabletop_scenarios', '0015_tabletop_images_and_snapshots', '0016_tabletop_location_suggestions', '0017_tabletop_token_scale_and_appearance', '0018_tabletop_token_back_image'])
    assert.match(id, UUID_V4)
    assert.equal(fileHash(original), originalHash, 'o banco original não pode ser alterado')
  })

  it('preserva campanhas, Character Data e tabelas de Summary existentes ao aplicar a 0004', () => {
    const original = newPath()
    const base = dbAtVersion3(original)
    seedVersion3(base)
    const antes = snapshot(base)
    base.close()
    assert.ok(JSON.stringify(antes).includes('Campanha antiga'), 'o banco de teste deve ter a campanha antiga')

    const copy = newPath()
    copyFileSync(original, copy)
    const db = openDatabase(copy)
    runMigrations(db)
    const depois = snapshot(db)
    db.close()
    assert.deepEqual(depois, antes)
  })

  it('garante exatamente uma identidade', () => {
    const db = freshDb()
    const count = countIdentityRows(db)
    db.close()
    assert.equal(count, 1)
  })

  it('o identificador tem formato UUID válido e fica em minúsculas', () => {
    const db = freshDb()
    const id = identityOf(db)
    db.close()
    assert.match(id, UUID_V4)
    assert.equal(normalizeIdentityId(id), id)
  })

  it('bancos criados separadamente recebem identidades diferentes', () => {
    const a = freshDb()
    const b = freshDb()
    const idA = identityOf(a)
    const idB = identityOf(b)
    a.close()
    b.close()
    assert.notEqual(idA, idB)
  })

  it('a identidade permanece igual após fechar e reabrir o banco', () => {
    const path = newPath()
    const db1 = openDatabase(path)
    runMigrations(db1)
    const id = identityOf(db1)
    db1.close()

    const db2 = openDatabase(path)
    const depois = identityOf(db2)
    db2.close()
    assert.equal(depois, id)
  })

  it('reexecutar as migrações não troca a identidade', () => {
    const db = freshDb()
    const id = identityOf(db)
    const repetidas = runMigrations(db)
    const depois = identityOf(db)
    db.close()
    assert.deepEqual(repetidas, [])
    assert.equal(depois, id)
  })

  it('criar e excluir campanhas não altera a identidade', () => {
    const db = freshDb()
    const id = identityOf(db)
    const campanha = createCampaign(db, { name: 'Temporária', description: null })
    deleteCampaign(db, campanha.id)
    const depois = identityOf(db)
    db.close()
    assert.equal(depois, id)
  })

  it('uma cópia do banco conserva a identidade, e uma restauração a partir da cópia também', () => {
    const original = newPath()
    const db = openDatabase(original)
    runMigrations(db)
    const id = identityOf(db)
    db.close()

    const copia = newPath()
    copyFileSync(original, copia)
    const restaurado = newPath()
    copyFileSync(copia, restaurado)

    for (const path of [copia, restaurado]) {
      const conn = openDatabase(path)
      const got = identityOf(conn)
      conn.close()
      assert.equal(got, id)
    }
  })

  it('rejeita a criação de uma segunda identidade', () => {
    const db = freshDb()
    const id = identityOf(db)
    assert.throws(() => insertIdentityRow(db, 2, generateDatabaseIdentityId()), /já tem uma identidade/)
    assert.throws(() => insertIdentityRow(db, 1, generateDatabaseIdentityId()), /já tem uma identidade/)
    assert.throws(
      () =>
        db
          .prepare('INSERT OR REPLACE INTO database_identity (singleton, identityId, createdAt) VALUES (1, ?, ?)')
          .run(generateDatabaseIdentityId(), agora()),
      /já tem uma identidade/,
    )
    const count = countIdentityRows(db)
    const depois = identityOf(db)
    db.close()
    assert.equal(count, 1)
    assert.equal(depois, id)
  })

  it('as restrições do próprio SQLite também impedem uma segunda identidade, sem depender dos gatilhos', () => {
    const db = freshDb()
    db.exec(`
      DROP TRIGGER database_identity_single_insert;
      DROP TRIGGER database_identity_no_update;
      DROP TRIGGER database_identity_no_delete;
    `)
    assert.throws(() => insertIdentityRow(db, 2, generateDatabaseIdentityId()), /CHECK constraint failed/)
    assert.throws(() => insertIdentityRow(db, 1, generateDatabaseIdentityId()), /UNIQUE constraint failed/)
    const count = countIdentityRows(db)
    db.close()
    assert.equal(count, 1)
  })

  it('rejeita alterar ou excluir a identidade', () => {
    const db = freshDb()
    const id = identityOf(db)
    assert.throws(
      () => db.prepare('UPDATE database_identity SET identityId = ?').run(generateDatabaseIdentityId()),
      /não pode ser alterada/,
    )
    assert.throws(() => db.prepare('DELETE FROM database_identity').run(), /não pode ser excluída/)
    const depois = identityOf(db)
    db.close()
    assert.equal(depois, id)
  })

  it('a verificação aceita a identidade esperada correta, inclusive em maiúsculas', () => {
    const db = freshDb()
    const id = identityOf(db)
    const exata = verifyDatabaseIdentity(db, id)
    const maiuscula = verifyDatabaseIdentity(db, id.toUpperCase())
    db.close()
    assert.deepEqual(exata, { ok: true, identityId: id })
    assert.deepEqual(maiuscula, { ok: true, identityId: id })
  })

  it('a verificação recusa identidade esperada diferente', () => {
    const db = freshDb()
    const result = verifyDatabaseIdentity(db, generateDatabaseIdentityId())
    db.close()
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.equal(result.reason, 'mismatch')
  })

  it('a verificação recusa identidade esperada com formato inválido', () => {
    const db = freshDb()
    const results = ['', 'nao-e-um-uuid', '1234'].map((valor) => verifyDatabaseIdentity(db, valor))
    db.close()
    for (const result of results) {
      assert.equal(result.ok, false)
      if (!result.ok) assert.equal(result.reason, 'invalid_expected')
    }
  })

  it('banco anterior à 0004 não tem identidade: a consulta fica ausente e a verificação recusa, sem alterar o banco', () => {
    const db = dbAtVersion3(newPath())
    const lookup = readDatabaseIdentity(db)
    const result = verifyDatabaseIdentity(db, generateDatabaseIdentityId())
    const tabela = (
      db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'database_identity'").get() as { n: number }
    ).n
    db.close()
    assert.equal(lookup.status, 'ausente')
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.reason, 'missing')
    assert.equal(tabela, 0)
  })

  it('a verificação recusa um banco com mais de um registro (estado corrompido simulado em banco temporário)', () => {
    const db = freshDb()
    const id = generateDatabaseIdentityId()
    db.exec(`
      DROP TRIGGER database_identity_single_insert;
      DROP TRIGGER database_identity_no_update;
      DROP TRIGGER database_identity_no_delete;
      DROP TABLE database_identity;
      CREATE TABLE database_identity (singleton INTEGER, identityId TEXT, createdAt TEXT);
    `)
    insertIdentityRow(db, 1, id)
    insertIdentityRow(db, 2, generateDatabaseIdentityId())
    const lookup = readDatabaseIdentity(db)
    const result = verifyDatabaseIdentity(db, id)
    db.close()
    assert.equal(lookup.status, 'inconsistente')
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.reason, 'inconsistent')
  })

  it('mantém a integridade SQLite e as chaves estrangeiras íntegras após a 0004', () => {
    const db = freshDb()
    const campaign = createCampaign(db, { name: 'Integridade 0004', description: null })
    createCharacterDataSection(db, { campaignId: campaign.id, title: 'Seção', content: 'texto' })
    const integrity = (db.prepare('PRAGMA integrity_check').all() as { integrity_check: string }[]).map(
      (r) => r.integrity_check,
    )
    const fk = db.prepare('PRAGMA foreign_key_check').all()
    db.close()
    assert.deepEqual(integrity, ['ok'])
    assert.deepEqual(fk, [])
  })
})

describe('execução das migrações: passo afterUp', () => {
  it('se o passo afterUp falhar, a migração inteira é desfeita', () => {
    const db = openDatabase(newPath())
    try {
      const quebrada: Migration[] = [
        {
          version: 1,
          name: '0001_teste_com_falha',
          up: 'CREATE TABLE teste_falha (id INTEGER PRIMARY KEY);',
          afterUp: () => {
            throw new Error('falha simulada')
          },
        },
      ]
      assert.throws(() => runMigrations(db, quebrada), /falha simulada/)
      const tabela = (db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'teste_falha'").get() as { n: number }).n
      // A transação da execução inclui a criação de schema_migrations: após a falha, a tabela não existe ou está vazia.
      const controle = (db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get() as { n: number }).n
      const registros = controle === 0 ? 0 : (db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get() as { n: number }).n
      assert.equal(tabela, 0)
      assert.equal(registros, 0)
    } finally {
      db.close()
    }
  })
})