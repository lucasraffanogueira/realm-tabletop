// Testes de componente do ciclo narrativo (COMANDO 076): envio de ação, resposta renderizada com segurança, falha do narrador
// com repetição sem duplicação, envio incerto repetido com o mesmo identificador, estado do narrador e avisos de contexto.
// Servidor simulado com as regras da API: idempotência por clientRequestId, turno pendente único e revisões imutáveis.
// Executar, dentro de frontend/: npm run test:component
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { NarrativeChat } from '../../src/components/NarrativeChat'
import { NarratorTurnBanner } from '../../src/components/NarratorTurnBanner'
import { installFetch, json, type RecordedCall, type Route } from './fetchMock.ts'

const CAMPAIGN = 'bb8d3ade-5a8d-46c0-9f72-e07d685c867e'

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

interface Turn {
  id: string
  clientRequestId: string
  status: 'pending' | 'completed' | 'failed'
  errorCode: string | null
  errorMessage: string | null
  retryable: boolean
  attempts: number
  maxAttempts: number
  providerKind: 'simulated'
  providerLabel: string
  playerMessageId: string
  responseMessageId: string | null
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

// Servidor simulado. Cada tentativa de narrador consome um passo do roteiro: 'ok', 'error', 'html', 'lost' (resposta perdida).
class FakeCycleServer {
  messages: Msg[] = []
  turns: Turn[] = []
  script: Array<'ok' | 'error' | 'html' | 'lost'> = []
  rounds = 0

  private nextSequence() {
    return this.messages.length + 1
  }

  private addMessage(partial: Omit<Msg, 'id' | 'campaignId' | 'sequence' | 'createdAt' | 'authorName' | 'regeneratesId'> & { authorName?: string | null }): Msg {
    const message: Msg = {
      id: `m${this.messages.length + 1}-${Math.random().toString(36).slice(2, 8)}`,
      campaignId: CAMPAIGN,
      sequence: this.nextSequence(),
      createdAt: '2026-11-21T12:00:00.000Z',
      authorName: partial.authorName ?? null,
      regeneratesId: null,
      role: partial.role,
      kind: partial.kind,
      content: partial.content,
      replyToId: partial.replyToId,
    }
    this.messages.push(message)
    return message
  }

  // Executa a tentativa do narrador para um turno pendente. Retorna o desfecho que o servidor real devolveria.
  private runAttempt(turn: Turn, action: Msg): 'completed' | 'failed' | 'lost' {
    const step = this.script.shift() ?? 'ok'
    if (step === 'error') {
      turn.status = 'failed'
      turn.errorCode = 'provider_error'
      turn.errorMessage = 'O narrador falhou ao gerar a resposta. Sua ação foi guardada; você pode repetir a resposta.'
      turn.retryable = true
      return 'failed'
    }
    const text = step === 'html' ? '<img src=x onerror="alert(1)"> **texto** do narrador' : `Narração simulada, rodada ${this.rounds + 1}. Você declarou: “${action.content}”.`
    const response = this.addMessage({ role: 'gm', kind: 'narration', content: text, replyToId: action.id, authorName: 'Narrador simulado (teste)' })
    turn.status = 'completed'
    turn.responseMessageId = response.id
    turn.errorCode = null
    turn.retryable = false
    this.rounds += 1
    return step === 'lost' ? 'lost' : 'completed'
  }

  private view(turn: Turn) {
    return { ...turn }
  }

