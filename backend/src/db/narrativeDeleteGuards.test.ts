import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import type { DatabaseSync } from 'node:sqlite'
import { buildApp } from '../app.js'
import { openDatabase } from './connection.js'
import { migrations, runMigrations } from './migrations.js'
import { createTestSandbox } from './writeGuard.js'

// Exclusões no histórico narrativo (COMANDO 070 e COMANDO 071).
// - Mensagens e revisões não podem ser apagadas diretamente.
// - Decisão de 22/11/2026: campanha com histórico narrativo pode ser excluída, pelo banco e pela API, e leva o histórico junto.
//   A exclusão DIRETA de mensagens e revisões continua recusada.
// - Campanha sem histórico continua podendo ser excluída, com a cascata de seções e de Summary.
const dir = createTestSandbox('realm-narrative-delete-test-')
after(() => {
  rmSync(dir, { recursive: true, force: true })
})

const AT = '2026-11-21T00:00:00.000Z'
// A API valida o identificador de campanha como UUID.
const API_WITH = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const API_WITHOUT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
let counter = 0
function newPath(): string {
  counter += 1
  return join(dir, `exclusao-${counter}.sqlite`)
}

function withDb<T>(path: string, fn: (db: DatabaseSync) => T): T {
  const db = openDatabase(path)
  try {
    runMigrations(db, migrations)
    return fn(db)
  } finally {
    db.close()
  }
}

// Campanha c1 com mensagens (jogador, duas respostas do narrador, a segunda regenera a primeira) e uma revisão.
function seedCampaignWithHistory(db: DatabaseSync, campaignId = 'c1'): void {
  db.prepare('INSERT INTO campaigns (id, name, description, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)').run(campaignId, 'Ensaio', null, AT, AT)
  const insert = db.prepare(
    'INSERT INTO narrative_messages (id, campaignId, sequence, role, kind, authorName, content, replyToId, regeneratesId, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
  insert.run('p1', campaignId, 1, 'player', 'action', 'Jogador', 'Abro a porta.', null, null, AT)
  insert.run('g1', campaignId, 2, 'gm', 'narration', 'Narrador (teste manual)', 'A dobradiça range.', 'p1', null, AT)
  insert.run('g2', campaignId, 3, 'gm', 'narration', 'Narrador (teste manual)', 'Versão substituída.', 'p1', 'g1', AT)
  db.prepare(
    'INSERT INTO narrative_message_revisions (id, messageId, campaignId, editNumber, content, createdAt) VALUES (?, ?, ?, ?, ?, ?)',
  ).run('r1', 'p1', campaignId, 1, 'Abro a porta devagar.', AT)
}

const count = (db: DatabaseSync, sql: string, ...args: string[]): number =>
  Number((db.prepare(sql).get(...args) as { n: number }).n)

describe('exclusão direta no histórico narrativo', () => {
  it('apagar uma mensagem diretamente é recusado e a mensagem continua', () => {
    withDb(newPath(), (db) => {
      seedCampaignWithHistory(db)
      assert.throws(() => db.prepare("DELETE FROM narrative_messages WHERE id = 'p1'").run(), /não podem ser apagadas/)
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM narrative_messages'), 3)
    })
  })

  it('apagar uma revisão diretamente é recusado e a revisão continua', () => {
    withDb(newPath(), (db) => {
      seedCampaignWithHistory(db)
      assert.throws(() => db.prepare("DELETE FROM narrative_message_revisions WHERE id = 'r1'").run(), /não podem ser apagadas/)
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM narrative_message_revisions'), 1)
    })
  })
})

describe('exclusão de campanha com histórico narrativo', () => {
  // Decisão de 22/11/2026: a exclusão da campanha leva o histórico dela (a 0010 removeu o gatilho que a bloqueava).
  it('excluir a campanha com histórico pelo banco leva mensagens e revisões junto', () => {
    withDb(newPath(), (db) => {
      seedCampaignWithHistory(db)
      db.prepare("DELETE FROM campaigns WHERE id = 'c1'").run()
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM campaigns'), 0)
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM narrative_messages'), 0)
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM narrative_message_revisions'), 0)
    })
  })

  it('apagar uma mensagem avulsa de uma campanha existente continua proibido (a proteção não some com a exclusão de campanha)', () => {
    withDb(newPath(), (db) => {
      seedCampaignWithHistory(db)
      assert.throws(() => db.prepare("DELETE FROM narrative_messages WHERE campaignId = 'c1'").run(), /não podem ser apagadas/)
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM narrative_messages'), 3)
    })
  })

  it('uma campanha sem histórico pode ser excluída pelo banco, com a cascata das seções', () => {
    withDb(newPath(), (db) => {
      seedCampaignWithHistory(db)
      db.prepare('INSERT INTO campaigns (id, name, description, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)').run('c3', 'Sem histórico', null, AT, AT)
      db.prepare(
        "INSERT INTO character_data_sections (id, campaignId, title, content, sortOrder, enabled, version, createdAt, updatedAt) VALUES ('s3', 'c3', 'Seção', '', 0, 1, 1, ?, ?)",
      ).run(AT, AT)
      db.prepare("DELETE FROM campaigns WHERE id = 'c3'").run()
      assert.equal(count(db, "SELECT COUNT(*) AS n FROM campaigns WHERE id = 'c3'"), 0)
      assert.equal(count(db, "SELECT COUNT(*) AS n FROM character_data_sections WHERE campaignId = 'c3'"), 0)
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM narrative_messages'), 3, 'o histórico de outra campanha não é afetado')
    })
  })

  it('o gatilho que bloqueava a exclusão da campanha não existe mais (migração 0010)', () => {
    withDb(newPath(), (db) => {
      const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name").all() as { name: string }[]).map((r) => r.name)
      assert.equal(names.includes('campaigns_no_delete_with_narrative_history'), false)
    })
  })

  it('API: excluir campanha com histórico (com confirmação do nome) responde 204 e leva o histórico junto', async () => {
    const path = newPath()
    withDb(path, (db) => seedCampaignWithHistory(db, API_WITH))
    const app = buildApp({ databasePath: path, logger: false })
    try {
      const res = await app.inject({ method: 'DELETE', url: `/campaigns/${API_WITH}`, payload: { confirmName: 'Ensaio' } })
      assert.equal(res.statusCode, 204, res.body)
    } finally {
      await app.close()
    }
    withDb(path, (db) => {
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM campaigns'), 0)
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM narrative_messages'), 0)
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM narrative_message_revisions'), 0)
    })
  })

  it('API: excluir campanha sem histórico responde 204 e a campanha deixa de existir', async () => {
    const path = newPath()
    withDb(path, (db) => {
      db.prepare('INSERT INTO campaigns (id, name, description, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)').run(API_WITHOUT, 'Sem histórico', null, AT, AT)
    })
    const app = buildApp({ databasePath: path, logger: false })
    try {
      const res = await app.inject({ method: 'DELETE', url: `/campaigns/${API_WITHOUT}` })
      assert.equal(res.statusCode, 204)
      const list = await app.inject({ method: 'GET', url: '/campaigns' })
      assert.equal(JSON.parse(list.body).campaigns.length, 0)
    } finally {
      await app.close()
    }
  })
})
