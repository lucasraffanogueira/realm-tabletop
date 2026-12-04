import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import { after, describe, it } from 'node:test'
import { openDatabase } from './connection.js'
import { resolveMainDatabasePath } from './databasePath.js'
import { runMigrations } from './migrations.js'
import {
  assertWriteAllowed,
  canonicalizePath,
  checkWriteTarget,
  computeProtection,
  createTestSandbox,
  decideWriteTarget,
  isInsideFolder,
  isTestContext,
  SANDBOX_MARKER_NAME,
  type ProtectionInfo,
  type SandboxInfo,
} from './writeGuard.js'

const IS_WINDOWS = process.platform === 'win32'
const VALID_UUID = '50de048b-9367-4a80-b74e-3df826c3c685'

// Pasta de teste deste arquivo. Todas as escritas de teste acontecem dentro dela.
const sandbox = createTestSandbox('realm-tabletop-guard-test-')
after(() => {
  rmSync(sandbox, { recursive: true, force: true })
})

function canon(path: string): string {
  const result = canonicalizePath(path)
  if (!result.ok) throw new Error(`caminho nao pode ser resolvido: ${result.reason}`)
  return result.canonical
}

function sandboxInfo(folder: string, markerPresent = true): SandboxInfo {
  return { canonical: canon(folder), markerPresent }
}

function protectionWith(roots: string[]): ProtectionInfo {
  return { status: 'ok', roots, note: 'teste' }
}

function appDataWithConfigText(name: string, text: string): { APPDATA: string } {
  const appData = join(sandbox, name)
  mkdirSync(join(appData, 'RealmTabletop'), { recursive: true })
  writeFileSync(join(appData, 'RealmTabletop', 'config.json'), text)
  return { APPDATA: appData }
}

describe('contexto de teste', () => {
  it('dentro do test runner do Node a proteção está ativa; fora dele, não', () => {
    assert.equal(isTestContext(), true)
    assert.equal(isTestContext({}), false)
  })

  it('a pasta de teste recebe o arquivo de marcação próprio', () => {
    assert.equal(existsSync(join(sandbox, SANDBOX_MARKER_NAME)), true)
  })
})

describe('pastas de teste', () => {
  it('banco temporário criado em pasta de teste é aceito para escrita', () => {
    const path = join(sandbox, 'aceito.sqlite')
    const db = openDatabase(path)
    runMigrations(db)
    db.close()
    assert.equal(existsSync(path), true)
    assert.equal(checkWriteTarget(path).ok, true)
  })

  it('caminho dentro de pasta de teste sem marcação não é aceito', () => {
    const verdict = decideWriteTarget(canon(join(sandbox, 'x.sqlite')), [sandboxInfo(sandbox, false)], protectionWith([]))
    assert.equal(verdict.ok, false)
  })

  it('caminho fora da área descartável é recusado e nada é criado', () => {
    const outsideFolder = join(tmpdir(), `fora-teste-${randomUUID()}`)
    assert.throws(() => assertWriteAllowed(join(outsideFolder, 'x.sqlite')), /Escrita bloqueada/)
    assert.equal(existsSync(outsideFolder), false)
  })

  it('pasta irmã com prefixo igual não é confundida com a pasta de teste', () => {
    const parent = join(sandbox, 'pai')
    assert.equal(isInsideFolder(join(parent, 'filho.sqlite'), parent), true)
    assert.equal(isInsideFolder(parent + 'x', parent), false)
  })
})

describe('áreas protegidas', () => {
  it('banco legado no C: é recusado para escrita, sem abrir o arquivo', () => {
    assert.throws(() => assertWriteAllowed(resolveMainDatabasePath()), /Escrita bloqueada/)
  })

  it('área protegida tem precedência sobre a pasta de teste que a contém', () => {
    const protectedFolder = join(sandbox, 'area-protegida')
    mkdirSync(protectedFolder, { recursive: true })
    const verdict = decideWriteTarget(
      canon(join(protectedFolder, 'x.sqlite')),
      [sandboxInfo(sandbox)],
      protectionWith([canon(protectedFolder)]),
    )
    assert.equal(verdict.ok, false)
  })

  it('pasta de dados de config.json real válido é protegida, mesmo dentro de pasta de teste', () => {
    const dataRoot = join(sandbox, 'dados-configurados')
    mkdirSync(join(dataRoot, 'database'), { recursive: true })
    const env = appDataWithConfigText('appdata-valido', JSON.stringify({ dataRoot, databaseIdentity: VALID_UUID }))
    const protection = computeProtection(env)
    assert.equal(protection.status, 'ok')
    const target = canon(join(dataRoot, 'database', 'realm-tabletop.sqlite'))
    assert.equal(decideWriteTarget(target, [sandboxInfo(sandbox)], protection).ok, false)
  })

  it('sem config.json real, a proteção inclui a pasta do banco legado', () => {
    const empty = join(sandbox, 'appdata-vazio')
    mkdirSync(empty, { recursive: true })
    const protection = computeProtection({ APPDATA: empty })
    assert.equal(protection.status, 'ok')
    assert.equal(protection.roots[0], canon(dirname(resolveMainDatabasePath())))
  })
})

