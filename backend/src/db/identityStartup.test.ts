import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { getServerConfig } from '../serverConfig.js'
import { prepareStartup } from '../startup.js'
import { openDatabase } from './connection.js'
import { generateDatabaseIdentityId, readDatabaseIdentity } from './databaseIdentity.js'
import { resolveMainDatabaseLocation, resolveMainDatabasePath } from './databasePath.js'
import { checkDatabaseIdentityReadOnly } from './identityCheck.js'
import { migrateMainDatabase } from './migrateCommand.js'
import { migrations, runMigrations } from './migrations.js'
import { buildActivationText } from './storageActivation.js'
import { createTestSandbox } from './writeGuard.js'

// Todos os bancos deste teste são TEMPORÁRIOS, criados em pasta de teste. O banco principal não é aberto aqui.
const tempDir = createTestSandbox('realm-tabletop-identity-startup-')
after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

let counter = 0
function nextFolder(prefix: string): string {
  counter += 1
  return join(tempDir, `${prefix}-${counter}`)
}

function hashOf(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

// APPDATA temporário: escreve config.json e storage-activation.json quando os textos são informados.
function writeAppData(configText: string | null, markerText: string | null): { APPDATA: string } {
  const appData = nextFolder('appdata')
  mkdirSync(join(appData, 'RealmTabletop'), { recursive: true })
  if (configText !== null) writeFileSync(join(appData, 'RealmTabletop', 'config.json'), configText)
  if (markerText !== null) writeFileSync(join(appData, 'RealmTabletop', 'storage-activation.json'), markerText)
  return { APPDATA: appData }
}

// Ativação completa e compatível (config.json + marcador).
function activatedEnv(dataRoot: string, identityId: string): { APPDATA: string } {
  return writeAppData(
    JSON.stringify({ dataRoot, databaseIdentity: identityId }),
    buildActivationText(dataRoot, identityId),
  )
}

function configText(dataRoot: string, identityId?: string): string {
  return JSON.stringify(identityId === undefined ? { dataRoot } : { dataRoot, databaseIdentity: identityId })
}

// Banco migrado até a 0004 (a identidade é criada pela própria migração).
function dbWithCurrentSchema(): { dataRoot: string; databasePath: string; identityId: string } {
  const dataRoot = nextFolder('dados-atual')
  const databasePath = join(dataRoot, 'database', 'realm-tabletop.sqlite')
  const db = openDatabase(databasePath)
  runMigrations(db)
  const lookup = readDatabaseIdentity(db)
  db.close()
  if (lookup.status !== 'ok') throw new Error('identidade de teste ausente')
  return { dataRoot, databasePath, identityId: lookup.identity.identityId }
}

// Banco na versão 0003: sem tabela de identidade.
function dbWithVersion3Schema(): { dataRoot: string; databasePath: string } {
  const dataRoot = nextFolder('dados-v3')
  const databasePath = join(dataRoot, 'database', 'realm-tabletop.sqlite')
  const db = openDatabase(databasePath)
  runMigrations(db, migrations.filter((m) => m.version <= 3))
  db.close()
  return { dataRoot, databasePath }
}

// Banco SQLite de outro projeto: nenhuma tabela do Realm Tabletop.
function dbOfAnotherProject(): { dataRoot: string; databasePath: string } {
  const dataRoot = nextFolder('dados-outro')
  const databasePath = join(dataRoot, 'database', 'realm-tabletop.sqlite')
  const db = openDatabase(databasePath)
  db.exec('CREATE TABLE tabela_de_outro_projeto (id INTEGER PRIMARY KEY);')
  db.close()
  return { dataRoot, databasePath }
}

describe('configuração explícita: inicialização', () => {
  it('UUID correto: inicialização aceita, em modo configurado', () => {
    const { dataRoot, identityId } = dbWithCurrentSchema()
    const startup = prepareStartup({ env: activatedEnv(dataRoot, identityId) })
    assert.equal(startup.ok, true)
    if (!startup.ok) return
    assert.equal(startup.identity.mode, 'configured')
    assert.equal(startup.identity.identityId, identityId)
    assert.equal(startup.config.databaseSource, 'config')
  })

  it('UUID diferente do banco: recusa e não altera o banco', () => {
    const { dataRoot, databasePath } = dbWithCurrentSchema()
    const before = hashOf(databasePath)
    const startup = prepareStartup({ env: activatedEnv(dataRoot, generateDatabaseIdentityId()) })
    assert.equal(startup.ok, false)
    if (startup.ok) return
    assert.match(startup.message, /não corresponde/)
    assert.equal(hashOf(databasePath), before)
  })

  it('UUID ausente na configuração: recusa, com motivo claro', () => {
    const { dataRoot } = dbWithCurrentSchema()
    const startup = prepareStartup({ env: writeAppData(configText(dataRoot), null) })
    assert.equal(startup.ok, false)
    if (!startup.ok) assert.match(startup.message, /databaseIdentity ausente/)
  })

  it('UUID malformado na configuração: recusa, com motivo claro', () => {
    const { dataRoot } = dbWithCurrentSchema()
    const startup = prepareStartup({ env: writeAppData(configText(dataRoot, 'nao-e-um-uuid'), null) })
    assert.equal(startup.ok, false)
    if (!startup.ok) assert.match(startup.message, /formato UUID/)
  })

  it('banco sem tabela de identidade (versão 0003): recusa e não aplica a 0004', () => {
    const { dataRoot, databasePath } = dbWithVersion3Schema()
    const before = hashOf(databasePath)
    const startup = prepareStartup({ env: activatedEnv(dataRoot, generateDatabaseIdentityId()) })
    assert.equal(startup.ok, false)
    if (!startup.ok) assert.match(startup.message, /não tem identidade/)
    assert.equal(hashOf(databasePath), before)
  })

  it('banco SQLite de outro projeto: recusa e não altera o arquivo', () => {
    const { dataRoot, databasePath } = dbOfAnotherProject()
    const before = hashOf(databasePath)
    const startup = prepareStartup({ env: activatedEnv(dataRoot, generateDatabaseIdentityId()) })
    assert.equal(startup.ok, false)
    assert.equal(hashOf(databasePath), before)
  })

  it('banco inexistente na pasta configurada: recusa e não cria o banco nem a pasta database', () => {
    const dataRoot = nextFolder('sem-banco')
    mkdirSync(dataRoot, { recursive: true })
    const startup = prepareStartup({ env: activatedEnv(dataRoot, generateDatabaseIdentityId()) })
    assert.equal(startup.ok, false)
    assert.equal(existsSync(join(dataRoot, 'database')), false)
  })

  it('pasta de dados inexistente: recusa e não a cria', () => {
    const dataRoot = nextFolder('nao-existe')
    const startup = prepareStartup({ env: activatedEnv(dataRoot, generateDatabaseIdentityId()) })
    assert.equal(startup.ok, false)
    assert.equal(existsSync(dataRoot), false)
  })

  it('configuração inválida: recusa sem fallback e sem configuração de banco', () => {
    const startup = prepareStartup({ env: writeAppData('{ "dataRoot": ', null) })
    assert.equal(startup.ok, false)
    assert.equal('config' in startup, false)
  })

  it('o UUID não muda ao reabrir nem ao repetir as migrações, e a checagem não grava no arquivo principal', () => {
    const { dataRoot, databasePath, identityId } = dbWithCurrentSchema()
    const env = activatedEnv(dataRoot, identityId)
    const before = hashOf(databasePath)

    const first = prepareStartup({ env })
    const second = prepareStartup({ env })
    assert.equal(first.ok, true)
    assert.equal(second.ok, true)
    if (!first.ok || !second.ok) return
    assert.equal(first.identity.identityId, identityId)
    assert.equal(second.identity.identityId, identityId)
    assert.equal(hashOf(databasePath), before, 'a checagem somente leitura não altera o arquivo principal')

    const db = openDatabase(databasePath)
    const rerun = runMigrations(db)
    const after = readDatabaseIdentity(db)
    db.close()
    assert.deepEqual(rerun, [])
    assert.equal(after.status, 'ok')
    if (after.status === 'ok') assert.equal(after.identity.identityId, identityId)
  })
})

describe('modo legado (sem configuração externa)', () => {
  it('sem configuração: caminho legado e modo legado, sem UUID fixo no código', () => {
    // prepareStartup não é chamado aqui: ele abriria o banco legado real. A checagem legada é testada em banco temporário abaixo.
    const config = getServerConfig({ env: writeAppData(null, null) })
    assert.equal(config.ok, true)
    if (!config.ok) return
    assert.equal(config.config.databaseSource, 'default')
    assert.equal(config.config.databasePath, resolveMainDatabasePath())
    assert.equal(config.config.expectedIdentityId, null)
  })

  it('modo legado exige identidade válida presente, e recusa banco sem identidade', () => {
    const current = dbWithCurrentSchema()
    const ok = checkDatabaseIdentityReadOnly({ databasePath: current.databasePath, expectedIdentityId: null })
    assert.equal(ok.ok, true)
    if (ok.ok) {
      assert.equal(ok.mode, 'legacy')
      assert.equal(ok.identityId, current.identityId)
    }
    const v3 = dbWithVersion3Schema()
    const missing = checkDatabaseIdentityReadOnly({ databasePath: v3.databasePath, expectedIdentityId: null })
    assert.equal(missing.ok, false)
    if (!missing.ok) assert.equal(missing.reason, 'sem_identidade')
  })

  it('db:migrate legado aplica a 0004 em banco 0003 e cria a identidade', () => {
    const v3 = dbWithVersion3Schema()
    const result = migrateMainDatabase({ databasePath: v3.databasePath, expectedIdentityId: null })
    assert.equal(result.status, 'done')
    if (result.status === 'done') assert.deepEqual(result.applied, ['0004_create_database_identity', '0005_create_narrative_messages', '0006_create_gm_guides', '0007_create_npc_cards', '0008_create_character_sheets', '0009_create_narrative_turns', '0010_allow_campaign_deletion_with_history', '0011_character_data_folders', '0012_create_tabletop', '0013_create_tabletop_terrain', '0014_tabletop_scenarios', '0015_tabletop_images_and_snapshots', '0016_tabletop_location_suggestions', '0017_tabletop_token_scale_and_appearance', '0018_tabletop_token_back_image'])
    assert.equal(checkDatabaseIdentityReadOnly({ databasePath: v3.databasePath, expectedIdentityId: null }).ok, true)
  })
})

describe('db:migrate em modo configurado', () => {
  it('UUID divergente: recusa antes de qualquer escrita, sem alterar o arquivo', () => {
    const { dataRoot, databasePath } = dbWithCurrentSchema()
    const location = resolveMainDatabaseLocation({ env: activatedEnv(dataRoot, generateDatabaseIdentityId()) })
    assert.equal(location.ok, true)
    if (!location.ok || location.source !== 'config') return
    const before = hashOf(databasePath)
    const result = migrateMainDatabase({ databasePath: location.databasePath, expectedIdentityId: location.expectedIdentityId })
    assert.equal(result.status, 'refused')
    if (result.status === 'refused') assert.match(result.message, /antes de qualquer escrita/)
    assert.equal(hashOf(databasePath), before)
  })

  it('banco 0003 com UUID configurado: recusa antes de aplicar a 0004, sem alterar o arquivo', () => {
    const { dataRoot, databasePath } = dbWithVersion3Schema()
    const expected = generateDatabaseIdentityId()
    const location = resolveMainDatabaseLocation({ env: activatedEnv(dataRoot, expected) })
    assert.equal(location.ok, true)
    if (!location.ok || location.source !== 'config') return
    const before = hashOf(databasePath)
    const result = migrateMainDatabase({ databasePath: location.databasePath, expectedIdentityId: location.expectedIdentityId })
    assert.equal(result.status, 'refused')
    assert.equal(hashOf(databasePath), before)
    const check = checkDatabaseIdentityReadOnly({ databasePath, expectedIdentityId: expected })
    assert.equal(check.ok, false)
    if (!check.ok) assert.equal(check.reason, 'sem_identidade')
  })

  it('UUID correto: migração aceita, sem pendências, e identidade preservada', () => {
    const { dataRoot, databasePath, identityId } = dbWithCurrentSchema()
    const location = resolveMainDatabaseLocation({ env: activatedEnv(dataRoot, identityId) })
    assert.equal(location.ok, true)
    if (!location.ok || location.source !== 'config') return
    const result = migrateMainDatabase({ databasePath: location.databasePath, expectedIdentityId: location.expectedIdentityId })
    assert.deepEqual(result, { status: 'done', applied: [] })
    assert.equal(checkDatabaseIdentityReadOnly({ databasePath, expectedIdentityId: identityId }).ok, true)
  })
})