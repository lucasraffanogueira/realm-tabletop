// Testes unitários do narrador (COMANDO 076): contrato com timeout e cancelamento, validação de saída, narrador simulado
// determinístico, adaptador Gemini sem conexão quando não autorizado (fetch falso nos demais casos), credenciais.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { GeminiNarratorAdapter, mapGenerateContentBody, mapHttpStatus } from './geminiAdapter.js'
import { NOT_AUTHORIZED_CREDENTIALS, testCredentials } from './credentials.js'
import { NARRATOR_FAILURE_MESSAGES, runNarratorTurn, validateOutcome, type NarratorProvider, type NarratorRequest } from './provider.js'
import { buildSimulatedNarration, SimulatedNarratorProvider } from './simulatedProvider.js'

const BASE_REQUEST = {
  campaignId: 'c1',
  turnId: 't1',
  roundNumber: 1,
  systemText: 'sistema',
  userText: 'contexto e ação',
  actionText: 'Eu abro a porta.',
  previousNarration: null,
}
const OPTIONS = { timeoutMs: 200, maxResponseCharacters: 1000 }
const FICTITIOUS_KEY = 'chave-ficticia-somente-para-teste'

function providerReturning(outcome: unknown): NarratorProvider {
  return { kind: 'simulated', label: 'teste', generateTurn: async () => outcome as never }
}

describe('contrato do narrador: resultado, timeout, cancelamento e validação', () => {
  it('devolve o texto validado quando o provedor responde bem', async () => {
    const outcome = await runNarratorTurn(providerReturning({ ok: true, text: '  Narração.  ', model: null }), BASE_REQUEST, OPTIONS)
    assert.deepEqual(outcome, { ok: true, text: 'Narração.', model: null })
  })

  it('timeout: cancela a chamada e responde no prazo, mesmo se o provedor ignorar o cancelamento', async () => {
    const hanging: NarratorProvider = { kind: 'simulated', label: 't', generateTurn: () => new Promise(() => undefined) }
    const started = Date.now()
    const outcome = await runNarratorTurn(hanging, BASE_REQUEST, { ...OPTIONS, timeoutMs: 60 })
    assert.equal(outcome.ok, false)
    if (!outcome.ok) {
      assert.equal(outcome.code, 'timeout')
      assert.equal(outcome.retryable, true)
    }
    assert.ok(Date.now() - started < 1000, 'a espera precisa terminar no prazo')
  })

  it('cancelamento externo vira "cancelled" e a chamada recebe o sinal de cancelamento', async () => {
    let seenAbort = false
    const provider: NarratorProvider = {
      kind: 'simulated',
      label: 't',
      generateTurn: (request: NarratorRequest) =>
        new Promise((_resolve, reject) => {
          request.signal.addEventListener('abort', () => {
            seenAbort = true
            reject(new Error('abortado'))
          })
        }),
    }
    const external = new AbortController()
    const pending = runNarratorTurn(provider, BASE_REQUEST, { ...OPTIONS, timeoutMs: 5000, externalSignal: external.signal })
    setTimeout(() => external.abort(), 20)
    const outcome = await pending
    assert.equal(seenAbort, true)
    assert.equal(outcome.ok, false)
    if (!outcome.ok) assert.equal(outcome.code, 'cancelled')
  })

  it('erro lançado pelo provedor vira "provider_error" com mensagem genérica (sem o texto do erro)', async () => {
    const provider: NarratorProvider = { kind: 'simulated', label: 't', generateTurn: async () => { throw new Error('segredo interno') } }
    const outcome = await runNarratorTurn(provider, BASE_REQUEST, OPTIONS)
    assert.equal(outcome.ok, false)
    if (!outcome.ok) {
      assert.equal(outcome.code, 'provider_error')
      assert.equal(outcome.message, NARRATOR_FAILURE_MESSAGES.provider_error)
      assert.equal(JSON.stringify(outcome).includes('segredo interno'), false)
    }
  })

  it('validação: vazio, acima do limite, caracteres de controle e formato inesperado são recusados', () => {
    assert.equal(validateOutcome({ ok: true, text: '   ' }, 100).ok, false)
    assert.deepEqual(
      [validateOutcome({ ok: true, text: 'a'.repeat(101) }, 100), validateOutcome({ ok: true, text: 'a\u0000b' }, 100), validateOutcome('x', 100)].map((o) => (o.ok ? 'ok' : o.code)),
      ['invalid_response', 'invalid_response', 'invalid_response'],
    )
    const unknownCode = validateOutcome({ ok: false, code: 'inventado' }, 100)
    assert.equal(!unknownCode.ok && unknownCode.code, 'provider_error')
  })
})

