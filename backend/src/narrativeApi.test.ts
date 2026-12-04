// Testes HTTP do histórico narrativo com app.inject e bancos temporários criados pela pasta protegida de testes.
import assert from 'node:assert/strict'
import { existsSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { after, describe, it } from 'node:test'
import { buildApp } from './app.js'
import { createCampaign } from './db/campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './db/connection.js'
import { migrations, runMigrations } from './db/migrations.js'
import { createNarrativeMessage, NARRATIVE_SUMMARY_ROUND_INTERVAL } from './db/narrativeRepository.js'
import { createTestSandbox } from './db/writeGuard.js'
import { NARRATIVE_BODY_LIMIT_BYTES } from './narrativeInput.js'

const tempDir = createTestSandbox('realm-tabletop-narrative-api-test-')
let counter = 0

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

function newPath(): string {
  counter += 1
  const path = join(tempDir, `api-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH, 'O teste nunca pode usar o banco principal')
  return path
}

function setupFixture(): { path: string; campaignId: string } {
  const path = newPath()
  const db = openDatabase(path)
  runMigrations(db)
  const campaignId = createCampaign(db, { name: 'Campanha narrativa HTTP', description: null }).id
  db.close()
  return { path, campaignId }
}

async function withApp<T>(path: string, run: (app: FastifyInstance) => Promise<T>): Promise<T> {
  const app = buildApp({ databasePath: path, logger: false })
  await app.ready()
  try {
    return await run(app)
  } finally {
    await app.close()
  }
}

const base = (campaignId: string) => `/campaigns/${campaignId}/narrative`

describe('histórico narrativo (HTTP): criação, leitura e erros', () => {
  it('registra jogador e narrador, lê a mensagem e lista em ordem', async () => {
    const { path, campaignId } = setupFixture()
    await withApp(path, async (app) => {
      const player = await app.inject({ method: 'POST', url: `${base(campaignId)}/messages`, payload: { role: 'player', kind: 'action', content: 'Abro a porta.' } })
      assert.equal(player.statusCode, 201)
      const playerId = player.json().message.id as string
      assert.equal(player.json().message.sequence, 1)
      const gm = await app.inject({ method: 'POST', url: `${base(campaignId)}/messages`, payload: { role: 'gm', kind: 'narration', content: 'Ela range.', replyToId: playerId } })
      assert.equal(gm.statusCode, 201)
      const one = await app.inject({ method: 'GET', url: `${base(campaignId)}/messages/${playerId}` })
      assert.equal(one.statusCode, 200)
      assert.equal(one.json().currentContent, 'Abro a porta.')
      const list = await app.inject({ method: 'GET', url: `${base(campaignId)}/messages` })
      assert.deepEqual(list.json().messages.map((m: { sequence: number }) => m.sequence), [1, 2])
      assert.equal(list.json().hasMore, false)
    })
  })

  it('valida entrada: papel, tipo, texto vazio, campo desconhecido e JSON malformado devolvem 400', async () => {
    const { path, campaignId } = setupFixture()
    await withApp(path, async (app) => {
      const url = `${base(campaignId)}/messages`
      assert.equal((await app.inject({ method: 'POST', url, payload: { role: 'mestre', kind: 'action', content: 'x' } })).statusCode, 400)
      assert.equal((await app.inject({ method: 'POST', url, payload: { role: 'player', kind: 'action', content: '   ' } })).statusCode, 400)
      assert.equal((await app.inject({ method: 'POST', url, payload: { role: 'player', kind: 'action', content: 'x', campo: 1 } })).statusCode, 400)
      const malformed = await app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json' }, payload: '{"role":' })
      assert.equal(malformed.statusCode, 400)
      assert.equal((await app.inject({ method: 'GET', url: `/campaigns/nao-e-um-id/narrative/messages` })).statusCode, 400)
    })
  })

  it('resposta a jogador inexistente, a narrador ou a outra campanha é recusada com o código certo', async () => {
    const { path, campaignId } = setupFixture()
    const other = await (async () => {
      const db = openDatabase(path)
      const id = createCampaign(db, { name: 'Outra', description: null }).id
      db.close()
      return id
    })()
    await withApp(path, async (app) => {
      const url = `${base(campaignId)}/messages`
      const player = (await app.inject({ method: 'POST', url, payload: { role: 'player', kind: 'action', content: 'ação' } })).json().message.id as string
      const gm = (await app.inject({ method: 'POST', url, payload: { role: 'gm', kind: 'narration', content: 'narração' } })).json().message.id as string
      const missing = await app.inject({ method: 'POST', url, payload: { role: 'gm', kind: 'narration', content: 'x', replyToId: randomUUID() } })
      assert.equal(missing.statusCode, 404)
      const toGm = await app.inject({ method: 'POST', url, payload: { role: 'gm', kind: 'narration', content: 'x', replyToId: gm } })
      assert.equal(toGm.statusCode, 400)
      const crossCampaign = await app.inject({ method: 'POST', url: `${base(other)}/messages`, payload: { role: 'gm', kind: 'narration', content: 'x', replyToId: player } })
      assert.equal(crossCampaign.statusCode, 404)
      const readCross = await app.inject({ method: 'GET', url: `${base(other)}/messages/${player}` })
      assert.equal(readCross.statusCode, 404)
    })
  })

  it('campanha inexistente devolve 404 em todas as rotas', async () => {
    const { path } = setupFixture()
    const ghost = randomUUID()
    await withApp(path, async (app) => {
      const responses = [
        await app.inject({ method: 'POST', url: `${base(ghost)}/messages`, payload: { role: 'player', kind: 'action', content: 'x' } }),
        await app.inject({ method: 'GET', url: `${base(ghost)}/messages` }),
        await app.inject({ method: 'GET', url: `${base(ghost)}/messages/${randomUUID()}` }),
        await app.inject({ method: 'GET', url: `${base(ghost)}/rounds` }),
      ]
      assert.deepEqual(responses.map((r) => r.statusCode), [404, 404, 404, 404])
    })
  })

  it('sem arquivo de banco responde 503 e nada é criado', async () => {
    const path = newPath()
    await withApp(path, async (app) => {
      const res = await app.inject({ method: 'GET', url: `${base(randomUUID())}/messages` })
      assert.equal(res.statusCode, 503)
    })
    assert.equal(existsSync(path), false)
  })

  it('banco sem a migração 0005 responde 503 com a mensagem da migração pendente, sem alterar o banco', async () => {
    const path = newPath()
    const db = openDatabase(path)
    runMigrations(db, migrations.filter((m) => m.version <= 4))
    const campaignId = createCampaign(db, { name: 'Antiga', description: null }).id
    db.close()
    await withApp(path, async (app) => {
      const res = await app.inject({ method: 'POST', url: `${base(campaignId)}/messages`, payload: { role: 'player', kind: 'action', content: 'x' } })
      assert.equal(res.statusCode, 503)
      assert.match(res.json().error, /migração 0005 pendente/)
    })
    const check = openDatabase(path)
    const tables = check.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'narrative_messages'").get() as { n: number }
    check.close()
    assert.equal(Number(tables.n), 0)
  })

  it('falha interna ao gravar devolve 500 genérico, sem detalhes do banco', async () => {
    const { path, campaignId } = setupFixture()
    const db = openDatabase(path)
    db.exec("CREATE TRIGGER falha_api_narrativa BEFORE INSERT ON narrative_messages BEGIN SELECT RAISE(ABORT, 'falha simulada interna'); END;")
    db.close()
    await withApp(path, async (app) => {
      const res = await app.inject({ method: 'POST', url: `${base(campaignId)}/messages`, payload: { role: 'player', kind: 'action', content: 'x' } })
      assert.equal(res.statusCode, 500)
      assert.equal(res.json().error, 'Erro interno ao gravar no histórico narrativo.')
      assert.equal(res.body.includes('falha simulada'), false)
      assert.equal(res.body.includes('narrative_messages'), false)
    })
  })
})

describe('histórico narrativo (HTTP): paginação, edição, regeneração e contagem', () => {
  it('pagina 1200 mensagens por cursor sem perder nenhuma, com limite máximo de 500', async () => {
    const { path, campaignId } = setupFixture()
    const db = openDatabase(path)
    for (let i = 1; i <= 1200; i += 1) {
      const r = createNarrativeMessage(db, campaignId, { role: 'player', kind: 'action', authorName: null, content: `m${i}`, replyToId: null, regeneratesId: null })
      if (r.status !== 'created') throw new Error('falha ao semear')
    }
    db.close()
    await withApp(path, async (app) => {
      const seen: number[] = []
      let after = 0
      let pages = 0
      for (;;) {
        const res = await app.inject({ method: 'GET', url: `${base(campaignId)}/messages?afterSequence=${after}&limit=500` })
        assert.equal(res.statusCode, 200)
        pages += 1
        seen.push(...res.json().messages.map((m: { sequence: number }) => m.sequence))
        if (!res.json().hasMore) break
        after = res.json().nextAfterSequence
      }
      assert.equal(pages, 3)
      assert.equal(seen.length, 1200)
      assert.deepEqual(seen, Array.from({ length: 1200 }, (_, i) => i + 1))
      assert.equal((await app.inject({ method: 'GET', url: `${base(campaignId)}/messages?limit=501` })).statusCode, 400)
      assert.equal((await app.inject({ method: 'GET', url: `${base(campaignId)}/messages?afterSequence=abc` })).statusCode, 400)
    })
  })

  it('edita com expectedEditCount: 201 na primeira edição, 409 em edição concorrente, 200 quando o texto é igual', async () => {
    const { path, campaignId } = setupFixture()
    await withApp(path, async (app) => {
      const id = (await app.inject({ method: 'POST', url: `${base(campaignId)}/messages`, payload: { role: 'player', kind: 'action', content: 'original' } })).json().message.id as string
      const edits = `${base(campaignId)}/messages/${id}/edits`
      const first = await app.inject({ method: 'POST', url: edits, payload: { content: 'editada', expectedEditCount: 0 } })
      assert.equal(first.statusCode, 201)
      assert.equal(first.json().revision.editNumber, 1)
      const stale = await app.inject({ method: 'POST', url: edits, payload: { content: 'outra', expectedEditCount: 0 } })
      assert.equal(stale.statusCode, 409)
      assert.equal(stale.json().currentEditCount, 1)
      const same = await app.inject({ method: 'POST', url: edits, payload: { content: 'editada', expectedEditCount: 1 } })
      assert.equal(same.statusCode, 200)
      assert.equal(same.json().changed, false)
      const detail = await app.inject({ method: 'GET', url: `${base(campaignId)}/messages/${id}` })
      assert.equal(detail.json().message.content, 'original', 'o texto original não muda')
      assert.equal(detail.json().currentContent, 'editada')
      assert.equal(detail.json().editCount, 1)
    })
  })

  it('regeneração substitui a resposta sem nova rodada; resposta substituída não aceita nova regeneração', async () => {
    const { path, campaignId } = setupFixture()
    await withApp(path, async (app) => {
      const url = `${base(campaignId)}/messages`
      const p = (await app.inject({ method: 'POST', url, payload: { role: 'player', kind: 'action', content: 'ação' } })).json().message.id as string
      const r1 = (await app.inject({ method: 'POST', url, payload: { role: 'gm', kind: 'narration', content: 'resposta 1', replyToId: p } })).json().message.id as string
      const second = await app.inject({ method: 'POST', url, payload: { role: 'gm', kind: 'narration', content: 'sem regenerar', replyToId: p } })
      assert.equal(second.statusCode, 409)
      assert.equal(second.json().activeMessageId, r1)
      const r2 = await app.inject({ method: 'POST', url, payload: { role: 'gm', kind: 'narration', content: 'resposta 2', replyToId: p, regeneratesId: r1 } })
      assert.equal(r2.statusCode, 201)
      const r2Id = r2.json().message.id as string
      const again = await app.inject({ method: 'POST', url, payload: { role: 'gm', kind: 'narration', content: 'resposta 3', replyToId: p, regeneratesId: r1 } })
      assert.equal(again.statusCode, 409)
      assert.equal(again.json().currentActiveId, r2Id)
      const rounds = await app.inject({ method: 'GET', url: `${base(campaignId)}/rounds` })
      assert.deepEqual(rounds.json(), { completedRounds: 1, summaryIntervalRounds: NARRATIVE_SUMMARY_ROUND_INTERVAL })
    })
  })

  it('contagem de rodadas via HTTP: mensagens isoladas não contam; cada resposta ativa conta uma vez', async () => {
    const { path, campaignId } = setupFixture()
    await withApp(path, async (app) => {
      const url = `${base(campaignId)}/messages`
      await app.inject({ method: 'POST', url, payload: { role: 'player', kind: 'action', content: 'solto' } })
      await app.inject({ method: 'POST', url, payload: { role: 'gm', kind: 'narration', content: 'abertura' } })
      const p = (await app.inject({ method: 'POST', url, payload: { role: 'player', kind: 'action', content: 'ação' } })).json().message.id as string
      await app.inject({ method: 'POST', url, payload: { role: 'gm', kind: 'narration', content: 'resposta', replyToId: p } })
      const rounds = await app.inject({ method: 'GET', url: `${base(campaignId)}/rounds` })
      assert.equal(rounds.json().completedRounds, 1)
    })
  })

  it('corpo acima do limite de transporte devolve 413; as rotas globais mantêm o limite de 1 MiB', async () => {
    const { path, campaignId } = setupFixture()
    await withApp(path, async (app) => {
      const tooBig = await app.inject({
        method: 'POST',
        url: `${base(campaignId)}/messages`,
        payload: { role: 'player', kind: 'action', content: 'a'.repeat(NARRATIVE_BODY_LIMIT_BYTES) },
      })
      assert.equal(tooBig.statusCode, 413)
      const globalRoute = await app.inject({ method: 'POST', url: '/campaigns', payload: { name: 'x'.repeat(2 * 1024 * 1024) } })
      assert.equal(globalRoute.statusCode, 413)
    })
  })

  it('texto de 300 mil caracteres ou mais volta idêntico pela API', async () => {
    const { path, campaignId } = setupFixture()
    const content = 'Ação 🌙 linha de teste, acentos ç ã õ.\n'.repeat(8000)
    await withApp(path, async (app) => {
      const created = await app.inject({ method: 'POST', url: `${base(campaignId)}/messages`, payload: { role: 'gm', kind: 'narration', content } })
      assert.equal(created.statusCode, 201)
      const id = created.json().message.id as string
      const back = await app.inject({ method: 'GET', url: `${base(campaignId)}/messages/${id}` })
      assert.ok(back.json().message.content === content, 'o texto volta idêntico')
    })
  })
})

describe('histórico narrativo (HTTP): posições da lista e código da migração pendente', () => {
  it('latest, beforeSequence e afterSequence cobrem a campanha sem lacunas e expõem os cursores', async () => {
    const { path, campaignId } = setupFixture()
    const db = openDatabase(path)
    for (let i = 1; i <= 55; i += 1) {
      const r = createNarrativeMessage(db, campaignId, { role: 'player', kind: 'action', authorName: null, content: `m${i}`, replyToId: null, regeneratesId: null })
      if (r.status !== 'created') throw new Error('falha ao semear')
    }
    db.close()
    await withApp(path, async (app) => {
      const url = base(campaignId) + '/messages'
      const latest = await app.inject({ method: 'GET', url: url + '?latest=true&limit=20' })
      assert.equal(latest.statusCode, 200)
      const body = latest.json()
      assert.deepEqual(body.messages.map((m: { sequence: number }) => m.sequence), Array.from({ length: 20 }, (_, i) => i + 36))
      assert.equal(body.hasMore, false)
      assert.equal(body.hasMoreBefore, true)
      assert.equal(body.nextBeforeSequence, 36)
      assert.equal(body.latestSequence, 55)
      assert.equal(body.pageLimit, 20)
      const seen: number[] = body.messages.map((m: { sequence: number }) => m.sequence)
      let cursor: number | null = body.nextBeforeSequence
      while (cursor !== null) {
        const page = await app.inject({ method: 'GET', url: url + '?beforeSequence=' + cursor + '&limit=20' })
        assert.equal(page.statusCode, 200)
        seen.unshift(...page.json().messages.map((m: { sequence: number }) => m.sequence))
        cursor = page.json().nextBeforeSequence
      }
      assert.deepEqual(seen, Array.from({ length: 55 }, (_, i) => i + 1))
      const start = await app.inject({ method: 'GET', url: url + '?limit=100' })
      assert.equal(start.json().messages.length, 55)
      assert.equal(start.json().hasMoreBefore, false)
    })
  })

  it('combinar posições, valores inválidos e latest diferente de true devolvem 400', async () => {
    const { path, campaignId } = setupFixture()
    await withApp(path, async (app) => {
      const url = base(campaignId) + '/messages'
      assert.equal((await app.inject({ method: 'GET', url: url + '?latest=true&beforeSequence=5' })).statusCode, 400)
      assert.equal((await app.inject({ method: 'GET', url: url + '?afterSequence=1&latest=true' })).statusCode, 400)
      assert.equal((await app.inject({ method: 'GET', url: url + '?beforeSequence=0' })).statusCode, 400)
      assert.equal((await app.inject({ method: 'GET', url: url + '?latest=false' })).statusCode, 400)
    })
  })

  it('banco sem a migração 0005: 503 com o código narrative_migration_pending', async () => {
    const path = newPath()
    const db = openDatabase(path)
    runMigrations(db, migrations.filter((m) => m.version <= 4))
    const campaignId = createCampaign(db, { name: 'Sem migração', description: null }).id
    db.close()
    await withApp(path, async (app) => {
      const res = await app.inject({ method: 'GET', url: base(campaignId) + '/messages?latest=true' })
      assert.equal(res.statusCode, 503)
      assert.equal(res.json().code, 'narrative_migration_pending')
    })
  })
})
