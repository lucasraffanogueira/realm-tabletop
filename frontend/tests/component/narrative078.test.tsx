// COMANDO 078 na tela: composer simples, espera no fluxo, recuperação sem F5, atualização sem esconder o histórico,
// faixa de HUD em texto puro e seletor de modelos com confirmação. fetch simulado; nenhuma chamada real.
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createRef } from 'react'
import { NarrativeChat } from '../../src/components/NarrativeChat'
import { NarratorSettingsDialog } from '../../src/components/NarratorSettingsDialog'
import { TURN_RECONCILE_INTERVAL_MS } from '../../src/hooks/useNarratorTurns'
import { installFetch, json, type RecordedCall, type Route } from './fetchMock.ts'

const CAMPAIGN = '5d1f3c1e-6c2a-4c0e-9e55-2f3f0a0d7a11'

interface Msg {
  id: string
  campaignId: string
  sequence: number
  role: 'player' | 'gm'
  kind: string
  authorName: string | null
  content: string
  replyToId: string | null
  regeneratesId: string | null
  createdAt: string
}

function msg(sequence: number, role: 'player' | 'gm', content: string, replyToId: string | null = null): Msg {
  return { id: `m${sequence}`, campaignId: CAMPAIGN, sequence, role, kind: role === 'gm' ? 'narration' : 'action', authorName: null, content, replyToId, regeneratesId: null, createdAt: '2026-11-21T12:00:00.000Z' }
}

const statusRoute: Route = {
  method: 'GET',
  pattern: /\/api\/narrator\/status$/,
  respond: () => json(200, { provider: { kind: 'gemini', label: 'Gemini (integração real)', simulated: false }, availability: { available: true, code: 'available', message: '' }, integration: { configured: true, reason: 'ready' }, maxAttempts: 3, timeoutMs: 90000, testHooks: false }),
}

function messagesRoute(messages: () => Msg[]): Route {
  return {
    method: 'GET',
    pattern: /\/narrative\/messages\?/,
    respond: () => json(200, { messages: messages(), hasMore: false, nextAfterSequence: null, hasMoreBefore: false, nextBeforeSequence: null, latestSequence: messages().length, pageLimit: 100 }),
  }
}

