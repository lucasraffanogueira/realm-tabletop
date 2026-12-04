// Serviço no formato OpenAI pelas rotas locais: configuração, chave por endereço, teste, modelos e uma rodada completa.
// Pastas e banco TEMPORÁRIOS, armazenamento de chaves em memória e provedor HTTP FALSO. Nenhuma chamada real.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import type { FastifyInstance } from 'fastify'
import { buildApp, defaultNarratorRuntime } from './app.js'
import { createCampaign } from './db/campaignRepository.js'
import { openDatabase } from './db/connection.js'
import { migrations, runMigrations } from './db/migrations.js'
import { createTestSandbox } from './db/writeGuard.js'
import { credentialTargetForAddress } from './narrator/compatibleServices.js'
import { APP_CREDENTIAL_TARGET, MemoryCredentialStore } from './narrator/credentialStore.js'
import { narratorSettingsPath } from './narrator/narratorSettings.js'

const tempDir = createTestSandbox('realm-tabletop-compatible-api-')
after(() => rmSync(tempDir, { recursive: true, force: true }))
let counter = 0

const KEY = 'sk-FICTICIA-rotas-0123456789'
const GEMINI_KEY = 'AIza-FICTICIA-rotas-0123456789abc'
const DEEPSEEK = 'https://api.deepseek.com'
const seen: string[] = []

async function setup() {
  counter += 1
  const root = join(tempDir, `caso-${counter}`)
  const appData = join(root, 'appdata')
  mkdirSync(join(appData, 'RealmTabletop'), { recursive: true })
  mkdirSync(join(root, 'database'), { recursive: true })
  const dbPath = join(root, 'database', 'realm-tabletop.sqlite')
  const db = openDatabase(dbPath)
  runMigrations(db, migrations)
  const campaignId = createCampaign(db, { name: 'Campanha de teste', description: null }).id
  db.close()
  const store = new MemoryCredentialStore()
  const app = buildApp({ databasePath: dbPath, logger: false, narrator: defaultNarratorRuntime({ APPDATA: appData }, { credentialStore: store }) })
  await app.ready()
  return { app, store, dbPath, campaignId, settingsPath: narratorSettingsPath(appData) }
}

async function call(app: FastifyInstance, method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: unknown) {
  const reply = await app.inject({ method, url, payload: payload as Record<string, unknown> | undefined, headers: { host: '127.0.0.1:3001' } })
  seen.push(reply.body)
  return reply
}

const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

async function withFetch(respond: (url: string) => Response, work: (calls: Array<{ url: string; authorization: string | undefined; body: string }>) => Promise<void>) {
  const calls: Array<{ url: string; authorization: string | undefined; body: string }> = []
  const original = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), authorization: (init?.headers as Record<string, string> | undefined)?.Authorization, body: String(init?.body ?? '') })
    return respond(String(input))
  }) as typeof fetch
  try {
    await work(calls)
  } finally {
    globalThis.fetch = original
  }
}

async function configure(app: FastifyInstance) {
  await call(app, 'PUT', '/narrator/settings', { provider: 'compatible', compatible: { service: 'deepseek' } })
  await call(app, 'POST', '/narrator/compatible/credential', { apiKey: KEY, baseUrl: DEEPSEEK })
  await call(app, 'PUT', '/narrator/settings', { compatible: { model: 'deepseek-flash' } })
  return (await call(app, 'PUT', '/narrator/settings', { compatible: { enabled: true } })).json()
}

const turn = (app: FastifyInstance, campaignId: string, id: string) =>
  call(app, 'POST', `/campaigns/${campaignId}/narrative/turns`, { clientRequestId: id, content: 'Eu abro a porta.' })

