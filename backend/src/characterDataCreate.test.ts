import { createTestSandbox } from './db/writeGuard.js'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { buildApp } from './app.js'
import { SECTION_TITLE_MAX_LENGTH } from './characterDataInput.js'
import { createCampaign, deleteCampaign } from './db/campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './db/connection.js'
import { runMigrations } from './db/migrations.js'

// Todos os testes usam bancos temporários em uma pasta do sistema, nunca o banco principal.
const tempDir = createTestSandbox('realm-tabletop-cd-create-')
let counter = 0

function newTempDbPath(): string {
  counter += 1
  const path = join(tempDir, `cd-create-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH, 'O teste nunca pode usar o banco principal')
  return path
}

function newDbWithCampaign(name: string) {
  const path = newTempDbPath()
  const db = openDatabase(path)
  runMigrations(db)
  const campaign = createCampaign(db, { name, description: null })
  db.close()
  return { path, campaign }
}

function sectionsTableRows(path: string): number {
  const db = openDatabase(path)
  const n = (db.prepare('SELECT COUNT(*) AS n FROM character_data_sections').get() as { n: number }).n
  db.close()
  return n
}

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

const SECTION_KEYS = ['campaignId', 'content', 'createdAt', 'enabled', 'folderEnabled', 'folderId', 'folderSortOrder', 'id', 'sortOrder', 'title', 'updatedAt', 'version']
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

async function post(path: string, campaignId: string, payload: unknown) {
  const app = buildApp({ databasePath: path, logger: false })
  const res = await app.inject({
    method: 'POST',
    url: `/campaigns/${campaignId}/character-data-sections`,
    payload: payload as object,
  })
  await app.close()
  return res
}

describe('API: POST /campaigns/:campaignId/character-data-sections', () => {
  it('criação válida responde 201 com a seção completa e os campos gerados pelo servidor', async () => {
    const { path, campaign } = newDbWithCampaign('Criação válida')
    const res = await post(path, campaign.id, { title: '  Akuma no Mi  ', content: '# Poder', sortOrder: 2, enabled: false })
    assert.equal(res.statusCode, 201)
    const { section } = res.json() as { section: Record<string, unknown> }
    assert.deepEqual(Object.keys(section).sort(), SECTION_KEYS)
    assert.match(String(section.id), UUID_V4)
    assert.equal(section.campaignId, campaign.id)
    assert.equal(section.title, 'Akuma no Mi')
    assert.equal(section.content, '# Poder')
    assert.equal(section.sortOrder, 2)
    assert.equal(section.enabled, false)
    assert.equal(section.version, 1)
    assert.match(String(section.createdAt), ISO_UTC)
    assert.equal(section.createdAt, section.updatedAt)
    assert.equal(sectionsTableRows(path), 1)
  })

  it('valores padrão: sortOrder 0, enabled true e conteúdo vazio quando omitidos', async () => {
    const { path, campaign } = newDbWithCampaign('Padrões')
    const res = await post(path, campaign.id, { title: 'Só título' })
    assert.equal(res.statusCode, 201)
    const { section } = res.json() as { section: Record<string, unknown> }
    assert.equal(section.content, '')
    assert.equal(section.sortOrder, 0)
    assert.equal(section.enabled, true)
  })

  it('preserva integralmente o conteúdo Markdown enviado', async () => {
    const { path, campaign } = newDbWithCampaign('Markdown')
    const content = [
      '# Ficha da Fruta',
      '',
      '- **Poder**: fogo',
      '- *Limite*: 3 usos',
      '',
      '```ts',
      'const x = 1 < 2 && "ok" + \'simples\'',
      '```',
      '',
      "> Citação com 'aspas', </tag> e ---",
      '',
      '| Col | Val |',
      '|---|---|',
      '| a | b |',
      '',
      '  Linha com espaços no início e no fim  ',
      'Emoji ⚡🏴‍☠️ e acentos: ação, coração',
      'Linha\r\nWindows',
      '',
    ].join('\n')
    const res = await post(path, campaign.id, { title: 'Markdown', content })
    assert.equal(res.statusCode, 201)
    const { section } = res.json() as { section: { content: string } }
    assert.equal(section.content, content)
  })

  it('título vazio ou só com espaços responde 400', async () => {
    const { path, campaign } = newDbWithCampaign('Título vazio')
    for (const title of ['', '    ', '\t\n']) {
      const res = await post(path, campaign.id, { title })
      assert.equal(res.statusCode, 400, `deveria rejeitar ${JSON.stringify(title)}`)
    }
    assert.equal(sectionsTableRows(path), 0)
  })

  it('tipos inválidos responde 400 e nada é gravado', async () => {
    const { path, campaign } = newDbWithCampaign('Tipos')
    const payloads: unknown[] = [
      {},
      { title: 123 },
      { title: null },
      { title: ['lista'] },
      { title: true },
      { title: 'ok', content: 42 },
      { title: 'ok', content: null },
      { title: 'ok', content: { x: 1 } },
      { title: 'ok', sortOrder: '1' },
      { title: 'ok', sortOrder: 1.5 },
      { title: 'ok', sortOrder: null },
      { title: 'ok', sortOrder: 2 ** 60 },
      { title: 'ok', enabled: 'true' },
      { title: 'ok', enabled: 1 },
      { title: 'ok', enabled: null },
      ['array'],
      null,
    ]
    for (const payload of payloads) {
      const res = await post(path, campaign.id, payload)
      assert.equal(res.statusCode, 400, `deveria rejeitar ${JSON.stringify(payload)}`)
    }
    assert.equal(sectionsTableRows(path), 0)
  })

  it('JSON que não é objeto (texto JSON) responde 400', async () => {
    const { path, campaign } = newDbWithCampaign('Texto JSON')
    const app = buildApp({ databasePath: path, logger: false })
    const res = await app.inject({
      method: 'POST',
      url: `/campaigns/${campaign.id}/character-data-sections`,
      headers: { 'content-type': 'application/json' },
      payload: '"apenas um texto"',
    })
    await app.close()
    assert.equal(res.statusCode, 400)
    assert.equal(sectionsTableRows(path), 0)
  })

  it('campos desconhecidos e campos gerados pelo servidor são rejeitados', async () => {
    const { path, campaign } = newDbWithCampaign('Campos')
    const extra = ['id', 'campaignId', 'version', 'createdAt', 'updatedAt', 'atributoQualquer']
    for (const key of extra) {
      const res = await post(path, campaign.id, { title: 'ok', [key]: 'valor do cliente' })
      assert.equal(res.statusCode, 400, `deveria rejeitar o campo ${key}`)
    }
    assert.equal(sectionsTableRows(path), 0)
  })

  it('sortOrder negativo é aceito; enabled false é aceito', async () => {
    const { path, campaign } = newDbWithCampaign('Negativos')
    const res = await post(path, campaign.id, { title: 'Negativa', sortOrder: -5, enabled: false })
    assert.equal(res.statusCode, 201)
    const { section } = res.json() as { section: { sortOrder: number; enabled: boolean } }
    assert.equal(section.sortOrder, -5)
    assert.equal(section.enabled, false)
  })

  it('campanha inexistente responde 404 e nada é gravado', async () => {
    const { path } = newDbWithCampaign('Existe')
    const res = await post(path, '99999999-9999-4999-8999-999999999999', { title: 'Órfã' })
    assert.equal(res.statusCode, 404)
    assert.deepEqual(res.json(), { error: 'Campanha não encontrada.' })
    assert.equal(sectionsTableRows(path), 0)
  })

  it('campaignId inválido responde 400, inclusive com texto de SQL injection', async () => {
    const { path } = newDbWithCampaign('Ids')
    for (const id of ['abc', "1' OR '1'='1", '11111111-1111-4111-8111-11111111111']) {
      const app = buildApp({ databasePath: path, logger: false })
      const res = await app.inject({
        method: 'POST',
        url: `/campaigns/${encodeURIComponent(id)}/character-data-sections`,
        payload: { title: 'ok' },
      })
      await app.close()
      assert.equal(res.statusCode, 400, `deveria rejeitar ${id}`)
      assert.deepEqual(res.json(), { error: 'Identificador de campanha inválido.' })
    }
    assert.equal(sectionsTableRows(path), 0)
  })

  it('SQL injection no título e no conteúdo é guardada como texto', async () => {
    const { path, campaign } = newDbWithCampaign('Injection')
    const title = "'); DROP TABLE character_data_sections; --"
    const content = "' OR '1'='1"
    const res = await post(path, campaign.id, { title, content })
    assert.equal(res.statusCode, 201)
    const { section } = res.json() as { section: { title: string; content: string } }
    assert.equal(section.title, title)
    assert.equal(section.content, content)
    assert.equal(sectionsTableRows(path), 1)
  })

  it('a seção criada persiste após reabrir o banco e é recuperada por GET', async () => {
    const { path, campaign } = newDbWithCampaign('Persistência')
    const created = await post(path, campaign.id, { title: 'Persistente', content: 'texto', sortOrder: 1 })
    const { section } = created.json() as { section: unknown }

    const app = buildApp({ databasePath: path, logger: false })
    const list = await app.inject({ method: 'GET', url: `/campaigns/${campaign.id}/character-data-sections` })
    await app.close()
    assert.equal(list.statusCode, 200)
    assert.deepEqual((list.json() as { sections: unknown[] }).sections, [section])
  })

  it('isolamento: a seção criada em uma campanha não aparece na outra', async () => {
    const path = newTempDbPath()
    const db = openDatabase(path)
    runMigrations(db)
    const a = createCampaign(db, { name: 'Campanha A', description: null })
    const b = createCampaign(db, { name: 'Campanha B', description: null })
    db.close()

    const created = await post(path, a.id, { title: 'Só de A' })
    assert.equal(created.statusCode, 201)

    const app = buildApp({ databasePath: path, logger: false })
    const listA = await app.inject({ method: 'GET', url: `/campaigns/${a.id}/character-data-sections` })
    const listB = await app.inject({ method: 'GET', url: `/campaigns/${b.id}/character-data-sections` })
    await app.close()
    assert.deepEqual((listA.json() as { sections: { title: string }[] }).sections.map((s) => s.title), ['Só de A'])
    assert.deepEqual((listB.json() as { sections: unknown[] }).sections, [])
  })

  it('título com mais de 300 caracteres responde 400; exatamente 300 é aceito', async () => {
    const { path, campaign } = newDbWithCampaign('Limite título')
    const tooLong = await post(path, campaign.id, { title: 'a'.repeat(SECTION_TITLE_MAX_LENGTH + 1) })
    const exact = await post(path, campaign.id, { title: 'a'.repeat(SECTION_TITLE_MAX_LENGTH) })
    assert.equal(tooLong.statusCode, 400)
    assert.equal(exact.statusCode, 201)
  })

  it('conteúdo longo (1 MB) é aceito sem truncamento', async () => {
    const { path, campaign } = newDbWithCampaign('Longo')
    const content = 'linha de conteúdo longo para o Markdown\n'.repeat(25000)
    const res = await post(path, campaign.id, { title: 'Longa', content })
    assert.equal(res.statusCode, 201)
    const { section } = res.json() as { section: { content: string } }
    assert.equal(section.content.length, content.length)
    assert.equal(section.content, content)
  })

  it('corpo acima de 5 MiB responde 413 com mensagem clara', async () => {
    const { path, campaign } = newDbWithCampaign('Grande demais')
    const res = await post(path, campaign.id, { title: 'Enorme', content: 'x'.repeat(6 * 1024 * 1024) })
    assert.equal(res.statusCode, 413)
    assert.deepEqual(res.json(), { error: 'Corpo da requisição grande demais.' })
    assert.equal(sectionsTableRows(path), 0)
  })

  it('surrogates isolados são recusados para não serem trocados em silêncio', async () => {
    const { path, campaign } = newDbWithCampaign('Unicode')
    const res = await post(path, campaign.id, { title: 'ok', content: 'texto \uD800 quebrado' })
    assert.equal(res.statusCode, 400)
    assert.equal(sectionsTableRows(path), 0)
  })

  it('campanha excluída passa a responder 404 na criação', async () => {
    const path = newTempDbPath()
    const db = openDatabase(path)
    runMigrations(db)
    const campaign = createCampaign(db, { name: 'Vai sumir', description: null })
    deleteCampaign(db, campaign.id)
    db.close()
    const res = await post(path, campaign.id, { title: 'Tardia' })
    assert.equal(res.statusCode, 404)
  })

  it('rotas existentes continuam funcionando', async () => {
    const { path, campaign } = newDbWithCampaign('Rotas')
    const app = buildApp({ databasePath: path, logger: false })
    const health = await app.inject({ method: 'GET', url: '/health' })
    const list = await app.inject({ method: 'GET', url: '/campaigns' })
    const created = await app.inject({ method: 'POST', url: '/campaigns', payload: { name: 'Nova' } })
    const sections = await app.inject({ method: 'GET', url: `/campaigns/${campaign.id}/character-data-sections` })
    const deleted = await app.inject({ method: 'DELETE', url: `/campaigns/${(created.json() as { campaign: { id: string } }).campaign.id}` })
    await app.close()
    assert.deepEqual(health.json(), { status: 'ok', name: 'realm-tabletop' })
    assert.equal((list.json() as { campaigns: unknown[] }).campaigns.length, 1)
    assert.equal(created.statusCode, 201)
    assert.equal(sections.statusCode, 200)
    assert.equal(deleted.statusCode, 204)
  })
})