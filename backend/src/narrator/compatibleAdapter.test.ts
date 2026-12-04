// Adaptador do formato OpenAI. Tudo com provedor HTTP FALSO e chaves fictícias: nenhuma chamada real.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { CompatibleNarratorAdapter, classifyCompatibleError, listCompatibleModels, testCompatibleConnection, type CompatibleAdapterOptions } from './compatibleAdapter.js'
import { credentialTargetForAddress, isCompatibleApiKey, validateBaseUrl, validateCompatibleModelId } from './compatibleServices.js'
import { assertCredentialTarget } from './credentialStore.js'
import { testCredentials } from './credentials.js'
import type { NarratorOutcome, NarratorRequest } from './provider.js'

const KEY = 'sk-FICTICIA-compativel-0123456789'
const BASE = 'https://api.exemplo.test/v1'

interface Call {
  url: string
  init: RequestInit
}

function fake(respond: () => Response | Promise<Response>) {
  const calls: Call[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} })
    return respond()
  }) as typeof fetch
  return { calls, fetchImpl }
}

const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

function sse(blocks: string[]): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const block of blocks) controller.enqueue(encoder.encode(block))
      controller.close()
    },
  })
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

const delta = (content: string, finish: string | null = null) => `data: ${JSON.stringify({ model: 'modelo-x', choices: [{ delta: { content }, finish_reason: finish }] })}\n\n`
const completion = (content: unknown, finish = 'stop') => ({ model: 'modelo-x', choices: [{ message: { content }, finish_reason: finish }] })

function adapter(fetchImpl: typeof fetch, extra: Partial<CompatibleAdapterOptions> = {}): CompatibleNarratorAdapter {
  return new CompatibleNarratorAdapter({ baseUrl: BASE, model: 'modelo-x', credentials: testCredentials(KEY), serviceLabel: 'Serviço de teste', fetchImpl, ...extra })
}

function request(signal: AbortSignal = new AbortController().signal): NarratorRequest {
  return { campaignId: 'c', turnId: 't', roundNumber: 1, systemText: 'regras', userText: 'ação', actionText: 'ação', previousNarration: null, signal }
}

const codeOf = (outcome: NarratorOutcome) => (outcome.ok ? 'ok' : outcome.code)

describe('endereço, modelo e chave', () => {
  it('aceita https e o próprio computador; recusa o que poderia vazar a chave', () => {
    assert.deepEqual(validateBaseUrl(' https://API.exemplo.test/v1/ '), { ok: true, value: 'https://api.exemplo.test/v1' })
    assert.deepEqual(validateBaseUrl('https://api.exemplo.test/v1/chat/completions'), { ok: true, value: BASE })
    assert.deepEqual(validateBaseUrl('http://localhost:11434/v1'), { ok: true, value: 'http://localhost:11434/v1' })
    for (const bad of ['http://api.exemplo.test/v1', 'http://192.168.0.10:11434/v1', 'https://u:s@api.exemplo.test', 'https://api.exemplo.test/?key=1', 'ftp://x', 'exemplo', '']) {
      assert.equal(validateBaseUrl(bad).ok, false, bad)
    }
  })

  it('aceita identificadores e chaves de vários serviços', () => {
    for (const model of ['deepseek-flash', 'openai/modelo:free', 'qwen3:8b', 'Meta-Llama/Llama-X']) assert.equal(validateCompatibleModelId(model).ok, true, model)
    assert.equal(validateCompatibleModelId('com espaço').ok, false)
    assert.equal(isCompatibleApiKey('sk-or-v1-abc.def_123'), true)
    assert.equal(isCompatibleApiKey('com espaço dentro'), false)
  })

  it('cada endereço tem a própria credencial, num alvo válido', () => {
    const a = credentialTargetForAddress(BASE)
    assert.notEqual(a, credentialTargetForAddress('https://outro.exemplo.test/v1'))
    assert.doesNotThrow(() => assertCredentialTarget(a))
  })
})

