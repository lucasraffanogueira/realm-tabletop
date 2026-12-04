import { createTestSandbox } from './writeGuard.js'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createCampaign, deleteCampaign } from './campaignRepository.js'
import { createCharacterDataSection, listCharacterDataSections } from './characterDataRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './connection.js'
import { runMigrations } from './migrations.js'

// Todos os testes usam bancos temporários em uma pasta do sistema, nunca o banco principal.
const tempDir = createTestSandbox('realm-tabletop-cd-test-')
let counter = 0

function newTempDbPath(): string {
  counter += 1
  const path = join(tempDir, `cd-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH, 'O teste nunca pode usar o banco principal')
  return path
}

function freshDb() {
  const db = openDatabase(newTempDbPath())
  runMigrations(db)
  return db
}

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

describe('Character Data: estrutura do banco', () => {
  it('migração 0002 cria a tabela vazia e nenhuma seção padrão aparece', () => {
    const db = freshDb()
    const table = db
      .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'character_data_sections'")
      .get() as { n: number }
    const campaign = createCampaign(db, { name: 'Campanha sem seções', description: null })
    const sections = listCharacterDataSections(db, campaign.id)
    const total = (db.prepare('SELECT COUNT(*) AS n FROM character_data_sections').get() as { n: number }).n
    const versions = db
      .prepare('SELECT version FROM schema_migrations ORDER BY version')
      .all()
      .map((r) => Number((r as { version: number }).version))
    db.close()

    assert.equal(table.n, 1)
    assert.equal(total, 0)
    assert.deepEqual(sections, [])
    assert.deepEqual(versions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18])
  })

  it('PRAGMA foreign_keys está ativado nas conexões abertas pelo projeto', () => {
    const path = newTempDbPath()
    const db = openDatabase(path)
    const fk = db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }
    db.close()
    assert.equal(fk.foreign_keys, 1)
  })
})

describe('Character Data: seções', () => {
  it('seções de uma campanha não aparecem em outra campanha', () => {
    const db = freshDb()
    const a = createCampaign(db, { name: 'Campanha A', description: null })
    const b = createCampaign(db, { name: 'Campanha B', description: null })
    createCharacterDataSection(db, { campaignId: a.id, title: 'Akuma no Mi', sortOrder: 1 })
    createCharacterDataSection(db, { campaignId: a.id, title: 'Haki', sortOrder: 2 })
    createCharacterDataSection(db, { campaignId: b.id, title: 'Implantes', sortOrder: 1 })
    const titlesA = listCharacterDataSections(db, a.id).map((s) => s.title)
    const titlesB = listCharacterDataSections(db, b.id).map((s) => s.title)
    db.close()
    assert.deepEqual(titlesA, ['Akuma no Mi', 'Haki'])
    assert.deepEqual(titlesB, ['Implantes'])
  })

  it('títulos e conteúdo Markdown personalizados são preservados exatamente', () => {
    const db = freshDb()
    const campaign = createCampaign(db, { name: 'Markdown', description: null })
    const title = 'Ação & Honra: “Quinto Ato” ⚡ (teste)'
    const content = [
      '# Ficha',
      '',
      '- **Força**: 7',
      '- *Astúcia*: 4',
      '',
      '```ts',
      'const x = 1 < 2 && "aspas" + \'simples\'',
      '```',
      '',
      "> Citação com 'aspas' e </tag> e ---",
      '',
      '| Col | Val |',
      '|---|---|',
      '| a | b |',
    ].join('\n')
    const created = createCharacterDataSection(db, { campaignId: campaign.id, title, content })
    const [read] = listCharacterDataSections(db, campaign.id)
    db.close()
    assert.equal(created.title, title)
    assert.equal(read.title, title)
    assert.equal(read.content, content)
  })

  it('conteúdo longo é aceito sem limite arbitrário pelo projeto', () => {
    const db = freshDb()
    const campaign = createCampaign(db, { name: 'Conteúdo longo', description: null })
    const big = 'linha de texto longa para a seção\n'.repeat(40000)
    createCharacterDataSection(db, { campaignId: campaign.id, title: 'Longa', content: big })
    const [read] = listCharacterDataSections(db, campaign.id)
    db.close()
    assert.equal(read.content.length, big.length)
    assert.equal(read.content, big)
  })

  it('a ordem é definida por sortOrder', () => {
    const db = freshDb()
    const campaign = createCampaign(db, { name: 'Ordem', description: null })
    createCharacterDataSection(db, { campaignId: campaign.id, title: 'Terceira', sortOrder: 3 })
    createCharacterDataSection(db, { campaignId: campaign.id, title: 'Primeira', sortOrder: 1 })
    createCharacterDataSection(db, { campaignId: campaign.id, title: 'Segunda', sortOrder: 2 })
    const titles = listCharacterDataSections(db, campaign.id).map((s) => s.title)
    db.close()
    assert.deepEqual(titles, ['Primeira', 'Segunda', 'Terceira'])
  })

  it('enabled é verdadeiro por padrão e pode ser falso; version começa em 1', () => {
    const db = freshDb()
    const campaign = createCampaign(db, { name: 'Ativação', description: null })
    const on = createCharacterDataSection(db, { campaignId: campaign.id, title: 'Ativa' })
    const off = createCharacterDataSection(db, { campaignId: campaign.id, title: 'Inativa', enabled: false })
    const list = listCharacterDataSections(db, campaign.id)
    db.close()
    assert.equal(on.enabled, true)
    assert.equal(off.enabled, false)
    assert.equal(on.version, 1)
    assert.equal(list.find((s) => s.title === 'Inativa')?.enabled, false)
  })

  it('título vazio é recusado pelo banco', () => {
    const db = freshDb()
    const campaign = createCampaign(db, { name: 'Título', description: null })
    assert.throws(
      () => createCharacterDataSection(db, { campaignId: campaign.id, title: '   ' }),
      /CHECK constraint failed/,
    )
    db.close()
  })

  it('valores fora das restrições são recusados pelo banco (enabled e version)', () => {
    const db = freshDb()
    const campaign = createCampaign(db, { name: 'Restrições', description: null })
    const insert = db.prepare(
      'INSERT INTO character_data_sections (id, campaignId, title, content, sortOrder, enabled, version, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    const now = new Date().toISOString()
    assert.throws(() => insert.run('11111111-1111-4111-8111-111111111111', campaign.id, 'X', '', 0, 2, 1, now, now), /CHECK constraint failed/)
    assert.throws(() => insert.run('22222222-2222-4222-8222-222222222222', campaign.id, 'X', '', 0, 1, 0, now, now), /CHECK constraint failed/)
    db.close()
  })

  it('campanha inexistente é recusada pela chave estrangeira', () => {
    const db = freshDb()
    assert.throws(
      () => createCharacterDataSection(db, { campaignId: 'nao-existe', title: 'Órfã' }),
      /FOREIGN KEY constraint failed/,
    )
    db.close()
  })

  it('excluir uma campanha remove somente as suas seções (cascata)', () => {
    const db = freshDb()
    const a = createCampaign(db, { name: 'Campanha que será excluída', description: null })
    const b = createCampaign(db, { name: 'Campanha que permanece', description: null })
    createCharacterDataSection(db, { campaignId: a.id, title: 'A1' })
    createCharacterDataSection(db, { campaignId: a.id, title: 'A2' })
    const keptSection = createCharacterDataSection(db, { campaignId: b.id, title: 'B1', content: 'conteúdo de B' })

    const deleted = deleteCampaign(db, a.id)
    const aAfter = listCharacterDataSections(db, a.id)
    const bAfter = listCharacterDataSections(db, b.id)
    const total = (db.prepare('SELECT COUNT(*) AS n FROM character_data_sections').get() as { n: number }).n
    db.close()

    assert.equal(deleted, true)
    assert.deepEqual(aAfter, [])
    assert.deepEqual(bAfter, [keptSection])
    assert.equal(total, 1)
  })

  it('executar a migração de novo preserva as seções existentes', () => {
    const path = newTempDbPath()
    const db1 = openDatabase(path)
    runMigrations(db1)
    const campaign = createCampaign(db1, { name: 'Persistente', description: null })
    const section = createCharacterDataSection(db1, { campaignId: campaign.id, title: 'Não pode sumir', content: '# ok' })
    db1.close()

    const db2 = openDatabase(path)
    const applied = runMigrations(db2)
    const after = listCharacterDataSections(db2, campaign.id)
    db2.close()
    assert.deepEqual(applied, [])
    assert.deepEqual(after, [section])
  })
})