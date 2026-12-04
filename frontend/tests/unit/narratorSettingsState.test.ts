// Estado puro das Configurações do Narrador (COMANDO 077): validações espelhadas, regras de habilitação e mensagens.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { NarratorSettingsView } from '../../src/api/narratorSettingsApi.ts'
import {
  canEnableNarration,
  credentialSourceLabel,
  narrationBlocker,
  settingsErrorMessage,
  stateTitle,
  stateTone,
  validateApiKeyInput,
  validateModelInput,
} from '../../src/utils/narratorSettingsState.ts'

function view(overrides: Partial<NarratorSettingsView> = {}): NarratorSettingsView {
  return {
    state: 'not_configured',
    stateMessage: '',
    provider: null,
    geminiEnabled: false,
    model: null,
    thinkingLevel: 'default',
    credential: { source: 'none', stored: false, storeLabel: 'Gerenciador de Credenciais do Windows' },
    lastTest: null,
    legacyEnvIgnored: false,
    storeSupported: true,
    availability: { available: false, code: 'not_configured', message: 'Narrador não configurado.' },
    ...overrides,
  }
}

describe('validação do modelo (espelho da validação do servidor)', () => {
  it('aceita o identificador exato e ignora espaços nas pontas', () => {
    assert.equal(validateModelInput('  modelo-ficticio.1  '), null)
  })

  it('recusa vazio, prefixo "models/", maiúsculas, espaços e tamanho acima do limite', () => {
    assert.ok(validateModelInput(''))
    assert.ok(validateModelInput('models/modelo'))
    assert.ok(validateModelInput('Modelo-Teste'))
    assert.ok(validateModelInput('modelo teste'))
    assert.ok(validateModelInput('a'.repeat(65)))
  })
})

describe('validação da chave (espelho; o servidor é a autoridade)', () => {
  it('campo vazio não gera erro ainda; formato correto passa', () => {
    assert.equal(validateApiKeyInput(''), null)
    assert.equal(validateApiKeyInput('chave-ficticia-0123456789'), null)
  })

  it('recusa chave curta, com espaço no meio ou com caracteres fora do padrão', () => {
    assert.ok(validateApiKeyInput('curta'))
    assert.ok(validateApiKeyInput('chave com espaço 0123456789'))
    assert.ok(validateApiKeyInput('chave-com-acento-çãõ-0123456789'))
    assert.ok(validateApiKeyInput('x'.repeat(201)))
  })
})

describe('quando a narração pela Gemini pode ser ligada', () => {
  it('exige provedor, modelo e chave registrados; e então ainda depende de estar ligada', () => {
    assert.equal(canEnableNarration(view()), false)
    assert.equal(canEnableNarration(view({ provider: 'gemini' })), false)
    assert.equal(canEnableNarration(view({ provider: 'gemini', model: 'modelo-ficticio' })), false)
    const ready = view({ provider: 'gemini', model: 'modelo-ficticio', credential: { source: 'app', stored: true, storeLabel: 'x' } })
    assert.equal(canEnableNarration(ready), true)
    assert.equal(narrationBlocker(ready), 'A narração pela Gemini está desligada.')
  })

  it('o motivo mostrado é o primeiro requisito que falta, na ordem de prioridade', () => {
    assert.equal(narrationBlocker(view()), 'Escolha Google Gemini como provedor.')
    assert.equal(narrationBlocker(view({ provider: 'gemini' })), 'Escolha o modelo da Gemini.')
    assert.equal(narrationBlocker(view({ provider: 'gemini', model: 'modelo-ficticio' })), 'Conecte uma chave da Gemini.')
  })
})

describe('rótulos, tons e textos', () => {
  it('cada estado tem título e tom próprios; "Não configurado" aparece como tal', () => {
    assert.equal(stateTitle('not_configured'), 'Não configurado')
    assert.equal(stateTitle('ready'), 'Pronto')
    assert.equal(stateTone('ready'), 'ok')
    assert.equal(stateTone('error'), 'error')
    assert.equal(stateTone('not_configured'), 'neutral')
  })

  it('a origem da credencial é descrita sem mostrar valor algum', () => {
    assert.equal(credentialSourceLabel('none'), 'Nenhuma chave conectada')
    assert.ok(credentialSourceLabel('windows-existing').includes('RealmTabletop/GeminiAPI'))
    assert.ok(!credentialSourceLabel('app').includes('='))
  })

  it('códigos de erro viram mensagens compreensíveis, sem texto técnico do provedor', () => {
    assert.ok(settingsErrorMessage('credential_replace_confirmation_required', 'x').includes('confirmação'))
    assert.equal(settingsErrorMessage('erro-desconhecido', 'Texto de reserva.'), 'Texto de reserva.')
    assert.ok(!settingsErrorMessage('narrator_store_unavailable', 'x').includes('PowerShell'))
  })
})