describe('chamada comum', () => {
  it('envia o formato OpenAI, com a chave só no cabeçalho e sem seguir redirecionamento', async () => {
    const http = fake(() => json(200, { ...completion('A porta range.'), usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14, completion_tokens_details: { reasoning_tokens: 1 } } }))
    const outcome = await adapter(http.fetchImpl).generateTurn(request())
    assert.ok(outcome.ok)
    assert.equal(outcome.text, 'A porta range.')
    assert.equal(outcome.diagnostics?.promptTokens, 10)
    assert.equal(outcome.diagnostics?.thoughtTokens, 1)
    const [call] = http.calls
    assert.equal(call.url, `${BASE}/chat/completions`)
    assert.equal(call.init.redirect, 'error')
    assert.equal((call.init.headers as Record<string, string>).Authorization, `Bearer ${KEY}`)
    const body = JSON.parse(String(call.init.body))
    assert.deepEqual(body, { model: 'modelo-x', messages: [{ role: 'system', content: 'regras' }, { role: 'user', content: 'ação' }], max_tokens: 8192 })
    assert.ok(!String(call.init.body).includes(KEY))
  })

  it('usa max_completion_tokens quando o serviço pede e não envia chave a um servidor local sem chave', async () => {
    const http = fake(() => json(200, completion('ok')))
    await adapter(http.fetchImpl, { credentials: null, maxTokensField: 'max_completion_tokens' }).generateTurn(request())
    assert.equal(JSON.parse(String(http.calls[0].init.body)).max_completion_tokens, 8192)
    assert.equal('Authorization' in (http.calls[0].init.headers as object), false)
  })

  it('classifica fim de resposta: cortada, bloqueada, vazia, partes e raciocínio', async () => {
    const run = async (body: unknown) => adapter(fake(() => json(200, body)).fetchImpl).generateTurn(request())
    assert.equal(codeOf(await run(completion('Meia fra', 'length'))), 'output_truncated')
    assert.equal(codeOf(await run(completion('x', 'content_filter'))), 'blocked')
    assert.equal(codeOf(await run(completion(''))), 'empty_response')
    assert.equal(codeOf(await run({ qualquer: 1 })), 'invalid_response')
    assert.equal(codeOf(await run({ error: { code: 429, message: 'x' } })), 'rate_limited')
    const parts = await run(completion([{ type: 'thinking', thinking: 'segredo' }, { type: 'text', text: 'Só isto.' }]))
    assert.ok(parts.ok && parts.text === 'Só isto.')
    const thought = await run(completion('<think>plano oculto</think>\n\nVocê entra.'))
    assert.ok(thought.ok && thought.text === 'Você entra.')
  })

  it('classifica erros sem repetir o texto do provedor', async () => {
    assert.equal(classifyCompatibleError(401, null), 'auth_failed')
    assert.equal(classifyCompatibleError(402, null), 'billing_required')
    assert.equal(classifyCompatibleError(429, { error: { code: 'insufficient_quota' } }), 'billing_required')
    assert.equal(classifyCompatibleError(429, null), 'rate_limited')
    assert.equal(classifyCompatibleError(400, { error: { code: 'context_length_exceeded' } }), 'context_too_large')
    assert.equal(classifyCompatibleError(400, { error: { message: "This model's maximum context length is 8000 tokens" } }), 'context_too_large')
    assert.equal(classifyCompatibleError(413, null), 'context_too_large')
    assert.equal(classifyCompatibleError(400, { error: { message: 'Model Not Exist' } }), 'model_not_found')
    assert.equal(classifyCompatibleError(404, { error: "model 'x' not found" }), 'model_not_found')
    assert.equal(classifyCompatibleError(400, { error: { message: 'bad param' } }), 'invalid_request')
    const http = fake(() => json(500, { error: { message: 'detalhe interno do provedor' } }))
    const outcome = await adapter(http.fetchImpl).generateTurn(request())
    assert.equal(codeOf(outcome), 'unavailable')
    assert.ok(!JSON.stringify(outcome).includes('detalhe interno'))
    assert.equal(http.calls.length, 1, 'sem nova tentativa')
  })

  it('cancelado antes ou sem configuração: nada é enviado', async () => {
    const http = fake(() => json(200, completion('ok')))
    const aborted = new AbortController()
    aborted.abort()
    assert.equal(codeOf(await adapter(http.fetchImpl).generateTurn(request(aborted.signal))), 'cancelled')
    assert.equal(codeOf(await adapter(http.fetchImpl, { model: null }).generateTurn(request())), 'not_configured')
    assert.equal(http.calls.length, 0)
  })
})

