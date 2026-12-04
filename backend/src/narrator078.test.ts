// COMANDO 078: saída interrompida da Gemini, partes de raciocínio, diagnóstico de contexto, prioridade do Character Data,
// lista de modelos, medidas por camada, estado de execução do turno e PhotoPlayer. Sempre com fetch falso, chave
// fictícia, bancos temporários e APPDATA temporário. Nenhuma chamada real e nenhuma credencial real.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { after, describe, it } from 'node:test'
import { buildApp } from './app.js'
import { createCampaign } from './db/campaignRepository.js'
import { createCharacterDataSection } from './db/characterDataRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './db/connection.js'
import { createGmGuide } from './db/gmGuideRepository.js'
import { createNarrativeMessage } from './db/narrativeRepository.js'
import { migrations, runMigrations } from './db/migrations.js'
import { createTestSandbox } from './db/writeGuard.js'
import { testCredentials } from './narrator/credentials.js'
import { GEMINI_MAX_OUTPUT_TOKENS, GeminiNarratorAdapter, listGeminiModels, mapGenerateContentBody, modelInfoOf } from './narrator/geminiAdapter.js'
import type { NarratorOutcome, NarratorProvider, NarratorRequest } from './narrator/provider.js'
import { composeNarratorContext } from './narratorContext.js'
import { createNarratorRuntime } from './narrativeTurnRoutes.js'
import { detectImageKind, PORTRAIT_MAX_BYTES } from './portraitRoutes.js'

const tempDir = createTestSandbox('realm-tabletop-078-')
after(() => rmSync(tempDir, { recursive: true, force: true }))
let counter = 0
const FICTITIOUS_KEY = 'CHAVE-FICTICIA-078-abcdefghijklmnopqrstuvwxyz'

function setupDb(): { path: string; a: string; b: string } {
  counter += 1
  const path = join(tempDir, `db-${counter}.sqlite`)
  if (path === MAIN_DATABASE_PATH) throw new Error('nunca o banco principal')
  const db = openDatabase(path)
  runMigrations(db, migrations)
  const a = createCampaign(db, { name: 'D&D (teste)', description: null }).id
  const b = createCampaign(db, { name: 'Outra', description: null }).id
  db.close()
  return { path, a, b }
}

