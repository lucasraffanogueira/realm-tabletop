// Testes HTTP das NPC Cards (app.inject) em bancos temporários: contrato, cor, versão e concorrência, arquivamento,
// exclusão protegida, revisões e restauração, isolamento entre campanhas, contexto para o narrador futuro, comportamento
// sem a migração 0007 e a exclusão de campanha que considera as fichas (COMANDO 074, estendendo o COMANDO 073-P).
import assert from 'node:assert/strict'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { after, describe, it } from 'node:test'
import { buildApp } from './app.js'
import { createCampaign } from './db/campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './db/connection.js'
import { createGmGuide } from './db/gmGuideRepository.js'
import { migrations, runMigrations } from './db/migrations.js'
import { NPC_COLOR_PALETTE } from './npcCardColors.js'
import { NPC_TEXT_LIMITS, type NpcCard } from './db/npcCardRepository.js'
import { createTestSandbox } from './db/writeGuard.js'

const tempDir = createTestSandbox('realm-tabletop-npc-api-test-')
let counter = 0

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

function newPath(): string {
  counter += 1
  const path = join(tempDir, `npc-api-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH, 'O teste nunca pode usar o banco principal')
  return path
}

interface Fixture {
  path: string
  a: string
  b: string
}

// Banco atualizado (0001 a 0007) com duas campanhas: A e B (para provar o isolamento).
function setup(): Fixture {
  const path = newPath()
  const db = openDatabase(path)
  runMigrations(db)
  const a = createCampaign(db, { name: 'Campanha A', description: null }).id
  const b = createCampaign(db, { name: 'Campanha B', description: null }).id
  db.close()
  return { path, a, b }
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

const base = (campaignId: string) => `/campaigns/${campaignId}/npc-cards`
const cardUrl = (campaignId: string, cardId: string) => `${base(campaignId)}/${cardId}`

async function create(app: FastifyInstance, campaignId: string, body: Record<string, unknown>) {
  return app.inject({ method: 'POST', url: base(campaignId), payload: body })
}

async function createCard(app: FastifyInstance, campaignId: string, body: Record<string, unknown>): Promise<NpcCard> {
  const reply = await create(app, campaignId, body)
  assert.equal(reply.statusCode, 201, `criação falhou: ${reply.body}`)
  return reply.json().card as NpcCard
}

async function countCards(app: FastifyInstance, campaignId: string): Promise<number> {
  return (await app.inject({ method: 'GET', url: base(campaignId) })).json().cards.length as number
}

// Banco na 0006 (sem as NPC Cards), com campanha e um GM Guide, para os testes de compatibilidade.
function databaseAt0006(): { path: string; campaign: string } {
  const path = newPath()
  const db = openDatabase(path)
  runMigrations(db, migrations.slice(0, 6))
  const campaign = createCampaign(db, { name: 'Campanha antiga', description: null }).id
  createGmGuide(db, campaign, { title: 'Guia', description: '', content: 'texto', tags: [], enabled: true, origin: 'manual', sourceFileName: null })
  db.close()
  return { path, campaign }
}

describe('NPC Cards: criação, cor e validação', () => {
  it('criar sem cor usa a primeira cor livre da paleta; a próxima ficha recebe a seguinte', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const first = await createCard(app, a, { name: 'Mira' })
      const second = await createCard(app, a, { name: 'Torin' })
      assert.equal(first.color, NPC_COLOR_PALETTE[0])
      assert.equal(second.color, NPC_COLOR_PALETTE[1])
      assert.equal(first.version, 1)
      assert.equal(first.enabled, true)
      assert.equal(first.archived, false)
      assert.deepEqual(first.tags, [])
      assert.equal(first.role, '')
    })
  })

  it('cor informada em #rgb é gravada como #RRGGBB em maiúsculas', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const card = await createCard(app, a, { name: 'Mira', color: '#abc' })
      assert.equal(card.color, '#AABBCC')
    })
  })

  it('cor inválida, nome vazio e texto acima do limite são recusados com mensagem e nada é gravado', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const badColor = await create(app, a, { name: 'Mira', color: 'azul' })
      assert.equal(badColor.statusCode, 400)
      assert.match(badColor.json().error, /hexadecimal/)
      assert.equal((await create(app, a, { name: '   ' })).statusCode, 400)
      const longText = await create(app, a, { name: 'Mira', description: 'd'.repeat(NPC_TEXT_LIMITS.description + 1) })
      assert.equal(longText.statusCode, 400)
      assert.match(longText.json().error, /não é cortado/)
      assert.equal(await countCards(app, a), 0, 'nenhuma recusa pode deixar ficha gravada')
    })
  })

  it('campanha inexistente responde 404; identificador malformado responde 400', async () => {
    const { path } = setup()
    await withApp(path, async (app) => {
      const missing = '99999999-9999-4999-8999-999999999999'
      assert.equal((await create(app, missing, { name: 'Mira' })).statusCode, 404)
      assert.equal((await app.inject({ method: 'GET', url: base('nao-e-uuid') })).statusCode, 400)
    })
  })

  it('corpo que não é um objeto é recusado', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const reply = await app.inject({ method: 'POST', url: base(a), payload: ['Mira'] })
      assert.equal(reply.statusCode, 400)
    })
  })
})

describe('listagem, detalhe e ordem', () => {
  it('a lista traz o resumo (sem os textos longos) e o detalhe traz todos os campos', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const card = await createCard(app, a, { name: 'Mira', role: 'Capitã', notes: 'Segredo do porto' })
      const list = (await app.inject({ method: 'GET', url: base(a) })).json().cards as Record<string, unknown>[]
      assert.equal(list.length, 1)
      assert.equal(list[0].name, 'Mira')
      assert.equal('notes' in list[0], false, 'o resumo não traz as notas livres')
      const detail = (await app.inject({ method: 'GET', url: cardUrl(a, card.id) })).json().card as NpcCard
      assert.equal(detail.role, 'Capitã')
      assert.equal(detail.notes, 'Segredo do porto')
    })
  })

  it('reordenação: a lista precisa conter exatamente as fichas da campanha; divergência responde 409 com a lista atual', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const one = await createCard(app, a, { name: 'Um' })
      const two = await createCard(app, a, { name: 'Dois' })
      const ok = await app.inject({ method: 'PUT', url: `${base(a)}/order`, payload: { orderedIds: [two.id, one.id] } })
      assert.equal(ok.statusCode, 200)
      assert.deepEqual(
        ok.json().cards.map((c: NpcCard) => c.name),
        ['Dois', 'Um'],
      )
      const partial = await app.inject({ method: 'PUT', url: `${base(a)}/order`, payload: { orderedIds: [one.id] } })
      assert.equal(partial.statusCode, 409)
      assert.equal(partial.json().currentIds.length, 2)
      const repeated = await app.inject({ method: 'PUT', url: `${base(a)}/order`, payload: { orderedIds: [one.id, one.id] } })
      assert.equal(repeated.statusCode, 400)
    })
  })
})

describe('alteração com versão e controle de concorrência', () => {
  it('alterar com a versão atual grava a nova versão e uma revisão; um envio sem mudança não cria versão', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const card = await createCard(app, a, { name: 'Mira' })
      const edited = await app.inject({ method: 'PATCH', url: cardUrl(a, card.id), payload: { expectedVersion: 1, role: 'Capitã da guarda' } })
      assert.equal(edited.statusCode, 200)
      assert.equal(edited.json().card.version, 2)
      assert.equal(edited.json().changed, true)
      const same = await app.inject({ method: 'PATCH', url: cardUrl(a, card.id), payload: { expectedVersion: 2, role: 'Capitã da guarda' } })
      assert.equal(same.json().changed, false)
      assert.equal(same.json().card.version, 2)
      const revisions = (await app.inject({ method: 'GET', url: `${cardUrl(a, card.id)}/revisions` })).json().revisions
      assert.deepEqual(
        revisions.map((r: { version: number }) => r.version),
        [2, 1],
      )
    })
  })

  it('mudar só a cor também é alteração de conteúdo (nova versão e revisão)', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const card = await createCard(app, a, { name: 'Mira', color: '#E0B25A' })
      const recolored = await app.inject({ method: 'PATCH', url: cardUrl(a, card.id), payload: { expectedVersion: 1, color: '#56ccf2' } })
      assert.equal(recolored.statusCode, 200)
      assert.equal(recolored.json().card.color, '#56CCF2')
      assert.equal(recolored.json().card.version, 2)
    })
  })

  it('versão desatualizada responde 409 com a versão atual, e nada muda', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const card = await createCard(app, a, { name: 'Mira' })
      await app.inject({ method: 'PATCH', url: cardUrl(a, card.id), payload: { expectedVersion: 1, personality: 'Calma' } })
      const stale = await app.inject({ method: 'PATCH', url: cardUrl(a, card.id), payload: { expectedVersion: 1, personality: 'Irritada' } })
      assert.equal(stale.statusCode, 409)
      assert.equal(stale.json().currentVersion, 2)
      const current = (await app.inject({ method: 'GET', url: cardUrl(a, card.id) })).json().card as NpcCard
      assert.equal(current.personality, 'Calma')
    })
  })

  it('duas alterações simultâneas com a mesma versão: uma grava, a outra recebe 409 (nenhuma sobrescreve)', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const card = await createCard(app, a, { name: 'Mira' })
      const [x, y] = await Promise.all([
        app.inject({ method: 'PATCH', url: cardUrl(a, card.id), payload: { expectedVersion: 1, role: 'Primeira' } }),
        app.inject({ method: 'PATCH', url: cardUrl(a, card.id), payload: { expectedVersion: 1, role: 'Segunda' } }),
      ])
      assert.deepEqual([x.statusCode, y.statusCode].sort(), [200, 409])
      const current = (await app.inject({ method: 'GET', url: cardUrl(a, card.id) })).json().card as NpcCard
      assert.equal(current.version, 2)
      assert.ok(['Primeira', 'Segunda'].includes(current.role))
    })
  })

  it('ativar, desativar e arquivar não criam revisão e não mudam a versão', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const card = await createCard(app, a, { name: 'Mira' })
      const off = await app.inject({ method: 'PATCH', url: `${cardUrl(a, card.id)}/state`, payload: { enabled: false } })
      assert.equal(off.json().card.enabled, false)
      const archived = await app.inject({ method: 'PATCH', url: `${cardUrl(a, card.id)}/state`, payload: { archived: true } })
      assert.equal(archived.json().card.archived, true)
      assert.equal(archived.json().card.version, 1)
      const revisions = (await app.inject({ method: 'GET', url: `${cardUrl(a, card.id)}/revisions` })).json().revisions
      assert.equal(revisions.length, 1)
    })
  })
})

describe('arquivamento e exclusão protegida', () => {
  it('excluir uma ficha que não está arquivada responde 409 e a ficha continua', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const card = await createCard(app, a, { name: 'Mira' })
      const reply = await app.inject({ method: 'DELETE', url: cardUrl(a, card.id), payload: { confirmName: 'Mira' } })
      assert.equal(reply.statusCode, 409)
      assert.equal((await app.inject({ method: 'GET', url: cardUrl(a, card.id) })).statusCode, 200)
    })
  })

  it('excluir arquivada com nome diferente responde 400 e nada é apagado', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const card = await createCard(app, a, { name: 'Mira' })
      await app.inject({ method: 'PATCH', url: `${cardUrl(a, card.id)}/state`, payload: { archived: true } })
      const reply = await app.inject({ method: 'DELETE', url: cardUrl(a, card.id), payload: { confirmName: 'mira' } })
      assert.equal(reply.statusCode, 400)
      assert.equal((await app.inject({ method: 'GET', url: cardUrl(a, card.id) })).statusCode, 200)
    })
  })

  it('excluir arquivada com o nome exato: 204, a ficha e as revisões somem', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const card = await createCard(app, a, { name: 'Mira' })
      await app.inject({ method: 'PATCH', url: cardUrl(a, card.id), payload: { expectedVersion: 1, role: 'Nova' } })
      await app.inject({ method: 'PATCH', url: `${cardUrl(a, card.id)}/state`, payload: { archived: true } })
      const deleted = await app.inject({ method: 'DELETE', url: cardUrl(a, card.id), payload: { confirmName: 'Mira' } })
      assert.equal(deleted.statusCode, 204)
      assert.equal((await app.inject({ method: 'GET', url: cardUrl(a, card.id) })).statusCode, 404)
      assert.equal((await app.inject({ method: 'GET', url: `${cardUrl(a, card.id)}/revisions` })).statusCode, 404)
    })
  })

  it('desarquivar devolve a ficha à lista com a mesma versão e o mesmo conteúdo', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const card = await createCard(app, a, { name: 'Mira', role: 'Guarda' })
      await app.inject({ method: 'PATCH', url: `${cardUrl(a, card.id)}/state`, payload: { archived: true } })
      const back = await app.inject({ method: 'PATCH', url: `${cardUrl(a, card.id)}/state`, payload: { archived: false } })
      assert.equal(back.json().card.archived, false)
      assert.equal(back.json().card.version, 1)
      assert.equal(back.json().card.role, 'Guarda')
    })
  })
})

describe('revisões e restauração', () => {
  it('lista revisões sem os textos e consulta uma versão com o conteúdo daquela versão', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const card = await createCard(app, a, { name: 'Mira', personality: 'Versão um' })
      await app.inject({ method: 'PATCH', url: cardUrl(a, card.id), payload: { expectedVersion: 1, personality: 'Versão dois' } })
      const list = (await app.inject({ method: 'GET', url: `${cardUrl(a, card.id)}/revisions` })).json().revisions
      assert.equal(list[0].personality, undefined)
      const v1 = (await app.inject({ method: 'GET', url: `${cardUrl(a, card.id)}/revisions/1` })).json().revision
      assert.equal(v1.personality, 'Versão um')
      assert.equal((await app.inject({ method: 'GET', url: `${cardUrl(a, card.id)}/revisions/9` })).statusCode, 404)
    })
  })

  it('restaurar uma versão antiga cria uma NOVA versão com nome e cor dela; o histórico não muda', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const card = await createCard(app, a, { name: 'Mira', color: '#E0B25A' })
      await app.inject({ method: 'PATCH', url: cardUrl(a, card.id), payload: { expectedVersion: 1, name: 'Mirella', color: '#56CCF2' } })
      const before = (await app.inject({ method: 'GET', url: `${cardUrl(a, card.id)}/revisions` })).json().revisions
      const restored = await app.inject({
        method: 'POST',
        url: `${cardUrl(a, card.id)}/revisions/1/restore`,
        payload: { expectedVersion: 2 },
      })
      assert.equal(restored.statusCode, 200)
      assert.equal(restored.json().card.name, 'Mira')
      assert.equal(restored.json().card.color, '#E0B25A')
      assert.equal(restored.json().card.version, 3)
      const after = (await app.inject({ method: 'GET', url: `${cardUrl(a, card.id)}/revisions` })).json().revisions
      assert.equal(after.length, before.length + 1)
      assert.equal(after[0].origin, 'restore')
      assert.equal(after[1].origin, before[0].origin, 'as revisões antigas permanecem iguais')
    })
  })

  it('restaurar com versão desatualizada responde 409; versão inexistente responde 404', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const card = await createCard(app, a, { name: 'Mira' })
      await app.inject({ method: 'PATCH', url: cardUrl(a, card.id), payload: { expectedVersion: 1, role: 'Outra' } })
      const stale = await app.inject({ method: 'POST', url: `${cardUrl(a, card.id)}/revisions/1/restore`, payload: { expectedVersion: 1 } })
      assert.equal(stale.statusCode, 409)
      const missing = await app.inject({ method: 'POST', url: `${cardUrl(a, card.id)}/revisions/9/restore`, payload: { expectedVersion: 2 } })
      assert.equal(missing.statusCode, 404)
    })
  })
})

describe('isolamento entre campanhas', () => {
  it('a ficha da campanha B não é lida, alterada, arquivada nem restaurada pela campanha A', async () => {
    const { path, a, b } = setup()
    await withApp(path, async (app) => {
      const cardB = await createCard(app, b, { name: 'Da B' })
      assert.equal((await app.inject({ method: 'GET', url: cardUrl(a, cardB.id) })).statusCode, 404)
      assert.equal((await app.inject({ method: 'PATCH', url: cardUrl(a, cardB.id), payload: { expectedVersion: 1, role: 'X' } })).statusCode, 404)
      assert.equal((await app.inject({ method: 'PATCH', url: `${cardUrl(a, cardB.id)}/state`, payload: { archived: true } })).statusCode, 404)
      assert.equal((await app.inject({ method: 'POST', url: `${cardUrl(a, cardB.id)}/revisions/1/restore`, payload: { expectedVersion: 1 } })).statusCode, 404)
      const stillB = (await app.inject({ method: 'GET', url: cardUrl(b, cardB.id) })).json().card as NpcCard
      assert.equal(stillB.archived, false)
      assert.equal(stillB.role, '')
    })
  })

  it('reordenar com identificadores de outra campanha responde 409 e nada muda', async () => {
    const { path, a, b } = setup()
    await withApp(path, async (app) => {
      await createCard(app, a, { name: 'Da A' })
      const cardB = await createCard(app, b, { name: 'Da B' })
      const reply = await app.inject({ method: 'PUT', url: `${base(a)}/order`, payload: { orderedIds: [cardB.id] } })
      assert.equal(reply.statusCode, 409)
      assert.equal(await countCards(app, a), 1)
    })
  })
})

describe('contexto para o narrador futuro (sem chamada de IA)', () => {
  it('o contexto ativo traz só fichas habilitadas e não arquivadas, na ordem, com a cor de cada uma', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const one = await createCard(app, a, { name: 'Mira', color: '#E0B25A', personality: 'Desconfiada' })
      const two = await createCard(app, a, { name: 'Torin', color: '#56CCF2' })
      const three = await createCard(app, a, { name: 'Arquivado', color: '#BB86FC' })
      await app.inject({ method: 'PATCH', url: `${cardUrl(a, three.id)}/state`, payload: { archived: true } })
      await app.inject({ method: 'PATCH', url: `${cardUrl(a, two.id)}/state`, payload: { enabled: false } })
      await app.inject({ method: 'PATCH', url: `${cardUrl(a, one.id)}/state`, payload: { enabled: true } })
      const context = (await app.inject({ method: 'GET', url: `${base(a)}/active` })).json()
      assert.deepEqual(
        context.cards.map((c: { name: string }) => c.name),
        ['Mira'],
      )
      assert.equal(context.cards[0].color, '#E0B25A')
      assert.match(context.contextText, /\[NPC_CARD id=[0-9a-f-]+ ordem=0 nome="Mira" cor=#E0B25A\]/)
      assert.match(context.contextText, /Personalidade: Desconfiada/)
      assert.doesNotMatch(context.contextText, /Torin|Arquivado/)
    })
  })

  it('campanha sem fichas ativas: contexto vazio e texto vazio', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const context = (await app.inject({ method: 'GET', url: `${base(a)}/active` })).json()
      assert.deepEqual(context.cards, [])
      assert.equal(context.contextText, '')
    })
  })
})

describe('banco sem a migração 0007 (ainda na 0006)', () => {
  it('as rotas de NPC Cards respondem 503 npc_cards_migration_pending, não criam tabela e não afetam os GM Guides', async () => {
    const { path, campaign } = databaseAt0006()
    await withApp(path, async (app) => {
      const list = await app.inject({ method: 'GET', url: base(campaign) })
      assert.equal(list.statusCode, 503)
      assert.equal(list.json().code, 'npc_cards_migration_pending')
      assert.equal((await create(app, campaign, { name: 'Mira' })).statusCode, 503)
      assert.equal((await app.inject({ method: 'GET', url: `${base(campaign)}/active` })).statusCode, 503)
      const guides = await app.inject({ method: 'GET', url: `/campaigns/${campaign}/gm-guides` })
      assert.equal(guides.statusCode, 200, 'os GM Guides continuam funcionando na 0006')
      assert.equal((await app.inject({ method: 'GET', url: '/campaigns' })).statusCode, 200)
    })
    const db = openDatabase(path)
    const table = db.prepare("SELECT 1 AS x FROM sqlite_master WHERE name = 'npc_cards'").get()
    db.close()
    assert.equal(table, undefined, 'nenhuma tabela pode ser criada silenciosamente pela leitura')
    assert.equal(existsSync(path), true)
  })
})

describe('exclusão de campanha considera as NPC Cards (estende a proteção do COMANDO 073-P)', () => {
  function addNarrative(path: string, campaignId: string): void {
    const db = openDatabase(path)
    db.prepare(
      `INSERT INTO narrative_messages (id, campaignId, sequence, role, kind, authorName, content, createdAt)
       VALUES ('44444444-4444-4444-8444-444444444444', ?, 1, 'player', 'action', 'Jogador', 'Abro a porta.', '2026-11-21T00:00:00.000Z')`,
    ).run(campaignId)
    db.close()
  }

  it('o aviso de exclusão mostra as fichas (total e arquivadas)', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const card = await createCard(app, a, { name: 'Mira' })
      await createCard(app, a, { name: 'Torin' })
      await app.inject({ method: 'PATCH', url: `${cardUrl(a, card.id)}/state`, payload: { archived: true } })
      const preview = await app.inject({ method: 'GET', url: `/campaigns/${a}/deletion-preview` })
      assert.equal(preview.statusCode, 200)
      assert.deepEqual(preview.json().npcCards, { total: 2, archived: 1 })
      assert.deepEqual(preview.json().gmGuides, { total: 0, archived: 0 })
    })
  })

  it('campanha com fichas e sem confirmação: 409 npc_cards_confirmation_required, e nada é removido', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await createCard(app, a, { name: 'Mira' })
      const reply = await app.inject({ method: 'DELETE', url: `/campaigns/${a}` })
      assert.equal(reply.statusCode, 409)
      assert.equal(reply.json().code, 'npc_cards_confirmation_required')
      assert.equal(reply.json().npcCardCount, 1)
      assert.equal(await countCards(app, a), 1)
    })
  })

  it('nome exato sem a quantidade de fichas: 409 npc_cards_confirmation_required', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await createCard(app, a, { name: 'Mira' })
      const reply = await app.inject({ method: 'DELETE', url: `/campaigns/${a}`, payload: { confirmName: 'Campanha A' } })
      assert.equal(reply.statusCode, 409)
      assert.equal(reply.json().code, 'npc_cards_confirmation_required')
    })
  })

  it('quantidade de fichas que mudou desde o aviso: 409 npc_cards_count_changed com a quantidade atual', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await createCard(app, a, { name: 'Mira' })
      await createCard(app, a, { name: 'Torin' })
      const reply = await app.inject({ method: 'DELETE', url: `/campaigns/${a}`, payload: { confirmName: 'Campanha A', expectedNpcCardCount: 1 } })
      assert.equal(reply.statusCode, 409)
      assert.equal(reply.json().code, 'npc_cards_count_changed')
      assert.equal(reply.json().currentNpcCardCount, 2)
      assert.equal(await countCards(app, a), 2)
    })
  })

  it('nome errado com a quantidade certa: 400 name_mismatch, nada removido', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await createCard(app, a, { name: 'Mira' })
      const reply = await app.inject({ method: 'DELETE', url: `/campaigns/${a}`, payload: { confirmName: 'campanha a', expectedNpcCardCount: 1 } })
      assert.equal(reply.statusCode, 400)
      assert.equal(reply.json().code, 'name_mismatch')
    })
  })

  it('confirmação completa: 204, a cascata leva fichas e revisões, e a campanha B fica intacta', async () => {
    const { path, a, b } = setup()
    await withApp(path, async (app) => {
      await createCard(app, a, { name: 'Mira' })
      const cardB = await createCard(app, b, { name: 'Da B' })
      const deleted = await app.inject({
        method: 'DELETE',
        url: `/campaigns/${a}`,
        payload: { confirmName: 'Campanha A', expectedGmGuideCount: 0, expectedNpcCardCount: 1 },
      })
      assert.equal(deleted.statusCode, 204)
      assert.equal((await app.inject({ method: 'GET', url: base(a) })).statusCode, 404)
      assert.equal((await app.inject({ method: 'GET', url: cardUrl(b, cardB.id) })).statusCode, 200)
    })
    const db = openDatabase(path)
    const revisions = (db.prepare('SELECT COUNT(*) AS n FROM npc_card_revisions').get() as { n: number }).n
    db.close()
    assert.equal(revisions, 1, 'só a revisão da ficha da campanha B permanece')
  })

  it('campanha sem fichas nem guias: exclusão direta, sem corpo, como antes', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      assert.equal((await app.inject({ method: 'DELETE', url: `/campaigns/${a}` })).statusCode, 204)
    })
  })

  // Decisão de 22/11/2026: com histórico e fichas confirmadas, a exclusão leva as fichas e o histórico juntos.
  it('histórico narrativo com fichas confirmadas: a exclusão leva a campanha, as fichas e o histórico', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await createCard(app, a, { name: 'Mira' })
    })
    addNarrative(path, a)
    await withApp(path, async (app) => {
      const reply = await app.inject({
        method: 'DELETE',
        url: `/campaigns/${a}`,
        payload: { confirmName: 'Campanha A', expectedGmGuideCount: 0, expectedNpcCardCount: 1 },
      })
      assert.equal(reply.statusCode, 204, reply.body)
    })
    const db = openDatabase(path)
    try {
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM campaigns WHERE id = ?').get(a) as { n: number }).n, 0)
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM npc_cards WHERE campaignId = ?').get(a) as { n: number }).n, 0)
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM narrative_messages WHERE campaignId = ?').get(a) as { n: number }).n, 0)
    } finally {
      db.close()
    }
  })
})