describe('narrador simulado: determinismo e roteiro de testes', () => {
  it('a mesma entrada gera a mesma narração (sem aleatoriedade)', () => {
    const a = buildSimulatedNarration({ roundNumber: 2, actionText: 'Ando até a praça.', previousNarration: 'Uma névoa cobre a cidade.' })
    const b = buildSimulatedNarration({ roundNumber: 2, actionText: 'Ando até a praça.', previousNarration: 'Uma névoa cobre a cidade.' })
    assert.equal(a, b)
    assert.ok(a.includes('Narração simulada, rodada 2.'))
    assert.ok(a.includes('Retomando a cena anterior: “Uma névoa cobre a cidade.”'))
  })

  it('registra as chamadas recebidas e segue o roteiro de falhas na ordem', async () => {
    const provider = new SimulatedNarratorProvider()
    provider.queue('error', 'empty')
    const signal = new AbortController().signal
    const base = { ...BASE_REQUEST, signal }
    assert.equal((await provider.generateTurn(base)).ok, false, 'primeiro passo: erro do provedor')
    const blank = await provider.generateTurn(base)
    assert.equal(blank.ok, true, 'segundo passo: o provedor devolve o texto vazio cru')
    if (blank.ok) assert.equal(blank.text.trim(), '')
    assert.equal(validateOutcome(blank, 100).ok, false, 'o contrato classifica o texto vazio como falha')
    assert.equal((await provider.generateTurn(base)).ok, true, 'terceiro passo: resposta normal')
    assert.equal(provider.requests().length, 3)
    assert.equal(provider.lastRequest()?.actionText, 'Eu abro a porta.')
  })
})

