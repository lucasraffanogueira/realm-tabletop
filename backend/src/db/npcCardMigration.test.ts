// Migração 0007 (NPC Cards) em bancos TEMPORÁRIOS: aplicação sobre a 0006 com dados, preservação das tabelas anteriores,
// gatilhos e restrições no próprio banco, cascata da campanha, reversão de falha e leitura com a 0007 pendente.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createCampaign } from './campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './connection.js'
import { createGmGuide } from './gmGuideRepository.js'
import { checkMigrationCompatibilityReadOnly } from './migrationCompatibility.js'
import { migrations, runMigrations, type Migration } from './migrations.js'
import { createTestSandbox } from './writeGuard.js'

const tempDir = createTestSandbox('realm-tabletop-npc-migration-test-')
let counter = 0

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

function newPath(): string {
  counter += 1
  const path = join(tempDir, `npc-migration-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH, 'O teste nunca pode usar o banco principal')
  return path
}

type Db = ReturnType<typeof openDatabase>

const upTo = (version: number): Migration[] => migrations.filter((m) => m.version <= version)

const DATA_TABLES = ['campaigns', 'character_data_sections', 'campaign_summaries', 'narrative_messages', 'gm_guides', 'gm_guide_revisions', 'database_identity']

function dataSignature(db: Db): Record<string, string> {
  const out: Record<string, string> = {}
  for (const table of DATA_TABLES) {
    // A coluna folderId (0011) é aditiva: o conteúdo anterior é o que precisa permanecer idêntico.
    const rows = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map((row) => { const { folderId: _folderId, ...rest } = row as Record<string, unknown>; return rest })
    out[table] = createHash('sha256').update(JSON.stringify(rows)).digest('hex')
  }
  return out
}

function npcObjects(db: Db): string[] {
  return (
    db.prepare("SELECT type || ':' || name AS item FROM sqlite_master WHERE name LIKE 'npc_%' OR name LIKE 'idx_npc_%' ORDER BY name").all() as {
      item: string
    }[]
  ).map((row) => row.item)
}

// Banco na 0006 com dados reais de outras áreas: campanha com seção de Character Data e um GM Guide.
function databaseAt0006(): { path: string; campaignA: string; campaignB: string } {
  const path = newPath()
  const db = openDatabase(path)
  runMigrations(db, upTo(6))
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
  db.close()
  return { path, campaignA, campaignB }
}

function insertCard(db: Db, id: string, campaignId: string, archived = false, color = '#E0B25A'): void {
  const now = '2026-11-21T12:00:00.000Z'
  db.prepare(
    `INSERT INTO npc_cards (id, campaignId, name, color, sortOrder, archivedAt, version, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, 0, ?, 1, ?, ?)`,
  ).run(id, campaignId, `NPC ${id.slice(0, 4)}`, color, archived ? now : null, now, now)
  db.prepare(
    `INSERT INTO npc_card_revisions (id, cardId, campaignId, version, origin, name, color, createdAt)
     VALUES (?, ?, ?, 1, 'create', ?, ?, ?)`,
  ).run(`${id}-r1`, id, campaignId, `NPC ${id.slice(0, 4)}`, color, now)
}

const CARD_1 = '22222222-2222-4222-8222-222222222222'
const CARD_2 = '33333333-3333-4333-8333-333333333333'

describe('0007: aplicação sobre a 0006 com dados', () => {
  it('aplica a 0007, preserva as tabelas anteriores byte a byte (hash por tabela) e mantém integridade', () => {
    const { path } = databaseAt0006()
    const db = openDatabase(path)
    const before = dataSignature(db)
    assert.deepEqual(runMigrations(db), ['0007_create_npc_cards', '0008_create_character_sheets', '0009_create_narrative_turns', '0010_allow_campaign_deletion_with_history', '0011_character_data_folders', '0012_create_tabletop', '0013_create_tabletop_terrain', '0014_tabletop_scenarios', '0015_tabletop_images_and_snapshots', '0016_tabletop_location_suggestions', '0017_tabletop_token_scale_and_appearance', '0018_tabletop_token_back_image'])
    assert.deepEqual(dataSignature(db), before, 'nenhuma tabela anterior pode mudar com a 0007')
    assert.equal((db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok')
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0)
    db.close()
  })

  it('cria as tabelas, o índice e os quatro gatilhos esperados', () => {
    const { path } = databaseAt0006()
    const db = openDatabase(path)
    runMigrations(db)
    // Ordem alfabética pelo nome (ORDER BY name no SQL).
    assert.deepEqual(npcObjects(db), [
      'index:idx_npc_cards_campaign_order',
      'table:npc_card_revisions',
      'trigger:npc_card_revisions_no_direct_delete',
      'trigger:npc_card_revisions_no_update',
      'table:npc_cards',
      'trigger:npc_cards_no_direct_delete_unarchived',
      'trigger:npc_revision_matches_card_campaign',
    ])
    db.close()
  })

  it('registra a 0007 uma única vez; executar de novo não aplica nada', () => {
    const { path } = databaseAt0006()
    const db = openDatabase(path)
    runMigrations(db)
    const versions = (db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: number }[]).map((r) => r.version)
    assert.deepEqual(versions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18])
    assert.deepEqual(runMigrations(db), [])
    db.close()
  })

  it('leitura com a 0007 pendente: o código atual aceita o banco 0006 e não altera o arquivo', () => {
    const { path } = databaseAt0006()
    const hashBefore = createHash('sha256').update(readFileSync(path)).digest('hex')
    const result = checkMigrationCompatibilityReadOnly(path, migrations)
    assert.equal(result.status, 'ok')
    if (result.status === 'ok') assert.deepEqual(result.pending.map((m) => m.version), [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18])
    assert.equal(createHash('sha256').update(readFileSync(path)).digest('hex'), hashBefore)
  })
})

describe('0007: restrições e gatilhos aplicados pelo próprio banco', () => {
  function migrated(): { path: string; db: Db; campaignA: string; campaignB: string } {
    const { path, campaignA, campaignB } = databaseAt0006()
    const db = openDatabase(path)
    runMigrations(db)
    return { path, db, campaignA, campaignB }
  }

  it('a cor precisa ser #RRGGBB em maiúsculas: minúsculas, #RGB e texto livre são recusados pelo banco', () => {
    const { db, campaignA } = migrated()
    const now = '2026-11-21T00:00:00.000Z'
    const insert = (color: string) =>
      db
        .prepare(`INSERT INTO npc_cards (id, campaignId, name, color, sortOrder, version, createdAt, updatedAt) VALUES (?, ?, 'X', ?, 0, 1, ?, ?)`)
        .run(randomId(), campaignA, color, now, now)
    assert.throws(() => insert('#e0b25a'))
    assert.throws(() => insert('#FFF'))
    assert.throws(() => insert('vermelho'))
    assert.doesNotThrow(() => insert('#E0B25A'))
    db.close()
  })

  it('ficha não arquivada não pode ser apagada diretamente; arquivada pode, e as revisões saem com ela', () => {
    const { db, campaignA } = migrated()
    insertCard(db, CARD_1, campaignA)
    assert.throws(() => db.prepare('DELETE FROM npc_cards WHERE id = ?').run(CARD_1), /não está arquivada/)
    db.prepare('UPDATE npc_cards SET archivedAt = ? WHERE id = ?').run('2026-11-21T13:00:00.000Z', CARD_1)
    db.prepare('DELETE FROM npc_cards WHERE id = ?').run(CARD_1)
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM npc_card_revisions WHERE cardId = ?').get(CARD_1) as { n: number }).n, 0)
    db.close()
  })

  it('revisões são imutáveis e não podem ser apagadas diretamente enquanto a ficha existe', () => {
    const { db, campaignA } = migrated()
    insertCard(db, CARD_1, campaignA)
    assert.throws(() => db.prepare('UPDATE npc_card_revisions SET name = ? WHERE cardId = ?').run('Outro', CARD_1), /imutáveis/)
    assert.throws(() => db.prepare('DELETE FROM npc_card_revisions WHERE cardId = ?').run(CARD_1), /não podem ser apagadas/)
    db.close()
  })

  it('uma revisão precisa pertencer à mesma ficha e à mesma campanha da ficha', () => {
    const { db, campaignA, campaignB } = migrated()
    insertCard(db, CARD_1, campaignA)
    assert.throws(
      () =>
        db
          .prepare(
            `INSERT INTO npc_card_revisions (id, cardId, campaignId, version, origin, name, color, createdAt)
             VALUES ('x-revisao', ?, ?, 2, 'update', 'Intrusa', '#E0B25A', '2026-11-21T00:00:00.000Z')`,
          )
          .run(CARD_1, campaignB),
      /mesma ficha e à mesma campanha/,
    )
    db.close()
  })

  it('apagar a campanha remove as fichas e as revisões dela, e não toca nas fichas de outra campanha', () => {
    const { db, campaignA, campaignB } = migrated()
    insertCard(db, CARD_1, campaignA)
    insertCard(db, CARD_2, campaignB)
    db.prepare('DELETE FROM campaigns WHERE id = ?').run(campaignA)
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM npc_cards WHERE campaignId = ?').get(campaignA) as { n: number }).n, 0)
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM npc_card_revisions WHERE campaignId = ?').get(campaignA) as { n: number }).n, 0)
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM npc_cards WHERE id = ?').get(CARD_2) as { n: number }).n, 1)
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM gm_guides WHERE campaignId = ?').get(campaignB) as { n: number }).n, 1)
    db.close()
  })
})

describe('0007: falha no meio da migração', () => {
  it('uma 0007 que falha no meio desfaz tudo: nenhuma tabela, índice ou gatilho novo e nenhum registro', () => {
    const { path } = databaseAt0006()
    const db = openDatabase(path)
    const broken: Migration = {
      version: 7,
      name: '0007_create_npc_cards',
      up: `
        CREATE TABLE npc_cards (id TEXT PRIMARY KEY NOT NULL);
        CREATE TABLE npc_card_revisions (id TEXT PRIMARY KEY NOT NULL);
        SELECT * FROM tabela_que_nao_existe;
      `,
    }
    const before = dataSignature(db)
    assert.throws(() => runMigrations(db, [...upTo(6), broken]))
    assert.deepEqual(npcObjects(db), [], 'nenhum objeto da 0007 pode ficar aplicado pela metade')
    assert.deepEqual(
      (db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: number }[]).map((r) => r.version),
      [1, 2, 3, 4, 5, 6],
    )
    assert.deepEqual(dataSignature(db), before)
    assert.equal((db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok')
    db.close()
  })

  it('depois da falha, a aplicação correta conclui a 0007 por completo', () => {
    const { path } = databaseAt0006()
    const db = openDatabase(path)
    assert.throws(() => runMigrations(db, [...upTo(6), { version: 7, name: '0007_create_npc_cards', up: 'SELECT * FROM nada;' }]))
    assert.deepEqual(runMigrations(db), ['0007_create_npc_cards', '0008_create_character_sheets', '0009_create_narrative_turns', '0010_allow_campaign_deletion_with_history', '0011_character_data_folders', '0012_create_tabletop', '0013_create_tabletop_terrain', '0014_tabletop_scenarios', '0015_tabletop_images_and_snapshots', '0016_tabletop_location_suggestions', '0017_tabletop_token_scale_and_appearance', '0018_tabletop_token_back_image'])
    assert.equal(npcObjects(db).length, 7)
    db.close()
  })
})

// Identificador aleatório de teste (UUID v4 simples), sem depender de dados do projeto.
function randomId(): string {
  return `${Math.random().toString(16).slice(2, 10).padEnd(8, '0')}-0000-4000-8000-${Math.random().toString(16).slice(2, 14).padEnd(12, '0')}`
}
