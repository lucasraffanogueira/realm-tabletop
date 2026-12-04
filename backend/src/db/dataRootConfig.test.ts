import assert from 'node:assert/strict'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, normalize } from 'node:path'
import { after, describe, it } from 'node:test'
import { defaultConfigPath, readDataRootConfig, validateDataRootValue, validateIdentityValue } from './dataRootConfig.js'
import { createTestSandbox } from './writeGuard.js'

// Pasta temporária exclusiva deste teste. Nenhum config.json real é lido nem criado.
const tempDir = createTestSandbox('realm-tabletop-config-test-')
after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

const VALID_UUID = '50de048b-9367-4a80-b74e-3df826c3c685'
let counter = 0

// Cria <temp>\appdata-N\RealmTabletop\config.json com o conteúdo informado. Devolve o caminho do arquivo.
function configFile(content: string): string {
  counter += 1
  const folder = join(tempDir, `appdata-${counter}`, 'RealmTabletop')
  mkdirSync(folder, { recursive: true })
  const path = join(folder, 'config.json')
  writeFileSync(path, content)
  return path
}

// Config explícita com dataRoot e databaseIdentity. Passa por JSON, então os escapes ficam corretos.
function configWith(dataRoot: unknown, identity: unknown = VALID_UUID): string {
  return configFile(JSON.stringify({ dataRoot, databaseIdentity: identity }))
}

describe('caminho do config.json', () => {
  it('fica em <APPDATA>\\RealmTabletop\\config.json', () => {
    assert.equal(defaultConfigPath(tempDir), join(tempDir, 'RealmTabletop', 'config.json'))
  })
})