  routes(): Route[] {
    return [
      { method: 'GET', pattern: /\/api\/narrator\/status$/, respond: () => json(200, { provider: { kind: 'simulated', label: 'Narrador simulado (teste)', simulated: true }, availability: { available: true, code: 'available', message: '' }, integration: null, maxAttempts: 3, timeoutMs: 45000, testHooks: false }) },
      {
        method: 'GET',
        pattern: /\/narrative\/messages\?/,
        respond: () => json(200, { messages: this.messages, hasMore: false, nextAfterSequence: null, hasMoreBefore: false, nextBeforeSequence: null, latestSequence: this.messages.length, pageLimit: 100 }),
      },
      { method: 'GET', pattern: /\/narrative\/rounds$/, respond: () => json(200, { completedRounds: this.rounds, summaryIntervalRounds: 15 }) },
      {
        method: 'GET',
        pattern: /\/narrative\/turns\?/,
        respond: () => {
          const latest = [...this.turns].reverse().slice(0, 1).map((turn) => this.view(turn))
          return json(200, { turns: latest, pending: this.turns.some((turn) => turn.status === 'pending') })
        },
      },
      {
        method: 'POST',
        pattern: /\/narrative\/turns$/,
        respond: (_url, body) => {
          const payload = body as { clientRequestId: string; content: string }
          const existing = this.turns.find((turn) => turn.clientRequestId === payload.clientRequestId)
          if (existing) {
            if (existing.status === 'pending') return json(409, { error: 'Já existe uma rodada em andamento nesta campanha.', code: 'turn_in_progress' })
            return json(200, this.bodyOf(existing))
          }
          const action = this.addMessage({ role: 'player', kind: 'action', content: payload.content, replyToId: null })
          const turn: Turn = {
            id: `t${this.turns.length + 1}-${Math.random().toString(36).slice(2, 8)}`,
            clientRequestId: payload.clientRequestId,
            status: 'pending',
            errorCode: null,
            errorMessage: null,
            retryable: false,
            attempts: 1,
            maxAttempts: 3,
            providerKind: 'simulated',
            providerLabel: 'Narrador simulado (teste)',
            playerMessageId: action.id,
            responseMessageId: null,
            createdAt: '2026-11-21T12:00:00.000Z',
            updatedAt: '2026-11-21T12:00:00.000Z',
            completedAt: null,
          }
          this.turns.push(turn)
          const outcome = this.runAttempt(turn, action)
          if (outcome === 'lost') return Promise.reject(new TypeError('Failed to fetch'))
          return json(201, this.bodyOf(turn))
        },
      },
      {
        method: 'POST',
        pattern: /\/narrative\/turns\/[^/]+\/retry$/,
        respond: (url) => {
          const turn = this.turns.find((item) => url.includes(item.id))
          if (!turn) return json(404, { error: 'Turno não encontrado nesta campanha.' })
          if (turn.status === 'completed') return json(200, this.bodyOf(turn))
          turn.attempts += 1
          turn.status = 'pending'
          const action = this.messages.find((message) => message.id === turn.playerMessageId)!
          this.runAttempt(turn, action)
          return json(201, this.bodyOf(turn))
        },
      },
      {
        method: 'POST',
        pattern: /\/narrative\/turns\/[^/]+\/cancel$/,
        respond: () => json(200, { cancelRequested: true, turn: null }),
      },
    ]
  }