const roundsRoute: Route = { method: 'GET', pattern: /\/narrative\/rounds$/, respond: () => json(200, { completedRounds: 0, summaryIntervalRounds: 15 }) }
// O PhotoPlayer pede o retrato; sem imagem, o servidor responde 404 e a tela mostra a reserva.
const portraitRoute: Route = { method: 'GET', pattern: /\/portraits\//, respond: () => json(404, { error: 'Nenhum retrato.' }) }

function turn(overrides: Record<string, unknown> = {}) {
  return {
    id: 't1', clientRequestId: 'req-x', status: 'pending', errorCode: null, errorMessage: null, retryable: false, attempts: 1, maxAttempts: 3,
    providerKind: 'gemini', providerLabel: 'Gemini (integração real)', playerMessageId: 'm1', responseMessageId: null,
    createdAt: '2026-11-21T12:00:00.000Z', updatedAt: '2026-11-21T12:00:00.000Z', completedAt: null, running: true, ...overrides,
  }
}

const restorers: Array<() => void> = []
afterEach(() => {
  cleanup()
  window.localStorage.clear()
  while (restorers.length > 0) restorers.pop()?.()
})

function mountChat(routes: Route[]): RecordedCall[] {
  const mock = installFetch(routes)
  restorers.push(mock.restore)
  render(<NarrativeChat campaignId={CAMPAIGN} campaignName="D&D" />)
  return mock.calls
}

async function waitReady() {
  await screen.findByText('Narrador: integração real', { selector: '.narrator-badge' })
}

describe('composer do dia a dia', () => {
  it('Jogador/Ação não pede nome: os campos manuais ficam recolhidos até o jogador pedir', async () => {
    mountChat([statusRoute, messagesRoute(() => []), roundsRoute, portraitRoute, { method: 'GET', pattern: /\/narrative\/turns\?/, respond: () => json(200, { turns: [], pending: false }) }])
    await waitReady()
    const manual = document.querySelector('.narrative-manual') as HTMLElement
    assert.equal(manual.hidden, true, 'nome, papel e tipo não aparecem no modo usual')
    assert.equal(screen.queryByText('Nome (opcional)'), null)
    const toggle = screen.getByRole('button', { name: 'Registro manual' })
    assert.equal(toggle.getAttribute('aria-expanded'), 'false')
    fireEvent.click(toggle)
    assert.equal(manual.hidden, false)
    assert.ok(screen.getByLabelText('Nome de quem fala (opcional)'))
  })
})

describe('espera e recuperação sem F5', () => {
  it('a espera aparece no fluxo com o tempo real decorrido; ao terminar, o envio volta a ficar disponível', async () => {
    const messages: Msg[] = []
    let release: () => void = () => undefined
    mountChat([
      statusRoute,
      messagesRoute(() => messages),
      roundsRoute,
      portraitRoute,
      { method: 'GET', pattern: /\/narrative\/turns\?/, respond: () => json(200, { turns: [], pending: false }) },
      {
        method: 'POST',
        pattern: /\/narrative\/turns$/,
        respond: (_url, body) =>
          new Promise<Response>((resolve) => {
            release = () => {
              messages.push(msg(1, 'player', (body as { content: string }).content), msg(2, 'gm', 'Resposta completa.', 'm1'))
              resolve(json(201, { turn: turn({ status: 'completed', responseMessageId: 'm2', running: false, clientRequestId: (body as { clientRequestId: string }).clientRequestId }), playerMessage: messages[0], responseMessage: messages[1], notices: [] }))
            }
          }),
      },
    ])
    await waitReady()
    fireEvent.change(screen.getByLabelText('Texto da mensagem'), { target: { value: 'Eu observo a praça.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    assert.ok(await screen.findByText('O narrador está respondendo. Sua ação já foi guardada.'))
    assert.ok(document.querySelector('.narrative-waiting .narrative-elapsed'))
    assert.ok(screen.getByRole('button', { name: 'Aguardando o narrador...' }))
    release()
    assert.ok(await screen.findByText('Resposta completa.'))
    await waitFor(() => assert.ok(screen.queryByText('O narrador está respondendo. Sua ação já foi guardada.') === null))
    assert.equal(screen.queryByText('Carregando histórico...'), null, 'a atualização não esconde o histórico')
  })

  it('regressão do "aguardando preso": cancelar durante o envio não deixa a tela travada quando o envio termina', async () => {
    let release: () => void = () => undefined
    mountChat([
      statusRoute,
      messagesRoute(() => []),
      roundsRoute,
      portraitRoute,
      { method: 'GET', pattern: /\/narrative\/turns\?/, respond: () => json(200, { turns: [turn()], pending: true }) },
      { method: 'POST', pattern: /\/cancel$/, respond: () => json(200, { cancelRequested: true, inFlight: true }) },
      {
        method: 'POST',
        pattern: /\/narrative\/turns$/,
        respond: () =>
          new Promise<Response>((resolve) => {
            release = () => resolve(json(201, { turn: turn({ status: 'failed', errorCode: 'cancelled', errorMessage: 'A resposta do narrador foi cancelada.', retryable: true, running: false }), playerMessage: msg(1, 'player', 'x'), responseMessage: null, notices: [] }))
          }),
      },
    ])
    await waitReady()
    fireEvent.change(screen.getByLabelText('Texto da mensagem'), { target: { value: 'Eu espero.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    await screen.findByText('O narrador está respondendo. Sua ação já foi guardada.')
    const cancelButtons = screen.getAllByRole('button', { name: 'Cancelar resposta' })
    fireEvent.click(cancelButtons[0])
    release()
    // Antes: o token do envio era invalidado e "busy" nunca voltava a false. Agora o botão volta a ser "Enviar".
    await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Enviar' })))
    assert.equal(screen.queryByText('O narrador está respondendo. Sua ação já foi guardada.'), null)
  })

  it('resposta HTTP perdida: a consulta ao servidor encerra a espera pelo mesmo clientRequestId, sem repetir a ação', async () => {
    let serverTurn: ReturnType<typeof turn> | null = null
    const messages: Msg[] = []
    const calls = mountChat([
      statusRoute,
      messagesRoute(() => messages),
      roundsRoute,
      portraitRoute,
      { method: 'GET', pattern: /\/narrative\/turns\?/, respond: () => json(200, { turns: serverTurn ? [serverTurn] : [], pending: false }) },
      {
        method: 'POST',
        pattern: /\/narrative\/turns$/,
        respond: (_url, body) => {
          // O servidor conclui a rodada, mas a resposta HTTP nunca chega à tela.
          const clientRequestId = (body as { clientRequestId: string }).clientRequestId
          messages.push(msg(1, 'player', 'x'), msg(2, 'gm', 'Narração concluída no servidor.', 'm1'))
          serverTurn = turn({ clientRequestId, status: 'completed', responseMessageId: 'm2', running: false })
          return new Promise<Response>(() => undefined)
        },
      },
    ])
    await waitReady()
    fireEvent.change(screen.getByLabelText('Texto da mensagem'), { target: { value: 'Eu sigo.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    await screen.findByText('O narrador está respondendo. Sua ação já foi guardada.')
    assert.ok(await screen.findByText('Narração concluída no servidor.', undefined, { timeout: TURN_RECONCILE_INTERVAL_MS + 3000 }))
    await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Enviar' })))
    assert.equal(calls.filter((call) => call.method === 'POST' && (call.url.endsWith('/narrative/turns') || call.url.endsWith('/narrative/turns/stream'))).length, 1, 'nenhum segundo pedido')
  })
})

describe('narração: HUD da cena em texto puro', () => {
  it('a primeira linha [ILWR] vira faixa separada, sem interpretar HTML, e o corpo continua inteiro', async () => {
    const content = '[ILWR] 📍 Praça <b>das</b> Lanternas | 🕰️ Noite\n\nA névoa sobe.\n\n**Guarda:** "Para trás!"'
    mountChat([statusRoute, messagesRoute(() => [msg(1, 'player', 'Olho.'), msg(2, 'gm', content, 'm1')]), roundsRoute, portraitRoute, { method: 'GET', pattern: /\/narrative\/turns\?/, respond: () => json(200, { turns: [], pending: false }) }])
    const hud = await waitFor(() => {
      const el = document.querySelector('.narrative-hud')
      assert.ok(el)
      return el as HTMLElement
    })
    assert.equal(hud.textContent, '[ILWR] 📍 Praça <b>das</b> Lanternas | 🕰️ Noite')
    assert.equal(hud.querySelector('b'), null, 'HTML do HUD não vira elemento')
    assert.ok(screen.getByText(/A névoa sobe/))
    assert.ok(screen.getByText('Guarda:', { selector: 'strong' }))
  })
})

describe('seletor de modelos (Configurações do Narrador)', () => {
  const view = (overrides: Record<string, unknown> = {}) => ({
    state: 'key_unverified', stateMessage: 'Chave guardada.', provider: 'gemini', geminiEnabled: false, model: 'modelo-antigo',
    credential: { source: 'app', stored: true, storeLabel: 'Gerenciador de Credenciais do Windows' }, lastTest: null, legacyEnvIgnored: false, storeSupported: true,
    availability: { available: false, code: 'gemini_disabled', message: 'Desabilitada.' }, ...overrides,
  })

  function mountSettings(routes: Route[]) {
    const mock = installFetch(routes)
    restorers.push(mock.restore)
    render(<NarratorSettingsDialog onClose={() => undefined} onChanged={() => undefined} returnFocusRef={createRef<HTMLElement>()} />)
    return mock.calls
  }

  it('carregar exige confirmação; escolher preenche o campo; salvar envia o id exato; nada muda sozinho', async () => {
    const calls = mountSettings([
      { method: 'GET', pattern: /\/narrator\/settings$/, respond: () => json(200, view()) },
      { method: 'GET', pattern: /\/narrator\/models$/, respond: () => json(200, { models: [], loadedAt: null, ignored: 0 }) },
      {
        method: 'POST',
        pattern: /\/narrator\/models$/,
        respond: () => json(200, { models: [{ id: 'gemini-x-flash', displayName: 'Gemini X Flash', description: '', inputTokenLimit: 1048576, outputTokenLimit: 65536, thinking: true }, { id: 'gemini-y-pro', displayName: 'Gemini Y Pro', description: '', inputTokenLimit: null, outputTokenLimit: null, thinking: null }], loadedAt: '2026-11-21T12:00:00.000Z', ignored: 3 }),
      },
      { method: 'PUT', pattern: /\/narrator\/settings$/, respond: (_url, body) => json(200, view({ model: (body as { model: string }).model })) },
    ])
    await screen.findByText('Chave guardada.')
    fireEvent.click(screen.getByRole('button', { name: 'Carregar modelos disponíveis' }))
    assert.equal(calls.filter((call) => call.method === 'POST').length, 0, 'nada é chamado antes da confirmação')
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar e carregar' }))
    await screen.findByText('Gemini X Flash')
    fireEvent.change(screen.getByLabelText('Filtrar modelos'), { target: { value: 'pro' } })
    assert.equal(screen.queryByText('Gemini X Flash'), null)
    fireEvent.change(screen.getByLabelText('Filtrar modelos'), { target: { value: '' } })
    fireEvent.click(screen.getByText('Gemini X Flash'))
    assert.equal((screen.getByLabelText('Identificador do modelo') as HTMLInputElement).value, 'gemini-x-flash')
    assert.equal(calls.filter((call) => call.method === 'PUT').length, 0, 'escolher não salva sozinho')
    fireEvent.click(screen.getByRole('button', { name: 'Salvar modelo' }))
    await waitFor(() => assert.equal(calls.filter((call) => call.method === 'PUT').length, 1))
    assert.deepEqual(calls.find((call) => call.method === 'PUT')?.body, { model: 'gemini-x-flash' })
  })

  it('falha ao carregar a lista mostra a mensagem e não altera o modelo salvo', async () => {
    const calls = mountSettings([
      { method: 'GET', pattern: /\/narrator\/settings$/, respond: () => json(200, view()) },
      { method: 'GET', pattern: /\/narrator\/models$/, respond: () => json(200, { models: [], loadedAt: null, ignored: 0 }) },
      { method: 'POST', pattern: /\/narrator\/models$/, respond: () => json(502, { error: 'A chave foi recusada pelo provedor. Confira se a chave está correta e ativa.', code: 'models_auth_failed' }) },
    ])
    await screen.findByText('Chave guardada.')
    fireEvent.click(screen.getByRole('button', { name: 'Carregar modelos disponíveis' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar e carregar' }))
    assert.ok(await screen.findByText(/A chave foi recusada pelo provedor/))
    assert.equal((screen.getByLabelText('Identificador do modelo') as HTMLInputElement).value, 'modelo-antigo')
    assert.equal(calls.filter((call) => call.method === 'PUT').length, 0)
  })
})
