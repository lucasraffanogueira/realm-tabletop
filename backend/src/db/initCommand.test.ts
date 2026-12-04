// Instalação nova: cria o banco só quando não há nada. Tudo em pasta temporária; o banco real não é aberto.
import assert from 'node:assert/strict'
import { existsSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { checkDatabaseIdentityReadOnly } from './identityCheck.js'
import { initNewDatabase } from './initCommand.js'
import { checkMigrationCompatibilityReadOnly } from './migrationCompatibility.js'
import { migrations } from './migrations.js'
import { createTestSandbox } from './writeGuard.js'

const tempDir = createTestSandbox('realm-tabletop-init-')
after(() => rmSync(tempDir, { recursive: true, force: true }))

describe('criação do banco numa instalação nova', () => {
  it('cria o banco migrado, que passa nas checagens de inicialização', () => {
    const databasePath = join(tempDir, 'data', 'realm-tabletop.sqlite')
    const result = initNewDatabase({ ok: true, source: 'default', databasePath })
    assert.equal(result.status, 'done')
    assert.ok(existsSync(databasePath))
    assert.equal(checkDatabaseIdentityReadOnly({ databasePath, expectedIdentityId: null }).ok, true)
    assert.equal(checkMigrationCompatibilityReadOnly(databasePath, migrations).status, 'ok')
  })

  it('banco existente: recusa e não altera o arquivo', () => {
    const databasePath = join(tempDir, 'existente', 'realm-tabletop.sqlite')
    initNewDatabase({ ok: true, source: 'default', databasePath })
    const before = statSync(databasePath).mtimeMs
    const again = initNewDatabase({ ok: true, source: 'default', databasePath })
    assert.equal(again.status, 'refused')
    assert.equal(statSync(databasePath).mtimeMs, before)
  })

  it('pasta de dados configurada ou configuração inválida: recusa sem criar nada', () => {
    const databasePath = join(tempDir, 'config', 'database', 'realm-tabletop.sqlite')
    const configured = initNewDatabase({ ok: true, source: 'config', dataRoot: join(tempDir, 'config'), databasePath, expectedIdentityId: 'x' })
    assert.equal(configured.status, 'refused')
    assert.equal(initNewDatabase({ ok: false, message: 'inválida' }).status, 'refused')
    assert.ok(!existsSync(databasePath))
  })
})
