// Narrador indisponível no chat (COMANDO 076-S): a ação do jogador nunca vai para o registro direto por engano,
// a tela diz o estado real e o registro manual continua disponível por escolha explícita do jogador.
// Executar, dentro de frontend/: npm run test:component (o runner carrega setupDom antes de qualquer teste).
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { NarrativeChat } from '../../src/components/NarrativeChat'
import type { NarrativeMessage } from '../../src/api/narrativeApi'
import { installFetch, json, type RecordedCall, type Route } from './fetchMock.ts'

const A = 'campanha-a'

const NOT_CONFIGURED = {
  provider: { kind: null, label: null, simulated: false },
  availability: {
    available: false,
    code: 'not_configured',
    message: 'Narrador não configurado. Nenhuma narração foi iniciada e nada foi gravado.',
  },
  integration: null,
  maxAttempts: 3,
  timeoutMs: 45000,
  testHooks: false,
}

const SIMULATED_AVAILABLE = {
  provider: { kind: 'simulated', label: 'Narrador simulado (teste)', simulated: true },
  availability: { available: true, code: 'available', message: '' },
  integration: null,
  maxAttempts: 3,
  timeoutMs: 45000,
  testHooks: false,
}

function message(overrides: Partial<NarrativeMessage> = {}): NarrativeMessage {
  return {
    id: 'm1',
    campaignId: A,
    sequence: 1,
    role: 'player',
    kind: 'dialogue',
    authorName: null,
    content: 'Olá, a porta range.',
    replyToId: null,
    regeneratesId: null,
    createdAt: '2026-11-21T12:00:00.000Z',
    ...overrides,
  }
}

const emptyLatest: Route = {
  method: 'GET',
  pattern: /\/narrative\/messages\?latest=true/,
  respond: () => json(200, { messages: [], hasMore: false, nextAfterSequence: null, hasMoreBefore: false, nextBeforeSequence: null, latestSequence: 0, pageLimit: 100 }),
}
const rounds: Route = { method: 'GET', pattern: /\/narrative\/rounds$/, respond: () => json(200, { completedRounds: 0, summaryIntervalRounds: 15 }) }
const noTurns: Route = { method: 'GET', pattern: /\/narrative\/turns/, respond: () => json(200, { turns: [], pending: false }) }

const restorers: Array<() => void> = []
afterEach(() => {
  cleanup()
  window.localStorage.clear()
  while (restorers.length > 0) restorers.pop()?.()
})

function mount(status: Route['respond'] | object, extra: Route[] = []): { calls: RecordedCall[] } {
  const statusRoute: Route = {
    method: 'GET',
    pattern: /\/narrator\/status$/,
    respond: typeof status === 'function' ? (status as Route['respond']) : () => json(200, status),
  }
  const mock = installFetch([emptyLatest, rounds, noTurns, statusRoute, ...extra])
  restorers.push(mock.restore)
  render(<NarrativeChat campaignId={A} campaignName="Campanha A" />)
  return mock
}

function selectKind(value: string): void {
  const kind = Array.from(document.querySelectorAll('select')).find((s) => s.querySelector('option[value="narration"]')) as HTMLSelectElement
  fireEvent.change(kind, { target: { value } })
}

describe('narrador indisponível: a ação do jogador não é enviada', () => {
  it('sem narrador configurado: o rótulo diz "Narrador não configurado", o envio fica bloqueado e nada é chamado', async () => {
    const mock = mount(NOT_CONFIGURED)
    await screen.findByText('Narrador não configurado')
    await screen.findByText('Nenhuma mensagem nesta campanha')
    fireEvent.change(screen.getByLabelText('Texto da mensagem'), { target: { value: 'Abro a porta.' } })
    const send = screen.getByRole('button', { name: 'Enviar' }) as HTMLButtonElement
    assert.equal(send.disabled, true, 'o botão de envio fica bloqueado para a ação')
    // O motivo aparece na faixa do narrador e na dica do composer: basta que apareça.
    assert.ok(screen.getAllByText(/Narrador não configurado\. Nenhuma narração foi iniciada e nada foi gravado\./).length >= 1, 'o motivo aparece na tela')
    fireEvent.click(send)
    assert.equal(mock.calls.filter((call) => call.method === 'POST').length, 0, 'nenhuma mensagem nem turno foi enviado')
  })

  it('status ainda não carregado: a ação aguarda a confirmação do narrador e não vai para o registro direto', async () => {
    const mock = mount(() => new Promise<Response>(() => undefined))
    await screen.findByText('Verificando o narrador')
    await screen.findByText('Nenhuma mensagem nesta campanha')
    fireEvent.change(screen.getByLabelText('Texto da mensagem'), { target: { value: 'Abro a porta.' } })
    assert.equal((screen.getByRole('button', { name: 'Enviar' }) as HTMLButtonElement).disabled, true)
    assert.ok(screen.getByText('Verificando o narrador antes de enviar a ação.'))
    assert.equal(mock.calls.filter((call) => call.method === 'POST').length, 0)
  })

  it('o registro manual continua disponível por escolha explícita do jogador (tipo Diálogo)', async () => {
    const mock = mount(NOT_CONFIGURED, [
      {
        method: 'POST',
        pattern: /\/narrative\/messages$/,
        respond: (_url, body) => json(201, { message: message({ content: (body as { content: string }).content }) }),
      },
    ])
    await screen.findByText('Narrador não configurado')
    await screen.findByText('Nenhuma mensagem nesta campanha')
    selectKind('dialogue')
    fireEvent.change(screen.getByLabelText('Texto da mensagem'), { target: { value: 'Olá, a porta range.' } })
    const send = screen.getByRole('button', { name: 'Enviar' }) as HTMLButtonElement
    assert.equal(send.disabled, false, 'o registro manual está liberado')
    fireEvent.click(send)
    await screen.findByText('Olá, a porta range.')
    const posts = mock.calls.filter((call) => call.method === 'POST')
    assert.equal(posts.length, 1)
    assert.ok(posts[0].url.endsWith('/narrative/messages'), 'o registro direto foi usado, por escolha do jogador')
    assert.deepEqual(posts[0].body, { role: 'player', kind: 'dialogue', content: 'Olá, a porta range.', authorName: null, replyToId: null })
  })

  it('com narrador simulado disponível, a ação segue para o ciclo (e não para o registro direto)', async () => {
    const mock = mount(SIMULATED_AVAILABLE, [
      {
        method: 'POST',
        pattern: /\/narrative\/turns$/,
        respond: () => json(409, { error: 'Recusa de teste.', code: 'narrator_not_configured' }),
      },
    ])
    await screen.findByText('Narrador simulado (teste)')
    await screen.findByText('Nenhuma mensagem nesta campanha')
    fireEvent.change(screen.getByLabelText('Texto da mensagem'), { target: { value: 'Abro a porta.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    await screen.findByText('Recusa de teste.')
    const posts = mock.calls.filter((call) => call.method === 'POST')
    assert.equal(posts.length, 1)
    assert.ok((posts[0].url.endsWith('/narrative/turns') || posts[0].url.endsWith('/narrative/turns/stream')), 'a ação passou pelo ciclo do narrador')
    assert.equal(mock.calls.filter((call) => call.url.endsWith('/narrative/messages') && call.method === 'POST').length, 0)
  })
})
