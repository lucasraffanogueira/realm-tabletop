// Configurações do Narrador na interface (COMANDO 077). Provedor HTTP FALSO (fetch mock), chaves fictícias.
// Garante: nenhuma exposição da chave na tela, confirmações antes de ações sensíveis, uma chamada de teste por
// confirmação, mensagens compreensíveis e nenhuma gravação de chave no navegador.
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createRef } from 'react'
import { NarratorSettingsDialog } from '../../src/components/NarratorSettingsDialog'
import { installFetch, json, type RecordedCall, type Route } from './fetchMock.ts'

const FAKE_KEY = 'chave-ficticia-077-0123456789abcdef'
const MODEL = 'modelo-ficticio-077'

function settings(overrides: Record<string, unknown> = {}) {
  return {
    state: 'not_configured',
    stateMessage: 'Nenhum provedor escolhido. O narrador automático não está configurado.',
    provider: null,
    geminiEnabled: false,
    model: null,
    credential: { source: 'none', stored: false, storeLabel: 'Gerenciador de Credenciais do Windows' },
    lastTest: null,
    legacyEnvIgnored: false,
    storeSupported: true,
    availability: { available: false, code: 'not_configured', message: 'Narrador não configurado. Nenhuma narração foi iniciada e nada foi gravado.' },
    ...overrides,
  }
}

const restorers: Array<() => void> = []
afterEach(() => {
  cleanup()
  window.localStorage.clear()
  while (restorers.length > 0) restorers.pop()?.()
})

function mount(routes: Route[], onChanged = () => undefined) {
  const mock = installFetch(routes)
  restorers.push(mock.restore)
  const returnFocus = createRef<HTMLElement>()
  render(<NarratorSettingsDialog onClose={() => undefined} onChanged={onChanged} returnFocusRef={returnFocus} />)
  return mock
}

const getRoute = (value: unknown): Route => ({ method: 'GET', pattern: /\/narrator\/settings$/, respond: () => json(200, value) })
const testRoute = (response: Response | (() => Promise<Response>)): Route => ({
  method: 'POST',
  pattern: /\/narrator\/test-connection$/,
  respond: () => (typeof response === 'function' ? response() : response),
})

function postCalls(calls: RecordedCall[], suffix: string) {
  return calls.filter((call) => call.method !== 'GET' && call.url.endsWith(suffix))
}

describe('estado inicial', () => {
  it('sem Gemini configurada: "Não configurado", nenhum provedor escolhido e nada habilitado', async () => {
    mount([getRoute(settings())])
    assert.ok(await screen.findByText('Não configurado'))
    const none = screen.getByRole('radio', { name: 'Nenhum provedor (narrador não configurado)' }) as HTMLInputElement
    assert.equal(none.checked, true)
    assert.equal((screen.getByRole('checkbox', { name: 'Usar a Gemini para narrar as ações do jogador' }) as HTMLInputElement).disabled, true)
    assert.equal((screen.getByRole('button', { name: 'Testar conexão' }) as HTMLButtonElement).disabled, true)
  })

  it('modelo não selecionado: a narração não pode ser ligada e a tela explica o que falta', async () => {
    mount([getRoute(settings({ provider: 'gemini' }))])
    await screen.findByText('Não configurado')
    assert.equal((screen.getByRole('checkbox', { name: 'Usar a Gemini para narrar as ações do jogador' }) as HTMLInputElement).disabled, true)
    assert.ok(screen.getByText('Para ligar: Escolha o modelo da Gemini.'))
  })
})

