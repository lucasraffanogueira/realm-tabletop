// Guarda do banco real para os E2E (COMANDO 075). Lê somente os BYTES do arquivo: nunca abre o banco com SQLite.
// Não existe hash fixo de nenhuma versão no código de teste. A guarda confere:
//   1. identidade: a do config.json do %APPDATA% real aparece nos bytes do arquivo;
//   2. versão observada: o maior nome de migração do registro do código (backend/src/db/migrations.ts) que aparece nos bytes
//      (o nome fica gravado na tabela schema_migrations somente depois de aplicado). Não pode passar da última versão do código;
//   3. estado inteiro: SHA-256 e tamanho do arquivo no início e no fim da execução, calculados na própria execução.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Registro de migrações do código, na ordem de versão.
export function readMigrationRegistry(backendDir) {
  const source = readFileSync(join(backendDir, 'src', 'db', 'migrations.ts'), 'utf8')
  const entries = [...source.matchAll(/version:\s*(\d+),\s*name:\s*'([^']+)'/g)].map((m) => ({ version: Number(m[1]), name: m[2] }))
  assert.ok(entries.length > 0, 'registro de migrações vazio em migrations.ts')
  return entries.sort((a, b) => a.version - b.version)
}

// Identidade gravada na configuração do usuário (somente leitura do JSON de configuração).
export function readIdentityFromConfig(appDataRoot) {
  if (!appDataRoot) return null
  const path = join(appDataRoot, 'RealmTabletop', 'config.json')
  if (!existsSync(path)) return null
  const config = JSON.parse(readFileSync(path, 'utf8'))
  return typeof config.databaseIdentity === 'string' && UUID.test(config.databaseIdentity) ? config.databaseIdentity.toLowerCase() : null
}

// Estado do arquivo do banco real, obtido só por bytes.
export function readRealDbState(realDb, realAppData, registry) {
  const identity = readIdentityFromConfig(realAppData)
  if (!existsSync(realDb)) {
    return { exists: false, sha256: null, bytes: 0, identity, identityInFile: false, observedVersion: 0 }
  }
  const data = readFileSync(realDb)
  const text = data.toString('latin1')
  let observedVersion = 0
  for (const entry of registry) {
    if (text.includes(entry.name)) observedVersion = Math.max(observedVersion, entry.version)
  }
  return {
    exists: true,
    sha256: createHash('sha256').update(data).digest('hex'),
    bytes: data.length,
    identity,
    identityInFile: identity !== null && text.includes(identity),
    observedVersion,
  }
}

export function describeRealDb(state) {
  if (!state.exists) return '(arquivo ausente)'
  return `${state.bytes} bytes, SHA-256 ${state.sha256}, versão observada ${state.observedVersion}, identidade ${state.identity ?? '(não lida)'}`
}

// Antes do E2E: o arquivo existe, a identidade confere e a versão observada não passa da última versão conhecida pelo código.
export function assertRealDbBaseline(state, latestVersion) {
  if (!state.exists) return
  assert.ok(state.identity !== null, 'identidade do banco real não encontrada na configuração do usuário')
  assert.ok(state.identityInFile, 'a identidade da configuração não aparece no arquivo do banco real')
  assert.ok(state.observedVersion >= 1, 'nenhuma migração registrada foi encontrada no banco real')
  assert.ok(
    state.observedVersion <= latestVersion,
    `o banco real está numa versão (${state.observedVersion}) além do que este código conhece (${latestVersion})`,
  )
}

// Depois do E2E: o estado inteiro do arquivo não pode ter mudado (mesmo tamanho e mesmo SHA-256 do início).
export function assertRealDbUnchanged(before, after) {
  if (!before.exists) {
    assert.equal(after.exists, false, 'o banco real apareceu durante o E2E')
    return
  }
  assert.equal(after.bytes, before.bytes, 'o tamanho do banco real mudou durante o E2E')
  assert.equal(after.sha256, before.sha256, 'o conteúdo do banco real mudou durante o E2E')
}
