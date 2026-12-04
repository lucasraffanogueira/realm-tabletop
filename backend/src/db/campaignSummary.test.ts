import { createTestSandbox } from './writeGuard.js'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { after, describe, it } from 'node:test'
import { createCampaign, deleteCampaign } from './campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './connection.js'
import { runMigrations } from './migrations.js'
import type { CampaignSummaryRevisionRecord } from './schema.js'

// Todos os testes usam bancos temporários em uma pasta do sistema, nunca o banco principal.
const tempDir = createTestSandbox('realm-tabletop-summary-test-')
let counter = 0

type Origin = CampaignSummaryRevisionRecord['origin']

function newTempDbPath(): string {
  counter += 1
  const path = join(tempDir, `summary-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH, 'O teste nunca pode usar o banco principal')
  return path
}

function freshDb(): DatabaseSync {
  const db = openDatabase(newTempDbPath())
  runMigrations(db)
  return db
}

function newCampaign(db: DatabaseSync, name: string): string {
  return createCampaign(db, { name, description: null }).id
}

function insertSummary(db: DatabaseSync, campaignId: string, content: string, version: number): string {
  const id = randomUUID()
  const now = new Date().toISOString()
  db.prepare(
    'INSERT INTO campaign_summaries (id, campaignId, content, version, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, campaignId, content, version, now, now)
  return id
}

function insertRevision(db: DatabaseSync, campaignId: string, version: number, content: string, origin: Origin): string {
  const id = randomUUID()
  db.prepare(
    'INSERT INTO campaign_summary_revisions (id, campaignId, version, content, origin, createdAt) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, campaignId, version, content, origin, new Date().toISOString())
  return id
}

function countRows(db: DatabaseSync, table: 'campaign_summaries' | 'campaign_summary_revisions', campaignId: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE campaignId = ?`).get(campaignId) as { n: number }).n
}

// Markdown de teste com português e Unicode, com pelo menos `minChars` caracteres (contados como caracteres, não bytes).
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

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

describe('Campaign Summary: migração 0003', () => {
  it('registra a migração 0003 e cria as duas tabelas', () => {
    const db = freshDb()
    const migrations = db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all() as {
      version: number
      name: string
    }[]
    const tables = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('campaign_summaries', 'campaign_summary_revisions') ORDER BY name",
        )
        .all() as { name: string }[]
    ).map((row) => row.name)
    db.close()

    assert.deepEqual(
      migrations.map((m) => m.version),
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18],
    )
    assert.equal(migrations[2].name, '0003_create_campaign_summaries')
    assert.deepEqual(tables, ['campaign_summaries', 'campaign_summary_revisions'])
  })

  it('as colunas das duas tabelas seguem o formato definido', () => {
    const db = freshDb()
    const summary = (db.prepare('PRAGMA table_info(campaign_summaries)').all() as { name: string }[])
      .map((c) => c.name)
      .sort()
    const revisions = (db.prepare('PRAGMA table_info(campaign_summary_revisions)').all() as { name: string }[])
      .map((c) => c.name)
      .sort()
    db.close()

    assert.deepEqual(summary, ['campaignId', 'content', 'createdAt', 'id', 'updatedAt', 'version'])
    assert.deepEqual(revisions, ['campaignId', 'content', 'createdAt', 'id', 'origin', 'version'])
  })

  it('reexecutar as migrações é seguro e não duplica registros', () => {
    const path = newTempDbPath()
    const db1 = openDatabase(path)
    runMigrations(db1)
    db1.close()

    const db2 = openDatabase(path)
    const secondRun = runMigrations(db2)
    const thirdRun = runMigrations(db2)
    const counts = db2.prepare('SELECT COUNT(*) AS n, COUNT(DISTINCT version) AS d FROM schema_migrations').get() as {
      n: number
      d: number
    }
    db2.close()

    assert.deepEqual(secondRun, [])
    assert.deepEqual(thirdRun, [])
    assert.equal(counts.n, 18)
    assert.equal(counts.d, 18)
  })

  it('o banco continua íntegro: integrity_check ok e nenhuma chave estrangeira quebrada', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Integridade')
    insertSummary(db, campaignId, 'Resumo de teste', 1)
    insertRevision(db, campaignId, 1, 'Resumo de teste', 'manual')
    const integrity = (db.prepare('PRAGMA integrity_check').all() as { integrity_check: string }[]).map(
      (row) => row.integrity_check,
    )
    const foreignKeyProblems = db.prepare('PRAGMA foreign_key_check').all()
    db.close()

    assert.deepEqual(integrity, ['ok'])
    assert.deepEqual(foreignKeyProblems, [])
  })
})

