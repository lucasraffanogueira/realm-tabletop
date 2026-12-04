import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { after, describe, it } from 'node:test'
import { getServerConfig } from '../serverConfig.js'
import { MAIN_DATABASE_PATH as CONNECTION_MAIN_PATH, openDatabase } from './connection.js'
import { readDatabaseIdentity } from './databaseIdentity.js'
import { MAIN_DATABASE_PATH, resolveMainDatabaseLocation, resolveMainDatabasePath } from './databasePath.js'
import { migrateExistingDatabase } from './migrateCommand.js'
import { migrations, runMigrations } from './migrations.js'
import { buildActivationText } from './storageActivation.js'
import { createTestSandbox } from './writeGuard.js'

// Caminho legado no Windows, quando não há configuração externa. Esta etapa não muda esse caminho.
const EXPECTED_MAIN_PATH_WINDOWS = join(import.meta.dirname, '..', '..', 'data', 'realm-tabletop.sqlite')
const SOME_UUID = '50de048b-9367-4a80-b74e-3df826c3c685'

// Pasta temporária exclusiva deste teste. APPDATA é sempre injetado: o perfil real nunca é lido.
const tempDir = createTestSandbox('realm-tabletop-path-test-')
after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

let counter = 0
function nextFolder(prefix: string): string {
  counter += 1
  return join(tempDir, `${prefix}-${counter}`)
}

// APPDATA temporário sem nenhum arquivo de configuração.
function appDataWithoutConfig(): { APPDATA: string } {
  const appData = nextFolder('appdata')
  mkdirSync(appData, { recursive: true })
  return { APPDATA: appData }
}

// APPDATA temporário com apenas config.json (configuração incompleta: útil para testar recusas).
function appDataWithConfigOnly(content: string): { APPDATA: string } {
  const appData = nextFolder('appdata')
  mkdirSync(join(appData, 'RealmTabletop'), { recursive: true })
  writeFileSync(join(appData, 'RealmTabletop', 'config.json'), content)
  return { APPDATA: appData }
}

// APPDATA temporário com a ativação completa: config.json e storage-activation.json compatíveis.
function activatedAppData(dataRoot: string, identityId: string): { APPDATA: string } {
  const appData = nextFolder('appdata')
  mkdirSync(join(appData, 'RealmTabletop'), { recursive: true })
  writeFileSync(join(appData, 'RealmTabletop', 'config.json'), JSON.stringify({ dataRoot, databaseIdentity: identityId }))
  writeFileSync(join(appData, 'RealmTabletop', 'storage-activation.json'), buildActivationText(dataRoot, identityId))
  return { APPDATA: appData }
}

// Pasta de dados temporária com banco migrado (criado somente aqui). Devolve também a identidade real do banco.
function validDataRoot(): { dataRoot: string; databasePath: string; identityId: string } {
  const dataRoot = nextFolder('dados')
  const databasePath = join(dataRoot, 'database', 'realm-tabletop.sqlite')
  const db = openDatabase(databasePath)
  runMigrations(db)
  const lookup = readDatabaseIdentity(db)
  db.close()
  if (lookup.status !== 'ok') throw new Error('banco de teste sem identidade')
  return { dataRoot, databasePath, identityId: lookup.identity.identityId }
}

describe('resolvedor sem configuração externa', () => {
  it('mantém exatamente o caminho atual no C:', { skip: process.platform === 'win32' ? false : 'o caminho esperado é o do Windows' }, () => {
    assert.equal(resolveMainDatabasePath(), EXPECTED_MAIN_PATH_WINDOWS)
  })

  it('o caminho padrão é absoluto e termina em backend/data/realm-tabletop.sqlite', () => {
    const path = resolveMainDatabasePath()
    assert.ok(isAbsolute(path))
    assert.equal(basename(path), 'realm-tabletop.sqlite')
    assert.equal(basename(dirname(path)), 'data')
  })

  it('a constante e a reexportação apontam para o caminho padrão', () => {
    assert.equal(MAIN_DATABASE_PATH, resolveMainDatabasePath())
    assert.equal(CONNECTION_MAIN_PATH, resolveMainDatabasePath())
  })

  it('sem configuração, usa o caminho padrão e não cria nada em APPDATA', () => {
    const env = appDataWithoutConfig()
    const location = resolveMainDatabaseLocation({ env })
    assert.equal(location.ok, true)
    if (!location.ok) return
    assert.equal(location.source, 'default')
    assert.equal(location.databasePath, resolveMainDatabasePath())
    assert.equal(existsSync(join(env.APPDATA, 'RealmTabletop')), false)
    assert.equal(existsSync(join(env.APPDATA, 'RealmTabletop', 'config.json')), false)
  })

  it('sem APPDATA definido, recusa com erro em vez de assumir o padrão', () => {
    assert.equal(resolveMainDatabaseLocation({ env: {} }).ok, false)
  })
})

