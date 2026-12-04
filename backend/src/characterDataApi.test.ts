import { createTestSandbox } from './db/writeGuard.js'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { buildApp } from './app.js'
import { createCampaign, deleteCampaign } from './db/campaignRepository.js'
import { createCharacterDataSection } from './db/characterDataRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './db/connection.js'
import { runMigrations } from './db/migrations.js'

// Todos os testes usam bancos temporários em uma pasta do sistema, nunca o banco principal.
const tempDir = createTestSandbox('realm-tabletop-cd-api-')
let counter = 0

function newTempDbPath(): string {
  counter += 1
  const path = join(tempDir, `cd-api-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH, 'O teste nunca pode usar o banco principal')
  return path
}

function newDb(path: string) {
  const db = openDatabase(path)
  runMigrations(db)
  return db
}

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

const SECTION_KEYS = ['campaignId', 'content', 'createdAt', 'enabled', 'folderEnabled', 'folderId', 'folderSortOrder', 'id', 'sortOrder', 'title', 'updatedAt', 'version']

describe('API: GET /campaigns/:campaignId/character-data-sections', () => {
  it('campanha existente sem seções retorna 200 com lista vazia', async () => {
    const path = newTempDbPath()
    const db = newDb(path)
    const campaign = createCampaign(db, { name: 'Sem seções', description: null })
    db.close()

    const app = buildApp({ databasePath: path, logger: false })
    const res = await app.inject({ method: 'GET', url: `/campaigns/${campaign.id}/character-data-sections` })
    await app.close()
    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.json(), { sections: [] })
  })

  it('retorna todas as seções, ativas e desativadas, com os campos esperados e em ordem de sortOrder', async () => {
    const path = newTempDbPath()
    const db = newDb(path)
    const campaign = createCampaign(db, { name: 'Com seções', description: null })
    createCharacterDataSection(db, { campaignId: campaign.id, title: 'Terceira', sortOrder: 3, enabled: true })
    createCharacterDataSection(db, { campaignId: campaign.id, title: 'Primeira', sortOrder: 1, enabled: false })
    createCharacterDataSection(db, { campaignId: campaign.id, title: 'Segunda A', sortOrder: 2, enabled: true })
    createCharacterDataSection(db, { campaignId: campaign.id, title: 'Segunda B', sortOrder: 2, enabled: true })
    db.close()

    const app = buildApp({ databasePath: path, logger: false })
    const res = await app.inject({ method: 'GET', url: `/campaigns/${campaign.id}/character-data-sections` })
    const again = await app.inject({ method: 'GET', url: `/campaigns/${campaign.id}/character-data-sections` })
    await app.close()

    assert.equal(res.statusCode, 200)
    const { sections } = res.json() as { sections: Record<string, unknown>[] }
    assert.equal(sections.length, 4)
    assert.equal(sections[0].title, 'Primeira')
    assert.equal(sections[0].enabled, false)
    assert.deepEqual(sections.slice(1, 3).map((s) => s.sortOrder), [2, 2])
    assert.deepEqual(sections.slice(1, 3).map((s) => s.title).sort(), ['Segunda A', 'Segunda B'])
    assert.equal(sections[3].title, 'Terceira')
    for (const section of sections) {
      assert.deepEqual(Object.keys(section).sort(), SECTION_KEYS)
      assert.equal(typeof section.enabled, 'boolean')
      assert.equal(typeof section.version, 'number')
      assert.equal(section.campaignId, campaign.id)
    }
    // Desempate estável: duas consultas seguidas devolvem exatamente a mesma ordem.
    assert.deepEqual(again.json(), res.json())
  })

  it('preserva integralmente títulos e conteúdo Markdown personalizados', async () => {
    const path = newTempDbPath()
    const db = newDb(path)
    const campaign = createCampaign(db, { name: 'Markdown', description: null })
    const title = 'Akuma no Mi: “Mera Mera” ⚡ (teste)'
    const content = '# Fruta\n\n- **Poder**: fogo\n- *Limite*: 3 usos\n\n```ts\nconst x = 1 < 2 && "ok"\n```\n\n> Citação com </tag> e ---'
    createCharacterDataSection(db, { campaignId: campaign.id, title, content, sortOrder: 1 })
    db.close()

    const app = buildApp({ databasePath: path, logger: false })
    const res = await app.inject({ method: 'GET', url: `/campaigns/${campaign.id}/character-data-sections` })
    await app.close()
    const [section] = (res.json() as { sections: { title: string; content: string }[] }).sections
    assert.equal(section.title, title)
    assert.equal(section.content, content)
  })

  it('isolamento: seções de uma campanha nunca aparecem na outra, mesmo com a mesma ordem', async () => {
    const path = newTempDbPath()
    const db = newDb(path)
    const a = createCampaign(db, { name: 'Campanha A', description: null })
    const b = createCampaign(db, { name: 'Campanha B', description: null })
    createCharacterDataSection(db, { campaignId: a.id, title: 'Só de A', sortOrder: 1 })
    createCharacterDataSection(db, { campaignId: b.id, title: 'Só de B', sortOrder: 1 })
    db.close()

    const app = buildApp({ databasePath: path, logger: false })
    const resA = await app.inject({ method: 'GET', url: `/campaigns/${a.id}/character-data-sections` })
    const resB = await app.inject({ method: 'GET', url: `/campaigns/${b.id}/character-data-sections` })
    await app.close()

    const titlesA = (resA.json() as { sections: { title: string; campaignId: string }[] }).sections
    const titlesB = (resB.json() as { sections: { title: string; campaignId: string }[] }).sections
    assert.deepEqual(titlesA.map((s) => s.title), ['Só de A'])
    assert.deepEqual(titlesB.map((s) => s.title), ['Só de B'])
    assert.ok(titlesA.every((s) => s.campaignId === a.id))
    assert.ok(titlesB.every((s) => s.campaignId === b.id))
  })

  it('UUID inválido responde 400 com mensagem genérica', async () => {
    const path = newTempDbPath()
    const db = newDb(path)
    createCampaign(db, { name: 'Existe', description: null })
    db.close()
    const app = buildApp({ databasePath: path, logger: false })
    for (const id of ['abc', "1' OR '1'='1", '11111111-1111-4111-8111-11111111111']) {
      const res = await app.inject({ method: 'GET', url: `/campaigns/${encodeURIComponent(id)}/character-data-sections` })
      assert.equal(res.statusCode, 400, `deveria rejeitar ${id}`)
      assert.deepEqual(res.json(), { error: 'Identificador de campanha inválido.' })
    }
    await app.close()
  })

  it('campanha inexistente responde 404 sem detalhes internos', async () => {
    const path = newTempDbPath()
    const db = newDb(path)
    db.close()
    const app = buildApp({ databasePath: path, logger: false })
    const res = await app.inject({
      method: 'GET',
      url: '/campaigns/99999999-9999-4999-8999-999999999999/character-data-sections',
    })
    await app.close()
    assert.equal(res.statusCode, 404)
    assert.deepEqual(res.json(), { error: 'Campanha não encontrada.' })
    assert.ok(!res.body.includes('character_data_sections'))
    assert.ok(!res.body.includes(tempDir))
  })

  it('campanha excluída passa a responder 404, e suas seções somem junto', async () => {
    const path = newTempDbPath()
    const db = newDb(path)
    const campaign = createCampaign(db, { name: 'Será excluída', description: null })
    createCharacterDataSection(db, { campaignId: campaign.id, title: 'Seção', sortOrder: 1 })
    deleteCampaign(db, campaign.id)
    db.close()

    const app = buildApp({ databasePath: path, logger: false })
    const res = await app.inject({ method: 'GET', url: `/campaigns/${campaign.id}/character-data-sections` })
    await app.close()
    assert.equal(res.statusCode, 404)
  })

  it('banco inexistente responde 503 e não cria o arquivo', async () => {
    const missing = join(tempDir, 'cd-nao-existe.sqlite')
    const app = buildApp({ databasePath: missing, logger: false })
    const res = await app.inject({
      method: 'GET',
      url: '/campaigns/99999999-9999-4999-8999-999999999999/character-data-sections',
    })
    await app.close()
    assert.equal(res.statusCode, 503)
    assert.ok(!existsSync(missing))
  })

  it('rotas existentes continuam funcionando', async () => {
    const path = newTempDbPath()
    const db = newDb(path)
    const campaign = createCampaign(db, { name: 'Rotas', description: null })
    db.close()
    const app = buildApp({ databasePath: path, logger: false })
    const health = await app.inject({ method: 'GET', url: '/health' })
    const list = await app.inject({ method: 'GET', url: '/campaigns' })
    const sections = await app.inject({ method: 'GET', url: `/campaigns/${campaign.id}/character-data-sections` })
    await app.close()
    assert.deepEqual(health.json(), { status: 'ok', name: 'realm-tabletop' })
    assert.equal((list.json() as { campaigns: unknown[] }).campaigns.length, 1)
    assert.equal(sections.statusCode, 200)
  })
})