describe('Campaign Summary: regras de dados', () => {
  it('criar uma campanha não cria Summary automaticamente', () => {
    const db = freshDb()
    const campaign = createCampaign(db, { name: 'Campanha nova', description: null })
    const summaries = countRows(db, 'campaign_summaries', campaign.id)
    const revisions = countRows(db, 'campaign_summary_revisions', campaign.id)
    db.close()

    assert.equal(summaries, 0)
    assert.equal(revisions, 0)
  })

  it('cada campanha tem no máximo um Summary atual', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Campanha com um resumo')
    insertSummary(db, campaignId, 'Primeiro resumo', 1)
    assert.throws(() => insertSummary(db, campaignId, 'Segundo resumo', 1), /UNIQUE constraint failed/)
    const total = countRows(db, 'campaign_summaries', campaignId)
    db.close()

    assert.equal(total, 1)
  })

  it('campanhas diferentes têm Summaries independentes', () => {
    const db = freshDb()
    const a = newCampaign(db, 'Campanha A')
    const b = newCampaign(db, 'Campanha B')
    insertSummary(db, a, 'Resumo original de A', 1)
    insertSummary(db, b, 'Resumo original de B', 1)
    db.prepare('UPDATE campaign_summaries SET content = ?, version = 2 WHERE campaignId = ?').run('Resumo novo de A', a)
    const rows = db
      .prepare('SELECT campaignId, content, version FROM campaign_summaries ORDER BY campaignId')
      .all() as { campaignId: string; content: string; version: number }[]
    db.close()

    const rowA = rows.find((r) => r.campaignId === a)
    const rowB = rows.find((r) => r.campaignId === b)
    assert.equal(rowA?.content, 'Resumo novo de A')
    assert.equal(rowA?.version, 2)
    assert.equal(rowB?.content, 'Resumo original de B')
    assert.equal(rowB?.version, 1)
  })

  it('armazena revisões com versões diferentes, cada uma com cópia completa e origem', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Histórico de versões')
    insertRevision(db, campaignId, 1, 'Texto da versão 1.', 'manual')
    insertRevision(db, campaignId, 2, 'Texto da versão 2, com mais detalhes.', 'automatic')
    insertRevision(db, campaignId, 3, 'Texto da versão 1.', 'restore')
    const rows = db
      .prepare('SELECT version, content, origin, createdAt FROM campaign_summary_revisions WHERE campaignId = ? ORDER BY version')
      .all(campaignId) as { version: number; content: string; origin: string; createdAt: string }[]
    db.close()

    assert.deepEqual(
      rows.map((r) => r.version),
      [1, 2, 3],
    )
    assert.deepEqual(
      rows.map((r) => r.origin),
      ['manual', 'automatic', 'restore'],
    )
    assert.equal(rows[0].content, 'Texto da versão 1.')
    assert.equal(rows[1].content, 'Texto da versão 2, com mais detalhes.')
    assert.equal(rows[2].content, 'Texto da versão 1.')
    assert.ok(rows.every((r) => r.createdAt.length > 0))
  })

  it('não permite duas revisões com a mesma versão na mesma campanha, mas aceita a mesma versão em outra campanha', () => {
    const db = freshDb()
    const a = newCampaign(db, 'Campanha A')
    const b = newCampaign(db, 'Campanha B')
    insertRevision(db, a, 1, 'Versão 1 de A', 'manual')
    assert.throws(() => insertRevision(db, a, 1, 'Outra versão 1 de A', 'automatic'), /UNIQUE constraint failed/)
    insertRevision(db, b, 1, 'Versão 1 de B', 'manual')
    const countA = countRows(db, 'campaign_summary_revisions', a)
    const countB = countRows(db, 'campaign_summary_revisions', b)
    db.close()

    assert.equal(countA, 1)
    assert.equal(countB, 1)
  })

  it('a versão precisa ser um inteiro positivo', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Versões inválidas')
    assert.throws(() => insertSummary(db, campaignId, 'x', 0), /CHECK constraint failed/)
    assert.throws(() => insertSummary(db, campaignId, 'x', -1), /CHECK constraint failed/)
    assert.throws(() => insertRevision(db, campaignId, 0, 'x', 'manual'), /CHECK constraint failed/)
    db.close()
  })

  it('a origem da revisão só aceita manual, automatic ou restore', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Origem inválida')
    assert.throws(
      () =>
        db
          .prepare(
            'INSERT INTO campaign_summary_revisions (id, campaignId, version, content, origin, createdAt) VALUES (?, ?, ?, ?, ?, ?)',
          )
          .run(randomUUID(), campaignId, 1, 'x', 'origem-desconhecida', new Date().toISOString()),
      /CHECK constraint failed/,
    )
    db.close()
  })

  it('Summary e revisões exigem uma campanha existente', () => {
    const db = freshDb()
    const ghost = randomUUID()
    assert.throws(() => insertSummary(db, ghost, 'x', 1), /FOREIGN KEY constraint failed/)
    assert.throws(() => insertRevision(db, ghost, 1, 'x', 'manual'), /FOREIGN KEY constraint failed/)
    db.close()
  })

  it('excluir a campanha remove o Summary e o histórico dela, sem afetar outras campanhas', () => {
    const db = freshDb()
    const a = newCampaign(db, 'Campanha a excluir')
    const b = newCampaign(db, 'Campanha que permanece')
    insertSummary(db, a, 'Resumo de A', 1)
    insertRevision(db, a, 1, 'Resumo de A', 'manual')
    insertRevision(db, a, 2, 'Resumo de A, versão 2', 'automatic')
    insertSummary(db, b, 'Resumo de B', 1)
    insertRevision(db, b, 1, 'Resumo de B', 'manual')

    const removed = deleteCampaign(db, a)
    const summariesA = countRows(db, 'campaign_summaries', a)
    const revisionsA = countRows(db, 'campaign_summary_revisions', a)
    const summariesB = countRows(db, 'campaign_summaries', b)
    const revisionsB = countRows(db, 'campaign_summary_revisions', b)
    db.close()

    assert.equal(removed, true)
    assert.equal(summariesA, 0)
    assert.equal(revisionsA, 0)
    assert.equal(summariesB, 1)
    assert.equal(revisionsB, 1)
  })
})

