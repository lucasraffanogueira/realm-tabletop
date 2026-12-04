// Testes da exclusão protegida de campanhas (COMANDO 073-P): campanha sem guias, com um e com vários guias,
// histórico narrativo com guias, cancelamento (nenhuma requisição), confirmação incompleta ou divergente,
// falha injetada durante a operação (desfazimento completo), isolamento entre campanhas e banco sem a 0006.
// Somente bancos temporários criados pela pasta protegida de testes.
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { after, describe, it } from 'node:test'
import { buildApp } from './app.js'
import { createCampaign } from './db/campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './db/connection.js'
import { createGmGuide, type NewGmGuide } from './db/gmGuideRepository.js'
import { createNarrativeMessage } from './db/narrativeRepository.js'
import { migrations, runMigrations } from './db/migrations.js'
import { createTestSandbox } from './db/writeGuard.js'

const tempDir = createTestSandbox('realm-tabletop-campaign-deletion-test-')
let counter = 0

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

function newPath(): string {
  counter += 1
  const path = join(tempDir, `del-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH, 'O teste nunca pode usar o banco principal')
  return path
}

type Db = ReturnType<typeof openDatabase>

function guideInput(title: string): NewGmGuide {
  return { title, description: '', content: `Texto de ${title}`, tags: [], enabled: true, origin: 'manual', sourceFileName: null }
}

// Banco atualizado com a campanha alvo e a campanha vizinha (para provar o isolamento).
function setup(guides: number, archivedGuides = 0): { path: string; target: string; neighbour: string } {
  const path = newPath()
  const db: Db = openDatabase(path)
  runMigrations(db)
  const target = createCampaign(db, { name: 'Campanha alvo', description: null }).id
  const neighbour = createCampaign(db, { name: 'Campanha vizinha', description: null }).id
  for (let i = 0; i < guides; i += 1) {
    const created = createGmGuide(db, target, guideInput(`Guia ${i + 1}`))
    assert.equal(created.status, 'created')
    if (i < archivedGuides && created.status === 'created') {
      db.prepare('UPDATE gm_guides SET archivedAt = ? WHERE id = ?').run('2026-11-21T10:00:00.000Z', created.guide.id)
    }
  }
  for (let i = 0; i < 2; i += 1) createGmGuide(db, neighbour, guideInput(`Vizinho ${i + 1}`))
  db.close()
  return { path, target, neighbour }
}

async function withApp<T>(path: string, run: (app: FastifyInstance) => Promise<T>): Promise<T> {
  const app = buildApp({ databasePath: path, logger: false })
  await app.ready()
  try {
    return await run(app)
  } finally {
    await app.close()
  }
}

function count(path: string, sql: string, ...params: string[]): number {
  const db: Db = openDatabase(path)
  try {
    return Number((db.prepare(sql).get(...params) as { n: number }).n)
  } finally {
    db.close()
  }
}

const guidesOf = (path: string, campaign: string) => count(path, 'SELECT COUNT(*) AS n FROM gm_guides WHERE campaignId = ?', campaign)
const revisionsOf = (path: string, campaign: string) => count(path, 'SELECT COUNT(*) AS n FROM gm_guide_revisions WHERE campaignId = ?', campaign)
const campaignCount = (path: string, id: string) => count(path, 'SELECT COUNT(*) AS n FROM campaigns WHERE id = ?', id)

describe('campanha sem GM Guides: comportamento anterior preservado', () => {
  it('o aviso mostra zero guias e a exclusão sem corpo continua removendo a campanha (204)', async () => {
    const { path, target } = setup(0)
    await withApp(path, async (app) => {
      const preview = await app.inject({ method: 'GET', url: `/campaigns/${target}/deletion-preview` })
      assert.equal(preview.statusCode, 200)
      assert.equal(preview.json().gmGuides.total, 0)
      assert.deepEqual(preview.json().narrative, { messages: 0, turns: 0 })
      assert.equal(preview.json().migrationApplied, true)
      const res = await app.inject({ method: 'DELETE', url: `/campaigns/${target}` })
      assert.equal(res.statusCode, 204)
    })
    assert.equal(campaignCount(path, target), 0, 'a campanha sem guias precisa ser removida')
  })
})

describe('campanha com GM Guides: aviso, confirmação validada pelo servidor', () => {
  it('um guia: sem confirmação responde 409 com a quantidade e nada é removido', async () => {
    const { path, target } = setup(1)
    await withApp(path, async (app) => {
      const preview = await app.inject({ method: 'GET', url: `/campaigns/${target}/deletion-preview` })
      assert.equal(preview.json().gmGuides.total, 1)
      const res = await app.inject({ method: 'DELETE', url: `/campaigns/${target}` })
      assert.equal(res.statusCode, 409)
      assert.equal(res.json().code, 'gm_guides_confirmation_required')
      assert.equal(res.json().gmGuideCount, 1)
    })
    assert.equal(campaignCount(path, target), 1, 'sem confirmação, a campanha não pode ser removida')
    assert.equal(guidesOf(path, target), 1, 'sem confirmação, o guia não pode ser removido')
  })

  it('vários guias: nome errado, contagem divergente e confirmação incompleta são recusados sem apagar nada', async () => {
    const { path, target } = setup(3, 1)
    await withApp(path, async (app) => {
      const preview = await app.inject({ method: 'GET', url: `/campaigns/${target}/deletion-preview` })
      assert.equal(preview.json().gmGuides.total, 3)
      assert.equal(preview.json().gmGuides.archived, 1)
      const url = `/campaigns/${target}`
      const wrongName = await app.inject({ method: 'DELETE', url, payload: { confirmName: 'campanha alvo', expectedGmGuideCount: 3 } })
      assert.equal(wrongName.statusCode, 400)
      assert.equal(wrongName.json().code, 'name_mismatch')
      const staleCount = await app.inject({ method: 'DELETE', url, payload: { confirmName: 'Campanha alvo', expectedGmGuideCount: 2 } })
      assert.equal(staleCount.statusCode, 409)
      assert.equal(staleCount.json().code, 'gm_guides_count_changed')
      assert.equal(staleCount.json().currentGmGuideCount, 3)
      const onlyName = await app.inject({ method: 'DELETE', url, payload: { confirmName: 'Campanha alvo' } })
      assert.equal(onlyName.statusCode, 409)
      assert.equal(onlyName.json().code, 'gm_guides_confirmation_required')
      const onlyCount = await app.inject({ method: 'DELETE', url, payload: { expectedGmGuideCount: 3 } })
      assert.equal(onlyCount.statusCode, 409)
      const badType = await app.inject({ method: 'DELETE', url, payload: { confirmName: 'Campanha alvo', expectedGmGuideCount: 'três' } })
      assert.equal(badType.statusCode, 400)
    })
    assert.equal(campaignCount(path, target), 1, 'a campanha não pode ser apagada pelas recusas')
    assert.equal(guidesOf(path, target), 3, 'nenhum guia pode ser apagado pelas recusas')
  })

  it('confirmação completa (nome exato e contagem atual) exclui a campanha e toda a sua árvore (guias e revisões)', async () => {
    const { path, target, neighbour } = setup(3, 1)
    assert.equal(revisionsOf(path, target), 3)
    await withApp(path, async (app) => {
      const res = await app.inject({ method: 'DELETE', url: `/campaigns/${target}`, payload: { confirmName: 'Campanha alvo', expectedGmGuideCount: 3 } })
      assert.equal(res.statusCode, 204)
      assert.equal((await app.inject({ method: 'GET', url: `/campaigns/${target}/deletion-preview` })).statusCode, 404)
    })
    assert.equal(campaignCount(path, target), 0)
    assert.equal(guidesOf(path, target), 0, 'nenhum guia da campanha excluída pode sobrar')
    assert.equal(revisionsOf(path, target), 0, 'nenhuma revisão da campanha excluída pode sobrar')
    assert.equal(guidesOf(path, neighbour), 2, 'a campanha vizinha não pode perder nada')
  })

  it('cancelar (nenhuma requisição de exclusão) preserva todos os dados', async () => {
    const { path, target } = setup(2)
    await withApp(path, async (app) => {
      await app.inject({ method: 'GET', url: `/campaigns/${target}/deletion-preview` })
    })
    assert.equal(campaignCount(path, target), 1)
    assert.equal(guidesOf(path, target), 2)
    assert.equal(revisionsOf(path, target), 2)
  })

  it('campanha inexistente: 404 no aviso e na exclusão', async () => {
    const { path } = setup(0)
    await withApp(path, async (app) => {
      const missing = '00000000-0000-4000-8000-000000000000'
      assert.equal((await app.inject({ method: 'GET', url: `/campaigns/${missing}/deletion-preview` })).statusCode, 404)
      assert.equal((await app.inject({ method: 'DELETE', url: `/campaigns/${missing}` })).statusCode, 404)
    })
  })
})

// Decisão de 22/11/2026: excluir a campanha exclui tudo o que é dela, inclusive o histórico narrativo.
describe('histórico narrativo: a exclusão leva o histórico junto', () => {
  it('o aviso mostra o histórico (mensagens e rodadas) e a exclusão com confirmação completa remove a campanha e tudo o que é dela', async () => {
    const { path, target, neighbour } = setup(2)
    await withApp(path, async (app) => {
      const message = await app.inject({
        method: 'POST',
        url: `/campaigns/${target}/narrative/messages`,
        payload: { role: 'player', kind: 'action', content: 'Eu abro a porta', authorName: null, replyToId: null, regeneratesId: null },
      })
      assert.equal(message.statusCode, 201)
      const preview = await app.inject({ method: 'GET', url: `/campaigns/${target}/deletion-preview` })
      assert.equal(preview.json().narrative.messages, 1)
      assert.equal(preview.json().migrationApplied, true)
      const res = await app.inject({ method: 'DELETE', url: `/campaigns/${target}`, payload: { confirmName: 'Campanha alvo', expectedGmGuideCount: 2 } })
      assert.equal(res.statusCode, 204, res.body)
    })
    assert.equal(campaignCount(path, target), 0, 'a campanha sai')
    assert.equal(count(path, 'SELECT COUNT(*) AS n FROM narrative_messages WHERE campaignId = ?', target), 0, 'as mensagens saem')
    assert.equal(guidesOf(path, target), 0, 'os guias saem')
    assert.equal(guidesOf(path, neighbour), 2, 'a campanha vizinha não perde nada')
  })

  it('histórico sem o nome exato: 409 name_confirmation_required e nada é removido', async () => {
    const { path, target } = setup(0)
    const db: Db = openDatabase(path)
    createNarrativeMessage(db, target, { role: 'player', kind: 'action', authorName: null, content: 'Ação', replyToId: null, regeneratesId: null })
    db.close()
    await withApp(path, async (app) => {
      const noName = await app.inject({ method: 'DELETE', url: `/campaigns/${target}` })
      assert.equal(noName.statusCode, 409)
      assert.equal(noName.json().code, 'name_confirmation_required')
      const wrong = await app.inject({ method: 'DELETE', url: `/campaigns/${target}`, payload: { confirmName: 'campanha alvo' } })
      assert.equal(wrong.statusCode, 400)
      assert.equal(wrong.json().code, 'name_mismatch')
    })
    assert.equal(campaignCount(path, target), 1)
    assert.equal(count(path, 'SELECT COUNT(*) AS n FROM narrative_messages WHERE campaignId = ?', target), 1)
  })

  it('banco sem a migração 0010 com histórico: recusa com deletion_migration_pending e nada é removido', async () => {
    const path = newPath()
    const db: Db = openDatabase(path)
    runMigrations(db, migrations.slice(0, 9))
    const target = createCampaign(db, { name: 'Campanha alvo', description: null }).id
    createNarrativeMessage(db, target, { role: 'player', kind: 'action', authorName: null, content: 'Ação', replyToId: null, regeneratesId: null })
    db.close()
    await withApp(path, async (app) => {
      const preview = await app.inject({ method: 'GET', url: `/campaigns/${target}/deletion-preview` })
      assert.equal(preview.json().migrationApplied, false)
      const res = await app.inject({ method: 'DELETE', url: `/campaigns/${target}`, payload: { confirmName: 'Campanha alvo' } })
      assert.equal(res.statusCode, 409)
      assert.equal(res.json().code, 'deletion_migration_pending')
      assert.match(res.json().error, /migração 0010/)
    })
    assert.equal(campaignCount(path, target), 1, 'nada pode ser removido sem a migração')
    assert.equal(count(path, 'SELECT COUNT(*) AS n FROM narrative_messages WHERE campaignId = ?', target), 1)
  })
})

describe('falha durante a operação: desfazimento completo, sem exclusão parcial', () => {
  it('uma falha injetada na remoção das revisões desfaz tudo: campanha, guias e revisões continuam', async () => {
    const { path, target } = setup(3)
    const setupDb: Db = openDatabase(path)
    setupDb.exec(
      "CREATE TRIGGER test_falha_injetada BEFORE DELETE ON gm_guide_revisions BEGIN SELECT RAISE(ABORT, 'falha injetada no teste'); END;",
    )
    setupDb.close()
    await withApp(path, async (app) => {
      const res = await app.inject({ method: 'DELETE', url: `/campaigns/${target}`, payload: { confirmName: 'Campanha alvo', expectedGmGuideCount: 3 } })
      assert.equal(res.statusCode, 500)
      assert.doesNotMatch(res.body, /falha injetada|SQLITE|sqlite/i, 'o erro não pode vazar detalhes do banco')
    })
    assert.equal(campaignCount(path, target), 1, 'a campanha precisa continuar existindo')
    assert.equal(guidesOf(path, target), 3, 'nenhum guia pode ter sido removido')
    assert.equal(revisionsOf(path, target), 3, 'nenhuma revisão pode ter sido removida')
    const cleanup: Db = openDatabase(path)
    cleanup.exec('DROP TRIGGER test_falha_injetada')
    cleanup.close()
    await withApp(path, async (app) => {
      const retry = await app.inject({ method: 'DELETE', url: `/campaigns/${target}`, payload: { confirmName: 'Campanha alvo', expectedGmGuideCount: 3 } })
      assert.equal(retry.statusCode, 204, 'depois de removida a falha, a exclusão confirmada conclui')
    })
    assert.equal(campaignCount(path, target), 0)
  })
})

describe('banco sem a migração 0006 (campanhas antigas)', () => {
  it('sem tabela de GM Guides, a exclusão continua funcionando como antes', async () => {
    const path = newPath()
    const db: Db = openDatabase(path)
    runMigrations(db, migrations.slice(0, 5))
    const target = createCampaign(db, { name: 'Antiga', description: null }).id
    db.close()
    await withApp(path, async (app) => {
      const preview = await app.inject({ method: 'GET', url: `/campaigns/${target}/deletion-preview` })
      assert.equal(preview.statusCode, 200)
      assert.equal(preview.json().gmGuides.total, 0)
      assert.equal((await app.inject({ method: 'DELETE', url: `/campaigns/${target}` })).statusCode, 204)
    })
  })
})
