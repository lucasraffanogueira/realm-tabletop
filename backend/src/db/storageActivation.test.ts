import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { prepareStartup } from '../startup.js'
import { openDatabase } from './connection.js'
import { generateDatabaseIdentityId, readDatabaseIdentity } from './databaseIdentity.js'
import { resolveMainDatabaseLocation, resolveMainDatabasePath } from './databasePath.js'
import { runMigrations } from './migrations.js'
import { ACTIVATION_FILE_NAME, buildActivationText, readStorageActivation, writeNewFileSafely } from './storageActivation.js'
import { createTestSandbox } from './writeGuard.js'

// Todos os arquivos deste teste ficam em pastas temporárias. APPDATA é sempre injetado: o perfil real nunca é tocado.
const tempDir = createTestSandbox('realm-tabletop-activation-test-')
after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

let counter = 0
function nextFolder(prefix: string): string {
  counter += 1
  return join(tempDir, `${prefix}-${counter}`)
}

function newAppData(): string {
  const appData = nextFolder('appdata')
  mkdirSync(appData, { recursive: true })
  return appData
}

function configFileOf(appData: string): string {
  return join(appData, 'RealmTabletop', 'config.json')
}

function markerFileOf(appData: string): string {
  return join(appData, 'RealmTabletop', ACTIVATION_FILE_NAME)
}

function writeConfigFile(appData: string, text: string): void {
  mkdirSync(join(appData, 'RealmTabletop'), { recursive: true })
  writeFileSync(configFileOf(appData), text)
}

function writeMarkerFile(appData: string, text: string): void {
  mkdirSync(join(appData, 'RealmTabletop'), { recursive: true })
  writeFileSync(markerFileOf(appData), text)
}

function configJson(dataRoot: string, identityId: string): string {
  return JSON.stringify({ dataRoot, databaseIdentity: identityId })
}

// Pasta de dados temporária com banco migrado (criado somente aqui).
function dataRootWithDb(): { dataRoot: string; databasePath: string; identityId: string } {
  const dataRoot = nextFolder('dados')
  const databasePath = join(dataRoot, 'database', 'realm-tabletop.sqlite')
  const db = openDatabase(databasePath)
  runMigrations(db)
  const lookup = readDatabaseIdentity(db)
  db.close()
  if (lookup.status !== 'ok') throw new Error('identidade de teste ausente')
  return { dataRoot, databasePath, identityId: lookup.identity.identityId }
}

// Ativação completa e compatível: config.json e storage-activation.json.
function activate(appData: string, dataRoot: string, identityId: string): void {
  writeConfigFile(appData, configJson(dataRoot, identityId))
  writeMarkerFile(appData, buildActivationText(dataRoot, identityId))
}

// Leitura injetada que simula EACCES para um caminho; os demais caminhos são lidos normalmente.
function accessDeniedFor(target: string): (path: string) => string {
  return (path: string): string => {
    if (path === target) throw Object.assign(new Error('acesso negado'), { code: 'EACCES' })
    return readFileSync(path, 'utf8')
  }
}