describe('modelo', () => {
  it('seleção e salvamento do modelo: envia só o identificador e mostra o valor salvo', async () => {
    const mock = mount([
      getRoute(settings({ provider: 'gemini' })),
      { method: 'PUT', pattern: /\/narrator\/settings$/, respond: (_url, body) => json(200, settings({ provider: 'gemini', model: (body as { model: string }).model })) },
    ])
    await screen.findByText('Não configurado')
    fireEvent.change(screen.getByLabelText('Identificador do modelo'), { target: { value: `  ${MODEL}  ` } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar modelo' }))
    await screen.findByText('Modelo salvo. Ele não é testado até você confirmar o teste de conexão.')
    const put = mock.calls.find((call) => call.method === 'PUT')
    assert.deepEqual(put?.body, { model: MODEL })
  })

  it('modelo inválido é recusado na própria tela, sem chamada', async () => {
    const mock = mount([getRoute(settings({ provider: 'gemini' }))])
    await screen.findByText('Não configurado')
    fireEvent.change(screen.getByLabelText('Identificador do modelo'), { target: { value: 'models/Modelo Teste' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar modelo' }))
    assert.ok(await screen.findByText(/Informe só o identificador, sem o prefixo/))
    assert.equal(mock.calls.filter((call) => call.method === 'PUT').length, 0)
  })
})

describe('chave: digitada pelo usuário, nunca exibida', () => {
  it('salvar a chave limpa o campo, não a mostra e não grava nada no navegador', async () => {
    const mock = mount([
      getRoute(settings({ provider: 'gemini', model: MODEL })),
      {
        method: 'POST',
        pattern: /\/narrator\/credential$/,
        respond: () => json(200, settings({ provider: 'gemini', model: MODEL, credential: { source: 'app', stored: true, storeLabel: 'x' }, state: 'key_unverified' })),
      },
    ])
    await screen.findByText('Não configurado')
    const input = screen.getByLabelText('Colar uma chave nova') as HTMLInputElement
    assert.equal(input.type, 'password', 'o campo oculta a chave')
    fireEvent.change(input, { target: { value: FAKE_KEY } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar chave' }))
    await screen.findByText('Chave salva no Gerenciador de Credenciais do Windows. Ela não será exibida novamente.')
    assert.equal((screen.getByLabelText('Colar uma chave nova') as HTMLInputElement).value, '', 'o campo é limpo')
    const post = mock.calls.find((call) => call.method === 'POST')
    assert.deepEqual(post?.body, { apiKey: FAKE_KEY, replace: false })
    assert.ok(!document.documentElement.outerHTML.includes(FAKE_KEY), 'a chave não aparece em nenhum ponto da tela')
    assert.equal(window.localStorage.length, 0, 'nada é gravado no navegador')
  })

  it('substituir a chave guardada exige a confirmação marcada antes de enviar', async () => {
    const mock = mount([getRoute(settings({ provider: 'gemini', model: MODEL, state: 'key_unverified', credential: { source: 'app', stored: true, storeLabel: 'x' }, availability: { available: true, code: 'available', message: '' } }))])
    await screen.findByText('Chave não verificada')
    fireEvent.change(screen.getByLabelText('Colar uma chave nova'), { target: { value: FAKE_KEY } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar chave' }))
    assert.ok(await screen.findByText('Marque a confirmação de substituição para trocar a chave guardada.'))
    assert.equal(mock.calls.filter((call) => call.method === 'POST').length, 0)
  })

  it('formato inválido da chave é recusado na própria tela, sem envio e sem eco do valor', async () => {
    const mock = mount([getRoute(settings())])
    await screen.findByText('Não configurado')
    fireEvent.change(screen.getByLabelText('Colar uma chave nova'), { target: { value: 'curta' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar chave' }))
    assert.ok(await screen.findByText('O formato da chave não é válido. Copie a chave inteira, sem espaços.'))
    assert.equal(mock.calls.filter((call) => call.method === 'POST').length, 0)
  })
})

describe('credencial Windows existente: só com ação explícita', () => {
  it('o botão abre um painel de confirmação; nada é chamado antes da confirmação', async () => {
    const mock = mount([getRoute(settings({ provider: 'gemini', model: MODEL }))])
    await screen.findByText('Não configurado')
    fireEvent.click(screen.getByRole('button', { name: 'Usar a credencial Windows existente' }))
    assert.ok(screen.getByRole('group', { name: 'Confirmar uso da credencial existente' }))
    assert.equal(mock.calls.filter((call) => call.method === 'POST').length, 0)
  })

  it('confirmação registra a referência; a resposta não contém valor algum', async () => {
    const mock = mount([
      getRoute(settings({ provider: 'gemini', model: MODEL })),
      {
        method: 'POST',
        pattern: /\/narrator\/credential\/use-existing$/,
        respond: () => json(200, settings({ provider: 'gemini', model: MODEL, credential: { source: 'windows-existing', stored: true, storeLabel: 'x' }, state: 'key_unverified' })),
      },
    ])
    await screen.findByText('Não configurado')
    fireEvent.click(screen.getByRole('button', { name: 'Usar a credencial Windows existente' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar uso da credencial existente' }))
    await screen.findByText('Credencial Windows existente registrada. Nenhum valor foi exibido.')
    assert.deepEqual(postCalls(mock.calls, '/narrator/credential/use-existing').map((c) => c.body), [{ confirm: true }])
  })
})

describe('teste de conexão: uma chamada por confirmação', () => {
  const ready = settings({ provider: 'gemini', model: MODEL, state: 'key_unverified', credential: { source: 'app', stored: true, storeLabel: 'x' }, availability: { available: true, code: 'available', message: '' } })

  it('cancelar o painel não faz nenhuma chamada', async () => {
    const mock = mount([getRoute(ready), testRoute(json(200, { ok: true, code: 'ok', message: 'x', settings: ready }))])
    await screen.findByText('Chave não verificada')
    fireEvent.click(screen.getByRole('button', { name: 'Testar conexão' }))
    assert.ok(screen.getByText(/Esta ação fará uma requisição real à API Gemini/))
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    assert.equal(postCalls(mock.calls, '/narrator/test-connection').length, 0)
  })

  it('sucesso: uma única chamada, com mensagem de sucesso', async () => {
    const mock = mount([
      getRoute(ready),
      testRoute(json(200, { ok: true, code: 'ok', message: 'Conexão funcionando: a chave foi aceita e o modelo respondeu.', settings: { ...ready, state: 'ready' } })),
    ])
    await screen.findByText('Chave não verificada')
    fireEvent.click(screen.getByRole('button', { name: 'Testar conexão' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar teste' }))
    assert.ok(await screen.findByText('Conexão funcionando: a chave foi aceita e o modelo respondeu.'))
    assert.equal(postCalls(mock.calls, '/narrator/test-connection').length, 1)
  })

  it('falha de autenticação: mensagem compreensível, sem texto técnico do provedor', async () => {
    mount([
      getRoute(ready),
      testRoute(json(200, { ok: false, code: 'auth_failed', message: 'A chave foi recusada pelo provedor. Confira se a chave está correta e ativa.', settings: ready })),
    ])
    await screen.findByText('Chave não verificada')
    fireEvent.click(screen.getByRole('button', { name: 'Testar conexão' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar teste' }))
    assert.ok(await screen.findByText('A chave foi recusada pelo provedor. Confira se a chave está correta e ativa.'))
  })

  it('limite de requisições: explica sem repetir o teste automaticamente', async () => {
    const mock = mount([
      getRoute(ready),
      testRoute(json(200, { ok: false, code: 'rate_limited', message: 'Limite de requisições ou cota atingido agora. Nenhuma nova tentativa foi feita.', settings: ready })),
    ])
    await screen.findByText('Chave não verificada')
    fireEvent.click(screen.getByRole('button', { name: 'Testar conexão' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar teste' }))
    assert.ok(await screen.findByText(/Nenhuma nova tentativa foi feita/))
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(postCalls(mock.calls, '/narrator/test-connection').length, 1, 'sem retentativa')
  })

  it('erro de rede: mensagem de conexão, uma única tentativa', async () => {
    const mock = mount([getRoute(ready), testRoute(() => Promise.reject(new TypeError('sem rede simulada')))])
    await screen.findByText('Chave não verificada')
    fireEvent.click(screen.getByRole('button', { name: 'Testar conexão' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar teste' }))
    assert.ok(await screen.findByText(/Não foi possível falar com o servidor local/))
    assert.equal(postCalls(mock.calls, '/narrator/test-connection').length, 1)
  })
})

describe('habilitação explícita da narração', () => {
  it('ligar e desligar envia só a preferência; ligar não inicia nenhuma narração', async () => {
    const ready = settings({ provider: 'gemini', model: MODEL, state: 'key_unverified', credential: { source: 'app', stored: true, storeLabel: 'x' }, availability: { available: true, code: 'available', message: '' } })
    const mock = mount([
      getRoute(ready),
      { method: 'PUT', pattern: /\/narrator\/settings$/, respond: (_url, body) => json(200, { ...ready, geminiEnabled: (body as { geminiEnabled: boolean }).geminiEnabled }) },
    ])
    await screen.findByText('Chave não verificada')
    const box = screen.getByRole('checkbox', { name: 'Usar a Gemini para narrar as ações do jogador' }) as HTMLInputElement
    fireEvent.click(box)
    await waitFor(() => assert.equal(mock.calls.filter((c) => c.method === 'PUT').length, 1))
    assert.deepEqual(mock.calls.find((c) => c.method === 'PUT')?.body, { geminiEnabled: true })
    assert.ok(await screen.findByText(/Ligar não inicia nenhuma narração/))
    assert.equal(postCalls(mock.calls, '/narrator/test-connection').length, 0)
  })
})

describe('remoção da chave: confirmação específica', () => {
  it('remover pede confirmação e só então chama a rota', async () => {
    const stored = settings({ provider: 'gemini', model: MODEL, state: 'key_unverified', credential: { source: 'app', stored: true, storeLabel: 'x' } })
    const mock = mount([
      getRoute(stored),
      { method: 'DELETE', pattern: /\/narrator\/credential$/, respond: () => json(200, settings({ provider: 'gemini', model: MODEL })) },
    ])
    await screen.findByText('Chave não verificada')
    fireEvent.click(screen.getByRole('button', { name: 'Remover chave' }))
    assert.equal(mock.calls.filter((c) => c.method === 'DELETE').length, 0)
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar remoção' }))
    await screen.findByText('Chave removida. A narração pela Gemini foi desligada.')
    assert.deepEqual(mock.calls.find((c) => c.method === 'DELETE')?.body, { confirm: true })
  })
})