describe('leitura de config.json', () => {
  it('arquivo ausente: status absent e nada é criado', () => {
    const folder = join(tempDir, 'sem-config')
    const path = join(folder, 'RealmTabletop', 'config.json')
    const result = readDataRootConfig(path)
    assert.equal(result.status, 'absent')
    assert.equal(existsSync(path), false)
    assert.equal(existsSync(folder), false)
  })

  it('configuração explícita válida devolve dataRoot normalizado e o UUID esperado', () => {
    const dataRoot = join(tempDir, 'dados-validos')
    const result = readDataRootConfig(configWith(dataRoot))
    assert.equal(result.status, 'valid')
    if (result.status !== 'valid') return
    assert.equal(result.dataRoot, normalize(dataRoot))
    assert.equal(result.expectedIdentityId, VALID_UUID)
  })

  it('UUID em maiúsculas é aceito e devolvido em minúsculas', () => {
    const result = readDataRootConfig(configWith(join(tempDir, 'dados-maiusculas'), VALID_UUID.toUpperCase()))
    assert.equal(result.status, 'valid')
    if (result.status === 'valid') assert.equal(result.expectedIdentityId, VALID_UUID)
  })

  it('aceita BOM no início do arquivo', () => {
    const dataRoot = join(tempDir, 'dados-bom')
    const result = readDataRootConfig(configFile('\uFEFF' + JSON.stringify({ dataRoot, databaseIdentity: VALID_UUID })))
    assert.equal(result.status, 'valid')
  })

  it('ignora campos extras', () => {
    const dataRoot = join(tempDir, 'dados-extras')
    const result = readDataRootConfig(configFile(JSON.stringify({ dataRoot, databaseIdentity: VALID_UUID, outro: 1 })))
    assert.equal(result.status, 'valid')
  })

  it('JSON malformado é erro', () => {
    assert.equal(readDataRootConfig(configFile('{ "dataRoot": ')).status, 'invalid')
  })

  it('arquivo vazio é erro (não é tratado como ausente)', () => {
    assert.equal(readDataRootConfig(configFile('')).status, 'invalid')
  })

  it('JSON que não é um objeto é erro', () => {
    for (const text of ['[]', '"texto"', 'null', '42']) {
      assert.equal(readDataRootConfig(configFile(text)).status, 'invalid', text)
    }
  })

  it('dataRoot ausente é erro, inclusive com nome em minúsculas', () => {
    assert.equal(readDataRootConfig(configFile(JSON.stringify({ databaseIdentity: VALID_UUID }))).status, 'invalid')
    assert.equal(readDataRootConfig(configFile(`{"dataroot": "x", "databaseIdentity": "${VALID_UUID}"}`)).status, 'invalid')
  })

  it('dataRoot vazio ou só com espaços é erro', () => {
    for (const value of ['', '   ']) {
      assert.equal(readDataRootConfig(configWith(value)).status, 'invalid', JSON.stringify(value))
    }
  })

  it('dataRoot com tipo incorreto é erro', () => {
    for (const value of [123, null, true, ['D:\\RealmTabletop']]) {
      assert.equal(readDataRootConfig(configWith(value)).status, 'invalid', JSON.stringify(value))
    }
  })

  it('caminho relativo ou incompatível com o Windows é erro', () => {
    for (const value of ['caminho-relativo', 'relativo\\pasta', '\\\\servidor\\pasta', 'D:\\Real<x>']) {
      assert.equal(readDataRootConfig(configWith(value)).status, 'invalid', value)
    }
  })

  it('espaço no início ou no fim do caminho é erro', () => {
    assert.equal(readDataRootConfig(configWith(` ${join(tempDir, 'espacos')} `)).status, 'invalid')
  })

  it('config.json que é uma pasta é erro', () => {
    const folder = join(tempDir, 'pasta-no-lugar-do-arquivo', 'RealmTabletop', 'config.json')
    mkdirSync(folder, { recursive: true })
    assert.equal(readDataRootConfig(folder).status, 'invalid')
  })

  it('caracteres de controle no caminho são erro', () => {
    assert.equal(readDataRootConfig(configWith(`${join(tempDir, 'x')}\u0001y`)).status, 'invalid')
  })

  it('UUID ausente é erro, com motivo que menciona databaseIdentity', () => {
    const result = readDataRootConfig(configFile(JSON.stringify({ dataRoot: join(tempDir, 'sem-uuid') })))
    assert.equal(result.status, 'invalid')
    if (result.status === 'invalid') assert.match(result.reason, /databaseIdentity ausente/)
  })

  it('UUID com tipo incorreto é erro', () => {
    for (const value of [123, null, true, []]) {
      assert.equal(readDataRootConfig(configWith(join(tempDir, 'uuid-tipo'), value)).status, 'invalid', JSON.stringify(value))
    }
  })

  it('UUID malformado é erro', () => {
    for (const value of ['nao-e-um-uuid', '', '50de048b9367-4a80-b74e-3df826c3c685']) {
      assert.equal(readDataRootConfig(configWith(join(tempDir, 'uuid-malformado'), value)).status, 'invalid', value)
    }
  })

  it('dataRoot inválido é reportado mesmo quando o UUID também é válido', () => {
    const result = readDataRootConfig(configWith('relativo', VALID_UUID))
    assert.equal(result.status, 'invalid')
    if (result.status === 'invalid') assert.match(result.reason, /dataRoot|caminho/)
  })
})

describe('validação dos valores', () => {
  it('aceita um caminho absoluto válido', () => {
    assert.equal(validateDataRootValue(join(tempDir, 'ok')).ok, true)
  })

  it('recusa valor que não é texto, sem lançar exceção', () => {
    assert.equal(validateDataRootValue(undefined).ok, false)
  })

  it('UUID válido é aceito em minúsculas; formato inválido é recusado', () => {
    assert.deepEqual(validateIdentityValue(VALID_UUID.toUpperCase()), { ok: true, identityId: VALID_UUID })
    assert.equal(validateIdentityValue('nao-e-um-uuid').ok, false)
    assert.equal(validateIdentityValue(42).ok, false)
  })
})