describe('configuração do serviço', () => {
  it('arquivo de quem só usa a Gemini não ganha o campo novo', async () => {
    const { app, settingsPath } = await setup()
    await call(app, 'PUT', '/narrator/settings', { provider: 'gemini', model: 'modelo-ficticio' })
    assert.equal('compatible' in JSON.parse(readFileSync(settingsPath, 'utf8')), false)
    await app.close()
  })

  it('escolher o serviço sugere o endereço, guarda a chave por endereço e só liga quando está completo', async () => {
    const { app, store, settingsPath } = await setup()
    const chosen = (await call(app, 'PUT', '/narrator/settings', { provider: 'compatible', compatible: { service: 'deepseek' } })).json()
    assert.equal(chosen.compatible.baseUrl, DEEPSEEK)
    assert.equal(chosen.availability.code, 'compatible_incomplete')
    assert.ok(chosen.services.some((s: { id: string }) => s.id === 'openrouter'))

    const early = await call(app, 'PUT', '/narrator/settings', { compatible: { enabled: true } })
    assert.equal(early.statusCode, 409)

    const mismatch = await call(app, 'POST', '/narrator/compatible/credential', { apiKey: KEY, baseUrl: 'https://outro.exemplo.test' })
    assert.equal(mismatch.json().code, 'address_mismatch')
    assert.equal(store.values.size, 0)

    const ready = await configure(app)
    assert.equal(ready.compatible.enabled, true)
    assert.equal(ready.compatible.keyStored, true)
    assert.equal(ready.availability.available, true)
    assert.equal(ready.state, 'key_unverified')
    assert.deepEqual([...store.values.keys()], [credentialTargetForAddress(DEEPSEEK)])
    assert.ok(!readFileSync(settingsPath, 'utf8').includes(KEY), 'a chave nunca vai para o arquivo')
    await app.close()
  })

  it('trocar o endereço desliga a narração e a chave anterior não segue para o novo destino', async () => {
    const { app } = await setup()
    await configure(app)
    const moved = (await call(app, 'PUT', '/narrator/settings', { compatible: { baseUrl: 'https://outro.exemplo.test/v1' } })).json()
    assert.equal(moved.compatible.enabled, false)
    assert.equal(moved.compatible.keyStored, false)
    await withFetch(
      () => json(200, { choices: [{ message: { content: 'ok' } }] }),
      async (calls) => {
        assert.equal((await call(app, 'POST', '/narrator/test-connection', { confirm: true })).statusCode, 409)
        assert.equal((await call(app, 'POST', '/narrator/models', { confirm: true })).statusCode, 409)
        assert.equal(calls.length, 0)
      },
    )
    const back = (await call(app, 'PUT', '/narrator/settings', { compatible: { baseUrl: DEEPSEEK } })).json()
    assert.equal(back.compatible.keyStored, true, 'a chave daquele endereço continua guardada')
    assert.equal(back.compatible.enabled, false, 'ligar de novo é uma escolha do usuário')
    await app.close()
  })

  it('não mexe na chave da Gemini, e voltar para a Gemini desliga o outro serviço', async () => {
    const { app, store } = await setup()
    await call(app, 'POST', '/narrator/credential', { apiKey: GEMINI_KEY })
    await configure(app)
    assert.equal(store.values.get(APP_CREDENTIAL_TARGET), GEMINI_KEY)
    const gemini = (await call(app, 'PUT', '/narrator/settings', { provider: 'gemini' })).json()
    assert.equal(gemini.compatible.enabled, false)
    assert.equal(gemini.compatible.model, 'deepseek-flash')
    assert.equal(gemini.credential.stored, true)
    await app.close()
  })

  it('servidor no próprio computador dispensa chave', async () => {
    const { app } = await setup()
    await call(app, 'PUT', '/narrator/settings', { provider: 'compatible', compatible: { service: 'ollama' } })
    await call(app, 'PUT', '/narrator/settings', { compatible: { model: 'qwen3:8b' } })
    const view = (await call(app, 'PUT', '/narrator/settings', { compatible: { enabled: true } })).json()
    assert.equal(view.availability.available, true)
    await withFetch(
      () => json(200, { choices: [{ message: { content: 'ok' } }] }),
      async (calls) => {
        assert.equal((await call(app, 'POST', '/narrator/test-connection', { confirm: true })).json().ok, true)
        assert.equal(calls[0].url, 'http://localhost:11434/v1/chat/completions')
        assert.equal(calls[0].authorization, undefined)
      },
    )
    await app.close()
  })

  it('testa, lista modelos e remove a chave', async () => {
    const { app, store } = await setup()
    await configure(app)
    await withFetch(
      (url) => (url.endsWith('/models') ? json(200, { data: [{ id: 'deepseek-flash' }] }) : json(200, { choices: [{ message: { content: 'ok' } }] })),
      async (calls) => {
        const tested = (await call(app, 'POST', '/narrator/test-connection', { confirm: true })).json()
        assert.equal(tested.ok, true)
        assert.equal(tested.settings.state, 'ready')
        const listed = (await call(app, 'POST', '/narrator/models', { confirm: true })).json()
        assert.equal(listed.models[0].id, 'deepseek-flash')
        assert.equal(calls.length, 2)
        assert.equal(calls[1].authorization, `Bearer ${KEY}`)
      },
    )
    const removed = (await call(app, 'DELETE', '/narrator/compatible/credential', { confirm: true })).json()
    assert.equal(removed.compatible.keyStored, false)
    assert.equal(removed.compatible.enabled, false)
    assert.equal(store.values.size, 0)
    await app.close()
  })
})

describe('rodada de narração pelo serviço', () => {
  it('narra, grava o turno e registra qual serviço respondeu', async () => {
    const { app, campaignId, dbPath } = await setup()
    await configure(app)
    await withFetch(
      () => json(200, { model: 'deepseek-flash', choices: [{ message: { content: 'A porta se abre com um gemido.' }, finish_reason: 'stop' }] }),
      async (calls) => {
        const reply = await turn(app, campaignId, 'req-compativel-ok-1')
        assert.equal(reply.statusCode, 201)
        assert.equal(reply.json().turn.status, 'completed')
        assert.equal(calls[0].url, `${DEEPSEEK}/chat/completions`)
        assert.equal(calls[0].authorization, `Bearer ${KEY}`)
      },
    )
    const db = openDatabase(dbPath)
    const row = db.prepare('SELECT providerKind, providerLabel FROM narrative_turns WHERE clientRequestId = ?').get('req-compativel-ok-1') as { providerKind: string; providerLabel: string }
    db.close()
    assert.equal(row.providerKind, 'gemini', 'a coluna só distingue simulador de integração real')
    assert.equal(row.providerLabel, 'DeepSeek (integração real)')
    await app.close()
  })

  it('contexto grande demais: a rodada falha com aviso claro, sem repetir', async () => {
    const { app, campaignId } = await setup()
    await configure(app)
    await withFetch(
      () => json(400, { error: { code: 'context_length_exceeded', message: 'x' } }),
      async (calls) => {
        const reply = await turn(app, campaignId, 'req-compativel-grande')
        assert.equal(reply.json().turn.status, 'failed')
        assert.equal(reply.json().turn.errorCode, 'context_too_large')
        assert.equal(calls.length, 1)
      },
    )
    await app.close()
  })

  it('nenhuma resposta das rotas contém a chave', () => {
    for (const body of seen) {
      assert.ok(!body.includes(KEY))
      assert.ok(!body.includes(GEMINI_KEY))
    }
  })
})
