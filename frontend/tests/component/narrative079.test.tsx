// COMANDO 079: streaming na conversa. Um stream FALSO entrega eventos SSE aos poucos; cada fragmento deve aparecer na
// tela antes da conclusão. Queda sem o evento final deixa o envio incerto (repetível com o mesmo identificador).
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { NarrativeChat } from '../../src/components/NarrativeChat'
import { installFetch, json, type Route } from './fetchMock.ts'

const CAMPAIGN = '7c2f9b1e-3a4d-4e5f-8a6b-9c0d1e2f3a4b'
const encoder = new TextEncoder()

const statusRoute: Route = {
  method: 'GET',
  pattern: /\/api\/narrator\/status$/,
  respond: () => json(200, { provider: { kind: 'gemini', label: 'Gemini (integração real)', simulated: false }, availability: { available: true, code: 'available', message: '' }, integration: { configured: true, reason: 'ready' }, contextBudgetCharacters: 0, maxAttempts: 3, timeoutMs: 90000, testHooks: false }),
}
const emptyMessages: Route = {
  method: 'GET',
  pattern: /\/narrative\/messages\?/,
  respond: () => json(200, { messages: [], hasMore: false, nextAfterSequence: null, hasMoreBefore: false, nextBeforeSequence: null, latestSequence: 0, pageLimit: 100 }),
}
const roundsRoute: Route = { method: 'GET', pattern: /\/narrative\/rounds$/, respond: () => json(200, { completedRounds: 0, summaryIntervalRounds: 15 }) }
const portraitRoute: Route = { method: 'GET', pattern: /\/portraits\//, respond: () => json(404, { error: 'Nenhum retrato.' }) }
const noTurns: Route = { method: 'GET', pattern: /\/narrative\/turns\?/, respond: () => json(200, { turns: [], pending: false }) }

function turn(overrides: Record<string, unknown> = {}) {
  return {
    id: 'turn-079', clientRequestId: 'req-079-cliente', status: 'pending', errorCode: null, errorMessage: null, retryable: false, attempts: 1, maxAttempts: 3,
    providerKind: 'gemini', providerLabel: 'Gemini (integração real)', playerMessageId: 'pm-079', responseMessageId: null,
    createdAt: '2026-11-22T12:00:00.000Z', updatedAt: '2026-11-22T12:00:00.000Z', completedAt: null, running: true, ...overrides,
  }
}

function sse(event: string, data: unknown): Uint8Array {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

const restorers: Array<() => void> = []
afterEach(() => {
  cleanup()
  while (restorers.length > 0) restorers.pop()?.()
})

// Stream controlado pelo teste: cada chamada a push() entrega um pedaço ao navegador.
function controlledStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c
    },
  })
  return {
    stream,
    push: (bytes: Uint8Array) => controller.enqueue(bytes),
    close: () => controller.close(),
  }
}

function mount(stream: ReadableStream<Uint8Array>) {
  const mock = installFetch([
    statusRoute,
    emptyMessages,
    roundsRoute,
    portraitRoute,
    noTurns,
    { method: 'POST', pattern: /\/narrative\/turns\/stream$/, respond: () => new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }) },
  ])
  restorers.push(mock.restore)
  render(<NarrativeChat campaignId={CAMPAIGN} campaignName="D&D (teste)" />)
  return mock
}

async function sendAction(text: string) {
  await screen.findByText('Narrador: integração real', { selector: '.narrator-badge' })
  fireEvent.change(await screen.findByLabelText('Texto da mensagem'), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
}

function streamedText(): string | null {
  return document.querySelector('.narrative-stream-text')?.textContent ?? null
}

describe('streaming na conversa (COMANDO 079)', () => {
  it('cada fragmento aparece na tela assim que chega, antes da conclusão', async () => {
    const s = controlledStream()
    mount(s.stream)
    await sendAction('Abro a porta devagar.')
    s.push(sse('turn', { turn: turn() }))
    await screen.findByText('O narrador está respondendo. Sua ação já foi guardada.')
    s.push(sse('fragment', { text: 'Uma porta ' }))
    await waitFor(() => assert.equal(streamedText(), 'Uma porta '))
    s.push(sse('fragment', { text: 'range e ' }))
    await waitFor(() => assert.equal(streamedText(), 'Uma porta range e '))
    s.push(sse('fragment', { text: 'um vento frio entra.' }))
    await waitFor(() => assert.equal(streamedText(), 'Uma porta range e um vento frio entra.'))
    // Ainda não concluiu: o turno continua em espera e a resposta não foi marcada como final.
    assert.ok(screen.getByText('Recebendo a resposta…', { exact: false }))
    s.push(sse('done', { status: 201, body: { turn: turn({ status: 'completed', running: false, responseMessageId: 'rm-079' }), playerMessage: null, responseMessage: null, notices: [] } }))
    s.close()
    await waitFor(() => assert.equal(streamedText(), null), { timeout: 3000 })
    assert.equal(screen.queryByText('Recebendo a resposta…', { exact: false }), null)
  })

  it('queda da conexão antes do fim: envio incerto, sem nova ação, com "Repetir envio" disponível', async () => {
    const s = controlledStream()
    const mock = mount(s.stream)
    await sendAction('Espero o sinal.')
    s.push(sse('turn', { turn: turn() }))
    s.push(sse('fragment', { text: 'Um sino ' }))
    await waitFor(() => assert.equal(streamedText(), 'Um sino '))
    s.close()
    assert.ok(await screen.findByRole('button', { name: 'Repetir envio' }, { timeout: 3000 }))
    const posts = mock.calls.filter((call) => call.method === 'POST' && call.url.endsWith('/narrative/turns/stream'))
    assert.equal(posts.length, 1, 'uma única requisição de envio')
  })
})
