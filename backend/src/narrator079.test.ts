// COMANDO 079: streaming do narrador com provedor FALSO. Fragmentos chegam na ordem, cancelamento e falha no meio não
// gravam resposta parcial, queda do cliente não derruba a rodada e o endpoint SSE entrega os eventos na ordem certa.
// Bancos temporários, APPDATA temporário, nenhuma chamada real e nenhuma credencial.
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { buildApp } from './app.js'
import { createCampaign } from './db/campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './db/connection.js'
import { migrations, runMigrations } from './db/migrations.js'
import { createTestSandbox } from './db/writeGuard.js'
import type { NarratorOutcome, NarratorProvider, NarratorRequest } from './narrator/provider.js'
import { createNarratorRuntime, cancelTurnRequest, startTurn, type NarratorRuntime } from './narrativeTurnRoutes.js'

const tempDir = createTestSandbox('realm-tabletop-079-')
after(() => rmSync(tempDir, { recursive: true, force: true }))
let counter = 0

function setupDb(): { path: string; campaignId: string } {
  counter += 1
  const path = join(tempDir, `db-079-${counter}.sqlite`)
  if (path === MAIN_DATABASE_PATH) throw new Error('nunca o banco principal')
  const db = openDatabase(path)
  runMigrations(db, migrations)
  const campaignId = createCampaign(db, { name: 'Teste de streaming', description: null }).id
  db.close()
  return { path, campaignId }
}

// Provedor falso com streaming: emite um fragmento a cada `delayMs`. Pode falhar depois de `failAfter` fragmentos.
class StreamingFakeProvider implements NarratorProvider {
  readonly kind = 'gemini' as const
  readonly label = 'Gemini (teste de streaming)'
  constructor(
    private readonly fragments: string[],
    private readonly delayMs: number,
    private readonly failAfter: number | null = null,
  ) {}
  async generateTurn(): Promise<NarratorOutcome> {
    return { ok: true, text: this.fragments.join(''), model: 'fake' }
  }
  async generateTurnStream(request: NarratorRequest, onFragment: (fragment: string) => void): Promise<NarratorOutcome> {
    for (let index = 0; index < this.fragments.length; index += 1) {
      if (this.failAfter === index) return { ok: false, code: 'provider_error', retryable: true, message: 'falha simulada' }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.delayMs)
        request.signal.addEventListener('abort', () => {
          clearTimeout(timer)
          resolve()
        }, { once: true })
      })
      if (request.signal.aborted) return { ok: false, code: 'cancelled', retryable: true, message: 'cancelada' }
      onFragment(this.fragments[index])
    }
    return { ok: true, text: this.fragments.join(''), model: 'fake' }
  }
}

function runtimeWith(provider: NarratorProvider): NarratorRuntime {
  return createNarratorRuntime({ provider, timeoutMs: 5000, integrationStatus: () => ({ configured: true, reason: 'ready' }) })
}

function gmCount(path: string, campaignId: string): number {
  const db = openDatabase(path)
  try {
    return (db.prepare("SELECT COUNT(*) AS n FROM narrative_messages WHERE campaignId = ? AND role = 'gm'").get(campaignId) as { n: number }).n
  } finally {
    db.close()
  }
}

const FRAGMENTS = ['Uma porta range ', 'e um vento frio ', 'entra no salão. ', 'Alguém sussurra seu nome.']

describe('streaming: fragmentos na ordem e resposta final', () => {
  it('quatro fragmentos chegam um a um, antes da conclusão, e a narração gravada é a soma exata', async () => {
    const { path, campaignId } = setupDb()
    const provider = new StreamingFakeProvider(FRAGMENTS, 20)
    const seen: string[] = []
    const outcome = await startTurn(runtimeWith(provider), path, campaignId, { clientRequestId: 'req-stream-0001', content: 'Abro a porta.' }, {
      onFragment: (text) => seen.push(text),
    })
    assert.deepEqual(seen, FRAGMENTS, 'cada fragmento foi entregue na ordem de chegada')
    assert.equal(outcome.status, 201, JSON.stringify(outcome.body))
    const body = outcome.body as { turn: { status: string; diagnostics?: unknown }; responseMessage: { content: string } }
    assert.equal(body.turn.status, 'completed')
    assert.equal(body.responseMessage.content, FRAGMENTS.join(''), 'a narração gravada é o texto inteiro, sem perda')
  })

  it('o diagnóstico registra o primeiro fragmento e que a chamada foi feita em streaming', async () => {
    const { path, campaignId } = setupDb()
    const provider = new StreamingFakeProvider(FRAGMENTS, 15)
    await startTurn(runtimeWith(provider), path, campaignId, { clientRequestId: 'req-stream-0002', content: 'Espero.' })
    const db = openDatabase(path)
    try {
      const row = db.prepare('SELECT contextSummary FROM narrative_turns WHERE campaignId = ? ORDER BY rowid DESC LIMIT 1').get(campaignId) as { contextSummary: string }
      const summary = JSON.parse(row.contextSummary) as { lastAttempt: { streamed: boolean; firstFragmentMs: number; providerMs: number } }
      assert.equal(summary.lastAttempt.streamed, true)
      assert.equal(typeof summary.lastAttempt.firstFragmentMs, 'number')
      assert.ok(summary.lastAttempt.firstFragmentMs <= summary.lastAttempt.providerMs, 'o primeiro fragmento chega antes do fim da chamada')
    } finally {
      db.close()
    }
  })
})