function appDataDir(): string {
  counter += 1
  const dir = join(tempDir, `appdata-${counter}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

async function withApp<T>(path: string, runtime: ReturnType<typeof createNarratorRuntime>, run: (app: FastifyInstance) => Promise<T>): Promise<T> {
  const app = buildApp({ databasePath: path, logger: false, narrator: runtime })
  await app.ready()
  try {
    return await run(app)
  } finally {
    await app.close()
  }
}

const BASE = { campaignId: 'c', turnId: 't', roundNumber: 1, systemText: 'sistema', userText: 'usuário', actionText: 'ação', previousNarration: null }

describe('Gemini: saída interrompida e partes de raciocínio (causa das respostas cortadas)', () => {
  it('reprodução do caso real: MAX_TOKENS com ~250 caracteres vira falha explícita, não narração gravada', () => {
    // Formato da resposta observada na campanha real (texto fictício): o modelo gastou o limite com raciocínio.
    const partial = 'Identidade, Origem e Vínculos**\n        2. **Personalidade, Comportamento e Fraquezas**\n        3. **Dados Mecânicos**'
    const outcome = mapGenerateContentBody(
      {
        candidates: [{ content: { parts: [{ text: partial }] }, finishReason: 'MAX_TOKENS' }],
        usageMetadata: { promptTokenCount: 14000, candidatesTokenCount: 60, thoughtsTokenCount: 1988, totalTokenCount: 16048 },
      },
      'gemini-teste',
      2048,
    )
    assert.equal(outcome.ok, false)
    assert.equal(!outcome.ok && outcome.code, 'output_truncated')
    assert.equal(!outcome.ok && outcome.retryable, true)
    assert.equal(outcome.diagnostics?.finishReason, 'MAX_TOKENS')
    assert.equal(outcome.diagnostics?.thoughtTokens, 1988)
    assert.equal(outcome.diagnostics?.discardedCharacters, Array.from(partial).length)
    assert.equal(JSON.stringify(outcome).includes('Personalidade'), false, 'o trecho parcial não sai no resultado')
  })

  it('CONTINUATION também é tratada como saída incompleta', () => {
    const outcome = mapGenerateContentBody({ candidates: [{ content: { parts: [{ text: 'meio' }] }, finishReason: 'CONTINUATION' }] }, 'm')
    assert.equal(!outcome.ok && outcome.code, 'output_truncated')
  })

  it('partes marcadas como raciocínio (thought: true) nunca entram na narração', () => {
    const outcome = mapGenerateContentBody(
      { candidates: [{ content: { parts: [{ text: 'PENSAMENTO INTERNO', thought: true }, { text: 'Narração visível.' }] }, finishReason: 'STOP' }] },
      'm',
    )
    assert.equal(outcome.ok && outcome.text, 'Narração visível.')
    assert.equal(outcome.diagnostics?.thoughtPartsIgnored, 1)
  })

  it('resposta completa e longa (multibyte) é aceita inteira, com diagnóstico de tokens', () => {
    const long = 'Ação — “diálogo” 🎲 ação.\n'.repeat(900)
    const outcome = mapGenerateContentBody({ candidates: [{ content: { parts: [{ text: long.slice(0, 5000) }, { text: long.slice(5000) }] }, finishReason: 'STOP' }], usageMetadata: { candidatesTokenCount: 6000 } }, 'm')
    assert.equal(outcome.ok && outcome.text, long)
    assert.equal(outcome.diagnostics?.outputTokens, 6000)
  })

  it('o adaptador pede o novo limite de saída e o diagnóstico chega ao resultado', async () => {
    let body: Record<string, unknown> | null = null
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body))
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] }), { status: 200 })
    }) as unknown as typeof fetch
    const adapter = new GeminiNarratorAdapter({ credentials: testCredentials(FICTITIOUS_KEY), model: 'modelo-teste', fetchImpl })
    const outcome = await adapter.generateTurn({ ...BASE, signal: new AbortController().signal })
    assert.equal(outcome.ok, true)
    assert.equal((body as unknown as { generationConfig: { maxOutputTokens: number } }).generationConfig.maxOutputTokens, GEMINI_MAX_OUTPUT_TOKENS)
    assert.equal(outcome.diagnostics?.maxOutputTokens, GEMINI_MAX_OUTPUT_TOKENS)
  })
})

describe('lista de modelos (models.list) com fetch falso', () => {
  it('filtra só quem suporta generateContent, lê páginas seguintes e não põe a chave na URL', async () => {
    const urls: string[] = []
    const pages = [
      { models: [{ name: 'models/gemini-b', displayName: 'Gemini B', supportedGenerationMethods: ['generateContent', 'countTokens'], inputTokenLimit: 1000000, outputTokenLimit: 65536, thinking: true }, { name: 'models/embedding-x', supportedGenerationMethods: ['embedContent'] }], nextPageToken: 'pagina-2' },
      { models: [{ name: 'models/gemini-a', supportedGenerationMethods: ['generateContent'] }, { name: 'models/INVALIDO com espaço', supportedGenerationMethods: ['generateContent'] }] },
    ]
    const fetchImpl = (async (url: string, init: RequestInit) => {
      urls.push(url)
      assert.equal((init.headers as Record<string, string>)['x-goog-api-key'], FICTITIOUS_KEY)
      return new Response(JSON.stringify(pages[urls.length - 1]), { status: 200 })
    }) as unknown as typeof fetch
    const result = await listGeminiModels({ apiKey: FICTITIOUS_KEY, fetchImpl })
    assert.equal(result.ok, true)
    assert.deepEqual(result.ok && result.models.map((m) => m.id), ['gemini-a', 'gemini-b'])
    assert.equal(result.ok && result.ignored, 2)
    assert.equal(urls.length, 2)
    assert.ok(urls[1].includes('pageToken=pagina-2'))
    assert.equal(urls.some((url) => url.includes(FICTITIOUS_KEY)), false)
  })

  it('falha HTTP vira código classificado, sem lista parcial', async () => {
    const fetchImpl = (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch
    const result = await listGeminiModels({ apiKey: FICTITIOUS_KEY, fetchImpl })
    assert.equal(result.ok, false)
    assert.equal(!result.ok && result.code, 'auth_failed')
  })

  it('modelInfoOf recusa item sem generateContent ou com nome fora do padrão', () => {
    assert.equal(modelInfoOf({ name: 'models/x-1', supportedGenerationMethods: [] }), null)
    assert.equal(modelInfoOf({ name: 'x-1', supportedGenerationMethods: ['generateContent'] }), null)
    assert.equal(modelInfoOf({ name: 'models/x-1', supportedGenerationMethods: ['generateContent'] })?.id, 'x-1')
  })
})

describe('contexto: prioridade do Character Data e diagnóstico por fonte', () => {
  const sheet = { campaignId: 'c1', version: 0, updatedAt: null, sections: [] }
  const message = (sequence: number, role: 'player' | 'gm', content: string) => ({
    id: `m${sequence}`, campaignId: 'c1', sequence, role, kind: role === 'player' ? 'action' : 'narration', authorName: null, content, replyToId: null, regeneratesId: null, createdAt: '2026-11-21T00:00:00.000Z',
  }) as never
  const dataSection = (title: string, content: string, sortOrder = 0) => ({ id: `d-${title}`, campaignId: 'c1', title, content, sortOrder, enabled: true, version: 3, createdAt: '', updatedAt: '' })

  // COMANDO 078-C: sem teto de caracteres, histórico e Character Data não disputam espaço: os dois entram inteiros.
  it('histórico de 40 mensagens longas e Character Data grande entram inteiros, sem omissão', () => {
    const history = Array.from({ length: 40 }, (_, i) => message(i + 1, i % 2 === 0 ? 'player' : 'gm', `Mensagem ${i + 1}. `.repeat(120)))
    const data = dataSection('PERSONAGEM', 'Nome: Kael Varyn. Irmã: Lyra Varyn. ' + 'Detalhe. '.repeat(1400))
    const composed = composeNarratorContext({ campaignId: 'c1', campaignName: 'D&D', action: { id: 'a', content: 'DM, o que sabe do meu personagem?' }, history, guides: [], sheet, dataSections: [data], npcs: [], summary: null })
    assert.deepEqual(composed.report.dataIncluded, ['PERSONAGEM'])
    assert.ok(composed.userText.includes('Kael Varyn'), 'fato-sentinela do Character Data chega ao texto enviado')
    assert.ok(composed.userText.includes('Lyra Varyn'))
    assert.equal(composed.report.historyOmitted, 0, 'nenhuma mensagem é omitida por tamanho (só o limite de 40 mensagens existe)')
    assert.ok(composed.userText.includes('Mensagem 1. '), 'a mensagem mais antiga do histórico chega inteira')
  })

  it('cada fonte aparece no diagnóstico com tamanho, tokens estimados, hash, posição e motivo, sem texto', () => {
    const composed = composeNarratorContext({
      campaignId: 'c1', campaignName: 'D&D', action: { id: 'a', content: 'ação' }, history: [message(1, 'player', 'olá')],
      guides: [{ id: 'g1', campaignId: 'c1', title: 'Guia ILWR', description: '', content: 'Regra do cabeçalho de cena.', tags: [], enabled: true, archived: false, sortOrder: 1, origin: 'manual', sourceFileName: null, version: 2, createdAt: '', updatedAt: '' } as never],
      sheet, dataSections: [dataSection('PERSONAGEM', 'Kael Varyn'), { ...dataSection('DESLIGADA', 'segredo'), enabled: false }], npcs: [], summary: null,
    })
    const byName = new Map(composed.report.sources.map((s) => [s.name, s]))
    assert.equal(byName.get('Guia ILWR')?.included, true)
    assert.equal(byName.get('PERSONAGEM')?.included, true)
    assert.equal(byName.get('DESLIGADA')?.included, false)
    assert.equal(byName.get('DESLIGADA')?.reason, 'seção desativada')
    for (const source of composed.report.sources) {
      assert.match(source.hash, /^[0-9a-f]{16}$/)
      assert.equal(source.estimatedTokens, Math.ceil(source.characters / 4))
      if (source.included && source.kind !== 'instructions') assert.ok(typeof source.position === 'number' && source.position > 0, source.name)
    }
    assert.equal(JSON.stringify(composed.report).includes('Kael Varyn'), false, 'o relatório não carrega conteúdo')
    assert.equal(composed.userText.includes('segredo'), false, 'seção desativada não é enviada')
  })

  // COMANDO 078-C: Character Data grande entra inteiro (não há mais teto de 60 mil caracteres).
  it('Character Data grande (100 mil caracteres) entra inteiro, sem aviso de corte', () => {
    const big = dataSection('GRANDE', 'x'.repeat(100_000))
    const composed = composeNarratorContext({ campaignId: 'c1', campaignName: 'D&D', action: { id: 'a', content: 'ação' }, history: [], guides: [], sheet, dataSections: [big], npcs: [], summary: null })
    assert.deepEqual(composed.report.dataIncluded, ['GRANDE'])
    assert.deepEqual(composed.report.dataOmitted, [])
    assert.ok(composed.userText.includes('x'.repeat(100_000)))
    assert.equal(composed.report.notices.some((notice) => notice.includes('GRANDE')), false)
  })
})

class FakeProvider implements NarratorProvider {
  readonly kind = 'gemini' as const
  readonly label = 'Gemini (teste)'
  requests: NarratorRequest[] = []
  constructor(private readonly outcome: NarratorOutcome) {}
  async generateTurn(request: NarratorRequest): Promise<NarratorOutcome> {
    this.requests.push(request)
    return this.outcome
  }
}

describe('turno: diagnóstico persistido, estado de execução e rota de contexto (banco temporário)', () => {
  it('rodada concluída guarda medidas por camada e tokens no resumo do turno, sem texto', async () => {
    const { path, a } = setupDb()
    const provider = new FakeProvider({ ok: true, text: 'Narração completa.', model: 'gemini-teste', diagnostics: { finishReason: 'STOP', outputTokens: 12, thoughtTokens: 30 } })
    // Gate de produção (076-S) só se aplica ao simulador; o provedor de teste é aceito em banco temporário.
    const runtime = createNarratorRuntime({ provider, timeoutMs: 2000, integrationStatus: () => ({ configured: true, reason: 'ready' }) })
    await withApp(path, runtime, async (app) => {
      const reply = await app.inject({ method: 'POST', url: `/campaigns/${a}/narrative/turns`, payload: { clientRequestId: 'req-diag-0001', content: 'Eu observo.' } })
      assert.equal(reply.statusCode, 201, reply.body)
      const listed = await app.inject({ method: 'GET', url: `/campaigns/${a}/narrative/turns?limit=1` })
      const turn = listed.json().turns[0]
      assert.equal(turn.status, 'completed')
      assert.equal(turn.running, false)
      assert.equal(turn.diagnostics.outcome, 'completed')
      assert.equal(turn.diagnostics.finishReason, 'STOP')
      assert.equal(turn.diagnostics.thoughtTokens, 30)
      assert.equal(typeof turn.diagnostics.contextMs, 'number')
      assert.equal(typeof turn.diagnostics.providerMs, 'number')
      assert.equal(turn.diagnostics.responseCharacters, 'Narração completa.'.length)
      assert.equal(JSON.stringify(turn.diagnostics).includes('Narração completa'), false)
    })
  })

  // Auditoria HUD/ILWR (checkpoint 27): os guias ativos chegam inteiros ao provedor e o encerramento é diagnosticado.
  it('guias ativos chegam inteiros ao provedor (desligados não) e o encerramento do guia 06 é diagnosticado sem alterar a resposta', async () => {
    const { path, a } = setupDb()
    const db = openDatabase(path)
    const guide06 = '# GM GUIDE 06\n\n[ILWR] 📍 Local | 🕰️ Hora\n\n**Mara Venn:** "Feche a porta."\n\n**O que você faz?**'
    createGmGuide(db, a, { title: '06_FORMATO', description: '', content: guide06, tags: [], enabled: true, origin: 'manual', sourceFileName: null })
    createGmGuide(db, a, { title: '01_CENA', description: '', content: 'MARCADOR-ATIVO-01 regra de cena.', tags: [], enabled: true, origin: 'manual', sourceFileName: null })
    createGmGuide(db, a, { title: 'DESLIGADO', description: '', content: 'MARCADOR-DESLIGADO não sai.', tags: [], enabled: false, origin: 'manual', sourceFileName: null })
    createNarrativeMessage(db, a, { role: 'player', kind: 'action', authorName: null, content: 'Primeira ação.', replyToId: null, regeneratesId: null })
    db.close()
    const provider = new FakeProvider({ ok: true, text: 'O sino silencia.\n\n**O que você faz?**', model: null })
    const runtime = createNarratorRuntime({ provider, timeoutMs: 2000, integrationStatus: () => ({ configured: true, reason: 'ready' }) })
    await withApp(path, runtime, async (app) => {
      const reply = await app.inject({ method: 'POST', url: `/campaigns/${a}/narrative/turns`, payload: { clientRequestId: 'req-guias-0001', content: 'Eu observo a praça.' } })
      assert.equal(reply.statusCode, 201, reply.body)
      const sent = provider.requests[0]
      assert.ok(sent, 'o provedor foi chamado')
      assert.ok(sent.systemText.includes('GUIAS DO MESTRE ativos são instruções'), 'o texto de sistema trata os guias como instrução')
      assert.ok(sent.userText.includes(guide06), 'o guia 06 inteiro entra no texto enviado')
      assert.ok(sent.userText.includes('MARCADOR-ATIVO-01 regra de cena.'))
      assert.equal(sent.userText.includes('MARCADOR-DESLIGADO'), false, 'guia desligado não é enviado')
      const listed = await app.inject({ method: 'GET', url: `/campaigns/${a}/narrative/turns?limit=1` })
      const turn = listed.json().turns[0]
      assert.equal(turn.status, 'completed')
      assert.deepEqual(turn.diagnostics.closing, { required: true, present: true }, 'o encerramento exigido foi cumprido')
      assert.equal(turn.diagnostics.responseCharacters, 'O sino silencia.\n\n**O que você faz?**'.length, 'a resposta é gravada como veio')
    })
  })

  it('sem guia que peça encerramento, o diagnóstico registra required=false e present=false, sem bloquear a resposta', async () => {
    const { path, a } = setupDb()
    const provider = new FakeProvider({ ok: true, text: 'Narração sem pergunta final.', model: null })
    const runtime = createNarratorRuntime({ provider, timeoutMs: 2000, integrationStatus: () => ({ configured: true, reason: 'ready' }) })
    await withApp(path, runtime, async (app) => {
      const reply = await app.inject({ method: 'POST', url: `/campaigns/${a}/narrative/turns`, payload: { clientRequestId: 'req-sem-guia-01', content: 'Eu observo.' } })
      assert.equal(reply.statusCode, 201, reply.body)
      const listed = await app.inject({ method: 'GET', url: `/campaigns/${a}/narrative/turns?limit=1` })
      const turn = listed.json().turns[0]
      assert.equal(turn.status, 'completed')
      assert.deepEqual(turn.diagnostics.closing, { required: false, present: false })
    })
  })

  it('saída interrompida: o turno falha com output_truncated, nada é gravado como narração e pode ser repetido', async () => {
    const { path, a } = setupDb()
    const provider = new FakeProvider({ ok: false, code: 'output_truncated', retryable: true, message: 'x', diagnostics: { finishReason: 'MAX_TOKENS', discardedCharacters: 219 } })
    const runtime = createNarratorRuntime({ provider, timeoutMs: 2000, integrationStatus: () => ({ configured: true, reason: 'ready' }) })
    await withApp(path, runtime, async (app) => {
      const reply = await app.inject({ method: 'POST', url: `/campaigns/${a}/narrative/turns`, payload: { clientRequestId: 'req-trunc-0001', content: 'Pergunta OOC.' } })
      assert.equal(reply.statusCode, 201, reply.body)
      const body = reply.json()
      assert.equal(body.turn.status, 'failed')
      assert.equal(body.turn.errorCode, 'output_truncated')
      assert.equal(body.turn.retryable, true)
      assert.equal(body.responseMessage, null)
      assert.ok(body.turn.errorMessage.includes('limite de saída'))
      const db = openDatabase(path)
      try {
        const gm = db.prepare("SELECT COUNT(*) AS n FROM narrative_messages WHERE campaignId = ? AND role = 'gm'").get(a) as { n: number }
        assert.equal(gm.n, 0)
      } finally {
        db.close()
      }
    })
  })

  it('rota de diagnóstico de contexto: não chama o provedor, não grava e não devolve conteúdo', async () => {
    const { path, a, b } = setupDb()
    const db = openDatabase(path)
    createCharacterDataSection(db, { campaignId: a, title: 'PERSONAGEM', content: 'Kael Varyn, bruxo.' })
    createGmGuide(db, a, { title: '01_ILWR', description: '', content: 'Cabeçalho de cena obrigatório.', tags: [], enabled: true, origin: 'manual', sourceFileName: null })
    createNarrativeMessage(db, a, { role: 'player', kind: 'action', authorName: null, content: 'Primeira ação.', replyToId: null, regeneratesId: null })
    createCharacterDataSection(db, { campaignId: b, title: 'OUTRA CAMPANHA', content: 'Não deve aparecer.' })
    const before = (db.prepare('SELECT COUNT(*) AS n FROM narrative_messages').get() as { n: number }).n
    db.close()
    const provider = new FakeProvider({ ok: true, text: 'nunca', model: null })
    const runtime = createNarratorRuntime({ provider, timeoutMs: 2000 })
    await withApp(path, runtime, async (app) => {
      const reply = await app.inject({ method: 'GET', url: `/campaigns/${a}/narrator/context-report` })
      assert.equal(reply.statusCode, 200, reply.body)
      const body = reply.json()
      const names = body.context.sources.map((s: { name: string }) => s.name)
      assert.ok(names.includes('PERSONAGEM'))
      assert.ok(names.includes('01_ILWR'))
      assert.equal(names.includes('OUTRA CAMPANHA'), false)
      assert.equal(reply.body.includes('Kael Varyn'), false)
      assert.equal(provider.requests.length, 0)
    })
    const check = openDatabase(path)
    try {
      assert.equal((check.prepare('SELECT COUNT(*) AS n FROM narrative_messages').get() as { n: number }).n, before)
    } finally {
      check.close()
    }
  })
})

// PNG mínimo (1x1) e um SVG com script.
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')

describe('PhotoPlayer: retrato local validado por bytes', () => {
  it('detecta PNG/JPEG/WebP e recusa SVG e texto', () => {
    assert.equal(detectImageKind(PNG_1X1)?.mime, 'image/png')
    assert.equal(detectImageKind(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))?.mime, 'image/jpeg')
    assert.equal(detectImageKind(Buffer.from('RIFF\u0000\u0000\u0000\u0000WEBPVP8 ', 'latin1'))?.mime, 'image/webp')
    assert.equal(detectImageKind(SVG), null)
    assert.equal(detectImageKind(Buffer.from('<html></html>')), null)
  })

  it('envio, leitura com cabeçalhos seguros, isolamento por campanha, recusa de SVG e de excesso, remoção', async () => {
    const { path, a, b } = setupDb()
    const appData = appDataDir()
    const runtime = createNarratorRuntime({ provider: null, environment: { APPDATA: appData } })
    await withApp(path, runtime, async (app) => {
      const headers = { host: '127.0.0.1:3001' }
      const missing = await app.inject({ method: 'GET', url: `/campaigns/${a}/portraits/player`, headers })
      assert.equal(missing.statusCode, 404)

      const svg = await app.inject({ method: 'PUT', url: `/campaigns/${a}/portraits/player`, headers, payload: { dataBase64: SVG.toString('base64') } })
      assert.equal(svg.statusCode, 415)

      const tooBig = await app.inject({ method: 'PUT', url: `/campaigns/${a}/portraits/player`, headers, payload: { dataBase64: Buffer.concat([PNG_1X1, Buffer.alloc(PORTRAIT_MAX_BYTES)]).toString('base64') } })
      assert.equal(tooBig.statusCode, 413)

      const extra = await app.inject({ method: 'PUT', url: `/campaigns/${a}/portraits/player`, headers, payload: { dataBase64: PNG_1X1.toString('base64'), path: 'C:\\Windows\\win.ini' } })
      assert.equal(extra.statusCode, 400)

      const ok = await app.inject({ method: 'PUT', url: `/campaigns/${a}/portraits/player`, headers, payload: { dataBase64: PNG_1X1.toString('base64') } })
      assert.equal(ok.statusCode, 200, ok.body)

      const read = await app.inject({ method: 'GET', url: `/campaigns/${a}/portraits/player`, headers })
      assert.equal(read.statusCode, 200)
      assert.equal(read.headers['content-type'], 'image/png')
      assert.equal(read.headers['x-content-type-options'], 'nosniff')
      assert.equal(read.headers['cache-control'], 'no-store')
      assert.deepEqual(read.rawPayload, PNG_1X1)

      const other = await app.inject({ method: 'GET', url: `/campaigns/${b}/portraits/player`, headers })
      assert.equal(other.statusCode, 404, 'retrato de uma campanha não aparece em outra')

      const badSlot = await app.inject({ method: 'GET', url: `/campaigns/${a}/portraits/..%2F..%2Fconfig`, headers })
      assert.equal(badSlot.statusCode, 400)

      const foreign = await app.inject({ method: 'PUT', url: `/campaigns/${a}/portraits/player`, headers: { host: 'example.com' }, payload: { dataBase64: PNG_1X1.toString('base64') } })
      assert.equal(foreign.statusCode, 403)

      const removed = await app.inject({ method: 'DELETE', url: `/campaigns/${a}/portraits/player`, headers })
      assert.equal(removed.json().removed, true)
      assert.equal((await app.inject({ method: 'GET', url: `/campaigns/${a}/portraits/player`, headers })).statusCode, 404)
    })
    const dir = join(appData, 'RealmTabletop', 'portraits')
    assert.ok(existsSync(dir))
    assert.deepEqual(readdirSync(dir), [], 'nenhum arquivo temporário sobra')
  })
})
