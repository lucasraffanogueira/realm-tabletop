// Serviço no formato OpenAI na janela do narrador. Provedor HTTP FALSO e chave fictícia.
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { NarratorSettingsDialog } from '../../src/components/NarratorSettingsDialog'
import { installFetch, json, type Route } from './fetchMock.ts'

const FAKE_KEY = 'sk-ficticia-tela-0123456789'
const BASE = 'https://api.deepseek.com'
const EMPTY = { service: null, baseUrl: null, model: null, enabled: false, keyStored: false, keyRequired: false, lastTest: null }
const DEEPSEEK = { ...EMPTY, service: 'deepseek', baseUrl: BASE, keyRequired: true }

function settings(compatible: Record<string, unknown>) {
  return {
    state: 'not_configured',
    stateMessage: 'Escolha o serviço.',
    provider: 'compatible',
    geminiEnabled: false,
    model: null,
    thinkingLevel: 'default',
    compatible,
    services: [{ id: 'deepseek', label: 'DeepSeek', baseUrl: BASE }],
    credential: { source: 'none', stored: false, storeLabel: 'Gerenciador de Credenciais do Windows' },
    lastTest: null,
    legacyEnvIgnored: false,
    storeSupported: true,
    availability: { available: false, code: 'compatible_incomplete', message: 'Escolha o serviço e o modelo.' },
  }
}

const restorers: Array<() => void> = []
afterEach(() => {
  cleanup()
  while (restorers.length > 0) restorers.pop()?.()
})

function mount(routes: Route[]) {
  const mock = installFetch(routes)
  restorers.push(mock.restore)
  render(<NarratorSettingsDialog onClose={() => undefined} onChanged={() => undefined} returnFocusRef={createRef<HTMLElement>()} />)
  return mock
}

const get = (compatible: Record<string, unknown>): Route => ({ method: 'GET', pattern: /\/narrator\/settings$/, respond: () => json(200, settings(compatible)) })

describe('outro serviço (formato OpenAI)', () => {
  it('escolher o serviço envia só o identificador; as opções da Gemini de narração saem da tela', async () => {
    const mock = mount([get(EMPTY), { method: 'PUT', pattern: /\/narrator\/settings$/, respond: () => json(200, settings(DEEPSEEK)) }])
    fireEvent.change(await screen.findByLabelText('Qual serviço'), { target: { value: 'deepseek' } })
    await screen.findByText('Serviço escolhido. A narração fica desligada até você ligar.')
    assert.deepEqual(mock.calls.find((call) => call.method === 'PUT')?.body, { compatible: { service: 'deepseek' } })
    assert.equal((screen.getByLabelText('Endereço do serviço') as HTMLInputElement).value, BASE)
    assert.equal(screen.queryByRole('checkbox', { name: 'Usar a Gemini para narrar as ações do jogador' }) === null, true)
    assert.equal(screen.queryByRole('heading', { name: 'Chave da Gemini (usada nas imagens)' }) !== null, true)
  })

  it('a chave vai com o endereço mostrado, some do campo e não aparece na tela', async () => {
    const mock = mount([
      get(DEEPSEEK),
      { method: 'POST', pattern: /\/narrator\/compatible\/credential$/, respond: () => json(200, settings({ ...DEEPSEEK, keyStored: true })) },
    ])
    const input = (await screen.findByLabelText('Colar a chave deste serviço')) as HTMLInputElement
    assert.equal(input.type, 'password')
    const enable = screen.getByRole('checkbox', { name: 'Usar este serviço para narrar as ações do jogador' }) as HTMLInputElement
    assert.equal(enable.disabled, true)
    fireEvent.change(input, { target: { value: FAKE_KEY } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar chave do serviço' }))
    await screen.findByText(/Chave salva no Gerenciador de Credenciais/)
    assert.deepEqual(mock.calls.find((call) => call.method === 'POST')?.body, { apiKey: FAKE_KEY, baseUrl: BASE, replace: false })
    assert.equal(document.documentElement.outerHTML.includes(FAKE_KEY), false)
  })

  it('o teste só acontece depois da confirmação e mostra o resultado', async () => {
    const ready = { ...DEEPSEEK, keyStored: true, model: 'deepseek-flash' }
    const mock = mount([
      get(ready),
      { method: 'POST', pattern: /\/narrator\/test-connection$/, respond: () => json(200, { ok: true, code: 'ok', message: 'Conexão funcionando.', settings: settings(ready) }) },
    ])
    fireEvent.click(await screen.findByRole('button', { name: 'Testar conexão' }))
    assert.equal(mock.calls.filter((call) => call.method === 'POST').length, 0)
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar teste' }))
    await screen.findByText('Conexão funcionando.')
    assert.equal(mock.calls.filter((call) => call.method === 'POST').length, 1)
  })
})
