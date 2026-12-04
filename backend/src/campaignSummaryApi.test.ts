// Testes HTTP das rotas do Campaign Summary. Usam app.inject e bancos temporários criados pela pasta protegida de testes.
import assert from 'node:assert/strict'
import { existsSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { after, describe, it } from 'node:test'
import { buildApp } from './app.js'
import { SUMMARY_BODY_LIMIT_BYTES, SUMMARY_MAX_CHARACTERS } from './campaignSummaryInput.js'
import { createCampaign } from './db/campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './db/connection.js'
import { runMigrations } from './db/migrations.js'
import { createTestSandbox } from './db/writeGuard.js'

const tempDir = createTestSandbox('realm-tabletop-summary-api-test-')
let counter = 0

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

const MSG_CONFLICT = 'Este Campaign Summary foi alterado em outra operação. Recarregue e tente novamente.'

function newPath(): string {
  counter += 1
  const path = join(tempDir, `api-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH, 'O teste nunca pode usar o banco principal')
  return path
}

// Banco temporário com migrações e uma campanha. Retorna o caminho e o id da campanha.
function setupFixture(): { path: string; campaignId: string } {
  const path = newPath()
  const db = openDatabase(path)
  runMigrations(db)
  const campaignId = createCampaign(db, { name: 'Campanha HTTP', description: null }).id
  db.close()
  return { path, campaignId }
}

function addCampaign(path: string, name: string): string {
  const db = openDatabase(path)
  const id = createCampaign(db, { name, description: null }).id
  db.close()
  return id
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

// Contagens lidas direto do banco temporário, depois que o servidor de teste foi fechado.
function directCounts(path: string, campaignId: string): { summaries: number; revisions: number } {
  const db = openDatabase(path)
  try {
    const summaries = (db.prepare('SELECT COUNT(*) AS n FROM campaign_summaries WHERE campaignId = ?').get(campaignId) as { n: number }).n
    const revisions = (db.prepare('SELECT COUNT(*) AS n FROM campaign_summary_revisions WHERE campaignId = ?').get(campaignId) as { n: number }).n
    return { summaries, revisions }
  } finally {
    db.close()
  }
}

// Markdown de teste com português e Unicode, com pelo menos `minChars` caracteres.
function longMarkdown(minChars: number): string {
  const paragraph =
    'Ação e reação: a guardiã Ísis cruzou a ponte de Vhal ao amanhecer, ouviu o sino da torre e anotou “não esqueça” no diário. ' +
    'Acentos: ç, ã, õ, é, ü, ß, İ, ı. Emojis: 🌙✨👩🏽‍🚀. Matemática: 𝒜𝔅ℂ.\n\n'
  const parts = ['# Campaign Summary de teste longo\n\n']
  let total = Array.from(parts[0]).length
  let index = 0
  while (total < minChars) {
    index += 1
    const block = `## Ato ${index}\n\n${paragraph}`
    parts.push(block)
    total += Array.from(block).length
  }
  parts.push(`\nFIM-DO-RESUMO-${index}\n`)
  return parts.join('')
}

describe('Campaign Summary (HTTP): leitura e primeira gravação', () => {
  it('campanha sem Summary: GET devolve summary null, sem erro', async () => {
    const { path, campaignId } = setupFixture()
    await withApp(path, async (app) => {
      const res = await app.inject({ method: 'GET', url: `/campaigns/${campaignId}/summary` })
      assert.equal(res.statusCode, 200)
      assert.deepEqual(res.json(), { summary: null })
    })
  })

  it('PUT cria a versão 1 (201); mesmo conteúdo não altera (200, changed false); conteúdo novo cria a versão 2', async () => {
    const { path, campaignId } = setupFixture()
    const url = `/campaigns/${campaignId}/summary`
    await withApp(path, async (app) => {
      const created = await app.inject({ method: 'PUT', url, payload: { content: 'Primeiro', expectedVersion: 0 } })
      assert.equal(created.statusCode, 201)
      assert.equal(created.json().changed, true)
      assert.equal(created.json().summary.version, 1)

      const same = await app.inject({ method: 'PUT', url, payload: { content: 'Primeiro', expectedVersion: 1 } })
      assert.equal(same.statusCode, 200)
      assert.equal(same.json().changed, false)
      assert.equal(same.json().summary.version, 1)

      const changed = await app.inject({ method: 'PUT', url, payload: { content: 'Segundo', expectedVersion: 1 } })
      assert.equal(changed.statusCode, 200)
      assert.equal(changed.json().changed, true)
      assert.equal(changed.json().summary.version, 2)
    })
    assert.deepEqual(directCounts(path, campaignId), { summaries: 1, revisions: 2 })
  })

  it('versão desatualizada devolve 409 com a versão atual e não altera o texto', async () => {
    const { path, campaignId } = setupFixture()
    const url = `/campaigns/${campaignId}/summary`
    await withApp(path, async (app) => {
      await app.inject({ method: 'PUT', url, payload: { content: 'Base', expectedVersion: 0 } })
      await app.inject({ method: 'PUT', url, payload: { content: 'Nova A', expectedVersion: 1 } })
      const stale = await app.inject({ method: 'PUT', url, payload: { content: 'Nova B', expectedVersion: 1 } })
      assert.equal(stale.statusCode, 409)
      assert.equal(stale.json().error, MSG_CONFLICT)
      assert.equal(stale.json().currentVersion, 2)

      const current = await app.inject({ method: 'GET', url })
      assert.equal(current.json().summary.content, 'Nova A')
    })
  })

  it('campanha inexistente devolve 404 em todas as rotas e não cria nada', async () => {
    const { path } = setupFixture()
    const ghost = randomUUID()
    await withApp(path, async (app) => {
      const base = `/campaigns/${ghost}/summary`
      const get = await app.inject({ method: 'GET', url: base })
      const put = await app.inject({ method: 'PUT', url: base, payload: { content: 'Fantasma', expectedVersion: 0 } })
      const list = await app.inject({ method: 'GET', url: `${base}/revisions` })
      const one = await app.inject({ method: 'GET', url: `${base}/revisions/1` })
      const restore = await app.inject({
        method: 'POST',
        url: `${base}/restore`,
        payload: { sourceVersion: 1, expectedVersion: 0 },
      })
      assert.deepEqual([get.statusCode, put.statusCode, list.statusCode, one.statusCode, restore.statusCode], [404, 404, 404, 404, 404])
    })
    assert.deepEqual(directCounts(path, ghost), { summaries: 0, revisions: 0 })
  })

  it('identificador de campanha inválido devolve 400', async () => {
    const { path } = setupFixture()
    await withApp(path, async (app) => {
      const res = await app.inject({ method: 'GET', url: '/campaigns/nao-e-um-id/summary' })
      assert.equal(res.statusCode, 400)
      assert.equal(res.json().error, 'Identificador de campanha inválido.')
    })
  })

  it('corpo inválido devolve 400 com mensagem curta', async () => {
    const { path, campaignId } = setupFixture()
    const url = `/campaigns/${campaignId}/summary`
    await withApp(path, async (app) => {
      const wrongType = await app.inject({ method: 'PUT', url, payload: { content: 1, expectedVersion: 0 } })
      assert.equal(wrongType.statusCode, 400)
      assert.equal(wrongType.json().error, 'O conteúdo deve ser um texto.')

      const extra = await app.inject({ method: 'PUT', url, payload: { content: 'x', expectedVersion: 0, title: 'x' } })
      assert.equal(extra.json().error, 'Campo não permitido: title.')

      const control = await app.inject({ method: 'PUT', url, payload: { content: 'a\u0007b', expectedVersion: 0 } })
      assert.equal(control.statusCode, 400)

      const lone = await app.inject({
        method: 'PUT',
        url,
        headers: { 'content-type': 'application/json' },
        payload: '{"content":"\\ud800","expectedVersion":0}',
      })
      assert.equal(lone.statusCode, 400)
      assert.equal(lone.json().error, 'O conteúdo contém caracteres Unicode inválidos.')

      const malformed = await app.inject({
        method: 'PUT',
        url,
        headers: { 'content-type': 'application/json' },
        payload: '{"content":',
      })
      assert.equal(malformed.statusCode, 400)
    })
    assert.deepEqual(directCounts(path, campaignId), { summaries: 0, revisions: 0 })
  })
})

describe('Campaign Summary (HTTP): texto grande, limites e isolamento', () => {
  it('texto de 150 mil caracteres, em Unicode, volta idêntico pela API (limite atual de 160 mil)', async () => {
    const { path, campaignId } = setupFixture()
    const url = `/campaigns/${campaignId}/summary`
    const content = longMarkdown(150_000)
    assert.ok(Array.from(content).length >= 150_000)
    await withApp(path, async (app) => {
      const created = await app.inject({ method: 'PUT', url, payload: { content, expectedVersion: 0 } })
      assert.equal(created.statusCode, 201)

      const current = await app.inject({ method: 'GET', url })
      assert.ok(current.json().summary.content === content, 'o Summary atual deve voltar idêntico')

      const revision = await app.inject({ method: 'GET', url: `${url}/revisions/1` })
      assert.ok(revision.json().revision.content === content, 'a revisão deve voltar idêntica')
    })
  })

  it('texto exatamente no limite técnico é aceito; um caractere a mais devolve 400 com o limite', async () => {
    const { path, campaignId } = setupFixture()
    const url = `/campaigns/${campaignId}/summary`
    await withApp(path, async (app) => {
      const atLimit = await app.inject({
        method: 'PUT',
        url,
        payload: { content: 'a'.repeat(SUMMARY_MAX_CHARACTERS), expectedVersion: 0 },
      })
      assert.equal(atLimit.statusCode, 201)

      const overLimit = await app.inject({
        method: 'PUT',
        url,
        payload: { content: 'a'.repeat(SUMMARY_MAX_CHARACTERS + 1), expectedVersion: 1 },
      })
      assert.equal(overLimit.statusCode, 400)
      assert.ok(overLimit.json().error.includes(String(SUMMARY_MAX_CHARACTERS)))
    })
  })

  it('corpo acima do limite de Summary devolve 413; o limite global das outras rotas continua em 1 MiB', async () => {
    const { path, campaignId } = setupFixture()
    await withApp(path, async (app) => {
      const summary = await app.inject({
        method: 'PUT',
        url: `/campaigns/${campaignId}/summary`,
        payload: { content: 'a'.repeat(SUMMARY_BODY_LIMIT_BYTES), expectedVersion: 0 },
      })
      assert.equal(summary.statusCode, 413)
      assert.equal(summary.json().error, 'Corpo da requisição grande demais.')

      const globalRoute = await app.inject({
        method: 'POST',
        url: '/campaigns',
        payload: { name: 'x'.repeat(2 * 1024 * 1024) },
      })
      assert.equal(globalRoute.statusCode, 413, 'a rota de campanhas continua com o limite global')
    })
  })

  it('o Summary de uma campanha não aparece em outra', async () => {
    const { path, campaignId } = setupFixture()
    const other = addCampaign(path, 'Outra campanha')
    await withApp(path, async (app) => {
      await app.inject({ method: 'PUT', url: `/campaigns/${campaignId}/summary`, payload: { content: 'Só desta', expectedVersion: 0 } })
      const otherSummary = await app.inject({ method: 'GET', url: `/campaigns/${other}/summary` })
      const otherHistory = await app.inject({ method: 'GET', url: `/campaigns/${other}/summary/revisions` })
      assert.deepEqual(otherSummary.json(), { summary: null })
      assert.deepEqual(otherHistory.json(), { revisions: [] })
    })
  })

  it('sem arquivo de banco, as rotas de Summary respondem 503 e nada é criado', async () => {
    const path = newPath()
    const campaignId = randomUUID()
    await withApp(path, async (app) => {
      const read = await app.inject({ method: 'GET', url: `/campaigns/${campaignId}/summary` })
      const write = await app.inject({ method: 'PUT', url: `/campaigns/${campaignId}/summary`, payload: { content: 'x', expectedVersion: 0 } })
      assert.equal(read.statusCode, 503)
      assert.equal(write.statusCode, 503)
    })
    assert.equal(existsSync(path), false, 'nenhum banco deve ser criado pela leitura ou pela gravação')
  })
})

describe('Campaign Summary (HTTP): histórico e restauração', () => {
  it('histórico lista só metadados; versão específica traz o conteúdo; inexistente 404; inválida 400', async () => {
    const { path, campaignId } = setupFixture()
    const url = `/campaigns/${campaignId}/summary`
    await withApp(path, async (app) => {
      await app.inject({ method: 'PUT', url, payload: { content: 'Um', expectedVersion: 0 } })
      await app.inject({ method: 'PUT', url, payload: { content: 'Dois', expectedVersion: 1 } })

      const list = await app.inject({ method: 'GET', url: `${url}/revisions` })
      const revisions = list.json().revisions as Record<string, unknown>[]
      assert.deepEqual(
        revisions.map((r) => r.version),
        [2, 1],
      )
      assert.ok(revisions.every((r) => !('content' in r)), 'a lista não deve trazer o conteúdo')

      const one = await app.inject({ method: 'GET', url: `${url}/revisions/1` })
      assert.equal(one.json().revision.content, 'Um')

      const missing = await app.inject({ method: 'GET', url: `${url}/revisions/9` })
      assert.equal(missing.statusCode, 404)

      for (const bad of ['0', '01', 'abc']) {
        const invalid = await app.inject({ method: 'GET', url: `${url}/revisions/${bad}` })
        assert.equal(invalid.statusCode, 400, `versão ${bad} deveria ser recusada`)
      }
    })
  })

  it('restauração cria nova versão (200, changed true) e mantém as anteriores', async () => {
    const { path, campaignId } = setupFixture()
    const url = `/campaigns/${campaignId}/summary`
    await withApp(path, async (app) => {
      await app.inject({ method: 'PUT', url, payload: { content: 'Um', expectedVersion: 0 } })
      await app.inject({ method: 'PUT', url, payload: { content: 'Dois', expectedVersion: 1 } })
      const restored = await app.inject({
        method: 'POST',
        url: `${url}/restore`,
        payload: { sourceVersion: 1, expectedVersion: 2 },
      })
      assert.equal(restored.statusCode, 200)
      assert.equal(restored.json().changed, true)
      assert.equal(restored.json().restoredFromVersion, 1)
      assert.equal(restored.json().summary.version, 3)
      assert.equal(restored.json().summary.content, 'Um')

      const history = await app.inject({ method: 'GET', url: `${url}/revisions` })
      const revisions = history.json().revisions as { version: number; origin: string }[]
      assert.deepEqual(
        revisions.map((r) => [r.version, r.origin]),
        [
          [3, 'restore'],
          [2, 'manual'],
          [1, 'manual'],
        ],
      )
    })
    assert.deepEqual(directCounts(path, campaignId), { summaries: 1, revisions: 3 })
  })

  it('restaurar o texto que já está atual devolve 200 com changed false', async () => {
    const { path, campaignId } = setupFixture()
    const url = `/campaigns/${campaignId}/summary`
    await withApp(path, async (app) => {
      await app.inject({ method: 'PUT', url, payload: { content: 'Único', expectedVersion: 0 } })
      const res = await app.inject({ method: 'POST', url: `${url}/restore`, payload: { sourceVersion: 1, expectedVersion: 1 } })
      assert.equal(res.statusCode, 200)
      assert.equal(res.json().changed, false)
      assert.equal(res.json().summary.version, 1)
    })
  })

  it('restauração com versão desatualizada devolve 409; revisão inexistente 404; corpo inválido 400', async () => {
    const { path, campaignId } = setupFixture()
    const url = `/campaigns/${campaignId}/summary`
    await withApp(path, async (app) => {
      await app.inject({ method: 'PUT', url, payload: { content: 'Um', expectedVersion: 0 } })
      await app.inject({ method: 'PUT', url, payload: { content: 'Dois', expectedVersion: 1 } })

      const stale = await app.inject({ method: 'POST', url: `${url}/restore`, payload: { sourceVersion: 1, expectedVersion: 1 } })
      assert.equal(stale.statusCode, 409)
      assert.equal(stale.json().currentVersion, 2)

      const missing = await app.inject({ method: 'POST', url: `${url}/restore`, payload: { sourceVersion: 9, expectedVersion: 2 } })
      assert.equal(missing.statusCode, 404)

      const zero = await app.inject({ method: 'POST', url: `${url}/restore`, payload: { sourceVersion: 0, expectedVersion: 2 } })
      assert.equal(zero.statusCode, 400)

      const extra = await app.inject({
        method: 'POST',
        url: `${url}/restore`,
        payload: { sourceVersion: 1, expectedVersion: 2, content: 'x' },
      })
      assert.equal(extra.statusCode, 400)
    })
    assert.deepEqual(directCounts(path, campaignId), { summaries: 1, revisions: 2 })
  })
})

describe('Campaign Summary (HTTP): falhas e exclusão', () => {
  it('falha interna ao gravar devolve 500 genérico, sem detalhes do banco, e não deixa Summary parcial', async () => {
    const { path, campaignId } = setupFixture()
    const db = openDatabase(path)
    db.exec(
      "CREATE TRIGGER falha_api BEFORE INSERT ON campaign_summary_revisions BEGIN SELECT RAISE(ABORT, 'falha simulada interna'); END;",
    )
    db.close()
    const url = `/campaigns/${campaignId}/summary`
    await withApp(path, async (app) => {
      const res = await app.inject({ method: 'PUT', url, payload: { content: 'Tentativa', expectedVersion: 0 } })
      assert.equal(res.statusCode, 500)
      assert.equal(res.json().error, 'Erro interno ao salvar o Campaign Summary.')
      assert.equal(res.body.includes('falha simulada'), false)
      assert.equal(res.body.includes('campaign_summary'), false)

      const after = await app.inject({ method: 'GET', url })
      assert.deepEqual(after.json(), { summary: null })
    })
  })

  it('excluir a campanha remove o Summary e o histórico dela', async () => {
    const { path, campaignId } = setupFixture()
    await withApp(path, async (app) => {
      const put = await app.inject({
        method: 'PUT',
        url: `/campaigns/${campaignId}/summary`,
        payload: { content: 'Resumo a excluir', expectedVersion: 0 },
      })
      assert.equal(put.statusCode, 201)
      const deleted = await app.inject({ method: 'DELETE', url: `/campaigns/${campaignId}` })
      assert.equal(deleted.statusCode, 204)
      const after = await app.inject({ method: 'GET', url: `/campaigns/${campaignId}/summary` })
      assert.equal(after.statusCode, 404)
    })
    assert.deepEqual(directCounts(path, campaignId), { summaries: 0, revisions: 0 })
  })
})