describe('variações de caminho não contornam a proteção', () => {
  it('caminho legado com maiúsculas e minúsculas trocadas continua protegido', () => {
    const legacyVariant = resolveMainDatabasePath().toUpperCase()
    const verdict = decideWriteTarget(
      canon(legacyVariant),
      [sandboxInfo(sandbox)],
      protectionWith([canon(dirname(resolveMainDatabasePath()))]),
    )
    assert.equal(verdict.ok, false)
    assert.equal(checkWriteTarget(legacyVariant).ok, false)
  })

  it('caminho com ".." é recusado, mesmo apontando para dentro da pasta de teste', () => {
    const raw = `${sandbox}${sep}..${sep}${basename(sandbox)}${sep}x.sqlite`
    const verdict = checkWriteTarget(raw)
    assert.equal(verdict.ok, false)
    assert.match(verdict.reason, /\.\./)
  })

  it('caminho relativo é recusado', () => {
    assert.equal(canonicalizePath('relativo\\x.sqlite').ok, false)
  })

  it('pasta protegida com maiúsculas diferentes continua protegida (Windows)', (t) => {
    if (!IS_WINDOWS) return t.skip('comparação de maiúsculas específica do Windows')
    const folder = join(sandbox, 'area-caixa')
    mkdirSync(folder, { recursive: true })
    const variant = join(sandbox, 'AREA-CAIXA', 'x.sqlite')
    assert.equal(decideWriteTarget(canon(variant), [sandboxInfo(sandbox)], protectionWith([canon(folder)])).ok, false)
  })

  it('ponto final no nome do arquivo não contorna a proteção (Windows)', (t) => {
    if (!IS_WINDOWS) return t.skip('nomes com ponto final são específicos do Windows')
    const folder = join(sandbox, 'area-ponto')
    mkdirSync(folder, { recursive: true })
    const variant = join(folder, 'x.sqlite') + '.'
    assert.equal(decideWriteTarget(canon(variant), [sandboxInfo(sandbox)], protectionWith([canon(folder)])).ok, false)
  })

  it('prefixo de caminho estendido (\\\\?\\) é recusado (Windows)', (t) => {
    if (!IS_WINDOWS) return t.skip('caminhos estendidos são específicos do Windows')
    const verdict = checkWriteTarget(`\\\\?\\${join(sandbox, 'x.sqlite')}`)
    assert.equal(verdict.ok, false)
    assert.match(verdict.reason, /dispositivo|estendido/)
  })

  it('junction dentro da pasta de teste que aponta para área protegida é recusado (Windows)', (t) => {
    const protectedFolder = join(sandbox, 'area-junction')
    mkdirSync(protectedFolder, { recursive: true })
    const link = join(sandbox, 'atalho-junction')
    try {
      symlinkSync(protectedFolder, link, 'junction')
    } catch (error) {
      return t.skip(`junction não pôde ser criada neste ambiente: ${(error as Error).message}`)
    }
    const verdict = decideWriteTarget(
      canon(join(link, 'x.sqlite')),
      [sandboxInfo(sandbox)],
      protectionWith([canon(protectedFolder)]),
    )
    assert.equal(verdict.ok, false)
  })
})

describe('configuração inválida ou inacessível falha de forma segura', () => {
  it('config.json real inválido: áreas protegidas não determinadas, escrita recusada', () => {
    const protection = computeProtection(appDataWithConfigText('appdata-invalido', '{ "dataRoot": '))
    assert.equal(protection.status, 'configuracao_invalida')
    const verdict = decideWriteTarget(canon(join(sandbox, 'x.sqlite')), [sandboxInfo(sandbox)], protection)
    assert.equal(verdict.ok, false)
    assert.match(verdict.reason, /não puderam ser determinadas/)
  })

  it('APPDATA ausente: áreas protegidas não determinadas', () => {
    assert.equal(computeProtection({}).status, 'configuracao_invalida')
  })

  it('config.json que é uma pasta (inacessível como arquivo): áreas protegidas não determinadas', () => {
    const appData = join(sandbox, 'appdata-pasta')
    mkdirSync(join(appData, 'RealmTabletop', 'config.json'), { recursive: true })
    assert.equal(computeProtection({ APPDATA: appData }).status, 'configuracao_invalida')
  })
})