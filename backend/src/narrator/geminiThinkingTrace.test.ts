// Gemini: nível de raciocínio enviado de verdade, rastreabilidade do modelo, streaming com fragmentos progressivos e falhas.
// Usa fetch simulado: nenhuma chamada real, nenhuma chave real.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { testCredentials } from './credentials.js'
import { GeminiNarratorAdapter } from './geminiAdapter.js'
import { parseNarratorSettings, THINKING_LEVELS } from './narratorSettings.js'
import type { NarratorRequest } from './provider.js'

const request = (): NarratorRequest => ({
  campaignId: 'c', turnId: 't', roundNumber: 1, systemText: 'sistema', userText: 'usuário', actionText: 'ação', previousNarration: null, signal: new AbortController().signal,
})

function jsonFetch(captured: { body?: Record<string, unknown>; url?: string }, reply: unknown, status = 200): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    captured.url = String(url)
    captured.body = JSON.parse(String(init.body)) as Record<string, unknown>
    return new Response(JSON.stringify(reply), { status, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
}

const OK_REPLY = {
  candidates: [{ content: { parts: [{ text: 'Narração.' }] }, finishReason: 'STOP' }],
  modelVersion: 'modelo-devolvido',
  usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 50, totalTokenCount: 170 },
}

function sseFetch(events: unknown[], options: { end?: 'clean' | 'error'; status?: number } = {}): typeof fetch {
  return (async () => {
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        for (const event of events) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\r\n\r\n`))
          await new Promise((r) => setTimeout(r, 5))
        }
        if (options.end === 'error') controller.error(new Error('queda'))
        else controller.close()
      },
    })
    return new Response(stream, { status: options.status ?? 200, headers: { 'Content-Type': 'text/event-stream' } })
  }) as unknown as typeof fetch
}

const chunk = (text: string, extra: Record<string, unknown> = {}) => ({ candidates: [{ content: { parts: [{ text }] }, ...extra }], modelVersion: 'modelo-devolvido' })

describe('raciocínio (thinking): o que é enviado é o que foi escolhido', () => {
  it('padrão do modelo: nenhum thinkingConfig no corpo', async () => {
    const captured: { body?: Record<string, unknown> } = {}
    const adapter = new GeminiNarratorAdapter({ credentials: testCredentials('chave-ficticia'), model: 'modelo-pedido', fetchImpl: jsonFetch(captured, OK_REPLY) })
    const outcome = await adapter.generateTurn(request())
    assert.equal(outcome.ok, true)
    const config = captured.body?.generationConfig as Record<string, unknown>
    assert.equal('thinkingConfig' in config, false)
    assert.equal(outcome.diagnostics?.thinkingRequested, 'default')
  })

  for (const level of ['low', 'medium', 'high'] as const) {
    it(`nível ${level}: vai em generationConfig.thinkingConfig.thinkingLevel e é registrado`, async () => {
      const captured: { body?: Record<string, unknown> } = {}
      const adapter = new GeminiNarratorAdapter({ credentials: testCredentials('chave-ficticia'), model: 'modelo-pedido', thinkingLevel: level, fetchImpl: jsonFetch(captured, OK_REPLY) })
      const outcome = await adapter.generateTurn(request())
      const config = captured.body?.generationConfig as { thinkingConfig: { thinkingLevel: string }; maxOutputTokens: number; temperature: number }
      assert.deepEqual(config.thinkingConfig, { thinkingLevel: level })
      assert.equal(config.maxOutputTokens, 8192)
      assert.equal(config.temperature, 0.8)
      assert.equal(outcome.diagnostics?.thinkingRequested, level)
      assert.equal(outcome.diagnostics?.thinkingSent, level)
    })
  }

  it('o provedor recusa o parâmetro (400): falha explícita invalid_request, sem trocar nível nem modelo em silêncio', async () => {
    const captured: { body?: Record<string, unknown> } = {}
    const adapter = new GeminiNarratorAdapter({ credentials: testCredentials('chave-ficticia'), model: 'modelo-pedido', thinkingLevel: 'high', fetchImpl: jsonFetch(captured, { error: { message: 'x' } }, 400) })
    const outcome = await adapter.generateTurn(request())
    assert.equal(outcome.ok, false)
    assert.equal(!outcome.ok && outcome.code, 'invalid_request')
    assert.equal(outcome.diagnostics?.httpStatus, 400)
    assert.equal(outcome.diagnostics?.thinkingSent, 'high')
    assert.equal(outcome.diagnostics?.requestedModel, 'modelo-pedido')
  })
})

describe('rastreabilidade do modelo', () => {
  it('registra modelo pedido, modelo devolvido e indica divergência', async () => {
    const adapter = new GeminiNarratorAdapter({ credentials: testCredentials('chave-ficticia'), model: 'modelo-pedido', fetchImpl: jsonFetch({}, OK_REPLY) })
    const outcome = await adapter.generateTurn(request())
    assert.equal(outcome.diagnostics?.requestedModel, 'modelo-pedido')
    assert.equal(outcome.diagnostics?.returnedModel, 'modelo-devolvido')
    assert.equal(outcome.diagnostics?.modelMismatch, true)
  })

  it('versão do mesmo modelo (sufixo) não conta como divergência', async () => {
    const adapter = new GeminiNarratorAdapter({ credentials: testCredentials('chave-ficticia'), model: 'modelo-pedido', fetchImpl: jsonFetch({}, { ...OK_REPLY, modelVersion: 'modelo-pedido-001' }) })
    assert.equal((await adapter.generateTurn(request())).diagnostics?.modelMismatch, false)
  })
})

describe('streaming: fragmentos chegam antes do fim', () => {
  it('vários fragmentos progressivos, tokens registrados, rastreio do modelo e do raciocínio', async () => {
    const adapter = new GeminiNarratorAdapter({
      credentials: testCredentials('chave-ficticia'), model: 'modelo-pedido', thinkingLevel: 'low', streamingValidated: true,
      fetchImpl: sseFetch([chunk('Um '), chunk('dois '), chunk('três.', { finishReason: 'STOP' }), { usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 3, thoughtsTokenCount: 4, totalTokenCount: 17 } }]),
    })
    const stream = adapter.generateTurnStream
    assert.ok(stream, 'com streamingValidated o caminho existe')
    const times: number[] = []
    const t0 = performance.now()
    const parts: string[] = []
    const outcome = await stream(request(), (fragment) => {
      parts.push(fragment)
      times.push(performance.now() - t0)
    })
    const doneAt = performance.now() - t0
    assert.equal(outcome.ok, true)
    assert.deepEqual(parts, ['Um ', 'dois ', 'três.'])
    assert.ok(times[0] < doneAt && times[2] <= doneAt, 'o primeiro fragmento chega antes do fim')
    assert.equal(outcome.ok && outcome.text, 'Um dois três.')
    assert.equal(outcome.diagnostics?.promptTokens, 10)
    assert.equal(outcome.diagnostics?.thoughtTokens, 4)
    assert.equal(outcome.diagnostics?.streamedResponse, true)
    assert.equal(outcome.diagnostics?.thinkingSent, 'low')
  })

  it('conexão fecha sem finishReason: falha, o texto parcial NÃO vira narração', async () => {
    const adapter = new GeminiNarratorAdapter({ credentials: testCredentials('chave-ficticia'), model: 'm', streamingValidated: true, fetchImpl: sseFetch([chunk('Metade da'), chunk(' frase')]) })
    const outcome = await adapter.generateTurnStream!(request(), () => undefined)
    assert.equal(outcome.ok, false)
    assert.equal(!outcome.ok && outcome.code, 'network_error')
    assert.equal(outcome.diagnostics?.discardedCharacters, 'Metade da frase'.length)
  })

  it('erro de rede no meio do stream: falha classificada, nada gravado como completo', async () => {
    const adapter = new GeminiNarratorAdapter({ credentials: testCredentials('chave-ficticia'), model: 'm', streamingValidated: true, fetchImpl: sseFetch([chunk('Começo')], { end: 'error' }) })
    const outcome = await adapter.generateTurnStream!(request(), () => undefined)
    assert.equal(outcome.ok, false)
    assert.equal(!outcome.ok && outcome.code, 'network_error')
  })

  it('erro HTTP antes do primeiro fragmento: falha classificada com o status registrado', async () => {
    const adapter = new GeminiNarratorAdapter({ credentials: testCredentials('chave-ficticia'), model: 'm', streamingValidated: true, fetchImpl: sseFetch([], { status: 429 }) })
    const outcome = await adapter.generateTurnStream!(request(), () => undefined)
    assert.equal(!outcome.ok && outcome.code, 'rate_limited')
    assert.equal(outcome.diagnostics?.httpStatus, 429)
  })

  it('MAX_TOKENS no streaming continua sendo falha explícita (output_truncated)', async () => {
    const adapter = new GeminiNarratorAdapter({ credentials: testCredentials('chave-ficticia'), model: 'm', streamingValidated: true, fetchImpl: sseFetch([chunk('Corte', { finishReason: 'MAX_TOKENS' })]) })
    const outcome = await adapter.generateTurnStream!(request(), () => undefined)
    assert.equal(!outcome.ok && outcome.code, 'output_truncated')
  })
})

describe('configurações: nível de raciocínio persistido', () => {
  const base = { schemaVersion: 1, provider: null, geminiEnabled: false, model: null, credentialSource: 'none', credentialStored: false, lastTest: null }

  it('arquivo antigo, sem o campo, continua válido e vale como padrão do modelo', () => {
    const parsed = parseNarratorSettings(base)
    assert.equal(parsed.status, 'ok')
    assert.equal(parsed.status === 'ok' && parsed.settings.thinkingLevel, 'default')
  })

  it('aceita os níveis conhecidos e recusa um desconhecido', () => {
    for (const level of THINKING_LEVELS) assert.equal(parseNarratorSettings({ ...base, thinkingLevel: level }).status, 'ok')
    assert.equal(parseNarratorSettings({ ...base, thinkingLevel: 'ultra' }).status, 'invalid')
  })
})
