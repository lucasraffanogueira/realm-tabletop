// Configurações do Narrador por HTTP (COMANDO 077). Bancos e pastas de configuração TEMPORÁRIOS, armazenamento em memória,
// provedor HTTP FALSO. Nenhuma chamada real à Gemini, nenhum acesso ao Gerenciador de Credenciais e nenhum toque no
// banco real, na campanha AA ou no config.json real.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { after, describe, it } from 'node:test'
import { resolveMainDatabasePath } from './db/databasePath.js'
import type { FastifyInstance } from 'fastify'
import { buildApp, defaultNarratorRuntime } from './app.js'
import { createCampaign } from './db/campaignRepository.js'
import { openDatabase } from './db/connection.js'
import { migrations, runMigrations } from './db/migrations.js'
import { createTestSandbox } from './db/writeGuard.js'
import { APP_CREDENTIAL_TARGET, HISTORICAL_CREDENTIAL_TARGET, MemoryCredentialStore } from './narrator/credentialStore.js'
import { narratorSettingsPath } from './narrator/narratorSettings.js'
import { createNarratorRuntime, narratorAvailabilityFor, type NarratorRuntime } from './narrativeTurnRoutes.js'

const tempDir = createTestSandbox('realm-tabletop-narrator-settings-api-')
after(() => rmSync(tempDir, { recursive: true, force: true }))
let counter = 0

const FAKE_KEY = 'AIza-FICTICIA-077-0123456789abcdef'
const HISTORICAL_FAKE_KEY = 'hist-ficticia-077-0123456789abcdef'
const MODEL = 'modelo-ficticio-077'
const CONFIG_IDENTITY = '50de048b-9367-4a80-b74e-3df826c3c685'

interface Env {
  appData: string
  dbPath: string
  campaignId: string
  settingsPath: string
  configPath: string
  configOriginal: string
  store: MemoryCredentialStore
}

// Ambiente isolado: pasta de configuração temporária com um config.json de teste (que não pode mudar) e um banco novo.
function setupEnv(): Env {
  counter += 1
  const root = join(tempDir, `caso-${counter}`)
  const appData = join(root, 'appdata')
  const configDir = join(appData, 'RealmTabletop')
  mkdirSync(configDir, { recursive: true })
  const configPath = join(configDir, 'config.json')
  const configOriginal = `{\n  "dataRoot": "${join(root, 'dados').replace(/\\/g, '\\\\')}",\n  "databaseIdentity": "${CONFIG_IDENTITY}"\n}\n`
  writeFileSync(configPath, configOriginal, 'utf8')
  const dbDir = join(root, 'dados', 'database')
  mkdirSync(dbDir, { recursive: true })
  const dbPath = join(dbDir, 'realm-tabletop.sqlite')
  const db = openDatabase(dbPath)
  runMigrations(db, migrations)
  const campaignId = createCampaign(db, { name: 'Campanha de teste 077', description: null }).id
  db.close()
  return { appData, dbPath, campaignId, settingsPath: narratorSettingsPath(appData), configPath, configOriginal, store: new MemoryCredentialStore() }
}

function runtimeFor(env: Env): NarratorRuntime {
  return defaultNarratorRuntime({ APPDATA: env.appData }, { credentialStore: env.store })
}

async function appFor(env: Env, runtime: NarratorRuntime = runtimeFor(env)): Promise<FastifyInstance> {
  const app = buildApp({ databasePath: env.dbPath, logger: false, narrator: runtime })
  await app.ready()
  return app
}

// Coleta todos os corpos de resposta para provar que a chave nunca aparece.
const seenBodies: string[] = []
async function call(app: FastifyInstance, method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}) {
  // Host local por padrão: as rotas de configuração só aceitam a própria aplicação local.
  const reply = await app.inject({ method, url, payload: payload as Record<string, unknown> | undefined, headers: { host: '127.0.0.1:3001', ...headers } })
  seenBodies.push(reply.body)
  return reply
}

interface FetchCall {
  url: string
  headers: Record<string, string>
  body: string
}

// Provedor HTTP falso instalado no lugar do fetch global. Cada teste define a resposta.
function fakeFetch(respond: (call: FetchCall, signal?: AbortSignal) => Promise<Response> | Response) {
  const calls: FetchCall[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: FetchCall = {
      url: String(input),
      headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)),
      body: String(init?.body ?? ''),
    }
    calls.push(call)
    return respond(call, init?.signal ?? undefined)
  }) as typeof fetch
  return { calls, restore: () => { globalThis.fetch = original } }
}