describe('resolvedor com ativação completa', () => {
  it('calcula <dataRoot>\\database\\realm-tabletop.sqlite e devolve o UUID configurado', () => {
    const { dataRoot, databasePath, identityId } = validDataRoot()
    const location = resolveMainDatabaseLocation({ env: activatedAppData(dataRoot, identityId) })
    assert.equal(location.ok, true)
    if (!location.ok || location.source !== 'config') return
    assert.equal(location.databasePath, databasePath)
    assert.equal(location.expectedIdentityId, identityId)
    assert.notEqual(location.databasePath, resolveMainDatabasePath())
  })

  it('dataRoot inexistente: erro, sem fallback para o C: e sem criar a pasta', () => {
    const dataRoot = nextFolder('nao-existe')
    const location = resolveMainDatabaseLocation({ env: activatedAppData(dataRoot, SOME_UUID) })
    assert.equal(location.ok, false)
    assert.equal(existsSync(dataRoot), false)
  })

  it('pasta existe mas sem banco: recusa e não cria a pasta database nem o banco', () => {
    const dataRoot = nextFolder('sem-banco')
    mkdirSync(dataRoot, { recursive: true })
    const location = resolveMainDatabaseLocation({ env: activatedAppData(dataRoot, SOME_UUID) })
    assert.equal(location.ok, false)
    assert.equal(existsSync(join(dataRoot, 'database')), false)
  })

  it('banco com 0 bytes é recusado e continua com 0 bytes', () => {
    const dataRoot = nextFolder('zero')
    const databasePath = join(dataRoot, 'database', 'realm-tabletop.sqlite')
    mkdirSync(join(dataRoot, 'database'), { recursive: true })
    writeFileSync(databasePath, '')
    const location = resolveMainDatabaseLocation({ env: activatedAppData(dataRoot, SOME_UUID) })
    assert.equal(location.ok, false)
    assert.equal(statSync(databasePath).size, 0)
  })

  it('arquivo que não é SQLite é recusado e não é alterado', () => {
    const dataRoot = nextFolder('texto')
    const databasePath = join(dataRoot, 'database', 'realm-tabletop.sqlite')
    mkdirSync(join(dataRoot, 'database'), { recursive: true })
    writeFileSync(databasePath, 'isto nao e um banco de dados')
    const location = resolveMainDatabaseLocation({ env: activatedAppData(dataRoot, SOME_UUID) })
    assert.equal(location.ok, false)
    assert.equal(readFileSync(databasePath, 'utf8'), 'isto nao e um banco de dados')
  })
})

describe('resolvedor com configuração inválida ou incompleta', () => {
  it('JSON malformado: erro, sem usar o banco do C:', () => {
    assert.equal(resolveMainDatabaseLocation({ env: appDataWithConfigOnly('{ "dataRoot": ') }).ok, false)
  })

  it('dataRoot vazio: erro, sem usar o banco do C:', () => {
    assert.equal(resolveMainDatabaseLocation({ env: appDataWithConfigOnly(`{"dataRoot": "", "databaseIdentity": "${SOME_UUID}"}`) }).ok, false)
  })

  it('dataRoot ausente: erro, sem usar o banco do C:', () => {
    assert.equal(resolveMainDatabaseLocation({ env: appDataWithConfigOnly(`{"databaseIdentity": "${SOME_UUID}"}`) }).ok, false)
  })

  it('UUID ausente: erro, sem usar o banco do C:', () => {
    const { dataRoot } = validDataRoot()
    assert.equal(resolveMainDatabaseLocation({ env: appDataWithConfigOnly(JSON.stringify({ dataRoot })) }).ok, false)
  })

  it('UUID malformado: erro, sem usar o banco do C:', () => {
    const { dataRoot } = validDataRoot()
    assert.equal(resolveMainDatabaseLocation({ env: appDataWithConfigOnly(JSON.stringify({ dataRoot, databaseIdentity: 'nao-e-um-uuid' })) }).ok, false)
  })

  it('config.json sem marcador de ativação: recusa', () => {
    const { dataRoot, identityId } = validDataRoot()
    const location = resolveMainDatabaseLocation({ env: appDataWithConfigOnly(JSON.stringify({ dataRoot, databaseIdentity: identityId })) })
    assert.equal(location.ok, false)
  })
})

