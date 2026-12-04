// Disponibilidade do narrador automático (COMANDO 076-S). Cobre: seleção estrita pelo ambiente, decisão pura,
// classificação do armazenamento (isolado, produção, não verificado) e, por HTTP, a recusa antes de qualquer gravação.
// Nenhum teste acessa a credencial Gemini, abre conexão de rede ou usa o banco principal.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import type { FastifyInstance } from 'fastify'
import { after, describe, it } from 'node:test'
import { buildApp, defaultNarratorRuntime } from '../app.js'
import { createCampaign } from '../db/campaignRepository.js'
import { resolveMainDatabasePath } from '../db/databasePath.js'
import { openDatabase } from '../db/connection.js'
import { migrations, runMigrations } from '../db/migrations.js'
import { createTestSandbox } from '../db/writeGuard.js'
import { availabilityErrorCode, classifyStorage, decideAvailability, parseNarratorSelection } from './availability.js'
import { failure, type NarratorProvider } from './provider.js'
import { createNarratorRuntime, narratorAvailabilityFor, startTurn, type NarratorRuntime } from '../narrativeTurnRoutes.js'

// Caminho protegido fora da pasta temporária (área do banco legado do repositório). Nunca é criado nem aberto:
// a recusa acontece antes de qualquer abertura, e o teste confirma que o arquivo continua inexistente.
const PROTECTED_PATH = join(dirname(resolveMainDatabasePath()), 'teste-076s-inexistente.sqlite')

const tempDir = createTestSandbox('realm-tabletop-narrator-availability-')
after(() => rmSync(tempDir, { recursive: true, force: true }))
let counter = 0

// Pasta de "configuração real" falsa: APPDATA próprio do teste, com config.json opcional.
function makeAppData(options: { production?: string; invalidJson?: boolean } = {}): string {
  counter += 1
  const appData = join(tempDir, `appdata-${counter}`)
  const dir = join(appData, 'RealmTabletop')
  mkdirSync(dir, { recursive: true })
  if (options.invalidJson) {
    writeFileSync(join(dir, 'config.json'), 'isto não é json', 'utf8')
  } else if (options.production !== undefined) {
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ dataRoot: options.production, databaseIdentity: randomUUID() }), 'utf8')
  }
  return appData
}

function createDb(folder: string): { path: string; campaignId: string } {
  mkdirSync(folder, { recursive: true })
  const path = join(folder, 'realm-tabletop.sqlite')
  const db = openDatabase(path)
  runMigrations(db, migrations)
  const campaignId = createCampaign(db, { name: 'Campanha de teste', description: null }).id
  db.close()
  return { path, campaignId }
}

function counts(path: string, campaignId: string): { messages: number; turns: number } {
  const db = openDatabase(path)
  try {
    const messages = (db.prepare('SELECT COUNT(*) AS n FROM narrative_messages WHERE campaignId = ?').get(campaignId) as { n: number }).n
    const turns = (db.prepare('SELECT COUNT(*) AS n FROM narrative_turns WHERE campaignId = ?').get(campaignId) as { n: number }).n
    return { messages, turns }
  } finally {
    db.close()
  }
}

async function withApp<T>(path: string, runtime: NarratorRuntime, run: (app: FastifyInstance) => Promise<T>): Promise<T> {
  const app = buildApp({ databasePath: path, logger: false, narrator: runtime })
  await app.ready()
  try {
    return await run(app)
  } finally {
    await app.close()
  }
}

const turnsUrl = (campaignId: string) => `/campaigns/${campaignId}/narrative/turns`
const postTurn = (app: FastifyInstance, campaignId: string, clientRequestId: string, content: string) =>
  app.inject({ method: 'POST', url: turnsUrl(campaignId), payload: { clientRequestId, content } })

// Provedor falso do tipo Gemini que sempre falha de conexão. Não há rede nem credencial aqui.
function failingGeminiLikeProvider(): NarratorProvider {
  return { kind: 'gemini', label: 'Gemini (falso, sem rede)', generateTurn: async () => failure('unavailable') }
}

