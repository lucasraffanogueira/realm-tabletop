// Streaming Gemini (COMANDO 079, item 7) com fetch SIMULADO. Nenhuma chamada real. O contrato usado é o do SDK oficial
// @google/genai 3.6.1: POST {base}/v1beta/models/{model}:streamGenerateContent?alt=sse, eventos "data: <JSON>".
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { CredentialSource } from './credentials.js'
import { GeminiNarratorAdapter, readGeminiSse } from './geminiAdapter.js'
import type { NarratorRequest } from './provider.js'

const credentials = { describe: () => ({ kind: 'available' }), readKey: async () => 'chave-de-teste-nao-real' } as unknown as CredentialSource

function request(signal = new AbortController().signal): NarratorRequest {
  return { campaignId: 'c', turnId: 't', roundNumber: 1, systemText: 'sistema', userText: 'usuário', actionText: 'ação', previousNarration: null, signal }
}

// Monta um corpo SSE a partir de eventos JSON e o entrega em pedaços de tamanho arbitrário (para testar eventos partidos).
function sseBody(events: unknown[], chunkSize: number): ReadableStream<Uint8Array> {
  const text = events.map((event) => `data: ${JSON.stringify(event)}\r\n\r\n`).join('')
  const bytes = new TextEncoder().encode(text)
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += chunkSize) controller.enqueue(bytes.slice(i, i + chunkSize))
      controller.close()
    },
  })
}

function textEvent(text: string, extra: Record<string, unknown> = {}, part: Record<string, unknown> = {}): unknown {
  return { candidates: [{ content: { role: 'model', parts: [{ text, ...part }] }, ...extra }] }
}

function adapterWith(fetchImpl: typeof fetch, validated = true): GeminiNarratorAdapter {
  return new GeminiNarratorAdapter({ credentials, model: 'modelo-de-teste', fetchImpl, streamingValidated: validated })
}

describe('Gemini streaming: contrato e portão de validação', () => {
  it('sem validação real autorizada, o método de streaming não é oferecido', () => {
    const adapter = new GeminiNarratorAdapter({ credentials, model: 'modelo-de-teste', fetchImpl: (async () => new Response('')) as typeof fetch })
    assert.equal(adapter.generateTurnStream, undefined)
    assert.equal(typeof adapterWith(async () => new Response('')).generateTurnStream, 'function')
  })

  it('usa o endpoint do SDK, a chave só no cabeçalho e o corpo esperado', async () => {
    const seen: Array<{ url: string; headers: Record<string, string>; body: string }> = []
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) })
      return new Response(sseBody([textEvent('ok', { finishReason: 'STOP' })], 4096), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    }) as typeof fetch
    const adapter = adapterWith(fetchImpl)
    await adapter.generateTurnStream!(request(), () => undefined)
    assert.equal(seen.length, 1)
    assert.equal(seen[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/modelo-de-teste:streamGenerateContent?alt=sse')
    assert.equal(seen[0].url.includes('chave'), false, 'a chave nunca vai na URL')
    assert.equal(seen[0].headers['x-goog-api-key'], 'chave-de-teste-nao-real')
    assert.equal(JSON.parse(seen[0].body).generationConfig.maxOutputTokens > 0, true)
  })
})

describe('Gemini streaming: leitura do fluxo', () => {
  it('entrega cada fragmento na ordem, mesmo com eventos partidos em pedaços de 1 byte', async () => {
    const events = [textEvent('Kael '), textEvent('abre a porta.'), textEvent(' Silêncio.', { finishReason: 'STOP' })]
    const adapter = adapterWith(async () => new Response(sseBody(events, 1), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }) as Response)
    const fragments: string[] = []
    const outcome = await adapter.generateTurnStream!(request(), (fragment) => fragments.push(fragment))
    assert.deepEqual(fragments, ['Kael ', 'abre a porta.', ' Silêncio.'])
    assert.equal(outcome.ok, true)
    if (outcome.ok) assert.equal(outcome.text, 'Kael abre a porta. Silêncio.')
  })

  it('raciocínio (thought: true) nunca vira fragmento nem texto da narração', async () => {
    const events = [textEvent('pensando demais', {}, { thought: true }), textEvent('Narração final.', { finishReason: 'STOP' })]
    const adapter = adapterWith(async () => new Response(sseBody(events, 64), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }) as Response)
    const fragments: string[] = []
    const outcome = await adapter.generateTurnStream!(request(), (fragment) => fragments.push(fragment))
    assert.deepEqual(fragments, ['Narração final.'])
    if (outcome.ok) assert.equal(outcome.text, 'Narração final.')
    else assert.fail('deveria ter dado certo')
  })

  it('resposta cortada por limite de tokens vira falha explícita (output_truncated), sem gravar narração parcial', async () => {
    const events = [textEvent('Início da cena '), textEvent('sem terminar', { finishReason: 'MAX_TOKENS' })]
    const adapter = adapterWith(async () => new Response(sseBody(events, 128), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }) as Response)
    const outcome = await adapter.generateTurnStream!(request(), () => undefined)
    assert.equal(outcome.ok, false)
    if (!outcome.ok) assert.equal(outcome.code, 'output_truncated')
  })

  it('bloqueio de segurança no fluxo vira falha bloqueada, sem texto', async () => {
    const events = [textEvent('parcial', { finishReason: 'SAFETY' })]
    const adapter = adapterWith(async () => new Response(sseBody(events, 64), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }) as Response)
    const outcome = await adapter.generateTurnStream!(request(), () => undefined)
    assert.equal(outcome.ok, false)
    if (!outcome.ok) assert.equal(outcome.code, 'blocked')
  })

  it('HTTP de erro antes do fluxo é classificado sem corpo de erro', async () => {
    const adapter = adapterWith(async () => new Response('{"error":"detalhe interno"}', { status: 429 }))
    const outcome = await adapter.generateTurnStream!(request(), () => undefined)
    assert.equal(outcome.ok, false)
    if (!outcome.ok) assert.ok(!JSON.stringify(outcome).includes('detalhe interno'))
  })

  it('cancelamento durante o fluxo termina como cancelled e não entrega mais fragmentos', async () => {
    const controller = new AbortController()
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const stream = new ReadableStream<Uint8Array>({
        start(streamController) {
          streamController.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(textEvent('primeiro'))}\n\n`))
          init.signal?.addEventListener('abort', () => streamController.error(new DOMException('abortado', 'AbortError')))
        },
      })
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    }) as typeof fetch
    const adapter = adapterWith(fetchImpl)
    const fragments: string[] = []
    const pending = adapter.generateTurnStream!(request(controller.signal), (fragment) => {
      fragments.push(fragment)
      controller.abort()
    })
    const outcome = await pending
    assert.deepEqual(fragments, ['primeiro'])
    assert.equal(outcome.ok, false)
    if (!outcome.ok) assert.equal(outcome.code, 'cancelled')
  })
})

describe('readGeminiSse', () => {
  it('ignora linhas que não são data e falha em JSON inválido', async () => {
    const good = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode(': comentário\n\ndata: {"a":1}\n\n')); c.close() } })
    const seen: unknown[] = []
    await readGeminiSse(good, (event) => seen.push(event))
    assert.deepEqual(seen, [{ a: 1 }])
    const bad = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode('data: {quebrado\n\n')); c.close() } })
    await assert.rejects(readGeminiSse(bad, () => undefined))
  })
})
