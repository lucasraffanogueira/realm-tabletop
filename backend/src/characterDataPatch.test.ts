import { createTestSandbox } from './db/writeGuard.js'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { buildApp } from './app.js'
import { createCampaign } from './db/campaignRepository.js'
import { createCharacterDataSection, listCharacterDataSections, updateCharacterDataSection } from './db/characterDataRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './db/connection.js'
import { runMigrations } from './db/migrations.js'
import type { CharacterDataSectionRecord } from './db/schema.js'

// Todos os testes usam bancos temporários em uma pasta do sistema, nunca o banco principal.
const tempDir = createTestSandbox('realm-tabletop-cd-patch-')
let counter = 0

function newTempDbPath(): string {
  counter += 1
  const path = join(tempDir, `cd-patch-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH, 'O teste nunca pode usar o banco principal')
  return path
}

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

const UNKNOWN_UUID = '99999999-9999-4999-8999-999999999999'
const MD = '# Ficha\r\n\r\n- **Força**: 7 ⚡\r\n- *Astúcia*: 4 — “aspas”\r\n\r\n```ts\nconst x = 1 < 2 && "ok"\n```\n\n> <b>tag</b> e \\ barra\n'

function seedSection(content = MD, title = 'Seção original') {
  const path = newTempDbPath()
  const db = openDatabase(path)
  runMigrations(db)
  const campaign = createCampaign(db, { name: 'Campanha de edição', description: null })
  const section = createCharacterDataSection(db, { campaignId: campaign.id, title, content, sortOrder: 5, enabled: true })
  db.close()
  return { path, campaign, section }
}

function readOne(path: string, sectionId: string): CharacterDataSectionRecord | undefined {
  const db = openDatabase(path)
  const row = listCharacterDataSections(db, sectionId.length ? (db.prepare('SELECT campaignId FROM character_data_sections WHERE id = ?').get(sectionId) as { campaignId: string } | undefined)?.campaignId ?? '' : '').find((s) => s.id === sectionId)
  db.close()
  return row
}

async function patch(path: string, campaignId: string, sectionId: string, payload: unknown) {
  const app = buildApp({ databasePath: path, logger: false })
  const res = await app.inject({
    method: 'PATCH',
    url: `/campaigns/${campaignId}/character-data-sections/${sectionId}`,
    payload: payload as object,
  })
  await app.close()
  return res
}

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

describe('API: PATCH /campaigns/:campaignId/character-data-sections/:sectionId', () => {
  it('edita apenas o título, preserva os demais campos e incrementa a versão', async () => {
    const { path, campaign, section } = seedSection()
    await new Promise((r) => setTimeout(r, 5))
    const res = await patch(path, campaign.id, section.id, { version: 1, title: '  Novo título  ' })
    assert.equal(res.statusCode, 200)
    const { section: updated } = res.json() as { section: CharacterDataSectionRecord }
    assert.equal(updated.id, section.id)
    assert.equal(updated.campaignId, campaign.id)
    assert.equal(updated.title, 'Novo título')
    assert.equal(updated.content, MD)
    assert.equal(updated.sortOrder, 5)
    assert.equal(updated.enabled, true)
    assert.equal(updated.version, 2)
    assert.equal(updated.createdAt, section.createdAt)
    assert.match(updated.updatedAt, ISO_UTC)
    assert.ok(updated.updatedAt > section.updatedAt, 'updatedAt deve avançar após a alteração')
  })

  it('edita apenas o conteúdo e preserva o Markdown exatamente', async () => {
    const { path, campaign, section } = seedSection('antes')
    const res = await patch(path, campaign.id, section.id, { version: 1, content: MD })
    assert.equal(res.statusCode, 200)
    const { section: updated } = res.json() as { section: CharacterDataSectionRecord }
    assert.equal(updated.content, MD)
    assert.equal(updated.title, 'Seção original')
    assert.equal(updated.version, 2)
  })

  it('edita vários campos de uma vez (título, conteúdo, ordem e estado)', async () => {
    const { path, campaign, section } = seedSection()
    const res = await patch(path, campaign.id, section.id, { version: 1, title: 'Tudo', content: 'conteúdo novo', sortOrder: -3, enabled: false })
    assert.equal(res.statusCode, 200)
    const { section: updated } = res.json() as { section: CharacterDataSectionRecord }
    assert.equal(updated.title, 'Tudo')
    assert.equal(updated.content, 'conteúdo novo')
    assert.equal(updated.sortOrder, -3)
    assert.equal(updated.enabled, false)
    assert.equal(updated.version, 2)
  })

  it('campos omitidos não são modificados, mesmo com valores padrão diferentes', async () => {
    const { path, campaign, section } = seedSection(MD, 'Título fixo')
    const res = await patch(path, campaign.id, section.id, { version: 1, enabled: false })
    const { section: updated } = res.json() as { section: CharacterDataSectionRecord }
    assert.equal(updated.enabled, false)
    assert.equal(updated.title, 'Título fixo')
    assert.equal(updated.content, MD)
    assert.equal(updated.sortOrder, 5)
  })

  it('versão desatualizada responde 409 e não altera os dados', async () => {
    const { path, campaign, section } = seedSection()
    const first = await patch(path, campaign.id, section.id, { version: 1, title: 'Primeira edição' })
    assert.equal(first.statusCode, 200)
    const stale = await patch(path, campaign.id, section.id, { version: 1, title: 'Edição atrasada' })
    assert.equal(stale.statusCode, 409)
    assert.equal((stale.json() as { currentVersion: number }).currentVersion, 2)
    const after = readOne(path, section.id)
    assert.equal(after?.title, 'Primeira edição')
    assert.equal(after?.version, 2)
  })

  it('duas alterações concorrentes com a mesma versão: só a primeira é aceita', async () => {
    const { path, campaign, section } = seedSection()
    const a = await patch(path, campaign.id, section.id, { version: 1, title: 'A' })
    const b = await patch(path, campaign.id, section.id, { version: 1, title: 'B' })
    assert.equal(a.statusCode, 200)
    assert.equal(b.statusCode, 409)
    assert.equal(readOne(path, section.id)?.title, 'A')
  })

  it('título vazio, só com espaços ou não textual responde 400', async () => {
    const { path, campaign, section } = seedSection()
    for (const title of ['', '   ', 42, null, ['x']]) {
      const res = await patch(path, campaign.id, section.id, { version: 1, title })
      assert.equal(res.statusCode, 400, `deveria rejeitar ${JSON.stringify(title)}`)
    }
    assert.equal(readOne(path, section.id)?.version, 1)
  })

  it('tipos inválidos responde 400', async () => {
    const { path, campaign, section } = seedSection()
    const bodies: unknown[] = [
      { version: 1, content: 5 },
      { version: 1, content: null },
      { version: 1, sortOrder: '2' },
      { version: 1, sortOrder: 1.5 },
      { version: 1, sortOrder: null },
      { version: 1, enabled: 'sim' },
      { version: 1, enabled: 1 },
      { version: 1, enabled: null },
      ['lista'],
      null,
    ]
    for (const body of bodies) {
      const res = await patch(path, campaign.id, section.id, body)
      assert.equal(res.statusCode, 400, `deveria rejeitar ${JSON.stringify(body)}`)
    }
    assert.equal(readOne(path, section.id)?.version, 1)
  })

  it('JSON que não é objeto (texto JSON) responde 400', async () => {
    const { path, campaign, section } = seedSection()
    const app = buildApp({ databasePath: path, logger: false })
    const res = await app.inject({
      method: 'PATCH',
      url: `/campaigns/${campaign.id}/character-data-sections/${section.id}`,
      headers: { 'content-type': 'application/json' },
      payload: '"apenas texto"',
    })
    await app.close()
    assert.equal(res.statusCode, 400)
    assert.equal(readOne(path, section.id)?.version, 1)
  })

  it('campos desconhecidos e campos protegidos são rejeitados com 400', async () => {
    const { path, campaign, section } = seedSection()
    for (const key of ['id', 'campaignId', 'createdAt', 'updatedAt', 'atributo']) {
      const res = await patch(path, campaign.id, section.id, { version: 1, title: 'ok', [key]: 'valor do cliente' })
      assert.equal(res.statusCode, 400, `deveria rejeitar ${key}`)
    }
    assert.equal(readOne(path, section.id)?.title, 'Seção original')
  })

  it('sem nenhum campo para atualizar responde 400', async () => {
    const { path, campaign, section } = seedSection()
    const res = await patch(path, campaign.id, section.id, { version: 1 })
    assert.equal(res.statusCode, 400)
    assert.equal(readOne(path, section.id)?.version, 1)
  })

  it('version ausente ou inválida responde 400', async () => {
    const { path, campaign, section } = seedSection()
    for (const version of [undefined, 0, -1, 1.5, '1', null]) {
      const payload: Record<string, unknown> = { title: 'ok' }
      if (version !== undefined) payload.version = version
      const res = await patch(path, campaign.id, section.id, payload)
      assert.equal(res.statusCode, 400, `deveria rejeitar version ${JSON.stringify(version)}`)
    }
    assert.equal(readOne(path, section.id)?.title, 'Seção original')
  })

  it('IDs inválidos respondem 400, inclusive com texto de SQL', async () => {
    const { path, campaign, section } = seedSection()
    const urls = [
      `/campaigns/abc/character-data-sections/${section.id}`,
      `/campaigns/${campaign.id}/character-data-sections/xyz`,
      `/campaigns/${encodeURIComponent("1' OR '1'='1")}/character-data-sections/${section.id}`,
    ]
    const app = buildApp({ databasePath: path, logger: false })
    for (const url of urls) {
      const res = await app.inject({ method: 'PATCH', url, payload: { version: 1, title: 'x' } })
      assert.equal(res.statusCode, 400, `deveria rejeitar ${url}`)
    }
    await app.close()
    assert.equal(readOne(path, section.id)?.version, 1)
  })

  it('campanha inexistente responde 404', async () => {
    const { path, section } = seedSection()
    const res = await patch(path, UNKNOWN_UUID, section.id, { version: 1, title: 'x' })
    assert.equal(res.statusCode, 404)
    assert.deepEqual(res.json(), { error: 'Campanha não encontrada.' })
  })

  it('seção inexistente responde 404', async () => {
    const { path, campaign } = seedSection()
    const res = await patch(path, campaign.id, UNKNOWN_UUID, { version: 1, title: 'x' })
    assert.equal(res.statusCode, 404)
  })

  it('seção de outra campanha responde 404 e não é alterada', async () => {
    const { path, campaign: a, section } = seedSection()
    const db = openDatabase(path)
    const b = createCampaign(db, { name: 'Outra campanha', description: null })
    db.close()
    const res = await patch(path, b.id, section.id, { version: 1, title: 'Invadida' })
    assert.equal(res.statusCode, 404)
    const after = readOne(path, section.id)
    assert.equal(after?.title, 'Seção original')
    assert.equal(after?.campaignId, a.id)
    assert.equal(after?.version, 1)
  })

  it('corpo acima do limite técnico responde 413', async () => {
    const { path, campaign, section } = seedSection()
    const res = await patch(path, campaign.id, section.id, { version: 1, content: 'x'.repeat(6 * 1024 * 1024) })
    assert.equal(res.statusCode, 413)
    assert.equal(readOne(path, section.id)?.version, 1)
  })

  it('texto com SQL malicioso é guardado como texto', async () => {
    const { path, campaign, section } = seedSection()
    const evil = "'); DROP TABLE character_data_sections; --"
    const res = await patch(path, campaign.id, section.id, { version: 1, title: evil })
    assert.equal(res.statusCode, 200)
    assert.equal(readOne(path, section.id)?.title, evil)
  })

  it('a edição persiste após fechar e reabrir o banco', async () => {
    const { path, campaign, section } = seedSection()
    const res = await patch(path, campaign.id, section.id, { version: 1, title: 'Persistente', content: MD, enabled: false, sortOrder: 9 })
    const { section: updated } = res.json() as { section: CharacterDataSectionRecord }
    const again = readOne(path, section.id)
    assert.deepEqual(again, updated)
  })

  it('a atualização no repositório também respeita a versão (sem chamar HTTP)', async () => {
    const { path, campaign, section } = seedSection()
    const db = openDatabase(path)
    const ok = updateCharacterDataSection(db, { sectionId: section.id, campaignId: campaign.id, expectedVersion: 1, patch: { enabled: false } })
    const stale = updateCharacterDataSection(db, { sectionId: section.id, campaignId: campaign.id, expectedVersion: 1, patch: { enabled: true } })
    const wrongCampaign = updateCharacterDataSection(db, { sectionId: section.id, campaignId: UNKNOWN_UUID, expectedVersion: 2, patch: { enabled: true } })
    db.close()
    assert.equal(ok.status, 'updated')
    assert.equal(stale.status, 'version_conflict')
    assert.equal(wrongCampaign.status, 'not_found')
    assert.equal(readOne(path, section.id)?.enabled, false)
  })

  it('rotas existentes continuam funcionando depois de uma edição', async () => {
    const { path, campaign, section } = seedSection()
    const app = buildApp({ databasePath: path, logger: false })
    await app.inject({ method: 'PATCH', url: `/campaigns/${campaign.id}/character-data-sections/${section.id}`, payload: { version: 1, title: 'Editada' } })
    const health = await app.inject({ method: 'GET', url: '/health' })
    const list = await app.inject({ method: 'GET', url: `/campaigns/${campaign.id}/character-data-sections` })
    const created = await app.inject({ method: 'POST', url: `/campaigns/${campaign.id}/character-data-sections`, payload: { title: 'Nova' } })
    const deleted = await app.inject({ method: 'DELETE', url: `/campaigns/${campaign.id}/character-data-sections/${section.id}` })
    await app.close()
    assert.deepEqual(health.json(), { status: 'ok', name: 'realm-tabletop' })
    assert.equal(list.statusCode, 200)
    assert.equal(created.statusCode, 201)
    assert.equal(deleted.statusCode, 204)
    assert.ok(!existsSync(join(tempDir, 'inexistente.sqlite')))
  })
})