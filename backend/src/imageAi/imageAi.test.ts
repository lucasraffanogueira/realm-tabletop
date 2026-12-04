// Fase 5: IA de imagem (configuração separada, credencial compartilhada, prompts-mestres por campanha, imagens de cenário,
// token e Snapshot). NENHUM teste chama o provedor real: todo fetch é um dublê que falha se for chamado sem estar previsto.
// Tudo em pastas temporárias; nenhum banco real é aberto.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../app.js'
import { removeCampaignFiles } from '../campaignFiles.js'
import { createCampaign } from '../db/campaignRepository.js'
import { openDatabase, MAIN_DATABASE_PATH } from '../db/connection.js'
import { migrations, runMigrations } from '../db/migrations.js'
import { createTestSandbox } from '../db/writeGuard.js'
import { APP_CREDENTIAL_TARGET, MemoryCredentialStore } from '../narrator/credentialStore.js'
import { narratorSettingsPath } from '../narrator/narratorSettings.js'
import { createNarratorRuntime } from '../narrativeTurnRoutes.js'
import { checkGeminiImageModel, generateGeminiImage, IMAGE_PROMPT_LIMIT } from './geminiImage.js'
import { buildScenarioPrompt, buildSnapshotPrompt, buildTokenPrompt, checkPromptLength, composePrompt, MASTER_PROMPT_SUGGESTIONS } from './imagePrompts.js'
import {
  DEFAULT_IMAGE_SETTINGS,
  deriveImageState,
  imageSettingsPathFor,
  parseImageSettings,
  readImageSettings,
  validateImageModel,
  writeImageSettings,
  type ImageSettings,
} from './imageSettings.js'

const tempDir = createTestSandbox('realm-tabletop-image-ai-')
after(() => rmSync(tempDir, { recursive: true, force: true }))
let counter = 0
const API_KEY = 'CHAVE-DE-TESTE-NAO-REAL-0123456789'
const NARRATOR_MODEL = 'gemini-3.8-flash'
const IMAGE_MODEL = 'gemini-nano-banana-2.1'

function png(width: number, height: number): Buffer {
  const head = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0)
  head.writeUInt32BE(13, 8)
  head.write('IHDR', 12, 'ascii')
  head.writeUInt32BE(width, 16)
  head.writeUInt32BE(height, 20)
  return head
}

// Dublê de fetch: registra cada chamada e responde pelo roteiro. Sem roteiro, a chamada falha (nada sai para a rede).
type Call = { url: string; method: string; headers: Record<string, string>; body: string | null }
function fakeProvider(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = []
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>))
    const call: Call = { url, method: init?.method ?? 'GET', headers, body: typeof init?.body === 'string' ? init.body : null }
    calls.push(call)
    return respond(call)
  }) as unknown as typeof fetch
  return { calls, fetchImpl }
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const imageReply = (bytes: Buffer) =>
  json(200, { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: bytes.toString('base64') } }] }, finishReason: 'STOP' }] })
const modelReply = (id: string, methods = ['generateContent']) => json(200, { name: `models/${id}`, displayName: 'Modelo de teste', supportedGenerationMethods: methods })