  private bodyOf(turn: Turn) {
    const playerMessage = this.messages.find((message) => message.id === turn.playerMessageId) ?? null
    const responseMessage = turn.responseMessageId ? this.messages.find((message) => message.id === turn.responseMessageId) ?? null : null
    return { turn: this.view(turn), playerMessage, responseMessage, notices: [], context: null }
  }
}

let restore: (() => void) | null = null

afterEach(() => {
  cleanup()
  restore?.()
  restore = null
})

function setup(server: FakeCycleServer): RecordedCall[] {
  const fetched = installFetch(server.routes())
  restore = fetched.restore
  render(<NarrativeChat campaignId={CAMPAIGN} campaignName="Campanha de teste" />)
  return fetched.calls
}

async function typeAndSend(text: string) {
  // Espera o narrador ser confirmado pelo servidor: só então a ação segue pelo ciclo.
  await screen.findByText('Narrador simulado (teste)', { selector: '.narrator-badge' })
  const input = await screen.findByLabelText('Texto da mensagem')
  fireEvent.change(input, { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
}

describe('ciclo narrativo na tela', () => {
  it('envio de ação: a resposta do narrador aparece e o rascunho é limpo depois de aceito', async () => {
    const server = new FakeCycleServer()
    setup(server)
    await typeAndSend('Eu entro na taverna.')
    assert.ok(await screen.findByText(/Narração simulada, rodada 1/))
    assert.equal((screen.getByLabelText('Texto da mensagem') as HTMLTextAreaElement).value, '')
    assert.ok(screen.getByText('Narrador simulado (teste)', { selector: '.narrator-badge' }))
  })

  it('falha do narrador: a ação fica guardada e "Repetir resposta" gera a resposta sem duplicar a ação', async () => {
    const server = new FakeCycleServer()
    server.script = ['error']
    const calls = setup(server)
    await typeAndSend('Eu grito por ajuda.')
    assert.ok(await screen.findByText(/O narrador falhou ao gerar a resposta/))
    assert.equal(server.messages.filter((message) => message.role === 'player').length, 1)
    fireEvent.click(screen.getByRole('button', { name: 'Repetir resposta' }))
    assert.ok(await screen.findByText(/Narração simulada, rodada 1/))
    assert.equal(server.messages.filter((message) => message.role === 'player').length, 1, 'a ação não foi duplicada')
    assert.equal(calls.filter((call) => call.url.endsWith('/retry')).length, 1)
  })

  it('envio incerto (resposta perdida): repetir o envio usa o mesmo identificador e não duplica a ação', async () => {
    const server = new FakeCycleServer()
    server.script = ['lost']
    const calls = setup(server)
    await typeAndSend('Eu espero em silêncio.')
    assert.ok(await screen.findByRole('button', { name: 'Repetir envio' }))
    fireEvent.click(screen.getByRole('button', { name: 'Repetir envio' }))
    assert.ok(await screen.findByText(/Narração simulada, rodada 1/))
    const posts = calls.filter((call) => call.method === 'POST' && (call.url.endsWith('/narrative/turns') || call.url.endsWith('/narrative/turns/stream')))
    assert.equal(posts.length, 2)
    assert.equal((posts[0].body as { clientRequestId: string }).clientRequestId, (posts[1].body as { clientRequestId: string }).clientRequestId)
    assert.equal(server.messages.filter((message) => message.role === 'player').length, 1, 'a ação foi gravada uma única vez')
    assert.equal((screen.getByLabelText('Texto da mensagem') as HTMLTextAreaElement).value, '', 'depois da repetição aceita, o campo é limpo')
  })

  it('resposta com HTML malicioso: o texto aparece como texto, sem elemento HTML criado a partir dele', async () => {
    const server = new FakeCycleServer()
    server.script = ['html']
    setup(server)
    await typeAndSend('Eu examino a sala.')
    // O Markdown seguro converte o trecho em negrito; o HTML perigoso não cria nenhum elemento <img>.
    assert.ok(await screen.findByText(/do narrador/, { selector: '.narrative-text, .narrative-text *' }))
    // COMANDO 078: os avatares são <img> legítimos do app; a verificação é no texto do narrador.
    assert.equal(document.querySelector('.narrative-text img'), null)
  })
})

describe('faixa do narrador', () => {
  it('turno pendente com envio em curso mostra o estado e o cancelamento; falha mostra repetir', () => {
    const base = { providerKind: 'simulated' as const, providerLabel: 'Narrador simulado (teste)', attempts: 1, maxAttempts: 3, playerMessageId: 'm1', responseMessageId: null, createdAt: '', updatedAt: '', completedAt: null, errorCode: null, clientRequestId: 'req-abc12345', id: 't1' }
    const noop = () => undefined
    const { unmount } = render(
      <NarratorTurnBanner status={null} statusError={null} turn={{ ...base, status: 'pending', retryable: false, errorMessage: null }} busy notices={[]} error={null} uncertain={false} onRetry={noop} onCancel={noop} onResend={noop} />,
    )
    // COMANDO 078: a espera aparece no fluxo da conversa (ver o teste do chat); a faixa não duplica o aviso nem oferece repetir.
    assert.equal(screen.queryByText('O narrador está respondendo. Sua ação já foi guardada.'), null)
    assert.equal(screen.queryByRole('button', { name: 'Repetir resposta' }), null)
    unmount()
    // Pendente sem envio nesta tela e sem execução viva no servidor: interrompida, pode ser retomada ou cancelada.
    const interrupted = render(
      <NarratorTurnBanner status={null} statusError={null} turn={{ ...base, status: 'pending', retryable: false, errorMessage: null, running: false }} busy={false} notices={[]} error={null} uncertain={false} onRetry={noop} onCancel={noop} onResend={noop} onRefresh={noop} />,
    )
    assert.ok(screen.getByRole('button', { name: 'Retomar resposta' }))
    assert.ok(screen.getByRole('button', { name: 'Cancelar resposta' }))
    assert.ok(screen.getByRole('button', { name: 'Atualizar estado' }))
    interrupted.unmount()
    // Pendente com execução viva (outra aba): só aguardar; nada de retomar (evita segunda chamada paga).
    const elsewhere = render(
      <NarratorTurnBanner status={null} statusError={null} turn={{ ...base, status: 'pending', retryable: false, errorMessage: null, running: true }} busy={false} notices={[]} error={null} uncertain={false} onRetry={noop} onCancel={noop} onResend={noop} />,
    )
    assert.ok(screen.getByText(/em andamento no servidor/))
    assert.equal(screen.queryByRole('button', { name: 'Retomar resposta' }), null)
    elsewhere.unmount()
    render(
      <NarratorTurnBanner status={null} statusError={null} turn={{ ...base, status: 'failed', retryable: true, errorMessage: 'Falhou.' }} busy={false} notices={['Contexto reduzido: 3 mensagens anteriores não foram enviadas.']} error={null} uncertain={false} onRetry={noop} onCancel={noop} onResend={noop} />,
    )
    assert.ok(screen.getByRole('button', { name: 'Repetir resposta' }))
    const list = screen.getByRole('list', { name: 'Avisos de contexto' })
    assert.ok(within(list).getByText(/3 mensagens anteriores/))
  })
})