describe('Campaign Summary: texto', () => {
  it('guarda Summary com 300 mil caracteres ou mais, em português e Unicode, sem perdas', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Campanha longa')
    const content = longMarkdown(300_000)
    assert.ok(Array.from(content).length >= 300_000, 'o texto de teste deve ter pelo menos 300 mil caracteres')
    assert.ok(Buffer.byteLength(content, 'utf8') > 300_000, 'o texto de teste deve ocupar mais de 300 mil bytes')

    insertSummary(db, campaignId, content, 1)
    insertRevision(db, campaignId, 1, content, 'manual')
    const stored = db
      .prepare('SELECT content, typeof(content) AS kind FROM campaign_summaries WHERE campaignId = ?')
      .get(campaignId) as { content: string; kind: string }
    const copy = db
      .prepare('SELECT content, typeof(content) AS kind FROM campaign_summary_revisions WHERE campaignId = ?')
      .get(campaignId) as { content: string; kind: string }
    db.close()

    assert.equal(stored.kind, 'text')
    assert.equal(copy.kind, 'text')
    assert.ok(stored.content === content, 'o Summary atual deve voltar idêntico ao gravado')
    assert.ok(copy.content === content, 'a cópia da revisão deve voltar idêntica ao gravado')
  })

  it('preserva acentos, emojis, quebras de linha e caracteres especiais', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Acentos e símbolos')
    const text =
      'Linha um\r\nLinha dois\n\tTabulada\n# Título “citado” — ç ã õ é ü ß İ ı\n' +
      '€ 中文 日本語 한국어\n🌙✨👩🏽‍🚀 𝒜𝔅ℂ\n' +
      'café (e + acento combinante: é)\n' +
      '"aspas" \'simples\' \\ barra % _ ; -- /* */\n'
    insertSummary(db, campaignId, text, 1)
    insertRevision(db, campaignId, 1, text, 'manual')
    const stored = db.prepare('SELECT content FROM campaign_summaries WHERE campaignId = ?').get(campaignId) as {
      content: string
    }
    const copy = db.prepare('SELECT content FROM campaign_summary_revisions WHERE campaignId = ?').get(campaignId) as {
      content: string
    }
    db.close()

    assert.ok(stored.content === text)
    assert.ok(copy.content === text)
  })

  it('conteúdo vazio é aceito, pois não há modelo obrigatório', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Sem texto ainda')
    insertSummary(db, campaignId, '', 1)
    const row = db.prepare('SELECT content, typeof(content) AS kind FROM campaign_summaries WHERE campaignId = ?').get(
      campaignId,
    ) as { content: string; kind: string }
    db.close()

    assert.equal(row.content, '')
    assert.equal(row.kind, 'text')
  })
})

describe('Campaign Summary: persistência', () => {
  it('Summary e histórico continuam gravados após fechar e reabrir o banco temporário', () => {
    const path = newTempDbPath()
    const current = 'Resumo persistente: ação, consequência e ponto de retomada. 🌙'

    const db1 = openDatabase(path)
    runMigrations(db1)
    const campaignId = newCampaign(db1, 'Campanha persistente')
    insertSummary(db1, campaignId, current, 2)
    insertRevision(db1, campaignId, 1, 'Versão 1 do resumo.', 'manual')
    insertRevision(db1, campaignId, 2, current, 'automatic')
    db1.close()

    const db2 = openDatabase(path)
    const row = db2.prepare('SELECT content, version FROM campaign_summaries WHERE campaignId = ?').get(campaignId) as {
      content: string
      version: number
    }
    const revisions = db2
      .prepare('SELECT version, content, origin FROM campaign_summary_revisions WHERE campaignId = ? ORDER BY version')
      .all(campaignId) as { version: number; content: string; origin: string }[]
    const integrity = (db2.prepare('PRAGMA integrity_check').all() as { integrity_check: string }[]).map(
      (r) => r.integrity_check,
    )
    db2.close()

    assert.ok(row.content === current)
    assert.equal(row.version, 2)
    assert.equal(revisions.length, 2)
    assert.deepEqual(
      revisions.map((r) => r.origin),
      ['manual', 'automatic'],
    )
    assert.ok(revisions[1].content === current)
    assert.deepEqual(integrity, ['ok'])
  })
})
