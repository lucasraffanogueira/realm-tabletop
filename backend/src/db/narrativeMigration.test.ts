// Testes da migração 0005 (histórico narrativo) em bancos temporários: criação, integridade e compatibilidade com 0001 a 0004.
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createCampaign } from './campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './connection.js'
import { migrations, runMigrations } from './migrations.js'
import { createTestSandbox } from './writeGuard.js'

const tempDir = createTestSandbox('realm-tabletop-narrative-migration-test-')
let counter = 0

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

function newPath(): string {
  counter += 1
  const path = join(tempDir, `mig-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH, 'O teste nunca pode usar o banco principal')
  return path
}

function names(db: ReturnType<typeof openDatabase>, type: 'table' | 'trigger' | 'index', like: string): string[] {
  return (
    db
      .prepare(`SELECT name FROM sqlite_master WHERE type = ? AND name LIKE ? ORDER BY name`)
      .all(type, like) as { name: string }[]
  ).map((row) => row.name)
}

describe('migração 0005: histórico narrativo', () => {
  it('é a migração 0005 e se chama 0005_create_narrative_messages', () => {
    const last = migrations[migrations.length - 1]
    const m5 = migrations.find((m) => m.version === 5)
    assert.equal(m5?.name, '0005_create_narrative_messages')
    assert.equal(last.version, 18)
    assert.equal(last.name, '0018_tabletop_token_back_image')
  })

  it('cria as tabelas, os gatilhos e os índices do histórico narrativo', () => {
    const db = openDatabase(newPath())
    runMigrations(db)
    const tables = names(db, 'table', 'narrative%')
    const triggers = names(db, 'trigger', 'narrative%')
    const indexes = names(db, 'index', 'idx_narrative%')
    db.close()
    // A 0009 (COMANDO 076) acrescenta narrative_turns; a 0015 (Fase 5) acrescenta narrative_snapshots. As da 0005 continuam as mesmas.
    assert.deepEqual(tables, ['narrative_message_revisions', 'narrative_messages', 'narrative_snapshots', 'narrative_turns'])
    // Gatilhos da 0005, em ordem alfabética. Os de exclusão direta foram acrescentados antes da ativação (COMANDO 070).
    assert.deepEqual(triggers, [
      'narrative_messages_no_direct_delete',
      'narrative_messages_no_update',
      'narrative_one_active_reply_per_player',
      'narrative_one_regeneration_per_reply',
      'narrative_regeneration_targets_reply_of_same_player',
      'narrative_reply_targets_player_of_same_campaign',
      'narrative_revision_matches_message_campaign',
      'narrative_revisions_no_direct_delete',
      'narrative_revisions_no_update',
      // Gatilho da 0015 (Fase 5): snapshot só aponta para rodada concluída da mesma campanha.
      'narrative_snapshots_turn_of_campaign',
      // Gatilhos da 0009 (COMANDO 076), que este teste também enxerga porque roda todas as migrações.
      'narrative_turns_completed_immutable',
      'narrative_turns_no_direct_delete',
      'narrative_turns_one_pending_insert',
      'narrative_turns_one_pending_update',
      'narrative_turns_player_message_insert',
      'narrative_turns_response_insert',
      'narrative_turns_response_update',
    ])
    // Índice da 0009 (turnos), incluído porque este teste roda todas as migrações.
    assert.deepEqual(indexes, [
      'idx_narrative_messages_regenerates',
      'idx_narrative_messages_reply',
      'idx_narrative_snapshots_campaign',
      'idx_narrative_snapshots_turn',
      'idx_narrative_turns_campaign_status',
    ])
  })

  it('a migração 0005 não impõe limite de tamanho ao texto no banco', () => {
    const db = openDatabase(newPath())
    runMigrations(db)
    const campaign = createCampaign(db, { name: 'Sem limite', description: null }).id
    const big = 'a'.repeat(1_500_000)
    db.prepare(
      `INSERT INTO narrative_messages (id, campaignId, sequence, role, kind, content, createdAt)
       VALUES ('00000000-0000-4000-8000-000000000001', ?, 1, 'player', 'action', ?, 'x')`,
    ).run(campaign, big)
    const stored = db.prepare('SELECT length(content) AS n FROM narrative_messages').get() as { n: number }
    db.close()
    assert.equal(Number(stored.n), 1_500_000)
  })

  it('compatibilidade: banco na versão 0004 (com dados) recebe a 0005 sem perder nada', () => {
    const path = newPath()
    const db = openDatabase(path)
    runMigrations(db, migrations.filter((m) => m.version <= 4))
    const campaign = createCampaign(db, { name: 'Campanha anterior', description: 'Antes da 0005' }).id
    const identityBefore = (db.prepare('SELECT identityId FROM database_identity').get() as { identityId: string }).identityId
    const applied = runMigrations(db)
    const versions = (db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: number }[]).map((r) => r.version)
    const campaignAfter = db.prepare('SELECT name, description FROM campaigns WHERE id = ?').get(campaign) as { name: string; description: string }
    const identityAfter = (db.prepare('SELECT identityId FROM database_identity').get() as { identityId: string }).identityId
    const integrity = (db.prepare('PRAGMA integrity_check').all() as { integrity_check: string }[]).map((r) => r.integrity_check)
    const fk = db.prepare('PRAGMA foreign_key_check').all()
    db.close()

    assert.deepEqual(applied, ['0005_create_narrative_messages', '0006_create_gm_guides', '0007_create_npc_cards', '0008_create_character_sheets', '0009_create_narrative_turns', '0010_allow_campaign_deletion_with_history', '0011_character_data_folders', '0012_create_tabletop', '0013_create_tabletop_terrain', '0014_tabletop_scenarios', '0015_tabletop_images_and_snapshots', '0016_tabletop_location_suggestions', '0017_tabletop_token_scale_and_appearance', '0018_tabletop_token_back_image'])
    assert.deepEqual(versions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18])
    assert.equal(campaignAfter.name, 'Campanha anterior')
    assert.equal(campaignAfter.description, 'Antes da 0005')
    assert.equal(identityAfter, identityBefore)
    assert.deepEqual(integrity, ['ok'])
    assert.deepEqual(fk, [])
  })

  it('reexecutar as migrações não reaplica a 0005 nem duplica registros', () => {
    const path = newPath()
    const db1 = openDatabase(path)
    runMigrations(db1)
    db1.close()
    const db2 = openDatabase(path)
    const again = runMigrations(db2)
    const count = (db2.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get() as { n: number }).n
    db2.close()
    assert.deepEqual(again, [])
    assert.equal(Number(count), 18)
  })

  // Decisão de 22/11/2026: excluir a campanha leva o histórico dela junto. Outras campanhas não são tocadas.
  it('excluir uma campanha com histórico narrativo a remove com tudo o que é dela; a outra campanha continua intacta', () => {
    const db = openDatabase(newPath())
    runMigrations(db)
    const a = createCampaign(db, { name: 'A', description: null }).id
    const b = createCampaign(db, { name: 'B', description: null }).id
    db.prepare(
      `INSERT INTO narrative_messages (id, campaignId, sequence, role, kind, content, createdAt)
       VALUES ('00000000-0000-4000-8000-0000000000a1', ?, 1, 'player', 'action', 'de A', 'x')`,
    ).run(a)
    db.prepare(
      `INSERT INTO narrative_messages (id, campaignId, sequence, role, kind, content, createdAt)
       VALUES ('00000000-0000-4000-8000-0000000000b1', ?, 1, 'player', 'action', 'de B', 'x')`,
    ).run(b)
    db.prepare('DELETE FROM campaigns WHERE id = ?').run(a)
    const remainingA = (db.prepare('SELECT COUNT(*) AS n FROM narrative_messages WHERE campaignId = ?').get(a) as { n: number }).n
    const campaignA = (db.prepare('SELECT COUNT(*) AS n FROM campaigns WHERE id = ?').get(a) as { n: number }).n
    const remainingB = (db.prepare('SELECT COUNT(*) AS n FROM narrative_messages WHERE campaignId = ?').get(b) as { n: number }).n
    db.close()
    assert.equal(Number(remainingA), 0, 'as mensagens da campanha excluída saem junto')
    assert.equal(Number(campaignA), 0)
    assert.equal(Number(remainingB), 1, 'a outra campanha permanece')
  })

  it('apagar uma mensagem avulsa continua proibido: a proteção do histórico segue valendo fora da exclusão da campanha', () => {
    const db = openDatabase(newPath())
    runMigrations(db)
    const a = createCampaign(db, { name: 'A', description: null }).id
    db.prepare(
      `INSERT INTO narrative_messages (id, campaignId, sequence, role, kind, content, createdAt)
       VALUES ('00000000-0000-4000-8000-0000000000a1', ?, 1, 'player', 'action', 'de A', 'x')`,
    ).run(a)
    assert.throws(() => db.prepare("DELETE FROM narrative_messages WHERE id = '00000000-0000-4000-8000-0000000000a1'").run(), /não podem ser apagadas/)
    db.close()
  })
})