describe('streaming', () => {
  const run = async (response: () => Response, extra: Partial<CompatibleAdapterOptions> = {}) => {
    const http = fake(response)
    const fragments: string[] = []
    const provider = adapter(http.fetchImpl, { streaming: true, ...extra })
    const outcome = await provider.generateTurnStream!(request(), (piece) => fragments.push(piece))
    return { outcome, fragments, body: JSON.parse(String(http.calls[0].init.body)) }
  }

  it('entrega os fragmentos e termina no [DONE], ignorando comentários', async () => {
    const { outcome, fragments, body } = await run(() => sse([': processando\n\n', delta('Olá, '), delta('viajante.', 'stop'), 'data: [DONE]\n\n']), { streamUsage: true })
    assert.ok(outcome.ok && outcome.text === 'Olá, viajante.')
    assert.deepEqual(fragments, ['Olá, ', 'viajante.'])
    assert.equal(body.stream, true)
    assert.deepEqual(body.stream_options, { include_usage: true })
  })

  it('esconde o raciocínio mesmo com as marcas partidas entre fragmentos', async () => {
    const { outcome, fragments } = await run(() => sse([delta('<thi'), delta('nk>oculto</th'), delta('ink>Cena.'), delta('', 'stop')]))
    assert.ok(outcome.ok && outcome.text === 'Cena.')
    assert.deepEqual(fragments, ['Cena.'])
  })

  it('conexão encerrada sem fim, erro no meio e corte por limite não viram narração', async () => {
    assert.equal(codeOf((await run(() => sse([delta('Meia')]))).outcome), 'network_error')
    assert.equal(codeOf((await run(() => sse([delta('Meia'), `data: ${JSON.stringify({ error: { code: 502 } })}\n\n`]))).outcome), 'unavailable')
    assert.equal(codeOf((await run(() => sse([delta('Meia', 'length'), 'data: [DONE]\n\n']))).outcome), 'output_truncated')
  })

  it('servidor que ignora o streaming e devolve JSON ainda funciona', async () => {
    const { outcome, fragments } = await run(() => json(200, completion('De uma vez.')))
    assert.ok(outcome.ok)
    assert.deepEqual(fragments, ['De uma vez.'])
  })

  it('sem streaming pedido, o adaptador não o oferece', () => {
    assert.equal(adapter(fake(() => json(200, {})).fetchImpl).generateTurnStream, undefined)
  })
})

describe('teste de conexão e lista de modelos', () => {
  it('uma única requisição, com mensagem neutra', async () => {
    const http = fake(() => json(200, completion('ok')))
    const result = await testCompatibleConnection({ baseUrl: BASE, model: 'modelo-x', apiKey: KEY, fetchImpl: http.fetchImpl })
    assert.equal(result.code, 'ok')
    assert.equal(http.calls.length, 1)
    assert.ok(!result.message.includes(KEY))
  })

  it('lista os modelos e aproveita o tamanho de contexto quando informado', async () => {
    const http = fake(() => json(200, { data: [{ id: 'b/modelo', context_length: 200000 }, { id: 'a-modelo' }, { id: 'ruim com espaço' }] }))
    const result = await listCompatibleModels({ baseUrl: BASE, apiKey: KEY, fetchImpl: http.fetchImpl })
    assert.ok(result.ok)
    assert.deepEqual(result.models.map((m) => [m.id, m.inputTokenLimit]), [['a-modelo', null], ['b/modelo', 200000]])
    assert.equal(result.ignored, 1)
    assert.equal(http.calls[0].url, `${BASE}/models`)
  })
})