const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
const OK_BODY = { candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }], modelVersion: MODEL }

function assertNoKeyLeak(extraTexts: string[] = []): void {
  for (const text of [...seenBodies, ...extraTexts]) {
    assert.ok(!text.includes(FAKE_KEY), 'a chave digitada não aparece em nenhuma resposta')
    assert.ok(!text.includes(HISTORICAL_FAKE_KEY), 'a chave histórica não aparece em nenhuma resposta')
  }
}

describe('estado inicial e narrador sem Gemini configurada', () => {
  it('sem configuração: estado "não configurado", nenhum provedor, nenhuma credencial acessada', async () => {
    const env = setupEnv()
    const app = await appFor(env)
    const view = (await call(app, 'GET', '/narrator/settings')).json()
    assert.equal(view.state, 'not_configured')
    assert.equal(view.provider, null)
    assert.equal(view.credential.stored, false)
    assert.equal(env.store.readCount + env.store.presenceCount, 0)
    await app.close()
  })

  it('sem Gemini configurada, uma ação não gera turno nem narração', async () => {
    const env = setupEnv()
    const app = await appFor(env)
    const turn = await call(app, 'POST', `/campaigns/${env.campaignId}/narrative/turns`, { clientRequestId: 'req-077-sem-gemini', content: 'Eu entro.' })
    assert.equal(turn.statusCode, 409)
    assert.equal(turn.json().code, 'narrator_not_configured')
    await app.close()
  })
})

describe('modelo e persistência das preferências', () => {
  it('modelo não selecionado: habilitar a narração é recusado com a instrução, e nada é iniciado', async () => {
    const env = setupEnv()
    const app = await appFor(env)
    await call(app, 'PUT', '/narrator/settings', { provider: 'gemini' })
    const enable = await call(app, 'PUT', '/narrator/settings', { geminiEnabled: true })
    assert.equal(enable.statusCode, 409)
    assert.equal(enable.json().code, 'narrator_settings_incomplete')
    const turn = await call(app, 'POST', `/campaigns/${env.campaignId}/narrative/turns`, { clientRequestId: 'req-077-modelo-faltando', content: 'Eu entro.' })
    assert.equal(turn.statusCode, 409)
    assert.equal(turn.json().code, 'narrator_gemini_disabled')
    await app.close()
  })

  it('escolha e persistência do modelo: sobrevive a reiniciar a aplicação e não altera o config.json', async () => {
    const env = setupEnv()
    const app = await appFor(env)
    await call(app, 'PUT', '/narrator/settings', { provider: 'gemini', model: MODEL })
    await app.close()
    const restarted = await appFor(env)
    const view = (await call(restarted, 'GET', '/narrator/settings')).json()
    assert.equal(view.model, MODEL)
    assert.equal(view.provider, 'gemini')
    assert.equal(readFileSync(env.configPath, 'utf8'), env.configOriginal, 'config.json continua idêntico')
    await restarted.close()
  })

  it('modelos inválidos são recusados com mensagem, sem gravar', async () => {
    const env = setupEnv()
    const app = await appFor(env)
    for (const bad of ['models/x', 'Gemini Pro', 'modelo/x', '']) {
      const reply = await call(app, 'PUT', '/narrator/settings', { model: bad })
      assert.equal(reply.statusCode, 400, `deveria recusar "${bad}"`)
    }
    assert.equal(existsSync(env.settingsPath), false, 'nada foi gravado')
    await app.close()
  })

  it('campos desconhecidos e valores de tipo errado são recusados', async () => {
    const env = setupEnv()
    const app = await appFor(env)
    assert.equal((await call(app, 'PUT', '/narrator/settings', { provider: 'gemini', apiKey: FAKE_KEY })).statusCode, 400)
    assert.equal((await call(app, 'PUT', '/narrator/settings', { provider: 'openai' })).statusCode, 400)
    assert.equal((await call(app, 'PUT', '/narrator/settings', { geminiEnabled: 'sim' })).statusCode, 400)
    await app.close()
    assertNoKeyLeak()
  })
})