describe('streaming: cancelamento, falha e queda do cliente', () => {
  it('cancelar no meio: a resposta parcial NÃO vira narração concluída', async () => {
    const { path, campaignId } = setupDb()
    const provider = new StreamingFakeProvider(FRAGMENTS, 40)
    const runtime = runtimeWith(provider)
    let turnId: string | null = null
    const delivered: string[] = []
    const pending = startTurn(runtime, path, campaignId, { clientRequestId: 'req-stream-0003', content: 'Cancelo.' }, {
      onAccepted: (turn) => {
        turnId = turn.id
      },
      onFragment: (text) => {
        delivered.push(text)
        if (delivered.length === 2 && turnId !== null) cancelTurnRequest(runtime, path, campaignId, turnId)
      },
    })
    const outcome = await pending
    assert.equal(delivered.length, 2, 'só os fragmentos recebidos antes do cancelamento')
    const body = outcome.body as { turn: { status: string; errorCode: string | null }; responseMessage: unknown }
    assert.equal(body.turn.status, 'failed')
    assert.equal(body.turn.errorCode, 'cancelled')
    assert.equal(body.responseMessage, null)
    assert.equal(gmCount(path, campaignId), 0, 'nenhuma narração parcial foi gravada')
  })

  it('falha do provedor no meio: texto parcial descartado, turno falho e a ação continua guardada', async () => {
    const { path, campaignId } = setupDb()
    const provider = new StreamingFakeProvider(FRAGMENTS, 5, 2)
    const outcome = await startTurn(runtimeWith(provider), path, campaignId, { clientRequestId: 'req-stream-0004', content: 'Tento de novo.' })
    const body = outcome.body as { turn: { status: string; errorCode: string | null; retryable: boolean }; playerMessage: { content: string } }
    assert.equal(body.turn.status, 'failed')
    assert.equal(body.turn.errorCode, 'provider_error')
    assert.equal(body.turn.retryable, true)
    assert.equal(body.playerMessage.content, 'Tento de novo.', 'a ação do jogador fica guardada')
    assert.equal(gmCount(path, campaignId), 0, 'o trecho parcial não vira narração')
  })

  it('queda do cliente no SSE: a rodada continua no servidor e grava a resposta completa (sem segunda chamada)', async () => {
    const { path, campaignId } = setupDb()
    let calls = 0
    const provider = new StreamingFakeProvider(FRAGMENTS, 30)
    const counted: NarratorProvider = {
      kind: provider.kind,
      label: provider.label,
      generateTurn: () => provider.generateTurn(),
      generateTurnStream: (r, f) => {
        calls += 1
        return provider.generateTurnStream(r, f)
      },
    }
    const app = buildApp({ databasePath: path, logger: false, narrator: runtimeWith(counted) })
    await app.listen({ host: '127.0.0.1', port: 0 })
    const address = app.server.address()
    const port = typeof address === 'object' && address !== null ? address.port : 0
    try {
      const controller = new AbortController()
      const response = await fetch(`http://127.0.0.1:${port}/campaigns/${campaignId}/narrative/turns/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientRequestId: 'req-stream-0005', content: 'Saio do navegador.' }),
        signal: controller.signal,
      })
      const reader = response.body!.getReader()
      const decoder = new TextDecoder()
      let text = ''
      // Lê até o primeiro fragmento e fecha a conexão do lado do cliente.
      while (!text.includes('event: fragment')) {
        const chunk = await reader.read()
        if (chunk.done) break
        text += decoder.decode(chunk.value, { stream: true })
      }
      controller.abort()
      // A rodada precisa terminar no servidor mesmo sem cliente.
      const deadline = Date.now() + 8000
      while (gmCount(path, campaignId) === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
      assert.equal(gmCount(path, campaignId), 1, 'a narração completa foi gravada apesar da queda')
      assert.equal(calls, 1, 'uma única chamada ao provedor')
    } finally {
      await app.close()
    }
  })
})

describe('endpoint SSE: eventos na ordem certa', () => {
  it('turn, fragment (quatro vezes) e done com o mesmo corpo do envio comum', async () => {
    const { path, campaignId } = setupDb()
    const app = buildApp({ databasePath: path, logger: false, narrator: runtimeWith(new StreamingFakeProvider(FRAGMENTS, 10)) })
    await app.listen({ host: '127.0.0.1', port: 0 })
    const address = app.server.address()
    const port = typeof address === 'object' && address !== null ? address.port : 0
    try {
      const response = await fetch(`http://127.0.0.1:${port}/campaigns/${campaignId}/narrative/turns/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientRequestId: 'req-stream-0006', content: 'Olho ao redor.' }),
      })
      assert.equal(response.status, 200)
      assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/)
      const raw = await response.text()
      const events = raw
        .split('\n\n')
        .filter((block) => block.trim().length > 0)
        .map((block) => {
          const event = /^event: (.+)$/m.exec(block)?.[1] ?? ''
          const data = JSON.parse(/^data: (.+)$/m.exec(block)?.[1] ?? 'null') as Record<string, unknown>
          return { event, data }
        })
      assert.deepEqual(events.map((e) => e.event), ['turn', 'fragment', 'fragment', 'fragment', 'fragment', 'done'])
      assert.deepEqual(events.filter((e) => e.event === 'fragment').map((e) => e.data.text), FRAGMENTS)
      const done = events[events.length - 1].data as { status: number; body: { turn: { status: string }; responseMessage: { content: string } } }
      assert.equal(done.status, 201)
      assert.equal(done.body.turn.status, 'completed')
      assert.equal(done.body.responseMessage.content, FRAGMENTS.join(''))
    } finally {
      await app.close()
    }
  })

  it('campanha inexistente no SSE: erro JSON comum, sem abrir o stream', async () => {
    const { path } = setupDb()
    const app = buildApp({ databasePath: path, logger: false, narrator: runtimeWith(new StreamingFakeProvider(FRAGMENTS, 5)) })
    await app.listen({ host: '127.0.0.1', port: 0 })
    const address = app.server.address()
    const port = typeof address === 'object' && address !== null ? address.port : 0
    try {
      const response = await fetch(`http://127.0.0.1:${port}/campaigns/nao-e-uuid/narrative/turns/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientRequestId: 'req-stream-0007', content: 'x' }),
      })
      assert.equal(response.status, 400)
      assert.match(response.headers.get('content-type') ?? '', /application\/json/)
    } finally {
      await app.close()
    }
  })
})

// PhotoPlayer até 20 MB (COMANDO 079): PNG válido com bloco auxiliar de preenchimento para atingir o tamanho pedido.
import { mkdirSync } from 'node:fs'
import { crc32 } from 'node:zlib'
import { detectImageKind, readImageDimensions } from './portraitRoutes.js'

const PNG_1X1_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

function pngOfSize(totalBytes: number, width = 1): Buffer {
  const base = Buffer.from(PNG_1X1_B64, 'base64')
  base.writeUInt32BE(width, 16)
  const ihdrEnd = 8 + 25
  const dataLength = totalBytes - base.length - 12
  const type = Buffer.from('tEXt', 'ascii')
  const data = Buffer.alloc(dataLength, 0x41)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([type, data])))
  const length = Buffer.alloc(4)
  length.writeUInt32BE(dataLength)
  return Buffer.concat([base.subarray(0, ihdrEnd), length, type, data, crc, base.subarray(ihdrEnd)])
}

describe('PhotoPlayer até 20 MB (COMANDO 079)', () => {
  it('lê dimensões pelo cabeçalho e reconhece o formato pelos bytes', () => {
    const png = Buffer.from(PNG_1X1_B64, 'base64')
    const kind = detectImageKind(png)
    assert.equal(kind?.ext, 'png')
    assert.deepEqual(readImageDimensions(png, kind!), { width: 1, height: 1 })
  })

  it('upload de 5 MB e de 12 MB é aceito; 21 MB é recusado com mensagem clara; dimensão absurda é recusada', async () => {
    const { path, campaignId } = setupDb()
    const appData = join(tempDir, `appdata-079-${counter}`)
    mkdirSync(appData, { recursive: true })
    const runtime = createNarratorRuntime({ provider: null, environment: { APPDATA: appData } })
    const app = buildApp({ databasePath: path, logger: false, narrator: runtime })
    await app.ready()
    const headers = { host: '127.0.0.1:3001' }
    const put = (bytes: Buffer) => app.inject({ method: 'PUT', url: `/campaigns/${campaignId}/portraits/player`, headers, payload: { dataBase64: bytes.toString('base64') } })
    try {
      const five = await put(pngOfSize(5 * 1024 * 1024))
      assert.equal(five.statusCode, 200, five.body)
      const twelve = await put(pngOfSize(12 * 1024 * 1024))
      assert.equal(twelve.statusCode, 200, twelve.body)
      const big = await put(pngOfSize(21 * 1024 * 1024))
      assert.equal(big.statusCode, 413)
      assert.match(big.json().error, /20 MB/)
      const huge = await put(pngOfSize(1024, 13000))
      assert.equal(huge.statusCode, 413)
      assert.match(huge.json().error, /dimens/)
    } finally {
      await app.close()
    }
  })
})
