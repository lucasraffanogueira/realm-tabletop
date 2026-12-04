import { createTestSandbox } from './db/writeGuard.js'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { buildApp } from './app.js'
import { MAIN_DATABASE_PATH, openDatabase } from './db/connection.js'
import { runMigrations } from './db/migrations.js'

// Todos os testes usam bancos temporários em uma pasta do sistema, nunca o banco principal.
const tempDir = createTestSandbox('realm-tabletop-api-test-')
let counter = 0

function newTempDbPath(): string {
  counter += 1
  const path = join(tempDir, `api-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH, 'O teste nunca pode usar o banco principal')
  return path
}

interface SeedRow {
  id: string
  name: string
  description: string | null
  createdAt: string
  updatedAt: string
}

function seed(path: string, rows: SeedRow[]): void {
  const db = openDatabase(path)
  runMigrations(db)
  const stmt = db.prepare(
    'INSERT INTO campaigns (id, name, description, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)',
  )
  for (const row of rows) {
    stmt.run(row.id, row.name, row.description, row.createdAt, row.updatedAt)
  }
  db.close()
}

function freshDb(): string {
  const path = newTempDbPath()
  seed(path, [])
  return path
}

function countCampaigns(path: string): number {
  const db = openDatabase(path)
  const n = (db.prepare('SELECT COUNT(*) AS n FROM campaigns').get() as { n: number }).n
  db.close()
  return n
}

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

describe('API: GET /health', () => {
  it('continua respondendo ok', async () => {
    const app = buildApp({ databasePath: freshDb(), logger: false })
    const res = await app.inject({ method: 'GET', url: '/health' })
    await app.close()
    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.json(), { status: 'ok', name: 'realm-tabletop' })
  })
})

describe('API: GET /campaigns', () => {
  it('banco sem campanhas retorna lista vazia', async () => {
    const app = buildApp({ databasePath: freshDb(), logger: false })
    const res = await app.inject({ method: 'GET', url: '/campaigns' })
    await app.close()
    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.json(), { campaigns: [] })
  })

  it('retorna as campanhas da mais recentemente atualizada para a mais antiga', async () => {
    const path = newTempDbPath()
    seed(path, [
      { id: 'a', name: 'Antiga', description: 'Primeira', createdAt: '2026-01-01T10:00:00.000Z', updatedAt: '2026-01-01T10:00:00.000Z' },
      { id: 'b', name: 'Mais recente', description: 'Segunda', createdAt: '2026-02-01T10:00:00.000Z', updatedAt: '2026-03-01T10:00:00.000Z' },
      { id: 'c', name: 'Meio', description: null, createdAt: '2026-01-15T10:00:00.000Z', updatedAt: '2026-02-01T10:00:00.000Z' },
    ])
    const app = buildApp({ databasePath: path, logger: false })
    const res = await app.inject({ method: 'GET', url: '/campaigns' })
    await app.close()
    const body = res.json() as { campaigns: Record<string, unknown>[] }
    assert.equal(res.statusCode, 200)
    assert.deepEqual(body.campaigns.map((c) => c.id), ['b', 'c', 'a'])
    for (const campaign of body.campaigns) {
      assert.deepEqual(Object.keys(campaign).sort(), ['createdAt', 'description', 'id', 'name', 'updatedAt'])
    }
  })

  it('banco inexistente responde 503 sem expor caminho e sem criar o arquivo', async () => {
    const missing = join(tempDir, 'nao-existe.sqlite')
    const app = buildApp({ databasePath: missing, logger: false })
    const res = await app.inject({ method: 'GET', url: '/campaigns' })
    await app.close()
    assert.equal(res.statusCode, 503)
    assert.deepEqual(res.json(), { error: 'Banco de dados indisponível no momento.' })
    assert.ok(!res.body.includes(tempDir))
    assert.ok(!existsSync(missing))
  })

  it('erro interno responde 500 genérico, sem citar tabelas ou caminhos', async () => {
    const path = newTempDbPath()
    openDatabase(path).close() // arquivo existe, mas sem a tabela campaigns
    const app = buildApp({ databasePath: path, logger: false })
    const res = await app.inject({ method: 'GET', url: '/campaigns' })
    await app.close()
    assert.equal(res.statusCode, 500)
    assert.deepEqual(res.json(), { error: 'Erro interno ao consultar campanhas.' })
    assert.ok(!res.body.includes('campaigns'))
    assert.ok(!res.body.includes(tempDir))
  })
})

describe('API: POST /campaigns', () => {
  it('cria campanha válida e responde 201 com os cinco campos', async () => {
    const path = freshDb()
    const app = buildApp({ databasePath: path, logger: false })
    const res = await app.inject({
      method: 'POST',
      url: '/campaigns',
      payload: { name: '  A Coroa de Cinzas  ', description: 'Uma campanha de teste' },
    })
    await app.close()

    assert.equal(res.statusCode, 201)
    const { campaign } = res.json() as { campaign: Record<string, unknown> }
    assert.deepEqual(Object.keys(campaign).sort(), ['createdAt', 'description', 'id', 'name', 'updatedAt'])
    assert.match(String(campaign.id), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    assert.equal(campaign.name, 'A Coroa de Cinzas')
    assert.equal(campaign.description, 'Uma campanha de teste')
    assert.equal(campaign.createdAt, campaign.updatedAt)
    assert.match(String(campaign.createdAt), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    assert.equal(countCampaigns(path), 1)
  })

  it('descrição omitida é salva como null', async () => {
    const path = freshDb()
    const app = buildApp({ databasePath: path, logger: false })
    const res = await app.inject({ method: 'POST', url: '/campaigns', payload: { name: 'Sem descrição' } })
    await app.close()
    assert.equal(res.statusCode, 201)
    assert.equal((res.json() as { campaign: { description: unknown } }).campaign.description, null)
  })

  it('rejeita nome vazio, nome só com espaços e nome ausente com 400', async () => {
    const path = freshDb()
    const app = buildApp({ databasePath: path, logger: false })
    for (const payload of [{ name: '' }, { name: '    ' }, { description: 'sem nome' }]) {
      const res = await app.inject({ method: 'POST', url: '/campaigns', payload })
      assert.equal(res.statusCode, 400)
      assert.ok((res.json() as { error: string }).error.length > 0)
    }
    await app.close()
    assert.equal(countCampaigns(path), 0)
  })

  it('rejeita tipos inválidos e campos desconhecidos com 400', async () => {
    const path = freshDb()
    const app = buildApp({ databasePath: path, logger: false })
    const payloads = [
      { name: 123 },
      { name: null },
      { name: ['lista'] },
      { name: 'ok', description: 42 },
      { name: 'ok', description: { x: 1 } },
      { name: 'ok', id: 'forjado' },
      { name: 'ok', updatedAt: '2000-01-01T00:00:00.000Z' },
      ['array'],
    ]
    for (const payload of payloads) {
      const res = await app.inject({ method: 'POST', url: '/campaigns', payload: payload as object })
      assert.equal(res.statusCode, 400, `deveria rejeitar ${JSON.stringify(payload)}`)
    }
    await app.close()
    assert.equal(countCampaigns(path), 0)
  })

  it('rejeita dados acima dos limites e aceita exatamente nos limites', async () => {
    const path = freshDb()
    const app = buildApp({ databasePath: path, logger: false })
    const tooLongName = await app.inject({ method: 'POST', url: '/campaigns', payload: { name: 'n'.repeat(151) } })
    const maxName = await app.inject({ method: 'POST', url: '/campaigns', payload: { name: 'n'.repeat(150) } })
    const tooLongDesc = await app.inject({
      method: 'POST',
      url: '/campaigns',
      payload: { name: 'ok', description: 'd'.repeat(10001) },
    })
    const maxDesc = await app.inject({
      method: 'POST',
      url: '/campaigns',
      payload: { name: 'ok2', description: 'd'.repeat(10000) },
    })
    await app.close()
    assert.equal(tooLongName.statusCode, 400)
    assert.equal(maxName.statusCode, 201)
    assert.equal(tooLongDesc.statusCode, 400)
    assert.equal(maxDesc.statusCode, 201)
    assert.equal(countCampaigns(path), 2)
  })

  it('JSON malformado responde 400 com mensagem curta, sem detalhes do parser', async () => {
    const app = buildApp({ databasePath: freshDb(), logger: false })
    const res = await app.inject({
      method: 'POST',
      url: '/campaigns',
      headers: { 'content-type': 'application/json' },
      payload: '{"name": ',
    })
    await app.close()
    assert.equal(res.statusCode, 400)
    assert.deepEqual(res.json(), { error: 'Corpo da requisição inválido. Envie um JSON válido.' })
  })

  it('tentativas de SQL injection são guardadas como texto e não alteram o banco', async () => {
    const path = freshDb()
    const app = buildApp({ databasePath: path, logger: false })
    const evilName = "'); DROP TABLE campaigns; --"
    const evilDesc = "' OR '1'='1"
    const res = await app.inject({
      method: 'POST',
      url: '/campaigns',
      payload: { name: evilName, description: evilDesc },
    })
    const list = await app.inject({ method: 'GET', url: '/campaigns' })
    await app.close()

    assert.equal(res.statusCode, 201)
    const { campaign } = res.json() as { campaign: { name: string; description: string } }
    assert.equal(campaign.name, evilName)
    assert.equal(campaign.description, evilDesc)
    const listed = (list.json() as { campaigns: { name: string }[] }).campaigns
    assert.equal(listed.length, 1)
    assert.equal(listed[0].name, evilName)
  })

  it('campanha criada persiste após fechar e reabrir o banco, e aparece em GET /campaigns', async () => {
    const path = freshDb()
    const app1 = buildApp({ databasePath: path, logger: false })
    const created = await app1.inject({ method: 'POST', url: '/campaigns', payload: { name: 'Persistente' } })
    await app1.close()
    const { campaign } = created.json() as { campaign: { id: string } }

    const app2 = buildApp({ databasePath: path, logger: false })
    const list = await app2.inject({ method: 'GET', url: '/campaigns' })
    await app2.close()

    const listed = (list.json() as { campaigns: { id: string; name: string }[] }).campaigns
    assert.equal(listed.length, 1)
    assert.equal(listed[0].id, campaign.id)
    assert.equal(listed[0].name, 'Persistente')
  })

  it('executar a migração de novo preserva as campanhas criadas', async () => {
    const path = freshDb()
    const app = buildApp({ databasePath: path, logger: false })
    await app.inject({ method: 'POST', url: '/campaigns', payload: { name: 'Não pode sumir' } })
    await app.close()

    const db = openDatabase(path)
    const applied = runMigrations(db)
    db.close()

    assert.deepEqual(applied, [])
    assert.equal(countCampaigns(path), 1)
  })
})

describe('API: DELETE /campaigns/:id', () => {
  const KEEP_ID = '11111111-1111-4111-8111-111111111111'
  const DROP_ID = '22222222-2222-4222-8222-222222222222'
  const KEEP_ROW = {
    id: KEEP_ID,
    name: 'Permanece',
    description: 'Não pode ser alterada',
    createdAt: '2026-01-01T10:00:00.000Z',
    updatedAt: '2026-01-02T10:00:00.000Z',
  }
  const DROP_ROW = {
    id: DROP_ID,
    name: 'Será excluída',
    description: null,
    createdAt: '2026-01-03T10:00:00.000Z',
    updatedAt: '2026-01-04T10:00:00.000Z',
  }

  it('exclui somente a campanha indicada, responde 204 e preserva a outra intacta', async () => {
    const path = newTempDbPath()
    seed(path, [KEEP_ROW, DROP_ROW])
    const app = buildApp({ databasePath: path, logger: false })

    const del = await app.inject({ method: 'DELETE', url: `/campaigns/${DROP_ID}` })
    assert.equal(del.statusCode, 204)
    assert.equal(del.body, '')

    const list = await app.inject({ method: 'GET', url: '/campaigns' })
    await app.close()

    const campaigns = (list.json() as { campaigns: Record<string, unknown>[] }).campaigns
    assert.deepEqual(campaigns, [KEEP_ROW])
    assert.equal(countCampaigns(path), 1)
  })

  it('UUID inválido responde 400 e não altera nenhuma campanha', async () => {
    const path = newTempDbPath()
    seed(path, [KEEP_ROW, DROP_ROW])
    const app = buildApp({ databasePath: path, logger: false })
    const invalidIds = ['abc', "1' OR '1'='1", '11111111-1111-4111-8111-11111111111', `${KEEP_ID}x`, '  ' + KEEP_ID]
    for (const id of invalidIds) {
      const res = await app.inject({ method: 'DELETE', url: `/campaigns/${encodeURIComponent(id)}` })
      assert.equal(res.statusCode, 400, `deveria rejeitar ${id}`)
      assert.deepEqual(res.json(), { error: 'Identificador de campanha inválido.' })
    }
    await app.close()
    assert.equal(countCampaigns(path), 2)
  })

  it('campanha inexistente responde 404', async () => {
    const path = newTempDbPath()
    seed(path, [KEEP_ROW])
    const app = buildApp({ databasePath: path, logger: false })
    const res = await app.inject({
      method: 'DELETE',
      url: '/campaigns/99999999-9999-4999-8999-999999999999',
    })
    await app.close()
    assert.equal(res.statusCode, 404)
    assert.deepEqual(res.json(), { error: 'Campanha não encontrada.' })
    assert.equal(countCampaigns(path), 1)
  })

  it('excluir a mesma campanha duas vezes: a segunda responde 404', async () => {
    const path = newTempDbPath()
    seed(path, [DROP_ROW])
    const app = buildApp({ databasePath: path, logger: false })
    const first = await app.inject({ method: 'DELETE', url: `/campaigns/${DROP_ID}` })
    const second = await app.inject({ method: 'DELETE', url: `/campaigns/${DROP_ID}` })
    await app.close()
    assert.equal(first.statusCode, 204)
    assert.equal(second.statusCode, 404)
  })

  it('aceita UUID em maiúsculas e exclui a campanha correspondente', async () => {
    const path = newTempDbPath()
    seed(path, [DROP_ROW])
    const app = buildApp({ databasePath: path, logger: false })
    const res = await app.inject({ method: 'DELETE', url: `/campaigns/${DROP_ID.toUpperCase()}` })
    await app.close()
    assert.equal(res.statusCode, 204)
    assert.equal(countCampaigns(path), 0)
  })

  it('banco inexistente responde 503 e não cria o arquivo', async () => {
    const missing = join(tempDir, 'delete-nao-existe.sqlite')
    const app = buildApp({ databasePath: missing, logger: false })
    const res = await app.inject({ method: 'DELETE', url: `/campaigns/${DROP_ID}` })
    await app.close()
    assert.equal(res.statusCode, 503)
    assert.ok(!existsSync(missing))
  })

  it('rotas anteriores continuam funcionando depois de uma exclusão', async () => {
    const path = newTempDbPath()
    seed(path, [KEEP_ROW, DROP_ROW])
    const app = buildApp({ databasePath: path, logger: false })
    await app.inject({ method: 'DELETE', url: `/campaigns/${DROP_ID}` })
    const health = await app.inject({ method: 'GET', url: '/health' })
    const created = await app.inject({ method: 'POST', url: '/campaigns', payload: { name: 'Depois da exclusão' } })
    const list = await app.inject({ method: 'GET', url: '/campaigns' })
    await app.close()
    assert.deepEqual(health.json(), { status: 'ok', name: 'realm-tabletop' })
    assert.equal(created.statusCode, 201)
    const names = (list.json() as { campaigns: { name: string }[] }).campaigns.map((c) => c.name).sort()
    assert.deepEqual(names, ['Depois da exclusão', 'Permanece'])
  })
})