describe('credencial: chave digitada e credencial Windows existente, sempre com ação explícita', () => {
  it('uso da credencial existente exige confirmação; com confirmação, só registra a referência (sem ler o valor)', async () => {
    const env = setupEnv()
    env.store.values.set(HISTORICAL_CREDENTIAL_TARGET, HISTORICAL_FAKE_KEY)
    const app = await appFor(env)
    assert.equal((await call(app, 'POST', '/narrator/credential/use-existing', {})).statusCode, 400)
    const reply = await call(app, 'POST', '/narrator/credential/use-existing', { confirm: true })
    assert.equal(reply.statusCode, 200)
    const view = reply.json()
    assert.equal(view.credential.source, 'windows-existing')
    assert.equal(view.credential.stored, true)
    assert.equal(env.store.readCount, 0, 'a credencial histórica não foi lida, só verificada a presença')
    assert.equal(env.store.values.get(HISTORICAL_CREDENTIAL_TARGET), HISTORICAL_FAKE_KEY, 'a credencial histórica não foi alterada')
    assertNoKeyLeak()
    await app.close()
  })

  it('credencial existente ausente: resposta clara, sem registrar nada', async () => {
    const env = setupEnv()
    const app = await appFor(env)
    const reply = await call(app, 'POST', '/narrator/credential/use-existing', { confirm: true })
    assert.equal(reply.statusCode, 404)
    assert.equal(reply.json().code, 'credential_not_found')
    assert.equal(existsSync(env.settingsPath), false)
    await app.close()
  })

  it('inserção da chave: guardada no armazenamento, nunca no arquivo nem na resposta; substituição exige confirmação', async () => {
    const env = setupEnv()
    const app = await appFor(env)
    const saved = await call(app, 'POST', '/narrator/credential', { apiKey: FAKE_KEY })
    assert.equal(saved.statusCode, 200)
    assert.equal(saved.json().credential.source, 'app')
    assert.equal(env.store.values.get(APP_CREDENTIAL_TARGET), FAKE_KEY)
    const fileText = readFileSync(env.settingsPath, 'utf8')
    assert.ok(!fileText.includes(FAKE_KEY), 'a chave não está no arquivo de preferências')
    assert.ok(!readFileSync(env.configPath, 'utf8').includes(FAKE_KEY), 'a chave não está no config.json')
    const again = await call(app, 'POST', '/narrator/credential', { apiKey: 'outra-chave-ficticia-0123456789' })
    assert.equal(again.statusCode, 409)
    assert.equal(again.json().code, 'credential_replace_confirmation_required')
    assert.equal(env.store.values.get(APP_CREDENTIAL_TARGET), FAKE_KEY, 'sem confirmação, a chave não foi trocada')
    const replaced = await call(app, 'POST', '/narrator/credential', { apiKey: 'outra-chave-ficticia-0123456789', replace: true })
    assert.equal(replaced.statusCode, 200)
    assert.equal(env.store.values.get(APP_CREDENTIAL_TARGET), 'outra-chave-ficticia-0123456789')
    assertNoKeyLeak()
    await app.close()
  })

  it('formato de chave inválido é recusado sem eco do valor', async () => {
    const env = setupEnv()
    const app = await appFor(env)
    for (const bad of ['curta', 'com espaço no meio da chave 0123456789', 'x'.repeat(250), 'chave-com-acento-çãõ-0123456789', 42]) {
      const reply = await call(app, 'POST', '/narrator/credential', { apiKey: bad })
      assert.equal(reply.statusCode, 400)
      assert.ok(!reply.body.includes(String(bad)) || String(bad).length < 5, 'o valor recusado não volta na resposta')
    }
    assert.equal(env.store.values.size, 0)
    await app.close()
  })

  it('remoção da chave do aplicativo exige confirmação; a credencial histórica nunca é apagada', async () => {
    const env = setupEnv()
    env.store.values.set(HISTORICAL_CREDENTIAL_TARGET, HISTORICAL_FAKE_KEY)
    const app = await appFor(env)
    await call(app, 'POST', '/narrator/credential', { apiKey: FAKE_KEY })
    assert.equal((await call(app, 'DELETE', '/narrator/credential', {})).statusCode, 400)
    assert.equal(env.store.values.get(APP_CREDENTIAL_TARGET), FAKE_KEY)
    assert.equal((await call(app, 'DELETE', '/narrator/credential', { confirm: true })).statusCode, 200)
    assert.equal(env.store.values.has(APP_CREDENTIAL_TARGET), false)
    await call(app, 'POST', '/narrator/credential/use-existing', { confirm: true })
    await call(app, 'DELETE', '/narrator/credential', { confirm: true })
    assert.equal(env.store.values.get(HISTORICAL_CREDENTIAL_TARGET), HISTORICAL_FAKE_KEY, 'a credencial histórica permanece intacta')
    await app.close()
  })

  it('verificação explícita: se a chave sumiu do armazenamento, o registro é corrigido e a narração desliga', async () => {
    const env = setupEnv()
    const app = await appFor(env)
    await call(app, 'POST', '/narrator/credential', { apiKey: FAKE_KEY })
    await call(app, 'PUT', '/narrator/settings', { provider: 'gemini', model: MODEL, geminiEnabled: true })
    env.store.values.delete(APP_CREDENTIAL_TARGET)
    const view = (await call(app, 'POST', '/narrator/credential/verify', {})).json()
    assert.equal(view.credential.stored, false)
    assert.equal(view.geminiEnabled, false)
    await app.close()
  })
})