describe('seleção do narrador: parse e decisão (funções puras)', () => {
  it('sem valor ou com valor vazio: nenhum narrador é selecionado (não existe padrão simulado)', () => {
    assert.equal(parseNarratorSelection(undefined), 'none')
    assert.equal(parseNarratorSelection(''), 'none')
  })

  it('apenas os valores exatos são aceitos; qualquer outro texto é configuração inválida', () => {
    assert.equal(parseNarratorSelection('simulated'), 'simulated')
    assert.equal(parseNarratorSelection('gemini'), 'gemini')
    for (const raw of ['Simulated', 'SIMULATED', 'simulator', ' simulated', 'simulated ', 'gemini ', 'mock', 'null']) {
      assert.equal(parseNarratorSelection(raw), 'invalid', `valor "${raw}" não pode virar narrador`)
    }
  })

  it('sem provedor é "não configurado"; valor inválido é "configuração inválida"; nenhum dos dois cai no simulador', () => {
    const none = decideAvailability({ provider: null, invalidConfiguration: false, storage: 'isolated', integrationConfigured: false })
    assert.equal(none.available, false)
    assert.equal(none.code, 'not_configured')
    const invalid = decideAvailability({ provider: null, invalidConfiguration: true, storage: 'isolated', integrationConfigured: false })
    assert.equal(invalid.available, false)
    assert.equal(invalid.code, 'configuration_invalid')
  })

  it('simulador: disponível só em armazenamento isolado; em produção ou não verificado, fica desligado', () => {
    const isolated = decideAvailability({ provider: 'simulated', invalidConfiguration: false, storage: 'isolated', integrationConfigured: false })
    assert.equal(isolated.available, true)
    const production = decideAvailability({ provider: 'simulated', invalidConfiguration: false, storage: 'production', integrationConfigured: false })
    assert.equal(production.available, false)
    assert.equal(production.code, 'simulator_forbidden_for_production')
    const unverified = decideAvailability({ provider: 'simulated', invalidConfiguration: false, storage: 'unverified', integrationConfigured: false })
    assert.equal(unverified.available, false)
    assert.equal(unverified.code, 'simulator_storage_unverified')
  })

  it('Gemini: indisponível sem integração configurada e autorizada, em qualquer armazenamento', () => {
    for (const storage of ['isolated', 'production', 'unverified'] as const) {
      const result = decideAvailability({ provider: 'gemini', invalidConfiguration: false, storage, integrationConfigured: false })
      assert.equal(result.available, false)
      assert.equal(result.code, 'not_configured')
    }
  })

  it('mensagens de indisponibilidade são curtas e não expõem caminhos', () => {
    const cases = [
      decideAvailability({ provider: null, invalidConfiguration: false, storage: 'isolated', integrationConfigured: false }),
      decideAvailability({ provider: null, invalidConfiguration: true, storage: 'isolated', integrationConfigured: false }),
      decideAvailability({ provider: 'simulated', invalidConfiguration: false, storage: 'production', integrationConfigured: false }),
      decideAvailability({ provider: 'simulated', invalidConfiguration: false, storage: 'unverified', integrationConfigured: false }),
    ]
    for (const result of cases) {
      assert.ok(result.message.length > 0)
      assert.ok(!result.message.includes('\\') && !/[A-Za-z]:/.test(result.message), `mensagem com caminho: ${result.message}`)
    }
  })

  it('cada indisponibilidade tem um código HTTP próprio', () => {
    assert.equal(availabilityErrorCode('not_configured'), 'narrator_not_configured')
    assert.equal(availabilityErrorCode('configuration_invalid'), 'narrator_configuration_invalid')
    assert.equal(availabilityErrorCode('simulator_forbidden_for_production'), 'narrator_simulator_forbidden')
    assert.equal(availabilityErrorCode('simulator_storage_unverified'), 'narrator_simulator_storage_unverified')
  })
})

describe('armazenamento: classificação do banco (sem abrir nem gravar)', () => {
  it('banco na pasta temporária do sistema e fora das áreas protegidas: isolado', () => {
    const { path } = createDb(join(tempDir, 'isolado-1'))
    assert.equal(classifyStorage(path, { APPDATA: makeAppData() }), 'isolated')
  })

  it('pasta de dados configurada dentro da temporária é sandbox de teste: isolado', () => {
    const sandboxData = join(tempDir, 'dados-de-teste-1')
    const appData = makeAppData({ production: sandboxData })
    const { path } = createDb(sandboxData)
    assert.equal(classifyStorage(path, { APPDATA: appData }), 'isolated')
  })

  it('área protegida fora da temporária (banco legado do repositório): produção, mesmo sem arquivo', () => {
    assert.equal(existsSync(PROTECTED_PATH), false)
    assert.equal(classifyStorage(PROTECTED_PATH, { APPDATA: makeAppData() }), 'production')
  })

  it('pasta fora da temporária e fora das áreas protegidas: não verificado', () => {
    const outside = join(dirname(tmpdir()), 'realm-tabletop-fora-do-temporario', 'realm-tabletop.sqlite')
    assert.equal(classifyStorage(outside, { APPDATA: makeAppData() }), 'unverified')
  })

  it('configuração real ilegível: nada é tido como isolado, nem o banco temporário', () => {
    const { path } = createDb(join(tempDir, 'isolado-2'))
    assert.equal(classifyStorage(path, { APPDATA: makeAppData({ invalidJson: true }) }), 'unverified')
  })
})

