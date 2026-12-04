import { createTestSandbox } from './db/writeGuard.js'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { buildApp } from './app.js'
import { createCampaign, deleteCampaign } from './db/campaignRepository.js'
import { createCharacterDataSection, listCharacterDataSections } from './db/characterDataRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './db/connection.js'
import { runMigrations } from './db/migrations.js'

// Todos os testes usam bancos temporários em uma pasta do sistema, nunca o banco principal.
const tempDir = createTestSandbox('realm-tabletop-cd-delete-')
let counter = 0

function newTempDbPath(): string {
  counter += 1
  const path = join(tempDir, `cd-delete-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH, 'O teste nunca pode usar o banco principal')
  return path
}

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

// Cria duas campanhas com várias seções cada uma, em banco temporário.
function seedTwoCampaigns() {
  const path = newTempDbPath()
  const db = openDatabase(path)
  runMigrations(db)
  const a = createCampaign(db, { name: 'Campanha A', description: null })
  const b = createCampaign(db, { name: 'Campanha B', description: null })
  const aSections = [
    createCharacterDataSection(db, { campaignId: a.id, title: 'A1', sortOrder: 1 }),
    createCharacterDataSection(db, { campaignId: a.id, title: 'A2', sortOrder: 2, content: '# Markdown de A2' }),
    createCharacterDataSection(db, { campaignId: a.id, title: 'A3', sortOrder: 3, enabled: false }),
  ]
  const bSections = [
    createCharacterDataSection(db, { campaignId: b.id, title: 'B1', sortOrder: 1 }),
    createCharacterDataSection(db, { campaignId: b.id, title: 'B2', sortOrder: 2 }),
  ]
  db.close()
  return { path, a, b, aSections, bSections }
}

function listed(path: string, campaignId: string) {
  const db = openDatabase(path)
  const sections = listCharacterDataSections(db, campaignId)
  db.close()
  return sections
}

const UNKNOWN_UUID = '99999999-9999-4999-8999-999999999999'

describe('API: DELETE /campaigns/:campaignId/character-data-sections/:sectionId', () => {
  it('exclui somente a seção indicada e as demais seções da campanha permanecem', async () => {
    const { path, a, aSections } = seedTwoCampaigns()
    const app = buildApp({ databasePath: path, logger: false })
    const res = await app.inject({
      method: 'DELETE',
      url: `/campaigns/${a.id}/character-data-sections/${aSections[1].id}`,
    })
    await app.close()
    assert.equal(res.statusCode, 204)
    assert.equal(res.body, '')
    assert.deepEqual(listed(path, a.id), [aSections[0], aSections[2]])
  })

  it('não altera as seções da outra campanha', async () => {
    const { path, a, b, aSections, bSections } = seedTwoCampaigns()
    const app = buildApp({ databasePath: path, logger: false })
    await app.inject({ method: 'DELETE', url: `/campaigns/${a.id}/character-data-sections/${aSections[0].id}` })
    await app.close()
    assert.deepEqual(listed(path, b.id), bSections)
  })

  it('ID de seção de uma campanha, com o ID de outra campanha: 404 e a seção continua existindo', async () => {
    const { path, a, b, aSections } = seedTwoCampaigns()
    const app = buildApp({ databasePath: path, logger: false })
    const res = await app.inject({
      method: 'DELETE',
      url: `/campaigns/${b.id}/character-data-sections/${aSections[0].id}`,
    })
    await app.close()
    assert.equal(res.statusCode, 404)
    assert.deepEqual(res.json(), { error: 'Seção não encontrada nesta campanha.' })
    assert.deepEqual(listed(path, a.id), aSections)
  })

  it('seção inexistente (UUID válido) responde 404 e nada é alterado', async () => {
    const { path, a, aSections } = seedTwoCampaigns()
    const app = buildApp({ databasePath: path, logger: false })
    const res = await app.inject({
      method: 'DELETE',
      url: `/campaigns/${a.id}/character-data-sections/${UNKNOWN_UUID}`,
    })
    await app.close()
    assert.equal(res.statusCode, 404)
    assert.deepEqual(listed(path, a.id), aSections)
  })

  it('excluir a mesma seção duas vezes: a segunda responde 404', async () => {
    const { path, a, aSections } = seedTwoCampaigns()
    const app = buildApp({ databasePath: path, logger: false })
    const url = `/campaigns/${a.id}/character-data-sections/${aSections[2].id}`
    const first = await app.inject({ method: 'DELETE', url })
    const second = await app.inject({ method: 'DELETE', url })
    await app.close()
    assert.equal(first.statusCode, 204)
    assert.equal(second.statusCode, 404)
  })

  it('campanha inexistente responde 404', async () => {
    const { path, aSections } = seedTwoCampaigns()
    const app = buildApp({ databasePath: path, logger: false })
    const res = await app.inject({
      method: 'DELETE',
      url: `/campaigns/${UNKNOWN_UUID}/character-data-sections/${aSections[0].id}`,
    })
    await app.close()
    assert.equal(res.statusCode, 404)
    assert.deepEqual(res.json(), { error: 'Campanha não encontrada.' })
  })

  it('IDs inválidos respondem 400 e nada é alterado, inclusive com texto de SQL', async () => {
    const { path, a, aSections } = seedTwoCampaigns()
    const app = buildApp({ databasePath: path, logger: false })
    const bad = [
      `/campaigns/abc/character-data-sections/${aSections[0].id}`,
      `/campaigns/${a.id}/character-data-sections/abc`,
      `/campaigns/${a.id}/character-data-sections/${encodeURIComponent("1' OR '1'='1")}`,
      `/campaigns/${encodeURIComponent("1' OR '1'='1")}/character-data-sections/${aSections[0].id}`,
      `/campaigns/${a.id}/character-data-sections/11111111-1111-4111-8111-11111111111`,
    ]
    for (const url of bad) {
      const res = await app.inject({ method: 'DELETE', url })
      assert.equal(res.statusCode, 400, `deveria rejeitar ${url}`)
    }
    await app.close()
    assert.deepEqual(listed(path, a.id), aSections)
  })

  it('UUIDs em maiúsculas são aceitos e a seção é excluída', async () => {
    const { path, a, aSections } = seedTwoCampaigns()
    const app = buildApp({ databasePath: path, logger: false })
    const res = await app.inject({
      method: 'DELETE',
      url: `/campaigns/${a.id.toUpperCase()}/character-data-sections/${aSections[0].id.toUpperCase()}`,
    })
    await app.close()
    assert.equal(res.statusCode, 204)
    assert.equal(listed(path, a.id).length, 2)
  })

  it('banco inexistente responde 503 e não cria o arquivo', async () => {
    const missing = join(tempDir, 'cd-delete-nao-existe.sqlite')
    const app = buildApp({ databasePath: missing, logger: false })
    const res = await app.inject({
      method: 'DELETE',
      url: `/campaigns/${UNKNOWN_UUID}/character-data-sections/${UNKNOWN_UUID}`,
    })
    await app.close()
    assert.equal(res.statusCode, 503)
    assert.ok(!existsSync(missing))
  })

  it('rotas anteriores continuam funcionando depois de uma exclusão', async () => {
    const { path, a, aSections } = seedTwoCampaigns()
    const app = buildApp({ databasePath: path, logger: false })
    await app.inject({ method: 'DELETE', url: `/campaigns/${a.id}/character-data-sections/${aSections[0].id}` })
    const health = await app.inject({ method: 'GET', url: '/health' })
    const list = await app.inject({ method: 'GET', url: `/campaigns/${a.id}/character-data-sections` })
    const created = await app.inject({
      method: 'POST',
      url: `/campaigns/${a.id}/character-data-sections`,
      payload: { title: 'Nova depois da exclusão' },
    })
    const campaigns = await app.inject({ method: 'GET', url: '/campaigns' })
    await app.close()
    assert.deepEqual(health.json(), { status: 'ok', name: 'realm-tabletop' })
    assert.equal((list.json() as { sections: unknown[] }).sections.length, 2)
    assert.equal(created.statusCode, 201)
    assert.equal((campaigns.json() as { campaigns: unknown[] }).campaigns.length, 2)
  })

  it('excluir a campanha ainda remove todas as suas seções, sem afetar a outra', () => {
    const { path, a, b, bSections } = seedTwoCampaigns()
    const db = openDatabase(path)
    deleteCampaign(db, a.id)
    const total = (db.prepare('SELECT COUNT(*) AS n FROM character_data_sections').get() as { n: number }).n
    db.close()
    assert.equal(total, bSections.length)
    assert.deepEqual(listed(path, b.id), bSections)
  })
})