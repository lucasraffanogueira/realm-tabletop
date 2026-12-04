// Migração 0009 (turnos narrativos) em bancos TEMPORÁRIOS: aplicação sobre a 0008 com dados, regras no banco, cascata.
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createCampaign } from './campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './connection.js'
import { createNarrativeMessage } from './narrativeRepository.js'
import { migrations, runMigrations, type Migration } from './migrations.js'
import { hasNarrativeTurnsTable, insertTurnWithAction } from './narrativeTurnRepository.js'
import { createTestSandbox } from './writeGuard.js'

const tempDir = createTestSandbox('realm-tabletop-narrative-turn-migration-')
let counter = 0
after(() => rmSync(tempDir, { recursive: true, force: true }))

function newPath(): string {
  counter += 1
  const path = join(tempDir, `narrative-turn-${counter}.sqlite`)
  if (path === MAIN_DATABASE_PATH) throw new Error('teste nunca usa o banco principal')
  return path
}

const upTo = (version: number): Migration[] => migrations.filter((m) => m.version <= version)

function databaseAt0008(): { path: string; campaignA: string; campaignB: string } {
  const path = newPath()
  const db = openDatabase(path)
  runMigrations(db, upTo(8))
  const campaignA = createCampaign(db, { name: 'A', description: null }).id
  const campaignB = createCampaign(db, { name: 'B', description: null }).id
  createNarrativeMessage(db, campaignA, { role: 'player', kind: 'action', authorName: null, content: 'Ação anterior', replyToId: null, regeneratesId: null })
  db.close()
  return { path, campaignA, campaignB }
}

describe('0009: aplicação e estrutura', () => {
  it('aplica sobre a 0008 com dados, sem alterar as tabelas anteriores, e registra a versão 9', () => {
    const { path } = databaseAt0008()
    const db = openDatabase(path)
    const before = db.prepare('SELECT COUNT(*) AS n FROM narrative_messages').get() as { n: number }
    assert.equal(hasNarrativeTurnsTable(db), false)
    assert.deepEqual(runMigrations(db), ['0009_create_narrative_turns', '0010_allow_campaign_deletion_with_history', '0011_character_data_folders', '0012_create_tabletop', '0013_create_tabletop_terrain', '0014_tabletop_scenarios', '0015_tabletop_images_and_snapshots', '0016_tabletop_location_suggestions', '0017_tabletop_token_scale_and_appearance', '0018_tabletop_token_back_image'])
    assert.equal(hasNarrativeTurnsTable(db), true)
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM narrative_messages').get() as { n: number }).n, before.n)
    assert.equal((db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok')
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0)
    db.close()
  })

  it('cria a tabela e os gatilhos esperados (7 gatilhos da 0009; a 0010 remove o gatilho que bloqueava a campanha; a 0015 acrescenta 1: 32 no total)', () => {
    const { path } = databaseAt0008()
    const db = openDatabase(path)
    runMigrations(db)
    const triggers = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name NOT LIKE 'sqlite_%'").get() as { n: number }
    assert.equal(Number(triggers.n), 32)
    db.close()
  })
})

describe('0009: regras no próprio banco', () => {
  it('uma rodada pendente por campanha; a segunda é recusada pelo banco', () => {
    const { path, campaignA } = databaseAt0008()
    const db = openDatabase(path)
    runMigrations(db)
    const first = insertTurnWithAction(db, campaignA, { clientRequestId: 'req-um-0001', content: 'Primeira', providerKind: 'simulated', providerLabel: 't', contextSummary: {}, leaseId: 'l1' })
    assert.equal(first.status, 'created')
    const second = insertTurnWithAction(db, campaignA, { clientRequestId: 'req-dois-0002', content: 'Segunda', providerKind: 'simulated', providerLabel: 't', contextSummary: {}, leaseId: 'l2' })
    assert.equal(second.status, 'turn_in_progress')
    assert.throws(() => db.prepare("INSERT INTO narrative_turns (id, campaignId, clientRequestId, playerMessageId, status, providerKind, providerLabel, createdAt, updatedAt) VALUES ('11111111-1111-4111-8111-111111111111', ?, 'req-tres-0003', (SELECT id FROM narrative_messages WHERE campaignId = ? AND role = 'player' AND sequence = 1), 'pending', 'simulated', 't', 'a', 'a')").run(campaignA, campaignA), /Já existe uma rodada/)
    db.close()
  })

  it('resposta precisa ser do narrador e responder à ação do turno; turno concluído é imutável', () => {
    const { path, campaignA } = databaseAt0008()
    const db = openDatabase(path)
    runMigrations(db)
    const turn = insertTurnWithAction(db, campaignA, { clientRequestId: 'req-um-0001', content: 'Ação', providerKind: 'simulated', providerLabel: 't', contextSummary: {}, leaseId: 'l1' })
    if (turn.status !== 'created') throw new Error('turno não criado')
    const player = turn.playerMessage.id
    const gm = createNarrativeMessage(db, campaignA, { role: 'gm', kind: 'narration', authorName: 'n', content: 'Resposta', replyToId: player, regeneratesId: null })
    if (gm.status !== 'created') throw new Error('resposta não criada')
    assert.throws(() => db.prepare("UPDATE narrative_turns SET status = 'completed', responseMessageId = ?, completedAt = 'a', leaseId = NULL WHERE id = ?").run(player, turn.turn.id), /precisa ser do narrador/)
    db.prepare("UPDATE narrative_turns SET status = 'completed', responseMessageId = ?, completedAt = 'a', leaseId = NULL WHERE id = ?").run(gm.message.id, turn.turn.id)
    assert.throws(() => db.prepare("UPDATE narrative_turns SET status = 'failed', errorCode = 'x' WHERE id = ?").run(turn.turn.id), /não pode ser alterado/)
    assert.throws(() => db.prepare('DELETE FROM narrative_turns WHERE id = ?').run(turn.turn.id), /não podem ser apagados/)
    db.close()
  })

  it('excluir a campanha leva os turnos dela (cascata); os turnos da outra campanha continuam no lugar', () => {
    const { path, campaignA, campaignB } = databaseAt0008()
    const db = openDatabase(path)
    try {
      runMigrations(db)
      insertTurnWithAction(db, campaignA, { clientRequestId: 'req-um-0001', content: 'A', providerKind: 'simulated', providerLabel: 't', contextSummary: {}, leaseId: 'l1' })
      insertTurnWithAction(db, campaignB, { clientRequestId: 'req-um-0001', content: 'B', providerKind: 'simulated', providerLabel: 't', contextSummary: {}, leaseId: 'l2' })
      db.prepare('DELETE FROM campaigns WHERE id = ?').run(campaignA)
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM narrative_turns WHERE campaignId = ?').get(campaignA) as { n: number }).n, 0)
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM narrative_turns WHERE campaignId = ?').get(campaignB) as { n: number }).n, 1)
    } finally {
      db.close()
    }
  })

  it('falha simulada na 0009 desfaz tudo: a tabela não existe e a 0008 continua a última aplicada', () => {
    const { path } = databaseAt0008()
    const db = openDatabase(path)
    const broken: Migration[] = [...upTo(8), { version: 9, name: '0009_create_narrative_turns', up: 'CREATE TABLE narrative_turns (x INTEGER); SELECT * FROM nada;' }]
    assert.throws(() => runMigrations(db, broken))
    assert.equal(hasNarrativeTurnsTable(db), false)
    const last = db.prepare('SELECT name FROM schema_migrations ORDER BY version DESC LIMIT 1').get() as { name: string }
    assert.equal(last.name, '0008_create_character_sheets')
    db.close()
  })
})