describe('teste de conexão: uma chamada, confirmada, sem retentativa, sem texto de campanha', () => {
  async function readyEnv() {
    const env = setupEnv()
    const app = await appFor(env)
    await call(app, 'POST', '/narrator/credential', { apiKey: FAKE_KEY })
    await call(app, 'PUT', '/narrator/settings', { provider: 'gemini', model: MODEL })
    return { env, app }
  }

  it('exige confirmação explícita e não faz nenhuma chamada sem ela', async () => {
    const { env, app } = await readyEnv()
    const http = fakeFetch(() => json(200, OK_BODY))
    try {
      assert.equal((await call(app, 'POST', '/narrator/test-connection', {})).statusCode, 400)
      assert.equal(http.calls.length, 0)
    } finally {
      http.restore()
    }
    await app.close()
    assert.equal(env.store.readCount, 0)
  })

  it('sucesso: uma única chamada, chave no cabeçalho (não na URL), mensagem neutra, resultado registrado', async () => {
    const { env, app } = await readyEnv()
    const http = fakeFetch(() => json(200, OK_BODY))
    try {
      const reply = await call(app, 'POST', '/narrator/test-connection', { confirm: true })
      assert.equal(reply.statusCode, 200)
      assert.equal(reply.json().ok, true)
      assert.equal(reply.json().code, 'ok')
      assert.equal(http.calls.length, 1, 'uma única chamada')
      assert.ok(http.calls[0].url.includes(`/v1beta/models/${MODEL}:generateContent`))
      assert.ok(!http.calls[0].url.includes(FAKE_KEY), 'a chave não vai na URL')
      assert.equal(http.calls[0].headers['x-goog-api-key'], FAKE_KEY)
      assert.ok(!http.calls[0].body.includes('campanha'), 'a mensagem de teste não contém dados de campanha')
      assert.equal(reply.json().settings.state, 'ready')
      assert.equal(env.store.readCount, 1, 'a chave foi lida uma vez, pela ação explícita')
    } finally {
      http.restore()
    }
    assertNoKeyLeak()
    await app.close()
  })

  for (const [status, expected] of [[401, 'auth_failed'], [403, 'permission_denied'], [404, 'model_not_found'], [429, 'rate_limited'], [503, 'unavailable'], [402, 'billing_required']] as const) {
    it(`status ${status} vira "${expected}", sem nova tentativa`, async () => {
      const { app } = await readyEnv()
      const http = fakeFetch(() => json(status, { error: { message: 'mensagem do provedor que não deve aparecer' } }))
      try {
        const reply = await call(app, 'POST', '/narrator/test-connection', { confirm: true })
        assert.equal(reply.json().code, expected)
        assert.equal(reply.json().ok, false)
        assert.equal(http.calls.length, 1, 'nenhuma retentativa automática')
        assert.ok(!reply.body.includes('mensagem do provedor'), 'o texto de erro do provedor não é repetido')
      } finally {
        http.restore()
      }
      await app.close()
    })
  }

  it('erro de rede: classificado, sem retentativa', async () => {
    const { app } = await readyEnv()
    const http = fakeFetch(() => { throw new TypeError('falha de rede simulada') })
    try {
      const reply = await call(app, 'POST', '/narrator/test-connection', { confirm: true })
      assert.equal(reply.json().code, 'network_error')
      assert.equal(http.calls.length, 1)
    } finally {
      http.restore()
    }
    await app.close()
  })

  it('tempo esgotado: classificado como timeout, sem retentativa (tempo de teste curto)', async () => {
    const env = setupEnv()
    const runtime = createNarratorRuntime({
      provider: null,
      environment: { APPDATA: env.appData },
      settings: { settingsPath: env.settingsPath, store: env.store, storeSupported: true, testTimeoutMs: 150 },
    })
    const app = await appFor(env, runtime)
    await call(app, 'POST', '/narrator/credential', { apiKey: FAKE_KEY })
    await call(app, 'PUT', '/narrator/settings', { provider: 'gemini', model: MODEL })
    const http = fakeFetch((_call, signal) => new Promise<Response>((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new Error('abortado')))
    }))
    try {
      const reply = await call(app, 'POST', '/narrator/test-connection', { confirm: true })
      assert.equal(reply.json().code, 'timeout')
      assert.equal(http.calls.length, 1)
    } finally {
      http.restore()
    }
    await app.close()
  })

  it('teste sem chave ou sem modelo não chama nada e explica o que falta', async () => {
    const env = setupEnv()
    const app = await appFor(env)
    const http = fakeFetch(() => json(200, OK_BODY))
    try {
      const reply = await call(app, 'POST', '/narrator/test-connection', { confirm: true })
      assert.equal(reply.statusCode, 409)
      assert.equal(reply.json().code, 'narrator_test_not_ready')
      assert.equal(http.calls.length, 0)
    } finally {
      http.restore()
    }
    await app.close()
  })

  it('o resultado do teste não é gravado como narrativa', async () => {
    const { env, app } = await readyEnv()
    const http = fakeFetch(() => json(200, OK_BODY))
    try {
      await call(app, 'POST', '/narrator/test-connection', { confirm: true })
    } finally {
      http.restore()
    }
    const messages = (await call(app, 'GET', `/campaigns/${env.campaignId}/narrative/messages?latest=true&limit=50`)).json().messages
    assert.equal(messages.length, 0)
    await app.close()
  })
})