describe('regras do marcador de ativação', () => {
  it('ambos ausentes: caminho legado, sem criar nada', () => {
    const appData = newAppData()
    const location = resolveMainDatabaseLocation({ env: { APPDATA: appData } })
    assert.equal(location.ok, true)
    if (!location.ok) return
    assert.equal(location.source, 'default')
    assert.equal(location.databasePath, resolveMainDatabasePath())
    assert.equal(existsSync(join(appData, 'RealmTabletop')), false)
  })

  it('apenas o marcador presente: recusa, sem retorno ao C:', () => {
    const { dataRoot, identityId } = dataRootWithDb()
    const appData = newAppData()
    writeMarkerFile(appData, buildActivationText(dataRoot, identityId))
    const location = resolveMainDatabaseLocation({ env: { APPDATA: appData } })
    assert.equal(location.ok, false)
    if (!location.ok) assert.match(location.message, /config\.json não/)
  })

  it('apenas config.json presente: recusa', () => {
    const { dataRoot, identityId } = dataRootWithDb()
    const appData = newAppData()
    writeConfigFile(appData, configJson(dataRoot, identityId))
    const location = resolveMainDatabaseLocation({ env: { APPDATA: appData } })
    assert.equal(location.ok, false)
    if (!location.ok) assert.match(location.message, /storage-activation\.json não/)
  })

  it('ambos presentes e compatíveis: modo configurado com o caminho e o UUID corretos', () => {
    const { dataRoot, databasePath, identityId } = dataRootWithDb()
    const appData = newAppData()
    activate(appData, dataRoot, identityId)
    const location = resolveMainDatabaseLocation({ env: { APPDATA: appData } })
    assert.equal(location.ok, true)
    if (!location.ok || location.source !== 'config') return
    assert.equal(location.databasePath, databasePath)
    assert.equal(location.expectedIdentityId, identityId)
  })

  it('UUID divergente entre config.json e marcador: recusa', () => {
    const { dataRoot } = dataRootWithDb()
    const appData = newAppData()
    writeConfigFile(appData, configJson(dataRoot, generateDatabaseIdentityId()))
    writeMarkerFile(appData, buildActivationText(dataRoot, generateDatabaseIdentityId()))
    const location = resolveMainDatabaseLocation({ env: { APPDATA: appData } })
    assert.equal(location.ok, false)
    if (!location.ok) assert.match(location.message, /databaseIdentity/)
  })

  it('caminho divergente entre config.json e marcador: recusa', () => {
    const first = dataRootWithDb()
    const second = dataRootWithDb()
    const appData = newAppData()
    writeConfigFile(appData, configJson(first.dataRoot, first.identityId))
    writeMarkerFile(appData, buildActivationText(second.dataRoot, first.identityId))
    const location = resolveMainDatabaseLocation({ env: { APPDATA: appData } })
    assert.equal(location.ok, false)
    if (!location.ok) assert.match(location.message, /dataRoot/)
  })

  it('JSON malformado no marcador ou no config.json: recusa nos dois casos', () => {
    const { dataRoot, identityId } = dataRootWithDb()
    const badMarker = newAppData()
    writeConfigFile(badMarker, configJson(dataRoot, identityId))
    writeMarkerFile(badMarker, '{ "schemaVersion": ')
    assert.equal(resolveMainDatabaseLocation({ env: { APPDATA: badMarker } }).ok, false)
    const badConfig = newAppData()
    writeConfigFile(badConfig, '{ "dataRoot": ')
    writeMarkerFile(badConfig, buildActivationText(dataRoot, identityId))
    assert.equal(resolveMainDatabaseLocation({ env: { APPDATA: badConfig } }).ok, false)
  })

  it('permissão negada (EACCES) no marcador: recusa, sem tratar como ausente', () => {
    const { dataRoot, identityId } = dataRootWithDb()
    const appData = newAppData()
    activate(appData, dataRoot, identityId)
    const location = resolveMainDatabaseLocation({
      env: { APPDATA: appData },
      readText: accessDeniedFor(markerFileOf(appData)),
    })
    assert.equal(location.ok, false)
    if (!location.ok) assert.match(location.message, /acesso negado/)
  })

  it('permissão negada no config.json, com marcador ausente: recusa e não volta ao C:', () => {
    const appData = newAppData()
    const location = resolveMainDatabaseLocation({
      env: { APPDATA: appData },
      readText: accessDeniedFor(configFileOf(appData)),
    })
    assert.equal(location.ok, false)
  })

  it('ENOENT é ausência e EACCES não é: a leitura do marcador distingue os dois casos', () => {
    const appData = newAppData()
    assert.equal(readStorageActivation(markerFileOf(appData)).status, 'ausente')
    assert.equal(readStorageActivation(markerFileOf(appData), accessDeniedFor(markerFileOf(appData))).status, 'invalido')
  })

  it('schemaVersion inválida ou ausente no marcador: recusa', () => {
    const { dataRoot, identityId } = dataRootWithDb()
    const variants = [
      JSON.stringify({ schemaVersion: 2, mode: 'external', dataRoot, databaseIdentity: identityId }),
      JSON.stringify({ schemaVersion: '1', mode: 'external', dataRoot, databaseIdentity: identityId }),
      JSON.stringify({ mode: 'external', dataRoot, databaseIdentity: identityId }),
    ]
    for (const text of variants) {
      const appData = newAppData()
      writeConfigFile(appData, configJson(dataRoot, identityId))
      writeMarkerFile(appData, text)
      assert.equal(resolveMainDatabaseLocation({ env: { APPDATA: appData } }).ok, false, text)
    }
  })

  it('mode inválido ou ausente no marcador: recusa', () => {
    const { dataRoot, identityId } = dataRootWithDb()
    const variants = [
      JSON.stringify({ schemaVersion: 1, mode: 'legacy', dataRoot, databaseIdentity: identityId }),
      JSON.stringify({ schemaVersion: 1, mode: 'local', dataRoot, databaseIdentity: identityId }),
      JSON.stringify({ schemaVersion: 1, dataRoot, databaseIdentity: identityId }),
    ]
    for (const text of variants) {
      const appData = newAppData()
      writeConfigFile(appData, configJson(dataRoot, identityId))
      writeMarkerFile(appData, text)
      assert.equal(resolveMainDatabaseLocation({ env: { APPDATA: appData } }).ok, false, text)
    }
  })

  it('configuração apagada após a ativação: recusa e não volta ao C:', () => {
    const { dataRoot, identityId } = dataRootWithDb()
    const appData = newAppData()
    activate(appData, dataRoot, identityId)
    assert.equal(resolveMainDatabaseLocation({ env: { APPDATA: appData } }).ok, true)
    rmSync(configFileOf(appData))
    const location = resolveMainDatabaseLocation({ env: { APPDATA: appData } })
    assert.equal(location.ok, false)
  })

  it('banco inexistente na pasta configurada: recusa e não cria o banco nem a pasta database', () => {
    const dataRoot = nextFolder('sem-banco')
    mkdirSync(dataRoot, { recursive: true })
    const appData = newAppData()
    activate(appData, dataRoot, generateDatabaseIdentityId())
    const location = resolveMainDatabaseLocation({ env: { APPDATA: appData } })
    assert.equal(location.ok, false)
    assert.equal(existsSync(join(dataRoot, 'database')), false)
  })

  it('banco de outro projeto: a inicialização recusa', () => {
    const dataRoot = nextFolder('outro-projeto')
    const db = openDatabase(join(dataRoot, 'database', 'realm-tabletop.sqlite'))
    db.exec('CREATE TABLE tabela_de_outro_projeto (id INTEGER PRIMARY KEY);')
    db.close()
    const appData = newAppData()
    activate(appData, dataRoot, generateDatabaseIdentityId())
    assert.equal(prepareStartup({ env: { APPDATA: appData } }).ok, false)
  })

  it('db:migrate não contorna a proteção: com marcador apenas, nada é criado', () => {
    const dataRoot = nextFolder('migrate-sem-config')
    mkdirSync(dataRoot, { recursive: true })
    const appData = newAppData()
    writeMarkerFile(appData, buildActivationText(dataRoot, generateDatabaseIdentityId()))
    assert.equal(resolveMainDatabaseLocation({ env: { APPDATA: appData } }).ok, false)
    assert.equal(existsSync(join(dataRoot, 'database')), false)
  })

  it('gravação segura: não sobrescreve arquivo existente e não deixa temporários', () => {
    const appData = newAppData()
    mkdirSync(join(appData, 'RealmTabletop'), { recursive: true })
    const path = markerFileOf(appData)
    writeNewFileSafely(path, 'primeiro\n')
    assert.equal(readFileSync(path, 'utf8'), 'primeiro\n')
    assert.throws(() => writeNewFileSafely(path, 'segundo\n'))
    assert.equal(readFileSync(path, 'utf8'), 'primeiro\n')
    assert.deepEqual(readdirSync(join(appData, 'RealmTabletop')), [ACTIVATION_FILE_NAME])
  })

  it('o texto do marcador segue o formato planejado', () => {
    const parsed = JSON.parse(buildActivationText('D:\\RealmTabletop', '50de048b-9367-4a80-b74e-3df826c3c685'))
    assert.deepEqual(parsed, {
      schemaVersion: 1,
      mode: 'external',
      dataRoot: 'D:\\RealmTabletop',
      databaseIdentity: '50de048b-9367-4a80-b74e-3df826c3c685',
    })
  })
})