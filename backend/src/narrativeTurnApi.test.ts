// Ciclo narrativo por HTTP (COMANDO 076), em bancos temporários e com narrador simulado ou controlado pelo teste.
// Cobre: duas rodadas consecutivas, repetição sem duplicar, falhas e timeouts com recuperação, cancelamento, uma rodada
// por vez, orçamento de contexto, tentativas esgotadas, isolamento entre campanhas, migração pendente, Gemini não
// autorizado e ausência de chamadas externas.
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { after, describe, it } from 'node:test'
import { buildApp } from './app.js'
import { createCampaign } from './db/campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './db/connection.js'
import { createGmGuide } from './db/gmGuideRepository.js'
import { migrations, runMigrations, type Migration } from './db/migrations.js'
import { insertTurnWithAction } from './db/narrativeTurnRepository.js'
import { createTestSandbox } from './db/writeGuard.js'
import { NOT_AUTHORIZED_CREDENTIALS } from './narrator/credentials.js'
import { GeminiNarratorAdapter } from './narrator/geminiAdapter.js'
import type { NarratorProvider, NarratorRequest } from './narrator/provider.js'
import { SimulatedNarratorProvider, type SimulatedStep } from './narrator/simulatedProvider.js'
import { createNarratorRuntime, type NarratorRuntime } from './narrativeTurnRoutes.js'

const tempDir = createTestSandbox('realm-tabletop-narrative-turn-api-')
let counter = 0
after(() => rmSync(tempDir, { recursive: true, force: true }))

const upTo = (version: number): Migration[] => migrations.filter((m) => m.version <= version)

function setup(versionLimit = 9): { path: string; a: string; b: string } {
  counter += 1
  const path = join(tempDir, `turnos-${counter}.sqlite`)
  if (path === MAIN_DATABASE_PATH) throw new Error('teste nunca usa o banco principal')
  const db = openDatabase(path)
  runMigrations(db, upTo(versionLimit))
  const a = createCampaign(db, { name: 'Campanha A', description: null }).id
  const b = createCampaign(db, { name: 'Campanha B', description: null }).id
  db.close()
  return { path, a, b }
}