describe('habilitação explícita e gate de produção', () => {
  it('habilitar e desabilitar é ação do usuário; habilitar não inicia narração nem chama o provedor', async () => {
    const env = setupEnv()
    const app = await appFor(env)
    await call(app, 'POST', '/narrator/credential', { apiKey: FAKE_KEY })
    await call(app, 'PUT', '/narrator/settings', { provider: 'gemini', model: MODEL })
    const http = fakeFetch(() => json(200, OK_BODY))
    try {
      const on = await call(app, 'PUT', '/narrator/settings', { geminiEnabled: true })
      assert.equal(on.json().geminiEnabled, true)
      assert.equal(http.calls.length, 0, 'habilitar não chama o provedor')
      const off = await call(app, 'PUT', '/narrator/settings', { geminiEnabled: false })
      assert.equal(off.json().geminiEnabled, false)
    } finally {
      http.restore()
    }
    const messages = (await call(app, 'GET', `/campaigns/${env.campaignId}/narrative/messages?latest=true&limit=50`)).json().messages
    assert.equal(messages.length, 0, 'nenhuma narração foi iniciada ao salvar')
    await app.close()
  })

  it('Gemini habilitada não é bloqueada pelo gate de produção (o simulador continua bloqueado lá)', async () => {
    const env = setupEnv()
    const app = await appFor(env)
    await call(app, 'POST', '/narrator/credential', { apiKey: FAKE_KEY })
    await call(app, 'PUT', '/narrator/settings', { provider: 'gemini', model: MODEL, geminiEnabled: true })
    const runtime = runtimeFor(env)
    // Caminho protegido de produção (banco legado do repositório), que nunca é criado nem aberto aqui.
    const protectedPath = join(dirname(resolveMainDatabasePath()), 'teste-077-inexistente.sqlite')
    assert.equal(existsSync(protectedPath), false)
    assert.equal(narratorAvailabilityFor(runtime, protectedPath).available, true)
    await app.close()
  })
})

