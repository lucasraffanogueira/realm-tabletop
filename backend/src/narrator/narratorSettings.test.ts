// Preferências do narrador (COMANDO 077): validação estrita, escrita atômica, separação do config.json e estados exibidos.
// Só usa pastas temporárias de teste. Nenhuma chave aparece aqui.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createTestSandbox } from '../db/writeGuard.js'
import {
  DEFAULT_NARRATOR_SETTINGS,
  credentialTargetFor,
  deriveSettingsState,
  narratorSettingsPath,
  parseNarratorSettings,
  readNarratorSettings,
  validateModelId,
  writeNarratorSettings,
  type NarratorSettings,
} from './narratorSettings.js'
import { APP_CREDENTIAL_TARGET, HISTORICAL_CREDENTIAL_TARGET } from './credentialStore.js'

const tempDir = createTestSandbox('realm-tabletop-narrator-settings-')
after(() => rmSync(tempDir, { recursive: true, force: true }))
let counter = 0

function freshAppData(): string {
  counter += 1
  const appData = join(tempDir, `appdata-${counter}`)
  mkdirSync(join(appData, 'RealmTabletop'), { recursive: true })
  return appData
}

const READY: NarratorSettings = {
  schemaVersion: 1,
  provider: 'gemini',
  geminiEnabled: true,
  model: 'modelo-ficticio-teste',
  thinkingLevel: 'default',
  credentialSource: 'app',
  credentialStored: true,
  lastTest: null,
}

describe('modelo: identificador validado, sem padrão no código', () => {
  it('aceita identificadores no formato de minúsculas, números, ponto e hífen', () => {
    assert.deepEqual(validateModelId(' modelo-ficticio.1 '), { ok: true, value: 'modelo-ficticio.1' })
  })

  it('recusa vazio, prefixo "models/", maiúsculas, espaços, símbolos e tamanho excessivo', () => {
    for (const bad of ['', '   ', 'models/modelo', 'Modelo-Teste', 'modelo teste', 'modelo/teste', 'a'.repeat(65), 42, null]) {
      assert.equal(validateModelId(bad).ok, false, `deveria recusar ${JSON.stringify(bad)}`)
    }
  })
})

describe('preferências: validação estrita do arquivo', () => {
  it('estado inicial válido: nenhum provedor, nada habilitado, nenhuma credencial', () => {
    assert.equal(parseNarratorSettings(DEFAULT_NARRATOR_SETTINGS).status, 'ok')
  })

  it('narração habilitada sem modelo ou sem credencial registrada é inválida', () => {
    assert.equal(parseNarratorSettings({ ...READY, model: null }).status, 'invalid')
    assert.equal(parseNarratorSettings({ ...READY, credentialStored: false, credentialSource: 'none' }).status, 'invalid')
  })

  it('campo desconhecido, provedor desconhecido ou versão diferente tornam o arquivo inválido', () => {
    assert.equal(parseNarratorSettings({ ...READY, apiKey: 'nunca' }).status, 'invalid')
    assert.equal(parseNarratorSettings({ ...READY, provider: 'openai' }).status, 'invalid')
    assert.equal(parseNarratorSettings({ ...READY, schemaVersion: 2 }).status, 'invalid')
  })

  it('arquivo inexistente é "absent", não erro', () => {
    assert.equal(readNarratorSettings(join(freshAppData(), 'RealmTabletop', 'nao-existe.json')).status, 'absent')
  })

  it('JSON quebrado é inválido, sem vazar o conteúdo', () => {
    const appData = freshAppData()
    const path = narratorSettingsPath(appData)
    writeFileSync(path, '{ isto não é json', 'utf8')
    const read = readNarratorSettings(path)
    assert.equal(read.status, 'invalid')
    if (read.status === 'invalid') assert.ok(!read.reason.includes('isto'), 'o motivo não repete o conteúdo do arquivo')
  })
})

describe('preferências: escrita atômica e separação do config.json', () => {
  it('grava e relê o mesmo conteúdo, sem nenhum campo de segredo', () => {
    const appData = freshAppData()
    const path = narratorSettingsPath(appData)
    writeNarratorSettings(path, READY)
    const raw = readFileSync(path, 'utf8')
    assert.deepEqual(readNarratorSettings(path), { status: 'ok', settings: READY })
    assert.ok(!/key|token|secret|chave|api/i.test(raw), 'o arquivo não contém nomes de campo de segredo')
  })

  it('não toca no config.json (identidade e caminho do banco)', () => {
    const appData = freshAppData()
    const configPath = join(appData, 'RealmTabletop', 'config.json')
    const original = '{\n  "dataRoot": "C:\\\\Temp\\\\dados-de-teste",\n  "databaseIdentity": "50de048b-9367-4a80-b74e-3df826c3c685"\n}\n'
    writeFileSync(configPath, original, 'utf8')
    writeNarratorSettings(narratorSettingsPath(appData), READY)
    assert.equal(readFileSync(configPath, 'utf8'), original)
  })

  it('recusa gravar preferências inválidas e não cria arquivo', () => {
    const appData = freshAppData()
    const path = narratorSettingsPath(appData)
    assert.throws(() => writeNarratorSettings(path, { ...READY, model: null }))
    assert.equal(readNarratorSettings(path).status, 'absent')
  })

  it('não deixa arquivos temporários para trás', () => {
    const appData = freshAppData()
    const path = narratorSettingsPath(appData)
    writeNarratorSettings(path, READY)
    const leftovers = readdirSync(join(appData, 'RealmTabletop')).filter((name) => name.includes('.tmp-'))
    assert.deepEqual(leftovers, [])
  })
})

describe('estados exibidos ao usuário', () => {
  it('sem provedor: não configurado; sem modelo ou sem chave: não configurado com a instrução', () => {
    assert.equal(deriveSettingsState(DEFAULT_NARRATOR_SETTINGS, true).state, 'not_configured')
    assert.equal(deriveSettingsState({ ...DEFAULT_NARRATOR_SETTINGS, provider: 'gemini' }, true).state, 'not_configured')
  })

  it('chave conectada sem teste: não testada; teste ok: pronto; teste falho: erro', () => {
    assert.equal(deriveSettingsState(READY, true).state, 'key_unverified')
    assert.equal(deriveSettingsState({ ...READY, lastTest: { at: '2026-11-21T12:00:00.000Z', ok: true, code: 'ok' } }, true).state, 'ready')
    assert.equal(deriveSettingsState({ ...READY, lastTest: { at: '2026-11-21T12:00:00.000Z', ok: false, code: 'auth_failed' } }, true).state, 'error')
  })

  it('sem Gerenciador de Credenciais: indisponível; arquivo inválido: inválido', () => {
    assert.equal(deriveSettingsState(READY, false).state, 'unavailable')
    assert.equal(deriveSettingsState(null, true).state, 'invalid')
  })

  it('a origem da credencial define o alvo; nenhuma origem não tem alvo', () => {
    assert.equal(credentialTargetFor('app'), APP_CREDENTIAL_TARGET)
    assert.equal(credentialTargetFor('windows-existing'), HISTORICAL_CREDENTIAL_TARGET)
    assert.equal(credentialTargetFor('none'), null)
  })
})