function countMessages(path: string, campaignId: string): number {
  const db = openDatabase(path)
  try {
    return (db.prepare('SELECT COUNT(*) AS n FROM narrative_messages WHERE campaignId = ?').get(campaignId) as { n: number }).n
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

const simulatedRuntime = (timeoutMs = 2000) => {
  const provider = new SimulatedNarratorProvider({ slowMs: 5 })
  return { provider, runtime: createNarratorRuntime({ provider, timeoutMs }) }
}

const startUrl = (campaignId: string) => `/campaigns/${campaignId}/narrative/turns`
const postTurn = (app: FastifyInstance, campaignId: string, clientRequestId: string, content: string) =>
  app.inject({ method: 'POST', url: startUrl(campaignId), payload: { clientRequestId, content } })
const turnUrl = (campaignId: string, turnId: string, suffix = '') => `${startUrl(campaignId)}/${turnId}${suffix}`

describe('ciclo narrativo: rodadas consecutivas e continuidade', () => {
  it('primeira rodada: ação do jogador e narração do narrador gravadas com vínculo e ordem', async () => {
    const { path, a } = setup()
    const { runtime } = simulatedRuntime()
    await withApp(path, runtime, async (app) => {
      const reply = await postTurn(app, a, 'req-primeira-0001', 'Eu entro na taverna.')
      assert.equal(reply.statusCode, 201, reply.body)
      const body = reply.json()
      assert.equal(body.turn.status, 'completed')
      assert.equal(body.playerMessage.role, 'player')
      assert.equal(body.playerMessage.kind, 'action')
      assert.equal(body.responseMessage.role, 'gm')
      assert.equal(body.responseMessage.replyToId, body.playerMessage.id)
      assert.equal(body.responseMessage.sequence, body.playerMessage.sequence + 1)
      assert.equal(body.responseMessage.authorName, 'Narrador simulado (teste)')
      assert.ok(body.responseMessage.content.includes('Narração simulada, rodada 1.'))
    })
  })

  it('segunda rodada considera a primeira: a narração anterior vai no contexto e a numeração avança', async () => {
    const { path, a } = setup()
    const { provider, runtime } = simulatedRuntime()
    await withApp(path, runtime, async (app) => {
      const first = (await postTurn(app, a, 'req-primeira-0001', 'Eu entro na taverna.')).json()
      const second = await postTurn(app, a, 'req-segunda-0002', 'Pergunto ao taverneiro sobre o porto.')
      assert.equal(second.statusCode, 201)
      const body = second.json()
      assert.equal(body.turn.status, 'completed')
      assert.equal(provider.lastRequest()?.previousNarration, first.responseMessage.content)
      assert.ok(provider.lastRequest()?.userText.includes('Eu entro na taverna.'), 'a ação anterior está no histórico enviado')
      assert.ok(body.responseMessage.content.includes('Narração simulada, rodada 2.'))
      // O resumo do narrador normaliza espaços e quebras; a comparação usa o mesmo formato.
      const flatFirst = first.responseMessage.content.replace(/\s+/g, ' ').trim()
      assert.ok(body.responseMessage.content.includes(flatFirst.slice(0, 30)), 'a segunda narração retoma a primeira')
      assert.equal(body.responseMessage.sequence, 4)
    })
  })
})

describe('ciclo narrativo: repetição, falhas e recuperação sem duplicação', () => {
  it('repetir o mesmo clientRequestId devolve o mesmo turno, não grava nada e não chama o narrador', async () => {
    const { path, a } = setup()
    const { provider, runtime } = simulatedRuntime()
    await withApp(path, runtime, async (app) => {
      const first = (await postTurn(app, a, 'req-repetida-0001', 'Abro a porta.')).json()
      const messagesBefore = countMessages(path, a)
      const callsBefore = provider.requests().length
      const again = await postTurn(app, a, 'req-repetida-0001', 'Abro a porta.')
      assert.equal(again.statusCode, 200)
      assert.equal(again.json().turn.id, first.turn.id)
      assert.equal(countMessages(path, a), messagesBefore)
      assert.equal(provider.requests().length, callsBefore)
    })
  })

  it('falha do provedor guarda a ação; a repetição explícita gera uma única resposta', async () => {
    const { path, a } = setup()
    const { provider, runtime } = simulatedRuntime()
    provider.queue('error')
    await withApp(path, runtime, async (app) => {
      const failed = await postTurn(app, a, 'req-falha-0001', 'Eu grito por ajuda.')
      assert.equal(failed.statusCode, 201)
      assert.equal(failed.json().turn.status, 'failed')
      assert.equal(failed.json().turn.errorCode, 'provider_error')
      assert.equal(failed.json().turn.retryable, true)
      assert.equal(failed.json().responseMessage, null)
      assert.equal(countMessages(path, a), 1, 'só a ação do jogador foi gravada')

      const retried = await app.inject({ method: 'POST', url: turnUrl(a, failed.json().turn.id, '/retry') })
      assert.equal(retried.statusCode, 201)
      assert.equal(retried.json().turn.status, 'completed')
      assert.equal(retried.json().turn.attempts, 2)
      assert.equal(countMessages(path, a), 2, 'uma ação e uma resposta, sem duplicação')
      assert.equal(retried.json().playerMessage.id, failed.json().playerMessage.id, 'a ação não foi regravada')
    })
  })

  it('resposta vazia e resposta inválida viram falhas classificadas', async () => {
    const { path, a } = setup()
    const { provider, runtime } = simulatedRuntime()
    provider.queue('empty', 'invalid')
    await withApp(path, runtime, async (app) => {
      assert.equal((await postTurn(app, a, 'req-vazia-0001', 'Ação vazia.')).json().turn.errorCode, 'empty_response')
      assert.equal((await postTurn(app, a, 'req-invalida-01', 'Ação inválida.')).json().turn.errorCode, 'invalid_response')
    })
  })

  it('timeout: a rodada termina no prazo como falha de timeout, e a ação continua guardada', async () => {
    const { path, a } = setup()
    const { provider, runtime } = simulatedRuntime(80)
    provider.queue('timeout')
    await withApp(path, runtime, async (app) => {
      const started = Date.now()
      const reply = await postTurn(app, a, 'req-timeout-0001', 'Espero a resposta.')
      assert.ok(Date.now() - started < 3000, 'a espera respeita o tempo limite')
      assert.equal(reply.json().turn.errorCode, 'timeout')
      assert.equal(countMessages(path, a), 1)
    })
  })

  it('tentativas esgotadas: após o limite, nenhuma nova tentativa é aceita', async () => {
    const { path, a } = setup()
    const { provider, runtime } = simulatedRuntime()
    provider.queue('error', 'error', 'error')
    await withApp(path, runtime, async (app) => {
      const turn = (await postTurn(app, a, 'req-esgota-0001', 'Tento de novo.')).json().turn
      await app.inject({ method: 'POST', url: turnUrl(a, turn.id, '/retry') })
      await app.inject({ method: 'POST', url: turnUrl(a, turn.id, '/retry') })
      const exhausted = await app.inject({ method: 'POST', url: turnUrl(a, turn.id, '/retry') })
      assert.equal(exhausted.statusCode, 409)
      assert.equal(exhausted.json().code, 'turn_attempts_exhausted')
    })
  })

  it('cancelamento de uma rodada em andamento: a ação fica guardada e a rodada termina como cancelada', async () => {
    const { path, a } = setup()
    const { provider, runtime } = simulatedRuntime(10_000)
    provider.queue('timeout')
    await withApp(path, runtime, async (app) => {
      const pending = postTurn(app, a, 'req-cancel-0001', 'Ação que será cancelada.')
      let turnId: string | null = null
      for (let attempt = 0; attempt < 100 && turnId === null; attempt += 1) {
        const list = (await app.inject({ method: 'GET', url: startUrl(a) })).json()
        turnId = list.turns.find((turn: { status: string }) => turn.status === 'pending')?.id ?? null
        if (turnId === null) await new Promise((resolve) => setTimeout(resolve, 20))
      }
      assert.ok(turnId, 'a rodada apareceu como pendente')
      const cancel = await app.inject({ method: 'POST', url: turnUrl(a, turnId!, '/cancel') })
      assert.equal(cancel.statusCode, 200)
      const finished = await pending
      assert.equal(finished.json().turn.errorCode, 'cancelled')
      assert.equal(finished.json().turn.retryable, true)
      assert.equal(countMessages(path, a), 1)
    })
  })

  it('cancelar e repetir uma rodada abandonada (sem execução em curso) não duplica a ação', async () => {
    const { path, a } = setup()
    const { runtime } = simulatedRuntime()
    const db = openDatabase(path)
    const abandoned = insertTurnWithAction(db, a, { clientRequestId: 'req-abandon-0001', content: 'Ação interrompida.', providerKind: 'simulated', providerLabel: 't', contextSummary: {}, leaseId: 'lease-antigo' })
    db.close()
    if (abandoned.status !== 'created') throw new Error('turno não criado')
    await withApp(path, runtime, async (app) => {
      const cancelled = await app.inject({ method: 'POST', url: turnUrl(a, abandoned.turn.id, '/cancel') })
      assert.equal(cancelled.statusCode, 200)
      assert.equal(cancelled.json().turn.errorCode, 'cancelled')
      const retried = await app.inject({ method: 'POST', url: turnUrl(a, abandoned.turn.id, '/retry') })
      assert.equal(retried.statusCode, 201)
      assert.equal(retried.json().turn.status, 'completed')
      assert.equal(countMessages(path, a), 2)
    })
  })
})

describe('ciclo narrativo: limites, isolamento e estados do banco', () => {
  it('uma rodada por vez: enquanto uma está pendente, outra ação é recusada com 409', async () => {
    const { path, a } = setup()
    const { provider, runtime } = simulatedRuntime(10_000)
    provider.queue('timeout')
    await withApp(path, runtime, async (app) => {
      const first = postTurn(app, a, 'req-primeira-em-curso', 'Primeira ação.')
      await new Promise((resolve) => setTimeout(resolve, 30))
      const second = await postTurn(app, a, 'req-segunda-bloqueada', 'Segunda ação.')
      assert.equal(second.statusCode, 409)
      assert.equal(second.json().code, 'turn_in_progress')
      const cancelled = await app.inject({ method: 'GET', url: startUrl(a) })
      const turnId = cancelled.json().turns.find((turn: { status: string }) => turn.status === 'pending').id
      await app.inject({ method: 'POST', url: turnUrl(a, turnId, '/cancel') })
      await first
    })
  })

  // COMANDO 078-C: não existe teto de 60 mil caracteres. Um guia de 150 mil entra inteiro e a rodada segue normalmente.
  it('guia ativo de 150 mil caracteres não impede a rodada: o texto inteiro vai ao narrador', async () => {
    const { path, a } = setup()
    const { provider, runtime } = simulatedRuntime()
    const db = openDatabase(path)
    createGmGuide(db, a, { title: 'Guia enorme', description: '', content: 'z'.repeat(150_000), tags: [], enabled: true, origin: 'manual', sourceFileName: null })
    db.close()
    await withApp(path, runtime, async (app) => {
      const reply = await postTurn(app, a, 'req-sem-teto-01', 'Ação sem teto.')
      assert.equal(reply.statusCode, 201, reply.body)
      assert.equal(reply.json().turn.status, 'completed')
      assert.equal(provider.requests().length, 1, 'o narrador foi chamado')
      assert.ok(provider.requests()[0].userText.includes('z'.repeat(150_000)), 'o guia inteiro foi enviado')
    })
  })

  it('isolamento: os turnos da campanha A não aparecem na B e não podem ser repetidos por ela', async () => {
    const { path, a, b } = setup()
    const { runtime } = simulatedRuntime()
    await withApp(path, runtime, async (app) => {
      const turn = (await postTurn(app, a, 'req-isolado-0001', 'Ação da A.')).json().turn
      assert.equal((await app.inject({ method: 'GET', url: startUrl(b) })).json().turns.length, 0)
      const crossed = await app.inject({ method: 'POST', url: turnUrl(b, turn.id, '/retry') })
      assert.equal(crossed.statusCode, 404)
    })
  })

  it('banco sem a migração 0009: 503 com código próprio, e nada é criado', async () => {
    const { path, a } = setup(8)
    const { runtime } = simulatedRuntime()
    await withApp(path, runtime, async (app) => {
      const reply = await postTurn(app, a, 'req-sem-migracao', 'Ação.')
      assert.equal(reply.statusCode, 503)
      assert.equal(reply.json().code, 'narrative_turn_migration_pending')
    })
    const db = openDatabase(path)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'narrative_turns'").get() !== undefined, true)
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'narrative_turns'").get() as { n: number }).n, 0)
    db.close()
  })

  it('entrada inválida: identificador curto ou texto vazio recebem 400', async () => {
    const { path, a } = setup()
    const { runtime } = simulatedRuntime()
    await withApp(path, runtime, async (app) => {
      assert.equal((await postTurn(app, a, 'curto', 'Ação.')).statusCode, 400)
      assert.equal((await postTurn(app, a, 'req-vazio-0001', '   ')).statusCode, 400)
    })
  })

  it('integração Gemini escolhida sem credencial autorizada: recusada antes de gravar, sem conexão', async () => {
    const { path, a } = setup()
    let fetchCalls = 0
    const adapter = new GeminiNarratorAdapter({
      credentials: NOT_AUTHORIZED_CREDENTIALS,
      model: 'modelo-configurado',
      fetchImpl: (async () => {
        fetchCalls += 1
        return new Response('{}')
      }) as unknown as typeof fetch,
    })
    const runtime = createNarratorRuntime({ provider: adapter, integrationStatus: () => adapter.status() })
    await withApp(path, runtime, async (app) => {
      const reply = await postTurn(app, a, 'req-gemini-naoauth', 'Ação.')
      assert.equal(reply.statusCode, 409)
      assert.equal(reply.json().code, 'narrator_not_configured')
      assert.equal(countMessages(path, a), 0)
      assert.equal(fetchCalls, 0)
    })
  })

  it('o narrador simulado não abre conexão externa e o estado público não expõe segredos', async () => {
    const { path, a } = setup()
    const { runtime } = simulatedRuntime()
    const realFetch = globalThis.fetch
    let externalCalls = 0
    globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
      externalCalls += 1
      return realFetch(...args)
    }) as typeof fetch
    try {
      await withApp(path, runtime, async (app) => {
        await postTurn(app, a, 'req-sem-externo-01', 'Ação local.')
        const status = await app.inject({ method: 'GET', url: '/narrator/status' })
        assert.equal(status.statusCode, 200)
        assert.equal(status.json().provider.simulated, true)
        assert.equal(status.json().integration, null)
        assert.equal(JSON.stringify(status.json()).toLowerCase().includes('key'), false)
        assert.equal(externalCalls, 0)
      })
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('resposta com HTML malicioso é guardada como texto original; os ganchos de teste ficam desligados por padrão', async () => {
    const { path, a } = setup()
    const html = '<img src=x onerror="alert(1)"> **texto**'
    const provider: NarratorProvider = {
      kind: 'simulated',
      label: 'Narrador controlado (teste)',
      generateTurn: async (_request: NarratorRequest) => ({ ok: true, text: html, model: null }),
    }
    await withApp(path, createNarratorRuntime({ provider, timeoutMs: 2000 }), async (app) => {
      const reply = await postTurn(app, a, 'req-html-000001', 'Ação com saída maliciosa.')
      assert.equal(reply.json().responseMessage.content, html, 'o texto original é preservado')
      const hook = await app.inject({ method: 'GET', url: '/narrator/test/last-request' })
      assert.equal(hook.statusCode, 404, 'ganchos de teste desligados por padrão')
    })
  })
})

export type { SimulatedStep }