describe('falhas nunca ativam simulador e configuração inválida não cai no simulador', () => {
  it('falha de autenticação durante uma ação não gera narração simulada', async () => {
    const env = setupEnv()
    const app = await appFor(env)
    await call(app, 'POST', '/narrator/credential', { apiKey: FAKE_KEY })
    await call(app, 'PUT', '/narrator/settings', { provider: 'gemini', model: MODEL, geminiEnabled: true })
    const http = fakeFetch(() => json(401, { error: 'x' }))
    try {
      const turn = await call(app, 'POST', `/campaigns/${env.campaignId}/narrative/turns`, { clientRequestId: 'req-077-falha-auth', content: 'Eu entro.' })
      assert.equal(turn.statusCode, 201)
      assert.equal(turn.json().turn.status, 'failed')
      assert.equal(turn.json().turn.errorCode, 'auth_failed')
      assert.equal(http.calls.length, 1, 'uma tentativa, sem repetição automática')
    } finally {
      http.restore()
    }
    const messages = (await call(app, 'GET', `/campaigns/${env.campaignId}/narrative/messages?latest=true&limit=50`)).json().messages as Array<{ content: string; role: string }>
    assert.equal(messages.filter((m) => m.role === 'gm').length, 0, 'nenhuma narração foi gravada')
    assert.ok(!messages.some((m) => m.content.includes('Narração simulada')))
    await app.close()
  })

  it('arquivo de preferências inválido: configuração inválida, sem fallback', async () => {
    const env = setupEnv()
    writeFileSync(env.settingsPath, '{"provider":"gemini","geminiEnabled":true}', 'utf8')
    const app = await appFor(env)
    const turn = await call(app, 'POST', `/campaigns/${env.campaignId}/narrative/turns`, { clientRequestId: 'req-077-arquivo-invalido', content: 'Eu entro.' })
    assert.equal(turn.statusCode, 409)
    assert.equal(turn.json().code, 'narrator_configuration_invalid')
    assert.equal((await call(app, 'GET', '/narrator/settings')).json().state, 'invalid')
    await app.close()
  })

  it('variável antiga pedindo Gemini: aviso, nenhuma habilitação', async () => {
    const env = setupEnv()
    const runtime = defaultNarratorRuntime({ APPDATA: env.appData, REALM_NARRATOR_PROVIDER: 'gemini', REALM_GEMINI_MODEL: 'modelo-antigo' }, { credentialStore: env.store })
    const app = await appFor(env, runtime)
    const view = (await call(app, 'GET', '/narrator/settings')).json()
    assert.equal(view.legacyEnvIgnored, true)
    assert.equal(view.provider, null)
    assert.equal(view.geminiEnabled, false)
    const turn = await call(app, 'POST', `/campaigns/${env.campaignId}/narrative/turns`, { clientRequestId: 'req-077-env-antiga', content: 'Eu entro.' })
    assert.equal(turn.statusCode, 409)
    await app.close()
  })
})

describe('local-first: acesso somente pela própria aplicação', () => {
  it('origem ou host estrangeiros são recusados nas rotas de configuração', async () => {
    const env = setupEnv()
    const app = await appFor(env)
    const foreign = await app.inject({ method: 'GET', url: '/narrator/settings', headers: { origin: 'https://site-estranho.example' } })
    assert.equal(foreign.statusCode, 403)
    const badHost = await app.inject({ method: 'GET', url: '/narrator/settings', headers: { host: 'site-estranho.example' } })
    assert.equal(badHost.statusCode, 403)
    const local = await app.inject({ method: 'GET', url: '/narrator/settings', headers: { origin: 'http://127.0.0.1:5173', host: '127.0.0.1:3001' } })
    assert.equal(local.statusCode, 200)
    await app.close()
  })

  it('status do narrador não lê a credencial nem chama provedor ao ser consultado', async () => {
    const env = setupEnv()
    const app = await appFor(env)
    await call(app, 'POST', '/narrator/credential', { apiKey: FAKE_KEY })
    await call(app, 'PUT', '/narrator/settings', { provider: 'gemini', model: MODEL, geminiEnabled: true })
    const readsBefore = env.store.readCount
    const http = fakeFetch(() => json(200, OK_BODY))
    try {
      await call(app, 'GET', '/narrator/status')
      await call(app, 'GET', '/narrator/settings')
      assert.equal(http.calls.length, 0)
    } finally {
      http.restore()
    }
    assert.equal(env.store.readCount, readsBefore, 'consultar o estado não lê a chave')
    await app.close()
  })

  it('corpo acima do limite e campo extra são recusados', async () => {
    const env = setupEnv()
    const app = await appFor(env)
    const huge = await call(app, 'POST', '/narrator/credential', { apiKey: FAKE_KEY, extra: 'x'.repeat(5000) })
    assert.ok(huge.statusCode === 400 || huge.statusCode === 413)
    await app.close()
  })
})