describe('servidor e db:migrate usam o mesmo resolvedor', () => {
  it('sem configuração, o servidor recebe o caminho padrão e o modo legado', () => {
    const server = getServerConfig({ env: appDataWithoutConfig() })
    assert.equal(server.ok, true)
    if (!server.ok) return
    assert.equal(server.config.databasePath, resolveMainDatabasePath())
    assert.equal(server.config.databaseSource, 'default')
    assert.equal(server.config.expectedIdentityId, null)
  })

  it('com ativação completa, servidor e migração resolvem o mesmo caminho e o mesmo UUID', () => {
    const { dataRoot, databasePath, identityId } = validDataRoot()
    const env = activatedAppData(dataRoot, identityId)
    const server = getServerConfig({ env })
    const location = resolveMainDatabaseLocation({ env })
    assert.equal(server.ok, true)
    assert.equal(location.ok, true)
    if (!server.ok || !location.ok) return
    assert.equal(server.config.databaseSource, 'config')
    assert.equal(server.config.databasePath, databasePath)
    assert.equal(location.databasePath, server.config.databasePath)
    assert.equal(server.config.expectedIdentityId, identityId)
    assert.deepEqual(migrateExistingDatabase(location.databasePath), { status: 'done', applied: [] })
  })

  it('host fixo em 127.0.0.1 e porta padrão 3001', () => {
    const server = getServerConfig({ env: appDataWithoutConfig() })
    assert.equal(server.ok, true)
    if (!server.ok) return
    assert.equal(server.config.host, '127.0.0.1')
    assert.equal(server.config.port, 3001)
  })

  it('a variável PORT continua sendo respeitada', () => {
    const server = getServerConfig({ env: { ...appDataWithoutConfig(), PORT: '4123' } })
    assert.equal(server.ok, true)
    if (!server.ok) return
    assert.equal(server.config.port, 4123)
  })

  it('configuração inválida: o servidor recebe erro, sem configuração de banco', () => {
    assert.equal(getServerConfig({ env: appDataWithConfigOnly('{ quebrado') }).ok, false)
  })
})

describe('db:migrate (migrateExistingDatabase)', () => {
  it('recusa caminho inexistente sem criar arquivo nem pasta', () => {
    const folder = join(tempDir, 'pasta-inexistente')
    const path = join(folder, 'nao-existe.sqlite')
    assert.notEqual(path, MAIN_DATABASE_PATH)
    assert.equal(migrateExistingDatabase(path).status, 'refused')
    assert.equal(existsSync(path), false)
    assert.equal(existsSync(folder), false)
  })

  it('recusa quando o caminho aponta para uma pasta, sem alterar nada', () => {
    assert.equal(migrateExistingDatabase(tempDir).status, 'refused')
  })

  it('recusa arquivo de 0 bytes e não o altera', () => {
    const path = join(nextFolder('vazio'), 'banco.sqlite')
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, '')
    assert.equal(migrateExistingDatabase(path).status, 'refused')
    assert.equal(statSync(path).size, 0)
  })

  it('recusa arquivo sem assinatura SQLite e não o altera', () => {
    const path = join(nextFolder('sem-assinatura'), 'banco.sqlite')
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, 'nao e um banco de dados, apenas texto')
    assert.equal(migrateExistingDatabase(path).status, 'refused')
    assert.equal(readFileSync(path, 'utf8'), 'nao e um banco de dados, apenas texto')
  })

  it('aplica as migrações pendentes em banco temporário válido e depois não aplica nada', () => {
    const path = join(nextFolder('existente'), 'banco.sqlite')
    mkdirSync(dirname(path), { recursive: true })
    const db = openDatabase(path)
    db.exec('CREATE TABLE marcador (id INTEGER PRIMARY KEY);')
    db.close()
    const first = migrateExistingDatabase(path)
    assert.equal(first.status, 'done')
    if (first.status !== 'done') return
    assert.deepEqual(first.applied, migrations.map((m) => m.name))
    assert.deepEqual(migrateExistingDatabase(path), { status: 'done', applied: [] })
  })
})