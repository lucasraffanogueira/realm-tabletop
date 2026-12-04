import { createTestSandbox } from './writeGuard.js'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { openDatabase } from './connection.js'
import { inspectSqliteFile } from './sqliteFile.js'

// Somente arquivos temporários. O banco principal nunca é aberto nem lido aqui.
const tempDir = createTestSandbox('realm-tabletop-sqlite-test-')
after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

let counter = 0
function freshFolder(): string {
  counter += 1
  const folder = join(tempDir, `pasta-${counter}`)
  mkdirSync(folder, { recursive: true })
  return folder
}

describe('verificação preliminar de arquivo SQLite', () => {
  it('arquivo inexistente é recusado e não é criado', () => {
    const path = join(freshFolder(), 'nao-existe.sqlite')
    assert.equal(inspectSqliteFile(path).ok, false)
    assert.equal(existsSync(path), false)
  })

  it('pasta no lugar do arquivo é recusada', () => {
    assert.equal(inspectSqliteFile(freshFolder()).ok, false)
  })

  it('arquivo com 0 bytes é recusado', () => {
    const path = join(freshFolder(), 'vazio.sqlite')
    writeFileSync(path, '')
    assert.equal(inspectSqliteFile(path).ok, false)
  })

  it('arquivo menor que a assinatura é recusado', () => {
    const path = join(freshFolder(), 'curto.sqlite')
    writeFileSync(path, 'SQLite')
    assert.equal(inspectSqliteFile(path).ok, false)
  })

  it('arquivo de texto que não é SQLite é recusado', () => {
    const path = join(freshFolder(), 'texto.sqlite')
    writeFileSync(path, 'este arquivo tem texto comum, nao um banco de dados')
    assert.equal(inspectSqliteFile(path).ok, false)
  })

  it('banco SQLite temporário válido é aceito', () => {
    const path = join(freshFolder(), 'valido.sqlite')
    const db = openDatabase(path)
    db.exec('CREATE TABLE teste (id INTEGER PRIMARY KEY);')
    db.close()
    assert.equal(inspectSqliteFile(path).ok, true)
  })

  it('a verificação não altera o arquivo', () => {
    const path = join(freshFolder(), 'sem-alteracao.sqlite')
    writeFileSync(path, 'conteudo qualquer, sem assinatura')
    const before = readFileSync(path, 'utf8')
    inspectSqliteFile(path)
    assert.equal(readFileSync(path, 'utf8'), before)
  })
})