function setup(upTo = migrations.length) {
  counter += 1
  const path = join(tempDir, `db-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH)
  const db = openDatabase(path)
  runMigrations(db, migrations.slice(0, upTo))
  const a = createCampaign(db, { name: 'Campanha A', description: null }).id
  const b = createCampaign(db, { name: 'Campanha B', description: null }).id
  db.close()
  const appData = join(tempDir, `appdata-${counter}`)
  mkdirSync(join(appData, 'RealmTabletop'), { recursive: true })
  return { path, a, b, appData, root: join(appData, 'RealmTabletop') }
}

// Narração já configurada com Gemini e chave guardada (no armazenamento em memória).
function narratorReady(appData: string, store: MemoryCredentialStore) {
  const settingsPath = narratorSettingsPath(appData)
  writeFileSync(
    settingsPath,
    JSON.stringify({ schemaVersion: 1, provider: 'gemini', geminiEnabled: true, model: NARRATOR_MODEL, thinkingLevel: 'default', credentialSource: 'app', credentialStored: true, lastTest: null }, null, 2),
  )
  void store.write(APP_CREDENTIAL_TARGET, API_KEY)
  return settingsPath
}

async function withApp<T>(
  path: string,
  appData: string,
  store: MemoryCredentialStore,
  provider: ReturnType<typeof fakeProvider>,
  run: (app: FastifyInstance) => Promise<T>,
): Promise<T> {
  const app = buildApp({
    databasePath: path,
    logger: false,
    narrator: createNarratorRuntime({
      provider: null,
      environment: { APPDATA: appData },
      settings: { settingsPath: narratorSettingsPath(appData), store, storeSupported: true, testTimeoutMs: 2000 },
    }),
    imageFetch: provider.fetchImpl,
    imageTimeoutMs: 2000,
  })
  await app.ready()
  try {
    return await run(app)
  } finally {
    await app.close()
  }
}

type Json = Record<string, unknown>
const T = (c: string) => `/campaigns/${c}/tabletop`

async function call(app: FastifyInstance, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, headers?: Record<string, string>) {
  const res = await app.inject({ method, url, payload: payload as never, headers })
  const isJson = res.headers['content-type']?.toString().includes('json') === true
  return { status: res.statusCode, body: res.body.length > 0 && isJson ? (res.json() as Json) : (res.body as unknown as Json), raw: res }
}

async function createScenario(app: FastifyInstance, c: string, body: Json) {
  const res = await call(app, 'POST', `${T(c)}/scenarios`, body)
  assert.equal(res.status, 201, JSON.stringify(res.body))
  return (res.body as { scenario: { id: string } }).scenario
}

async function addToken(app: FastifyInstance, c: string, body: Json) {
  const res = await call(app, 'POST', `${T(c)}/tokens`, body)
  assert.equal(res.status, 201, JSON.stringify(res.body))
  return (res.body as { token: { id: string; characterId: string } }).token
}

async function mapState(app: FastifyInstance, c: string) {
  return (await call(app, 'GET', T(c))).body as { cells: unknown[]; tokens: Array<{ id: string; x: number; y: number }> }
}

function filesIn(folder: string): string[] {
  if (!existsSync(folder)) return []
  return readdirSync(folder, { recursive: true }) as unknown as string[]
}

function shaOf(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

// Rodada concluída (mensagem do jogador + resposta do narrador) inserida diretamente, respeitando os gatilhos.
function insertCompletedRound(path: string, campaignId: string, sequence: number, playerText: string, gmText: string): string {
  const db = openDatabase(path)
  try {
    const playerId = `10000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`
    const gmId = `20000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`
    const turnId = `30000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`
    const now = '2026-11-24T10:00:00.000Z'
    db.prepare(
      'INSERT INTO narrative_messages (id, campaignId, sequence, role, kind, authorName, content, replyToId, regeneratesId, createdAt) VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, NULL, ?)',
    ).run(playerId, campaignId, sequence * 2 - 1, 'player', 'action', playerText, now)
    db.prepare(
      'INSERT INTO narrative_messages (id, campaignId, sequence, role, kind, authorName, content, replyToId, regeneratesId, createdAt) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, NULL, ?)',
    ).run(gmId, campaignId, sequence * 2, 'gm', 'narration', gmText, playerId, now)
    db.prepare(
      `INSERT INTO narrative_turns (id, campaignId, clientRequestId, playerMessageId, responseMessageId, status, providerKind, providerLabel, createdAt, updatedAt, completedAt)
       VALUES (?, ?, ?, ?, ?, 'completed', 'simulated', 'Simulado', ?, ?, ?)`,
    ).run(turnId, campaignId, `cliente-${sequence}-abcdef`, playerId, gmId, now, now, now)
    return turnId
  } finally {
    db.close()
  }
}

// ----------------------------------------------------------------------- Configuração (puro)

describe('configuração da IA de imagem (puro)', () => {
  it('aceita o identificador informado pelo usuário, sem trocar por outro e sem prefixo models/', () => {
    assert.deepEqual(validateImageModel(`  ${IMAGE_MODEL} `), { ok: true, value: IMAGE_MODEL })
    assert.equal(validateImageModel('models/gemini-nano-banana-2.1').ok, false)
    assert.equal(validateImageModel('').ok, false)
    assert.equal(validateImageModel('Modelo Com Espaço').ok, false)
  })

  it('arquivo de imagem é estrito: campo desconhecido, provedor desconhecido ou modelo inválido tornam o arquivo inválido', () => {
    assert.equal(parseImageSettings({ ...DEFAULT_IMAGE_SETTINGS, extra: 1 }).status, 'invalid')
    assert.equal(parseImageSettings({ ...DEFAULT_IMAGE_SETTINGS, provider: 'openai' }).status, 'invalid')
    assert.equal(parseImageSettings({ ...DEFAULT_IMAGE_SETTINGS, model: 'models/x' }).status, 'invalid')
    assert.equal(parseImageSettings({ ...DEFAULT_IMAGE_SETTINGS, provider: 'gemini', model: IMAGE_MODEL }).status, 'ok')
  })

  it('escrita e leitura atômicas do arquivo de imagem, na mesma pasta da narração e sem chave', () => {
    const dir = join(tempDir, 'pasta-leitura')
    mkdirSync(dir, { recursive: true })
    const path = imageSettingsPathFor(join(dir, 'narrator-settings.json'))
    assert.equal(path, join(dir, 'image-settings.json'))
    const settings: ImageSettings = { ...DEFAULT_IMAGE_SETTINGS, provider: 'gemini', model: IMAGE_MODEL }
    writeImageSettings(path, settings)
    const text = readFileSync(path, 'utf8')
    assert.equal(text.includes(API_KEY), false)
    assert.deepEqual(readImageSettings(path), { status: 'ok', settings })
  })

  it('o estado só fica "pronto" para o modelo verificado; trocar o identificador volta a "não verificado"', () => {
    const ready: ImageSettings = {
      ...DEFAULT_IMAGE_SETTINGS,
      provider: 'gemini',
      model: IMAGE_MODEL,
      lastCheck: { at: '2026-11-24T10:00:00.000Z', ok: true, code: 'ok', model: IMAGE_MODEL, acceptsGenerateContent: true },
    }
    assert.equal(deriveImageState(ready, true, true).state, 'ready')
    assert.equal(deriveImageState(ready, false, true).state, 'needs_credential', 'sem a chave da narração, a imagem não é usada')
    assert.equal(deriveImageState({ ...ready, model: 'outro-modelo' }, true, true).state, 'unchecked', 'outro identificador exige nova verificação')
    assert.equal(deriveImageState(DEFAULT_IMAGE_SETTINGS, true, true).state, 'not_configured')
    assert.equal(deriveImageState(ready, true, false).state, 'unavailable')
  })
})

// ----------------------------------------------------------------------- Adaptador do provedor (dublê)

describe('adaptador de imagem do Gemini (dublê de fetch)', () => {
  it('verificação de metadados: GET do modelo com a chave no cabeçalho, sem geração; o resultado não contém a chave', async () => {
    const provider = fakeProvider(() => modelReply(IMAGE_MODEL))
    const result = await checkGeminiImageModel({ apiKey: API_KEY, model: IMAGE_MODEL, fetchImpl: provider.fetchImpl })
    assert.equal(result.ok, true)
    assert.equal(result.acceptsGenerateContent, true)
    assert.equal(provider.calls.length, 1)
    assert.equal(provider.calls[0].method, 'GET')
    assert.equal(provider.calls[0].url.endsWith(`/v1beta/models/${IMAGE_MODEL}`), true)
    assert.equal(provider.calls[0].headers['x-goog-api-key'], API_KEY)
    assert.equal(JSON.stringify(result).includes(API_KEY), false)
  })

  it('modelo que não existe, chave recusada, limite e falha de rede viram códigos neutros, sem retentativa', async () => {
    const notFound = fakeProvider(() => json(404, { error: { message: 'not found' } }))
    assert.equal((await checkGeminiImageModel({ apiKey: API_KEY, model: IMAGE_MODEL, fetchImpl: notFound.fetchImpl })).code, 'model_not_found')
    assert.equal(notFound.calls.length, 1)
    const refused = fakeProvider(() => json(401, {}))
    assert.equal((await checkGeminiImageModel({ apiKey: API_KEY, model: IMAGE_MODEL, fetchImpl: refused.fetchImpl })).code, 'auth_failed')
    const limited = fakeProvider(() => json(429, {}))
    assert.equal((await checkGeminiImageModel({ apiKey: API_KEY, model: IMAGE_MODEL, fetchImpl: limited.fetchImpl })).code, 'rate_limited')
    const broken = fakeProvider(() => {
      throw new Error('queda de rede simulada')
    })
    assert.equal((await checkGeminiImageModel({ apiKey: API_KEY, model: IMAGE_MODEL, fetchImpl: broken.fetchImpl })).code, 'network_error')
  })

  it('geração: envia o prompt INTEIRO (sem truncar), pede saída de imagem e devolve bytes validados com dimensões', async () => {
    const prompt = `Início. ${'Detalhe de estilo. '.repeat(200)} Fim.`
    assert.ok(prompt.length > 3000 && prompt.length < IMAGE_PROMPT_LIMIT)
    const provider = fakeProvider(() => imageReply(png(800, 600)))
    const result = await generateGeminiImage({ apiKey: API_KEY, model: IMAGE_MODEL, prompt, fetchImpl: provider.fetchImpl })
    assert.equal(result.ok, true)
    if (result.ok) {
      assert.equal(result.mimeType, 'image/png')
      assert.deepEqual([result.width, result.height], [800, 600])
    }
    assert.equal(provider.calls.length, 1)
    const body = JSON.parse(provider.calls[0].body ?? '{}') as { contents: Array<{ parts: Array<{ text: string }> }>; generationConfig: { responseModalities: string[] } }
    assert.equal(body.contents[0].parts[0].text, prompt)
    assert.deepEqual(body.generationConfig.responseModalities, ['IMAGE'])
    assert.equal(JSON.stringify(result).includes(API_KEY), false)
  })

  it('respostas ruins do provedor são recusadas com código claro e nada é devolvido como imagem', async () => {
    const cases: Array<[string, () => Response, string]> = [
      ['sem imagem', () => json(200, { candidates: [{ content: { parts: [{ text: 'Não posso gerar isso.' }] }, finishReason: 'STOP' }] }), 'empty_response'],
      ['bloqueio no prompt', () => json(200, { promptFeedback: { blockReason: 'SAFETY' } }), 'blocked'],
      ['bloqueio na saída', () => json(200, { candidates: [{ finishReason: 'IMAGE_SAFETY', content: { parts: [] } }] }), 'blocked'],
      ['base64 inválido', () => json(200, { candidates: [{ content: { parts: [{ inlineData: { data: 'não é base64!' } }] } }] }), 'invalid_image'],
      ['texto no lugar de imagem', () => imageReply(Buffer.from('apenas texto, nada de imagem')), 'invalid_image'],
      ['imagem grande demais', () => imageReply(png(20_000, 20)), 'image_too_large'],
      ['cobrança recusada', () => new Response('billing account required', { status: 403 }), 'billing_required'],
      ['cota de faturamento', () => json(402, {}), 'billing_required'],
      ['indisponível', () => json(503, {}), 'unavailable'],
      ['resposta fora do formato', () => new Response('<html>erro</html>', { status: 200 }), 'invalid_response'],
    ]
    for (const [label, respond, expected] of cases) {
      const provider = fakeProvider(respond)
      const result = await generateGeminiImage({ apiKey: API_KEY, model: IMAGE_MODEL, prompt: 'cena', fetchImpl: provider.fetchImpl })
      assert.equal(result.ok, false, label)
      if (!result.ok) assert.equal(result.code, expected, label)
      assert.equal(provider.calls.length, 1, `${label}: uma chamada só`)
    }
  })

  it('tempo esgotado: a chamada é interrompida pelo limite de tempo e não há segunda tentativa', async () => {
    let attempts = 0
    // Nunca responde: só termina quando o sinal de cancelamento dispara.
    const hanging = (async (_input: string | URL | Request, init?: RequestInit) => {
      attempts += 1
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('abortado')))
      })
    }) as unknown as typeof fetch
    const result = await generateGeminiImage({ apiKey: API_KEY, model: IMAGE_MODEL, prompt: 'cena', fetchImpl: hanging, timeoutMs: 20 })
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.code, 'timeout')
    assert.equal(attempts, 1, 'sem segunda tentativa')
  })

  it('prompt acima do limite é recusado antes de qualquer chamada', async () => {
    const provider = fakeProvider(() => imageReply(png(10, 10)))
    const result = await generateGeminiImage({ apiKey: API_KEY, model: IMAGE_MODEL, prompt: 'x'.repeat(IMAGE_PROMPT_LIMIT + 1), fetchImpl: provider.fetchImpl })
    assert.equal(result.ok, false)
    assert.equal(provider.calls.length, 0)
  })
})

// ----------------------------------------------------------------------- Prompts (puro)

describe('montagem de prompts (puro)', () => {
  const longMaster = `Estilo próprio da campanha. ${'Detalhe da paleta, da arquitetura e da luz. '.repeat(60)}FIM-DO-MESTRE`

  it('o prompt-mestre entra INTEIRO no prompt do mapa, e o mapa não pode criar ou mover geometria', () => {
    assert.ok(longMaster.length > 2500, 'texto longo o bastante para revelar um corte')
    const prompt = buildScenarioPrompt({
      master: longMaster,
      title: 'Taverna do Cervo',
      description: 'Madeira escura e lareira.',
      narrativeLocation: 'Vila de Brumas',
      environment: 'interior',
      cols: 12,
      rows: 10,
      metersPerCell: 1.5,
      scenarioPrompt: 'Balcão ao fundo',
    })
    assert.equal(prompt.includes(longMaster), true, 'nada é cortado')
    assert.match(prompt, /não crie, não remova e não desloque paredes/)
    assert.match(prompt, /12 x 10 casas; cada casa representa 1\.5 m/)
    assert.match(prompt, /Não escreva letras, números/)
  })

  it('montagem recusa, em vez de truncar, um prompt acima do limite; seções vazias somem', () => {
    assert.equal(checkPromptLength('a'.repeat(IMAGE_PROMPT_LIMIT)).ok, true)
    const over = checkPromptLength('a'.repeat(IMAGE_PROMPT_LIMIT + 1))
    assert.equal(over.ok, false)
    assert.equal(composePrompt([{ title: 'Vazia', text: '   ' }, { title: 'Cheia', text: 'texto' }]), 'Cheia:\ntexto')
  })

  it('token usa aparência, espécie, roupas e equipamento confirmados; Snapshot é narrativo, não mapa', () => {
    const token = buildTokenPrompt({
      master: 'Peça de tabuleiro',
      name: 'Kael',
      kind: 'player',
      species: 'Meio-elfo',
      appearance: 'cabelo castanho curto',
      clothing: 'capa azul',
      equipment: 'espada curta',
      traits: ['cicatriz na mão'],
      campaignStyle: '',
      extra: '',
    })
    for (const piece of ['Meio-elfo', 'capa azul', 'espada curta', 'cicatriz na mão', 'Peça de tabuleiro']) assert.ok(token.includes(piece), piece)
    // Composição fixa: corpo inteiro em pé, sem base nem chão (o mapa desenha a base).
    for (const piece of ['Corpo inteiro, em pé', 'Sem base', 'pés na parte de baixo']) assert.ok(token.includes(piece), piece)
    const snapshot = buildSnapshotPrompt({ master: MASTER_PROMPT_SUGGESTIONS.snapshot, sceneText: 'Kael entra na taverna', location: 'Taverna', characters: [{ name: 'Kael', appearance: 'capa azul' }], campaignStyle: '', extra: '' })
    assert.match(snapshot, /Não é um mapa tático/)
    assert.match(snapshot, /Kael \(capa azul\)/)
  })
})

// ----------------------------------------------------------------------- Rotas: configuração e prompts-mestres

describe('rotas da IA de imagem: configuração separada da narração', () => {
  it('salvar o modelo de imagem não altera a narração; verificar exige confirmação e não gera imagem', async () => {
    const { path, appData } = setup()
    const store = new MemoryCredentialStore()
    const settingsPath = narratorReady(appData, store)
    const narratorBefore = shaOf(settingsPath)
    const provider = fakeProvider((call) => (call.url.includes(`/models/${IMAGE_MODEL}`) ? modelReply(IMAGE_MODEL) : json(500, {})))
    await withApp(path, appData, store, provider, async (app) => {
      const initial = await call(app, 'GET', '/image/settings')
      assert.equal(initial.status, 200)
      assert.equal((initial.body as Json).state, 'not_configured')

      const saved = await call(app, 'PUT', '/image/settings', { provider: 'gemini', model: IMAGE_MODEL })
      assert.equal(saved.status, 200)
      assert.equal((saved.body as Json).model, IMAGE_MODEL)
      assert.equal((saved.body as Json).state, 'unchecked')
      assert.equal((saved.body as Json).narratorModel, NARRATOR_MODEL)
      assert.equal(shaOf(settingsPath), narratorBefore, 'o arquivo da narração não mudou')
      assert.equal(provider.calls.length, 0, 'salvar não chama o provedor')

      assert.equal((await call(app, 'PUT', '/image/settings', { model: 'models/gemini-nano-banana-2.1' })).status, 400)
      assert.equal((await call(app, 'POST', '/image/check', {})).status, 400, 'sem confirmação, nada sai')
      assert.equal(provider.calls.length, 0)

      const checked = await call(app, 'POST', '/image/check', { confirm: true })
      assert.equal(checked.status, 200)
      assert.equal((checked.body as Json).ok, true)
      assert.equal((checked.body as Json).outputVerified, false, 'verificação não prova saída de imagem')
      assert.equal(provider.calls.length, 1)
      assert.equal(JSON.stringify(checked.body).includes(API_KEY), false, 'a resposta não contém a chave')
      assert.equal(((checked.body as Json).settings as Json).state, 'ready')
      assert.equal(shaOf(settingsPath), narratorBefore, 'verificar também não mexe na narração')
    })
  })

  it('sem chave na narração, a verificação não chama o provedor; modelo recusado vira erro e nada é trocado', async () => {
    const { path, appData } = setup()
    const store = new MemoryCredentialStore()
    narratorReady(appData, store)
    const provider = fakeProvider(() => json(404, {}))
    await withApp(path, appData, store, provider, async (app) => {
      await call(app, 'PUT', '/image/settings', { provider: 'gemini', model: IMAGE_MODEL })
      const notFound = await call(app, 'POST', '/image/check', { confirm: true })
      assert.equal((notFound.body as Json).code, 'model_not_found')
      assert.equal(((notFound.body as Json).settings as Json).state, 'error')
      assert.equal(((notFound.body as Json).settings as Json).model, IMAGE_MODEL, 'o identificador não foi trocado')
    })
    const emptyStore = new MemoryCredentialStore()
    const idle = fakeProvider(() => modelReply(IMAGE_MODEL))
    await withApp(path, appData, emptyStore, idle, async (app) => {
      const res = await call(app, 'POST', '/image/check', { confirm: true })
      assert.equal(res.status, 409)
      assert.equal((res.body as Json).code, 'image_credential_missing')
      assert.equal(idle.calls.length, 0)
    })
  })

  it('prompts-mestres por campanha: salvos inteiros, persistentes, isolados entre campanhas e recusados (nunca cortados) acima do limite', async () => {
    const { path, a, b, appData } = setup()
    const store = new MemoryCredentialStore()
    narratorReady(appData, store)
    const provider = fakeProvider(() => json(500, {}))
    const longMap = `Mapa isométrico. ${'Paleta e arquitetura. '.repeat(150)}FIM`
    await withApp(path, appData, store, provider, async (app) => {
      const put = await call(app, 'PUT', `/campaigns/${a}/tabletop/visual-settings`, { mapPrompt: longMap, tokenPrompt: 'Busto aquarela', snapshotPrompt: 'Cinematográfico' })
      assert.equal(put.status, 200)
      assert.equal((put.body as Json).mapPrompt, longMap)
      assert.equal((put.body as Json).promptColumnsReady, true)
      const again = (await call(app, 'GET', `/campaigns/${a}/tabletop/visual-settings`)).body as Json
      assert.equal(again.mapPrompt, longMap, 'persiste')
      assert.equal(again.tokenPrompt, 'Busto aquarela')
      assert.equal(again.snapshotPrompt, 'Cinematográfico')
      assert.equal(JSON.stringify(again.suggestions).includes('Vista isométrica'), true)

      const tooLong = await call(app, 'PUT', `/campaigns/${a}/tabletop/visual-settings`, { tokenPrompt: 'x'.repeat(10001) })
      assert.equal(tooLong.status, 400)
      const stillThere = (await call(app, 'GET', `/campaigns/${a}/tabletop/visual-settings`)).body as Json
      assert.equal(stillThere.tokenPrompt, 'Busto aquarela', 'o valor anterior continua intacto')

      // Campos amplos: 10.000 caracteres entram inteiros, sem corte.
      const full = `Snapshot. ${'texto longo de estilo. '.repeat(400)}`.padEnd(10000, '.')
      assert.equal(full.length, 10000)
      const wide = await call(app, 'PUT', `/campaigns/${a}/tabletop/visual-settings`, { snapshotPrompt: full })
      assert.equal(wide.status, 200)
      assert.equal(((await call(app, 'GET', `/campaigns/${a}/tabletop/visual-settings`)).body as Json).snapshotPrompt, full, 'nenhum caractere perdido')

      const otherCampaign = (await call(app, 'GET', `/campaigns/${b}/tabletop/visual-settings`)).body as Json
      assert.equal(otherCampaign.mapPrompt, '', 'campanha B não vê o prompt da A')
      assert.equal(otherCampaign.tokenPrompt, '')
    })
  })
})

// ----------------------------------------------------------------------- Rotas: imagem do cenário

describe('imagem gerada para o cenário (prévia, confirmação e preservação da geometria)', () => {
  it('prévia não chama a API; geração exige confirmação; a imagem é anexada e a geometria, as presenças e o alinhamento não mudam', async () => {
    const { path, a, appData, root } = setup()
    const store = new MemoryCredentialStore()
    narratorReady(appData, store)
    const provider = fakeProvider(() => imageReply(png(800, 600)))
    await withApp(path, appData, store, provider, async (app) => {
      await call(app, 'PUT', '/image/settings', { provider: 'gemini', model: IMAGE_MODEL })
      await call(app, 'PUT', `/campaigns/${a}/tabletop/visual-settings`, { mapPrompt: 'Estilo aquarela da campanha' })
      const scenario = await createScenario(app, a, { name: 'Taverna do Cervo', environment: 'interior', preset: 'vazio', cols: 12, rows: 10, metersPerCell: 1.5 })
      await addToken(app, a, { name: 'Kael', kind: 'player', x: 2, y: 3 })
      const before = await mapState(app, a)

      const draft = await call(app, 'GET', `${T(a)}/scenarios/${scenario.id}/art/draft`)
      assert.equal(draft.status, 200)
      assert.match(String((draft.body as Json).prompt), /Estilo aquarela da campanha/)
      assert.equal(provider.calls.length, 0, 'prévia não chama a API')

      assert.equal((await call(app, 'POST', `${T(a)}/scenarios/${scenario.id}/art/generate`, { prompt: 'x' })).status, 400, 'sem confirmação')
      assert.equal(provider.calls.length, 0)

      const generated = await call(app, 'POST', `${T(a)}/scenarios/${scenario.id}/art/generate`, { confirm: true, prompt: String((draft.body as Json).prompt) })
      assert.equal(generated.status, 201, JSON.stringify(generated.body))
      assert.equal(provider.calls.length, 1, 'uma chamada, sem repetição')
      const art = (generated.body as { art: { pixelWidth: number; pixelHeight: number; url: string } }).art
      assert.deepEqual([art.pixelWidth, art.pixelHeight], [800, 600])

      const served = await call(app, 'GET', `${T(a)}/scenarios/${scenario.id}/art`)
      assert.equal(served.status, 200)
      assert.equal(served.raw.headers['content-type'], 'image/png')
      assert.equal(served.raw.headers['x-content-type-options'], 'nosniff')

      const after = await mapState(app, a)
      assert.deepEqual(after.cells, before.cells, 'geometria tática intacta')
      assert.deepEqual(after.tokens, before.tokens, 'presenças intactas')
      const visual = (await call(app, 'GET', `${T(a)}/scenarios/${scenario.id}`)).body as { scenario: { art: { relativePath?: string } | null } }
      assert.ok(visual.scenario.art !== null, 'a imagem aparece no cenário')
      assert.equal(filesIn(join(root, 'scenario-art', a.toLowerCase())).length, 1)
    })
  })

  it('falha da API não corrompe nada: a imagem anterior continua, nenhum arquivo novo fica e a mensagem não traz detalhes do provedor', async () => {
    const { path, a, appData, root } = setup()
    const store = new MemoryCredentialStore()
    narratorReady(appData, store)
    let mode: 'ok' | 'down' | 'empty' = 'ok'
    const provider = fakeProvider(() => (mode === 'ok' ? imageReply(png(640, 480)) : mode === 'down' ? json(503, { error: 'segredo interno' }) : json(200, { candidates: [] })))
    await withApp(path, appData, store, provider, async (app) => {
      await call(app, 'PUT', '/image/settings', { provider: 'gemini', model: IMAGE_MODEL })
      const scenario = await createScenario(app, a, { name: 'Porto', environment: 'exterior', preset: 'campo', cols: 8, rows: 8, metersPerCell: 3 })
      const first = await call(app, 'POST', `${T(a)}/scenarios/${scenario.id}/art/generate`, { confirm: true, prompt: 'Porto ao amanhecer' })
      assert.equal(first.status, 201)
      const folder = join(root, 'scenario-art', a.toLowerCase())
      const beforeFiles = filesIn(folder).sort()

      mode = 'down'
      const down = await call(app, 'POST', `${T(a)}/scenarios/${scenario.id}/art/generate`, { confirm: true, prompt: 'Porto ao entardecer' })
      assert.equal(down.status, 503)
      assert.equal((down.body as Json).code, 'unavailable')
      assert.equal(JSON.stringify(down.body).includes('segredo interno'), false)

      mode = 'empty'
      const empty = await call(app, 'POST', `${T(a)}/scenarios/${scenario.id}/art/generate`, { confirm: true, prompt: 'Porto à noite' })
      assert.equal((empty.body as Json).code, 'empty_response')

      assert.deepEqual(filesIn(folder).sort(), beforeFiles, 'nenhum arquivo novo e nenhum arquivo antigo removido')
      assert.equal((await call(app, 'GET', `${T(a)}/scenarios/${scenario.id}/art`)).status, 200, 'a imagem anterior continua')
      const state = (await call(app, 'GET', '/image/settings')).body as Json
      assert.equal((state.lastGeneration as Json).code, 'empty_response', 'o diagnóstico registra a última falha')
    })
  })
})

// ----------------------------------------------------------------------- Rotas: imagem do token

describe('imagem do token (separada do retrato, persistente por personagem)', () => {
  it('ficha de NPC sem personagem: a rota cria o personagem sem colocar no mapa, e o token sobe antes de a NPC entrar num cenário', async () => {
    const { path, a, appData } = setup()
    const card = '55555555-5555-4555-8555-555555555555'
    const seeded = openDatabase(path)
    const now = new Date().toISOString()
    seeded.prepare("INSERT INTO npc_cards (id, campaignId, name, color, sortOrder, archivedAt, version, createdAt, updatedAt) VALUES (?, ?, 'Grand Chancellor Alaror', '#6FCF97', 0, NULL, 1, ?, ?)").run(card, a, now, now)
    seeded.close()
    const store = new MemoryCredentialStore()
    narratorReady(appData, store)
    const provider = fakeProvider(() => imageReply(png(512, 512)))
    await withApp(path, appData, store, provider, async (app) => {
      await createScenario(app, a, { name: 'Taverna', environment: 'interior', preset: 'vazio', cols: 10, rows: 10, metersPerCell: 1.5 })
      const created = await call(app, 'POST', `${T(a)}/npc-cards/${card}/character`)
      assert.equal(created.status, 201, JSON.stringify(created.body))
      const characterId = (created.body as { character: { id: string } }).character.id
      const again = await call(app, 'POST', `${T(a)}/npc-cards/${card}/character`)
      assert.equal(again.status, 200)
      assert.equal((again.body as { character: { id: string } }).character.id, characterId, 'o mesmo personagem')
      const upload = await app.inject({ method: 'PUT', url: `${T(a)}/characters/${characterId}/image`, headers: { 'content-type': 'image/png' }, payload: png(256, 256) })
      assert.equal(upload.statusCode, 201, upload.body)
      const listed = (await call(app, 'GET', `${T(a)}/characters`)).body as { characters: Array<{ id: string; image: unknown }> }
      assert.ok(listed.characters.find((c) => c.id === characterId)?.image, 'a imagem aparece na lista de personagens')
      const state = (await call(app, 'GET', T(a))).body as { tokens: unknown[] }
      assert.equal(state.tokens.length, 0, 'nada foi colocado no mapa')
      const missing = await call(app, 'POST', `${T(a)}/npc-cards/66666666-6666-4666-8666-666666666666/character`)
      assert.equal(missing.status, 404)

      // Token de costas: sobe, aparece na lista de personagens, é lido de volta e é removido; o de frente não muda.
      const back = await app.inject({ method: 'PUT', url: `${T(a)}/characters/${characterId}/image-back`, headers: { 'content-type': 'image/png' }, payload: png(128, 128) })
      assert.equal(back.statusCode, 201, back.body)
      assert.equal((await call(app, 'GET', `${T(a)}/characters/${characterId}/image-back`)).status, 200)
      const withBack = (await call(app, 'GET', `${T(a)}/characters`)).body as { characters: Array<{ id: string; image: unknown; backImage: { url: string } | null }> }
      const entry = withBack.characters.find((c) => c.id === characterId)
      assert.ok(entry?.backImage?.url.includes('/image-back?v='), 'a lista mostra o token de costas')
      assert.ok(entry?.image, 'o token de frente continua')
      assert.equal((await call(app, 'DELETE', `${T(a)}/characters/${characterId}/image-back`)).status, 200)
      assert.equal((await call(app, 'GET', `${T(a)}/characters/${characterId}/image-back`)).status, 404)
      assert.equal((await call(app, 'GET', `${T(a)}/characters/${characterId}/image`)).status, 200, 'o de frente não foi tocado')
    })
  })

  it('upload e geração de token não tocam nas presenças nem no retrato; a imagem sobrevive à troca de cenário', async () => {
    const { path, a, appData } = setup()
    const store = new MemoryCredentialStore()
    narratorReady(appData, store)
    const provider = fakeProvider(() => imageReply(png(512, 512)))
    await withApp(path, appData, store, provider, async (app) => {
      await call(app, 'PUT', '/image/settings', { provider: 'gemini', model: IMAGE_MODEL })
      const home = await createScenario(app, a, { name: 'Taverna', environment: 'interior', preset: 'vazio', cols: 10, rows: 10, metersPerCell: 1.5 })
      const token = await addToken(app, a, { name: 'Lia', kind: 'npc', x: 4, y: 4 })
      const beforeState = await mapState(app, a)

      const upload = await app.inject({ method: 'PUT', url: `${T(a)}/characters/${token.characterId}/image`, headers: { 'content-type': 'image/png' }, payload: png(256, 256) })
      assert.equal(upload.statusCode, 201, upload.body)
      assert.equal((upload.json() as { image: { source: string } }).image.source, 'upload')
      assert.equal((await call(app, 'GET', `${T(a)}/characters/${token.characterId}/image`)).status, 200)
      const listed = (await call(app, 'GET', `${T(a)}/characters`)).body as { characters: Array<{ id: string; image: { url: string } | null }> }
      const lia = listed.characters.find((c) => c.id === token.characterId)
      assert.ok(lia?.image?.url.startsWith(`/campaigns/${a}/tabletop/characters/${token.characterId}/image?v=`), 'a lista de personagens mostra a imagem do token')

      const generatedNoConfirm = await call(app, 'POST', `${T(a)}/characters/${token.characterId}/image/generate`, { prompt: 'Lia de busto' })
      assert.equal(generatedNoConfirm.status, 400)
      assert.equal(provider.calls.length, 0)

      const gen = await call(app, 'POST', `${T(a)}/characters/${token.characterId}/image/generate`, { confirm: true, prompt: 'Lia de busto, capuz verde' })
      assert.equal(gen.status, 201, JSON.stringify(gen.body))
      assert.equal(provider.calls.length, 1)
      assert.equal(((gen.body as { image: { source: string } }).image).source, 'generated')

      const again = await mapState(app, a)
      assert.deepEqual(again.tokens, beforeState.tokens, 'coordenadas do token preservadas')
      assert.deepEqual(again.cells, beforeState.cells)

      const away = await createScenario(app, a, { name: 'Estrada', environment: 'exterior', preset: 'campo', cols: 8, rows: 8, metersPerCell: 3 })
      const travel = await call(app, 'POST', `${T(a)}/travel`, { characterId: token.characterId, toScenarioId: away.id, leaveBehind: false, activate: true })
      assert.equal(travel.status, 200, JSON.stringify(travel.body))
      assert.equal((await call(app, 'GET', `${T(a)}/characters/${token.characterId}/image`)).status, 200, 'a imagem acompanha o personagem')
      assert.ok(home.id !== away.id)

      const removed = await call(app, 'DELETE', `${T(a)}/characters/${token.characterId}/image`)
      assert.equal(removed.status, 200)
      assert.equal((await call(app, 'GET', `${T(a)}/characters/${token.characterId}/image`)).status, 404)
      assert.equal((await call(app, 'DELETE', `${T(a)}/characters/${token.characterId}/image`)).status, 404, 'sem imagem, nada a remover')
    })
  })

  it('upload recusa SVG e arquivos que não são imagem pelos bytes; a geração do token mantém o contrato de falha', async () => {
    const { path, a, appData } = setup()
    const store = new MemoryCredentialStore()
    narratorReady(appData, store)
    const provider = fakeProvider(() => json(429, {}))
    await withApp(path, appData, store, provider, async (app) => {
      await call(app, 'PUT', '/image/settings', { provider: 'gemini', model: IMAGE_MODEL })
      await createScenario(app, a, { name: 'Sala', environment: 'interior', preset: 'vazio', cols: 6, rows: 6, metersPerCell: 1 })
      const token = await addToken(app, a, { name: 'Moro', kind: 'enemy', x: 1, y: 1 })
      const svg = await app.inject({ method: 'PUT', url: `${T(a)}/characters/${token.characterId}/image`, headers: { 'content-type': 'image/png' }, payload: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>') })
      assert.equal(svg.statusCode, 415)
      const limited = await call(app, 'POST', `${T(a)}/characters/${token.characterId}/image/generate`, { confirm: true, prompt: 'Moro' })
      assert.equal(limited.status, 429)
      assert.equal((limited.body as Json).code, 'rate_limited')
    })
  })
})

// ----------------------------------------------------------------------- Rotas: Snapshots ligados à rodada

describe('Snapshots narrativos (ligados à rodada, com galeria e isolamento)', () => {
  it('prévia a partir da rodada, geração com confirmação, galeria, imagem, exclusão e isolamento entre campanhas', async () => {
    const { path, a, b, appData, root } = setup()
    const store = new MemoryCredentialStore()
    narratorReady(appData, store)
    const provider = fakeProvider(() => imageReply(png(900, 500)))
    const turnId = insertCompletedRound(path, a, 1, 'Eu entro na taverna', 'A lareira estala e o taverneiro ergue a caneca.')
    await withApp(path, appData, store, provider, async (app) => {
      await call(app, 'PUT', '/image/settings', { provider: 'gemini', model: IMAGE_MODEL })
      await call(app, 'PUT', `/campaigns/${a}/tabletop/visual-settings`, { snapshotPrompt: 'Ilustração cinematográfica, luz quente' })

      const draft = await call(app, 'GET', `/campaigns/${a}/rounds/${turnId}/snapshot/draft`)
      assert.equal(draft.status, 200)
      assert.match(String((draft.body as Json).prompt), /Eu entro na taverna/)
      assert.match(String((draft.body as Json).prompt), /taverneiro ergue a caneca/)
      assert.match(String((draft.body as Json).prompt), /Ilustração cinematográfica, luz quente/)
      assert.equal(provider.calls.length, 0)

      assert.equal((await call(app, 'POST', `/campaigns/${a}/rounds/${turnId}/snapshot/generate`, { prompt: 'x' })).status, 400)
      assert.equal(provider.calls.length, 0)

      const made = await call(app, 'POST', `/campaigns/${a}/rounds/${turnId}/snapshot/generate`, { confirm: true, prompt: String((draft.body as Json).prompt) })
      assert.equal(made.status, 201, JSON.stringify(made.body))
      assert.equal(provider.calls.length, 1)
      const snapshot = (made.body as { snapshot: { id: string; turnId: string; imageUrl: string } }).snapshot
      assert.equal(snapshot.turnId, turnId)

      const gallery = (await call(app, 'GET', `/campaigns/${a}/snapshots`)).body as { snapshots: Array<{ id: string; turnId: string }> }
      assert.deepEqual(gallery.snapshots.map((s) => s.turnId), [turnId])

      const image = await call(app, 'GET', `/campaigns/${a}/snapshots/${snapshot.id}/image`)
      assert.equal(image.status, 200)
      assert.equal(image.raw.headers['content-type'], 'image/png')

      // Isolamento: a campanha B não vê o Snapshot nem a rodada da A.
      const otherGallery = (await call(app, 'GET', `/campaigns/${b}/snapshots`)).body as { snapshots: unknown[] }
      assert.equal(otherGallery.snapshots.length, 0)
      assert.equal((await call(app, 'GET', `/campaigns/${b}/snapshots/${snapshot.id}/image`)).status, 404)
      assert.equal((await call(app, 'GET', `/campaigns/${b}/rounds/${turnId}/snapshot/draft`)).status, 404)

      const removed = await call(app, 'DELETE', `/campaigns/${a}/snapshots/${snapshot.id}`)
      assert.equal(removed.status, 200)
      assert.equal(filesIn(join(root, 'snapshots', a.toLowerCase())).length, 0, 'arquivo removido junto')
    })
  })

  it('falha da API não grava linha nem arquivo; não há geração para rodada em outra campanha', async () => {
    const { path, a, b, appData, root } = setup()
    const store = new MemoryCredentialStore()
    narratorReady(appData, store)
    const provider = fakeProvider(() => json(401, {}))
    const turnId = insertCompletedRound(path, a, 1, 'Ação', 'Resposta')
    await withApp(path, appData, store, provider, async (app) => {
      await call(app, 'PUT', '/image/settings', { provider: 'gemini', model: IMAGE_MODEL })
      const failed = await call(app, 'POST', `/campaigns/${a}/rounds/${turnId}/snapshot/generate`, { confirm: true, prompt: 'Cena' })
      assert.equal(failed.status, 502)
      assert.equal((failed.body as Json).code, 'auth_failed')
      assert.equal(((await call(app, 'GET', `/campaigns/${a}/snapshots`)).body as { snapshots: unknown[] }).snapshots.length, 0)
      assert.equal(filesIn(join(root, 'snapshots', a.toLowerCase())).length, 0)

      const wrongCampaign = await call(app, 'POST', `/campaigns/${b}/rounds/${turnId}/snapshot/generate`, { confirm: true, prompt: 'Cena' })
      assert.equal(wrongCampaign.status, 404)
      assert.equal(provider.calls.length, 1, 'só a chamada da campanha A')
    })
  })

  it('apagar a campanha remove as pastas de imagens dela (tokens e Snapshots), sem tocar em outra campanha', () => {
    const { a, b, root } = setup()
    for (const folder of ['token-art', 'snapshots']) {
      mkdirSync(join(root, folder, a.toLowerCase()), { recursive: true })
      mkdirSync(join(root, folder, b.toLowerCase()), { recursive: true })
      writeFileSync(join(root, folder, a.toLowerCase(), 'x.png'), png(1, 1))
      writeFileSync(join(root, folder, b.toLowerCase(), 'y.png'), png(1, 1))
    }
    const result = removeCampaignFiles(root, a)
    assert.equal(result.failed.length, 0)
    assert.equal(existsSync(join(root, 'token-art', a.toLowerCase())), false)
    assert.equal(existsSync(join(root, 'snapshots', a.toLowerCase())), false)
    assert.equal(existsSync(join(root, 'snapshots', b.toLowerCase(), 'y.png')), true)
  })
})

// ----------------------------------------------------------------------- Banco antes da 0015

// Estado que a troca de imagem NÃO pode alterar: grid (dimensões e escala), células e posições dos personagens.
async function tacticalState(app: FastifyInstance, c: string, scenarioId: string) {
  const body = (await call(app, 'GET', T(c))).body as {
    tabletop: { cols: number; rows: number; metersPerCell: number; preset: string }
    cells: unknown[]
    tokens: Array<{ id: string; characterId: string; x: number; y: number }>
  }
  const scenario = (await call(app, 'GET', `${T(c)}/scenarios/${scenarioId}`)).body as { scenario: { art: { originX: number; originY: number; scale: number; opacity: number; pixelWidth: number; pixelHeight: number; version: number } | null } }
  return {
    grid: { cols: body.tabletop.cols, rows: body.tabletop.rows, metersPerCell: body.tabletop.metersPerCell, preset: body.tabletop.preset },
    cells: body.cells,
    positions: body.tokens.map((t) => ({ id: t.id, characterId: t.characterId, x: t.x, y: t.y })),
    art: scenario.scenario.art,
  }
}

describe('separação entre retratos, tokens, geometria e grid', () => {
  it('retratos do protagonista e da NPC ficam intactos com a imagem do token; trocar a imagem do cenário não altera grid, células nem posições', async () => {
    const { path, a, appData, root } = setup()
    const store = new MemoryCredentialStore()
    narratorReady(appData, store)
    let nextSize: [number, number] = [800, 600]
    const provider = fakeProvider(() => imageReply(png(nextSize[0], nextSize[1])))
    await withApp(path, appData, store, provider, async (app) => {
      await call(app, 'PUT', '/image/settings', { provider: 'gemini', model: IMAGE_MODEL })

      // Retratos já existentes: protagonista (arquivo de perfil) e NPC (ficha).
      const playerPortrait = await app.inject({ method: 'PUT', url: `/campaigns/${a}/portraits/player`, payload: { dataBase64: png(64, 64).toString('base64') } })
      assert.ok([200, 201].includes(playerPortrait.statusCode), `retrato do protagonista: ${playerPortrait.statusCode}`)
      const npcCreated = await call(app, 'POST', `/campaigns/${a}/npc-cards`, { name: 'Vigia do Portão', color: '#336699' })
      assert.equal(npcCreated.status, 201, JSON.stringify(npcCreated.body))
      const cardId = (npcCreated.body as { card: { id: string } }).card.id
      const npcPortrait = await app.inject({ method: 'PUT', url: `/campaigns/${a}/npc-cards/${cardId}/portrait`, headers: { 'content-type': 'application/octet-stream' }, payload: png(48, 48) })
      assert.ok([200, 201].includes(npcPortrait.statusCode), `retrato da NPC: ${npcPortrait.statusCode}`)
      const playerBefore = (await app.inject({ method: 'GET', url: `/campaigns/${a}/portraits/player` })).rawPayload
      const npcBefore = (await app.inject({ method: 'GET', url: `/campaigns/${a}/npc-cards/${cardId}/portrait?size=full` })).rawPayload
      assert.ok(playerBefore.length > 0 && npcBefore.length > 0)

      // Token da NPC com imagem própria, depois removida.
      const scenario = await createScenario(app, a, { name: 'Portão', environment: 'exterior', preset: 'campo', cols: 8, rows: 6, metersPerCell: 1.5 })
      const token = await addToken(app, a, { name: 'Vigia do Portão', kind: 'npc', x: 2, y: 2, npcCardId: cardId })
      const upload = await app.inject({ method: 'PUT', url: `${T(a)}/characters/${token.characterId}/image`, headers: { 'content-type': 'image/png' }, payload: png(256, 256) })
      assert.equal(upload.statusCode, 201)
      assert.equal((await app.inject({ method: 'GET', url: `/campaigns/${a}/portraits/player` })).rawPayload.equals(playerBefore), true, 'retrato do protagonista intacto')
      assert.equal((await app.inject({ method: 'GET', url: `/campaigns/${a}/npc-cards/${cardId}/portrait?size=full` })).rawPayload.equals(npcBefore), true, 'retrato da NPC intacto')
      const tokenImage = await app.inject({ method: 'GET', url: `${T(a)}/characters/${token.characterId}/image` })
      assert.equal(tokenImage.rawPayload.equals(npcBefore), false, 'a imagem do token é outro arquivo')
      const npcList = (await call(app, 'GET', `/campaigns/${a}/npc-cards`)).body as { cards: Array<{ id: string; portrait: { hasPortrait: boolean } }> }
      assert.equal(npcList.cards.find((card) => card.id === cardId)?.portrait.hasPortrait, true, 'a ficha da NPC continua com retrato')
      const listed = (await call(app, 'GET', `${T(a)}/characters`)).body as { characters: Array<{ id: string; npcCardId: string | null }> }
      assert.equal(listed.characters.find((c) => c.id === token.characterId)?.npcCardId, cardId, 'o token segue ligado à NPC')
      assert.equal((await app.inject({ method: 'DELETE', url: `${T(a)}/characters/${token.characterId}/image` })).statusCode, 200)
      assert.equal((await app.inject({ method: 'GET', url: `/campaigns/${a}/npc-cards/${cardId}/portrait?size=full` })).rawPayload.equals(npcBefore), true, 'remover a imagem do token não toca no retrato')

      // Imagem do cenário: gera, alinha, e troca duas vezes (geração e upload manual).
      await addToken(app, a, { name: 'Lia', kind: 'player', x: 5, y: 4 })
      const first = await call(app, 'POST', `${T(a)}/scenarios/${scenario.id}/art/generate`, { confirm: true, prompt: 'Portão de pedra' })
      assert.equal(first.status, 201, JSON.stringify(first.body))
      const before = await tacticalState(app, a, scenario.id)
      assert.ok(before.art !== null)
      const aligned = await call(app, 'PATCH', `${T(a)}/scenarios/${scenario.id}/art`, { expectedVersion: (before.art as { version: number }).version, originX: 12, originY: -30, scale: 2, opacity: 0.6 })
      assert.equal(aligned.status, 200, JSON.stringify(aligned.body))
      const aligned0 = await tacticalState(app, a, scenario.id)

      nextSize = [1200, 900]
      const second = await call(app, 'POST', `${T(a)}/scenarios/${scenario.id}/art/generate`, { confirm: true, prompt: 'Portão ao entardecer' })
      assert.equal(second.status, 201, JSON.stringify(second.body))
      const afterGeneration = await tacticalState(app, a, scenario.id)
      assert.deepEqual(afterGeneration.grid, aligned0.grid, 'grid (dimensões, escala e ambiente) não mudou')
      assert.deepEqual(afterGeneration.cells, aligned0.cells, 'células e terreno não mudaram')
      assert.deepEqual(afterGeneration.positions, aligned0.positions, 'posições dos personagens não mudaram')
      assert.equal(afterGeneration.art?.pixelWidth, 1200, 'a imagem nova foi gravada')
      // A geração recalcula escala e origem para a imagem nova (largura do mapa: 8 + 6 casas; origem na ponta esquerda).
      // A opacidade escolhida é preferência do usuário e continua.
      assert.deepEqual([afterGeneration.art?.originX, afterGeneration.art?.originY, afterGeneration.art?.scale, afterGeneration.art?.opacity], [-(6 * 32), 0, ((8 + 6) * 32) / 1200, 0.6], 'a geração recalcula escala e origem; a opacidade foi mantida')

      const manual = await app.inject({ method: 'PUT', url: `${T(a)}/scenarios/${scenario.id}/art`, headers: { 'content-type': 'image/png' }, payload: png(640, 480) })
      assert.equal(manual.statusCode, 201, manual.body)
      const afterManual = await tacticalState(app, a, scenario.id)
      assert.deepEqual([afterManual.grid, afterManual.cells, afterManual.positions], [aligned0.grid, aligned0.cells, aligned0.positions], 'troca manual também preserva tudo')
      // A troca manual também recalcula, para a largura da imagem enviada (640 px); a opacidade escolhida continua.
      assert.deepEqual([afterManual.art?.originX, afterManual.art?.scale, afterManual.art?.opacity], [-(6 * 32), ((8 + 6) * 32) / 640, 0.6], 'troca manual recalcula escala e origem; a opacidade foi mantida')
      assert.equal(filesIn(join(root, 'scenario-art', a.toLowerCase())).length, 1, 'só a imagem atual permanece no disco')
    })
  })
})

describe('banco sem a migração 0015 (Fase 5 ainda não aplicada)', () => {
  it('narração e mapa continuam; geração e prompts de token e Snapshot pedem a migração e nada é alterado', async () => {
    const { path, a, appData } = setup(14)
    const store = new MemoryCredentialStore()
    narratorReady(appData, store)
    const provider = fakeProvider(() => imageReply(png(100, 100)))
    await withApp(path, appData, store, provider, async (app) => {
      const scenario = await createScenario(app, a, { name: 'Antigo', environment: 'interior', preset: 'vazio', cols: 6, rows: 6, metersPerCell: 1 })
      assert.equal((await call(app, 'GET', T(a))).status, 200, 'o mapa continua funcionando')
      const map = await call(app, 'PUT', `/campaigns/${a}/tabletop/visual-settings`, { mapPrompt: 'Mapa' })
      assert.equal(map.status, 200)
      assert.equal((map.body as Json).promptColumnsReady, false)
      const token = await call(app, 'PUT', `/campaigns/${a}/tabletop/visual-settings`, { tokenPrompt: 'Token' })
      assert.equal(token.status, 409)
      assert.equal((token.body as Json).code, 'tabletop_migration_pending')
      const draft = await call(app, 'GET', `/campaigns/${a}/rounds/30000000-0000-4000-8000-000000000001/snapshot/draft`)
      assert.equal(draft.status, 409)
      assert.equal((draft.body as Json).code, 'image_migration_pending')
      assert.equal(provider.calls.length, 0)
      assert.ok(scenario.id.length > 0)
    })
  })
})

describe('migração 0015 em cópia', () => {
  it('acrescenta colunas e a tabela de Snapshots sem perder dados; o trigger impede rodada de outra campanha ou não concluída', () => {
    const { path, a, b } = setup(14)
    const turnId = insertCompletedRound(path, a, 1, 'Ação', 'Resposta')
    const db = openDatabase(path)
    try {
      db.prepare("INSERT INTO tabletop_campaign_visual (campaignId, masterPrompt, imageProvider, imageModel, updatedAt) VALUES (?, 'Mapa antigo', NULL, NULL, 'a')").run(a)
      assert.deepEqual(runMigrations(db), ['0015_tabletop_images_and_snapshots', '0016_tabletop_location_suggestions', '0017_tabletop_token_scale_and_appearance', '0018_tabletop_token_back_image'])
      const visual = { ...(db.prepare('SELECT masterPrompt, tokenPrompt, snapshotPrompt FROM tabletop_campaign_visual WHERE campaignId = ?').get(a) as Record<string, string>) }
      assert.deepEqual(visual, { masterPrompt: 'Mapa antigo', tokenPrompt: '', snapshotPrompt: '' })
      const insert = (campaignId: string, turn: string) =>
        db
          .prepare(
            `INSERT INTO narrative_snapshots (id, campaignId, turnId, prompt, provider, model, relativePath, mimeType, byteSize, sha256, pixelWidth, pixelHeight, createdAt)
             VALUES ('40000000-0000-4000-8000-000000000001', ?, ?, 'p', 'gemini', 'gemini-nano-banana-2.1', 'snapshots/x.png', 'image/png', 10, ?, 1, 1, 'a')`,
          )
          .run(campaignId, turn, 'a'.repeat(64))
      assert.doesNotThrow(() => insert(a, turnId))
      db.prepare('DELETE FROM narrative_snapshots').run()
      assert.throws(() => insert(b, turnId), /mesma campanha/)
      assert.deepEqual(runMigrations(db), [], 'reexecutar não aplica nada')
    } finally {
      db.close()
    }
  })
})

describe('configuração padrão e sugestões', () => {
  it('a sugestão de mapa é só texto inicial: nada é salvo sem ação do usuário', () => {
    assert.equal(DEFAULT_IMAGE_SETTINGS.model, null)
    assert.equal(MASTER_PROMPT_SUGGESTIONS.map.length > 0, true)
    assert.equal(readImageSettings(join(tempDir, 'inexistente', 'image-settings.json')).status, 'absent')
  })
})