describe('credenciais e adaptador Gemini: nada é lido nem enviado sem autorização', () => {
  it('a fonte padrão está "não autorizada" e não fornece chave', async () => {
    assert.deepEqual(NOT_AUTHORIZED_CREDENTIALS.describe(), { kind: 'not_authorized' })
    assert.equal(await NOT_AUTHORIZED_CREDENTIALS.readKey(), null)
  })

  it('sem credencial autorizada, o adaptador responde "não configurado" e não abre conexão nenhuma', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls += 1
      return new Response('{}')
    }) as unknown as typeof fetch
    const adapter = new GeminiNarratorAdapter({ credentials: NOT_AUTHORIZED_CREDENTIALS, model: 'modelo-configurado-pelo-usuario', fetchImpl })
    const outcome = await adapter.generateTurn({ ...BASE_REQUEST, signal: new AbortController().signal })
    assert.equal(calls, 0)
    assert.equal(!outcome.ok && outcome.code, 'not_configured')
    assert.deepEqual(adapter.status(), { configured: false, reason: 'credential_not_authorized' })
  })

  it('sem modelo configurado, o adaptador também não chama nada, mesmo com credencial de teste', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls += 1
      return new Response('{}')
    }) as unknown as typeof fetch
    const adapter = new GeminiNarratorAdapter({ credentials: testCredentials(FICTITIOUS_KEY), model: null, fetchImpl })
    assert.equal((await adapter.generateTurn({ ...BASE_REQUEST, signal: new AbortController().signal })).ok, false)
    assert.equal(calls, 0)
    assert.deepEqual(adapter.status(), { configured: false, reason: 'model_not_configured' })
  })

  it('com credencial de teste e fetch falso: monta a requisição oficial sem expor a chave na saída', async () => {
    const seen: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = []
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) })
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Resposta de teste.' }] }, finishReason: 'STOP' }] }), { status: 200 })
    }) as unknown as typeof fetch
    const adapter = new GeminiNarratorAdapter({ credentials: testCredentials(FICTITIOUS_KEY), model: 'modelo-de-teste', fetchImpl })
    const outcome = await adapter.generateTurn({ ...BASE_REQUEST, signal: new AbortController().signal })
    assert.equal(outcome.ok, true)
    assert.equal(outcome.ok && outcome.text, 'Resposta de teste.')
    assert.equal(outcome.ok && outcome.model, 'modelo-de-teste')
    // COMANDO 078: diagnóstico sem texto (motivo de término e limite de saída pedido).
    assert.equal(outcome.diagnostics?.finishReason, 'STOP')
    assert.equal((seen[0].body.generationConfig as { maxOutputTokens: number }).maxOutputTokens, 8192)
    assert.equal(seen.length, 1)
    assert.ok(seen[0].url.startsWith('https://generativelanguage.googleapis.com/v1beta/models/modelo-de-teste:generateContent'))
    assert.equal(seen[0].headers['x-goog-api-key'], FICTITIOUS_KEY)
    assert.equal(JSON.stringify(seen[0].body).includes(FICTITIOUS_KEY), false, 'a chave não vai no corpo')
    assert.equal(JSON.stringify(outcome).includes(FICTITIOUS_KEY), false, 'a chave não aparece na saída')
    assert.equal((seen[0].body.systemInstruction as { parts: { text: string }[] }).parts[0].text, 'sistema')
  })

  it('códigos HTTP viram falhas classificadas, sem repetir o corpo de erro', () => {
    assert.equal(mapHttpStatus(429), 'rate_limited')
    assert.equal(mapHttpStatus(503), 'unavailable')
    assert.equal(mapHttpStatus(400), 'invalid_request') // parâmetros recusados (ex.: nível de raciocínio não aceito pelo modelo)
    assert.equal(mapHttpStatus(418), 'provider_error')
    // Mapeamento por status HTTP (COMANDO 077): chave recusada, permissão, modelo e cobrança têm códigos próprios.
    assert.equal(mapHttpStatus(401), 'auth_failed')
    assert.equal(mapHttpStatus(403), 'permission_denied')
    assert.equal(mapHttpStatus(404), 'model_not_found')
    assert.equal(mapHttpStatus(402), 'billing_required')
    assert.equal(mapHttpStatus(504), 'timeout')
  })

  it('corpo da resposta: bloqueio do prompt, bloqueio por finishReason, sem candidatos e vazio', () => {
    const blockedPrompt = mapGenerateContentBody({ promptFeedback: { blockReason: 'SAFETY' } }, 'm')
    assert.equal(blockedPrompt.ok, false)
    if (!blockedPrompt.ok) assert.equal(blockedPrompt.code, 'blocked')
    const blockedFinish = mapGenerateContentBody({ candidates: [{ finishReason: 'PROHIBITED_CONTENT', content: { parts: [{ text: 'x' }] } }] }, 'm')
    if (!blockedFinish.ok) assert.equal(blockedFinish.code, 'blocked')
    const none = mapGenerateContentBody({ candidates: [] }, 'm')
    if (!none.ok) assert.equal(none.code, 'empty_response')
    const blank = mapGenerateContentBody({ candidates: [{ content: { parts: [{ text: '   ' }] } }] }, 'm')
    if (!blank.ok) assert.equal(blank.code, 'empty_response')
  })

  it('cancelamento durante a chamada HTTP vira "cancelled", sem resposta parcial', async () => {
    const fetchImpl = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('abortado')))
      })) as unknown as typeof fetch
    const adapter = new GeminiNarratorAdapter({ credentials: testCredentials(FICTITIOUS_KEY), model: 'modelo-de-teste', fetchImpl })
    const controller = new AbortController()
    const pending = adapter.generateTurn({ ...BASE_REQUEST, signal: controller.signal })
    controller.abort()
    const outcome = await pending
    assert.equal(!outcome.ok && outcome.code, 'cancelled')
  })
})
