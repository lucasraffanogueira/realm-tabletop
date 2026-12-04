import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { openDatabase } from './connection.js'
import { migrateMainDatabase } from './migrateCommand.js'
import {
  checkMigrationCompatibilityReadOnly,
  evaluateMigrationSequence,
  MigrationCompatibilityError,
  type AppliedMigrationRow,
} from './migrationCompatibility.js'
import { migrations, runMigrations, type Migration } from './migrations.js'
import { createTestSandbox } from './writeGuard.js'

// Compatibilidade entre versões do código e do banco (COMANDO 070). Somente bancos temporários.
const dir = createTestSandbox('realm-compat-test-')
after(() => rmSync(dir, { recursive: true, force: true }))
let counter = 0
function newPath(): string {
  counter += 1
  return join(dir, `banco-${counter}.sqlite`)
}

function withDb<T>(path: string, fn: (db: DatabaseSync) => T): T {
  const db = openDatabase(path)
  try {
    return fn(db)
  } finally {
    db.close()
  }
}

const upTo = (version: number): Migration[] => migrations.filter((m) => m.version <= version)
const asApplied = (list: Migration[]): AppliedMigrationRow[] => list.map((m) => ({ version: m.version, name: m.name }))

function makeDb(path: string, version: number): void {
  withDb(path, (db) => {
    runMigrations(db, upTo(version))
  })
}

function addFutureVersion(path: string): void {
  withDb(path, (db) => {
    // Versão futura: a 19 (a 18 já é conhecida: token de costas).
    db.prepare('INSERT INTO schema_migrations (version, name, appliedAt) VALUES (19, ?, ?)').run('0019_versao_futura', '2026-11-21T00:00:00.000Z')
  })
}

// Esquema e registros de migração: qualquer alteração silenciosa aparece aqui.
function snapshot(path: string): string {
  return withDb(path, (db) =>
    JSON.stringify({
      schema: db.prepare('SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name').all(),
      migrations: db.prepare('SELECT version, name, appliedAt FROM schema_migrations ORDER BY version').all(),
    }),
  )
}

const sha256 = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')

describe('avaliação da sequência de migrações (função pura)', () => {
  it('banco na 0004 com código atual: as migrações 0005, 0006 e 0007 ficam pendentes', () => {
    const result = evaluateMigrationSequence(asApplied(upTo(4)), migrations)
    assert.equal(result.status, 'ok')
    if (result.status === 'ok') assert.deepEqual(result.pending.map((m) => m.version), [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18])
  })

  it('banco na 0005 com código atual: as migrações 0006 e 0007 ficam pendentes', () => {
    const result = evaluateMigrationSequence(asApplied(upTo(5)), migrations)
    assert.equal(result.status, 'ok')
    if (result.status === 'ok') assert.deepEqual(result.pending.map((m) => m.version), [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18])
  })

  it('banco na 0005 com código antigo (até a 0004): versão desconhecida, sem pendências', () => {
    const result = evaluateMigrationSequence(asApplied(upTo(5)), upTo(4))
    assert.equal(result.status, 'versao_desconhecida')
    if (result.status === 'versao_desconhecida') {
      assert.deepEqual(result.unknownVersions, [5])
      assert.equal(result.highestKnown, 4)
      assert.match(result.message, /não conhece/)
      assert.match(result.message, /Nenhuma migração foi aplicada/)
    }
  })

  it('versão futura (19) no banco: recusada e informada', () => {
    // Até a 0018 (token de costas) tudo é conhecido pelo código; a versão futura passa a ser a 19.
    const applied = [...asApplied(upTo(18)), { version: 19, name: '0019_versao_futura' }]
    const result = evaluateMigrationSequence(applied, migrations)
    assert.equal(result.status, 'versao_desconhecida')
    if (result.status === 'versao_desconhecida') assert.deepEqual(result.unknownVersions, [19])
  })

  it('lacuna na sequência (1, 2, 4): recusada', () => {
    const applied = [asApplied(upTo(1))[0], asApplied(upTo(2))[1], { version: 4, name: '0004_create_database_identity' }]
    const result = evaluateMigrationSequence(applied, migrations)
    assert.equal(result.status, 'sequencia_invalida')
  })

  it('nome divergente em uma versão conhecida: recusado', () => {
    const applied = [{ version: 1, name: '0001_nome_trocado' }]
    const result = evaluateMigrationSequence(applied, migrations)
    assert.equal(result.status, 'nome_divergente')
    if (result.status === 'nome_divergente') assert.equal(result.version, 1)
  })

  it('sem registros de migração: todas as migrações conhecidas estão pendentes', () => {
    const result = evaluateMigrationSequence([], migrations)
    assert.equal(result.status, 'ok')
    if (result.status === 'ok') assert.equal(result.pending.length, migrations.length)
  })
})