describe('ciclo narrativo: narrador automático só com provedor autorizado e banco isolado (HTTP)', () => {
  it('sem provedor configurado: o turno é recusado antes de criar mensagem ou turno', async () => {
    const { path, campaignId } = createDb(join(tempDir, 'sem-provedor'))
    const runtime = defaultNarratorRuntime({ APPDATA: makeAppData() })
    await withApp(path, runtime, async (app) => {
      const reply = await postTurn(app, campaignId, 'req-sem-provedor-1', 'Eu entro na taverna.')
      assert.equal(reply.statusCode, 409, reply.body)
      assert.equal(reply.json().code, 'narrator_not_configured')
    })
    assert.deepEqual(counts(path, campaignId), { messages: 0, turns: 0 })
  })

  it('valor inválido em REALM_NARRATOR_PROVIDER: configuração inválida, nada gravado e nada cai no simulador', async () => {
    const { path, campaignId } = createDb(join(tempDir, 'config-invalida'))
    const runtime = defaultNarratorRuntime({ APPDATA: makeAppData(), REALM_NARRATOR_PROVIDER: 'Simulated' })
    await withApp(path, runtime, async (app) => {
      const reply = await postTurn(app, campaignId, 'req-config-invalida-1', 'Eu entro na taverna.')
      assert.equal(reply.statusCode, 409, reply.body)
      assert.equal(reply.json().code, 'narrator_configuration_invalid')
    })
    assert.deepEqual(counts(path, campaignId), { messages: 0, turns: 0 })
  })

  it('simulador selecionado explicitamente em banco temporário isolado: narra normalmente', async () => {
    const { path, campaignId } = createDb(join(tempDir, 'simulador-isolado'))
    const runtime = defaultNarratorRuntime({ APPDATA: makeAppData(), REALM_NARRATOR_PROVIDER: 'simulated' })
    await withApp(path, runtime, async (app) => {
      const reply = await postTurn(app, campaignId, 'req-simulador-isolado-1', 'Eu entro na taverna.')
      assert.equal(reply.statusCode, 201, reply.body)
      const body = reply.json()
      assert.equal(body.turn.status, 'completed')
      assert.equal(body.turn.providerKind, 'simulated')
      assert.ok(body.responseMessage.content.includes('Narração simulada, rodada 1.'))
    })
  })

  it('simulador selecionado com banco de produção: recusado mesmo com a variável configurada, nada criado nem aberto', async () => {
    const runtime = defaultNarratorRuntime({ APPDATA: makeAppData(), REALM_NARRATOR_PROVIDER: 'simulated' })
    const outcome = await startTurn(runtime, PROTECTED_PATH, 'campanha-inexistente', {
      clientRequestId: 'req-simulador-producao-1',
      content: 'Eu entro na taverna.',
    })
    assert.equal(outcome.status, 409)
    assert.equal(outcome.body.code, 'narrator_simulator_forbidden')
    assert.equal(existsSync(PROTECTED_PATH), false, 'o caminho protegido não foi criado nem aberto')
  })

  it('o simulador em área protegida aparece como indisponível na disponibilidade', () => {
    const runtime = defaultNarratorRuntime({ APPDATA: makeAppData(), REALM_NARRATOR_PROVIDER: 'simulated' })
    const availability = narratorAvailabilityFor(runtime, PROTECTED_PATH)
    assert.equal(availability.available, false)
    assert.equal(availability.code, 'simulator_forbidden_for_production')
  })

  it('Gemini selecionado sem credencial autorizada: recusado antes de qualquer conexão', async () => {
    const { path, campaignId } = createDb(join(tempDir, 'gemini-sem-credencial'))
    const runtime = defaultNarratorRuntime({ APPDATA: makeAppData(), REALM_NARRATOR_PROVIDER: 'gemini', REALM_GEMINI_MODEL: 'modelo-de-teste' })
    const originalFetch = globalThis.fetch
    let networkCalls = 0
    globalThis.fetch = (async () => {
      networkCalls += 1
      throw new Error('nenhuma conexão é permitida nos testes')
    }) as typeof fetch
    try {
      await withApp(path, runtime, async (app) => {
        const reply = await postTurn(app, campaignId, 'req-gemini-sem-cred-1', 'Eu entro na taverna.')
        assert.equal(reply.statusCode, 409, reply.body)
        assert.equal(reply.json().code, 'narrator_not_configured')
      })
    } finally {
      globalThis.fetch = originalFetch
    }
    assert.equal(networkCalls, 0, 'nenhuma chamada de rede foi feita')
    assert.deepEqual(counts(path, campaignId), { messages: 0, turns: 0 })
  })

  it('erro de conexão não é substituído por resposta simulada: o turno falha e nenhuma narração é criada', async () => {
    const { path, campaignId } = createDb(join(tempDir, 'falha-de-conexao'))
    const runtime = createNarratorRuntime({
      provider: failingGeminiLikeProvider(),
      integrationStatus: () => ({ configured: true, reason: 'ready' }),
      environment: { APPDATA: makeAppData() },
      timeoutMs: 2000,
    })
    await withApp(path, runtime, async (app) => {
      const reply = await postTurn(app, campaignId, 'req-falha-conexao-1', 'Eu entro na taverna.')
      assert.equal(reply.statusCode, 201, reply.body)
      assert.equal(reply.json().turn.status, 'failed')
      assert.equal(reply.json().turn.errorCode, 'unavailable')
    })
    const after = counts(path, campaignId)
    assert.equal(after.messages, 1, 'só a ação do jogador existe; nenhuma narração simulada foi gravada')
    assert.equal(after.turns, 1)
  })

  it('repetir uma falha com o narrador indisponível não muda o turno', async () => {
    const { path, campaignId } = createDb(join(tempDir, 'repeticao-indisponivel'))
    const failing = createNarratorRuntime({
      provider: failingGeminiLikeProvider(),
      integrationStatus: () => ({ configured: true, reason: 'ready' }),
      environment: { APPDATA: makeAppData() },
      timeoutMs: 2000,
    })
    const turnId = await withApp(path, failing, async (app) => {
      const reply = await postTurn(app, campaignId, 'req-repeticao-1', 'Eu entro na taverna.')
      assert.equal(reply.json().turn.status, 'failed')
      return reply.json().turn.id as string
    })
    const before = counts(path, campaignId)
    await withApp(path, defaultNarratorRuntime({ APPDATA: makeAppData() }), async (app) => {
      const reply = await app.inject({ method: 'POST', url: `${turnsUrl(campaignId)}/${turnId}/retry` })
      assert.equal(reply.statusCode, 409, reply.body)
      assert.equal(reply.json().code, 'narrator_not_configured')
      const view = await app.inject({ method: 'GET', url: `${turnsUrl(campaignId)}/${turnId}` })
      assert.equal(view.json().turn.status, 'failed', 'o turno continua falho, sem mudança de estado')
      assert.equal(view.json().turn.attempts, 1, 'nenhuma tentativa nova foi registrada')
    })
    assert.deepEqual(counts(path, campaignId), before)
  })

  it('envio manual continua funcionando sem narrador configurado', async () => {
    const { path, campaignId } = createDb(join(tempDir, 'manual-sem-narrador'))
    const runtime = defaultNarratorRuntime({ APPDATA: makeAppData() })
    await withApp(path, runtime, async (app) => {
      const reply = await app.inject({
        method: 'POST',
        url: `/campaigns/${campaignId}/narrative/messages`,
        payload: { role: 'player', kind: 'dialogue', content: 'Olá, a porta range.', authorName: null, replyToId: null },
      })
      assert.equal(reply.statusCode, 201, reply.body)
    })
    assert.deepEqual(counts(path, campaignId), { messages: 1, turns: 0 })
  })

  it('o status informa a disponibilidade real em cada caso', async () => {
    const isolated = createDb(join(tempDir, 'status-isolado'))
    // O caso de área protegida fica no teste direto de narratorAvailabilityFor, acima.
    const cases: Array<{ name: string; path: string; runtime: NarratorRuntime; code: string; available: boolean }> = [
      { name: 'sem provedor', path: isolated.path, runtime: defaultNarratorRuntime({ APPDATA: makeAppData() }), code: 'not_configured', available: false },
      { name: 'valor inválido', path: isolated.path, runtime: defaultNarratorRuntime({ APPDATA: makeAppData(), REALM_NARRATOR_PROVIDER: 'x' }), code: 'configuration_invalid', available: false },
      { name: 'simulador em isolado', path: isolated.path, runtime: defaultNarratorRuntime({ APPDATA: makeAppData(), REALM_NARRATOR_PROVIDER: 'simulated' }), code: 'available', available: true },
    ]
    for (const item of cases) {
      await withApp(item.path, item.runtime, async (app) => {
        const status = (await app.inject({ method: 'GET', url: '/narrator/status' })).json()
        assert.equal(status.availability.code, item.code, item.name)
        assert.equal(status.availability.available, item.available, item.name)
        if (item.code === 'not_configured' || item.code === 'configuration_invalid') {
          assert.equal(status.provider.kind, null, `${item.name}: nenhum provedor criado`)
        }
      })
    }
  })
})