describe('runMigrations recusa sem alterar nada', () => {
  it('código antigo (até a 0004) sobre banco com a 0005: erro de compatibilidade, esquema e registros idênticos', () => {
    const path = newPath()
    makeDb(path, 5)
    const before = snapshot(path)
    withDb(path, (db) => {
      assert.throws(
        () => runMigrations(db, upTo(4)),
        (error: unknown) => error instanceof MigrationCompatibilityError && /não conhece/.test(error.message),
      )
    })
    assert.equal(snapshot(path), before)
  })

  it('banco com versão futura: runMigrations recusa e não cria nem altera tabelas', () => {
    const path = newPath()
    makeDb(path, 9)
    addFutureVersion(path)
    const before = snapshot(path)
    withDb(path, (db) => {
      assert.throws(() => runMigrations(db), MigrationCompatibilityError)
    })
    assert.equal(snapshot(path), before)
  })

  it('reexecução numa versão já atual não aplica nada e não grava nada', () => {
    const path = newPath()
    makeDb(path, 18)
    const before = snapshot(path)
    const applied = withDb(path, (db) => runMigrations(db))
    assert.deepEqual(applied, [])
    assert.equal(snapshot(path), before)
  })
})

describe('matriz de compatibilidade 0004 x 0005', () => {
  it('código 0004 sobre banco 0004: nada pendente', () => {
    const path = newPath()
    makeDb(path, 4)
    assert.deepEqual(withDb(path, (db) => runMigrations(db, upTo(4))), [])
  })

  it('código atual sobre banco 0004: aplica 0005, 0006 e 0007, nada mais', () => {
    const path = newPath()
    makeDb(path, 4)
    assert.deepEqual(withDb(path, (db) => runMigrations(db)), ['0005_create_narrative_messages', '0006_create_gm_guides', '0007_create_npc_cards', '0008_create_character_sheets', '0009_create_narrative_turns', '0010_allow_campaign_deletion_with_history', '0011_character_data_folders', '0012_create_tabletop', '0013_create_tabletop_terrain', '0014_tabletop_scenarios', '0015_tabletop_images_and_snapshots', '0016_tabletop_location_suggestions', '0017_tabletop_token_scale_and_appearance', '0018_tabletop_token_back_image'])
  })

  it('código atual sobre banco 0005: aplica a 0006 e a 0007', () => {
    const path = newPath()
    makeDb(path, 5)
    assert.deepEqual(withDb(path, (db) => runMigrations(db)), ['0006_create_gm_guides', '0007_create_npc_cards', '0008_create_character_sheets', '0009_create_narrative_turns', '0010_allow_campaign_deletion_with_history', '0011_character_data_folders', '0012_create_tabletop', '0013_create_tabletop_terrain', '0014_tabletop_scenarios', '0015_tabletop_images_and_snapshots', '0016_tabletop_location_suggestions', '0017_tabletop_token_scale_and_appearance', '0018_tabletop_token_back_image'])
  })

  it('código 0004 sobre banco 0005: recusado (ver testes acima)', () => {
    const path = newPath()
    makeDb(path, 5)
    assert.throws(() => withDb(path, (db) => runMigrations(db, upTo(4))), MigrationCompatibilityError)
  })
})

describe('verificação somente leitura', () => {
  it('banco na 0004 é compatível: as pendências 0005, 0006 e 0007 não bloqueiam a inicialização', () => {
    const path = newPath()
    makeDb(path, 4)
    const before = sha256(path)
    const result = checkMigrationCompatibilityReadOnly(path, migrations)
    assert.equal(result.status, 'ok')
    if (result.status === 'ok') assert.deepEqual(result.pending.map((m) => m.version), [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18])
    assert.equal(sha256(path), before)
  })

  it('banco com versão futura é recusado na leitura, sem alterar o arquivo', () => {
    const path = newPath()
    makeDb(path, 9)
    addFutureVersion(path)
    const before = sha256(path)
    const result = checkMigrationCompatibilityReadOnly(path, migrations)
    assert.equal(result.status, 'versao_desconhecida')
    assert.equal(sha256(path), before)
  })

  it('arquivo inexistente: erro de leitura e nenhum arquivo criado', () => {
    const path = newPath()
    const result = checkMigrationCompatibilityReadOnly(path, migrations)
    assert.equal(result.status, 'erro_leitura')
    assert.equal(existsSync(path), false)
  })
})

describe('db:migrate recusa antes de escrever', () => {
  it('banco com versão futura: recusado pelo comando de migração e arquivo idêntico', () => {
    const path = newPath()
    makeDb(path, 9)
    addFutureVersion(path)
    const before = sha256(path)
    const result = migrateMainDatabase({ databasePath: path, expectedIdentityId: null })
    assert.equal(result.status, 'refused')
    if (result.status === 'refused') assert.match(result.message, /antes de qualquer escrita/)
    assert.equal(sha256(path), before)
  })

  it('banco na 0004: o comando aplica 0005, 0006 e 0007', () => {
    const path = newPath()
    makeDb(path, 4)
    const result = migrateMainDatabase({ databasePath: path, expectedIdentityId: null })
    assert.deepEqual(result, { status: 'done', applied: ['0005_create_narrative_messages', '0006_create_gm_guides', '0007_create_npc_cards', '0008_create_character_sheets', '0009_create_narrative_turns', '0010_allow_campaign_deletion_with_history', '0011_character_data_folders', '0012_create_tabletop', '0013_create_tabletop_terrain', '0014_tabletop_scenarios', '0015_tabletop_images_and_snapshots', '0016_tabletop_location_suggestions', '0017_tabletop_token_scale_and_appearance', '0018_tabletop_token_back_image'] })
  })
})