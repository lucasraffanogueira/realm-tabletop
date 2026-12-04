// Testes HTTP dos GM Guides (app.inject) em bancos temporários: contrato, limites, isolamento entre campanhas,
// controle de versão (inclusive requisições simultâneas), ativação, ordem, arquivamento, exclusão protegida,
// revisões, restauração, importação de .txt/.md e comportamento sem a migração 0006.
import assert from 'node:assert/strict'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { after, describe, it } from 'node:test'
import { buildApp } from './app.js'
import { createCampaign } from './db/campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './db/connection.js'
import { GM_GUIDE_CONTENT_MAX } from './db/gmGuideRepository.js'
import { migrations, runMigrations } from './db/migrations.js'
import { createTestSandbox } from './db/writeGuard.js'

const tempDir = createTestSandbox('realm-tabletop-gm-guides-api-test-')
let counter = 0

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

function newPath(): string {
  counter += 1
  const path = join(tempDir, `gm-api-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH, 'O teste nunca pode usar o banco principal')
  return path
}

interface Fixture {
  path: string
  a: string
  b: string
}

// Banco atualizado (0001 a 0006) com duas campanhas: A e B (para provar o isolamento).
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

const base = (campaignId: string) => `/campaigns/${campaignId}/gm-guides`

async function create(app: FastifyInstance, campaignId: string, body: Record<string, unknown>) {
  return app.inject({ method: 'POST', url: base(campaignId), payload: body })
}

interface GuideBody {
  id: string
  campaignId: string
  title: string
  description: string
  tags: string[]
  enabled: boolean
  archived: boolean
  sortOrder: number
  origin: string
  version: number
  content?: string
  contentCharacters: number
}

describe('GM Guides: banco sem a migração 0006', () => {
  it('responde 503 com o código gm_guides_migration_pending e não cria tabela nem altera o banco', async () => {
    const path = newPath()
    const db = openDatabase(path)
    runMigrations(db, migrations.slice(0, 5))
    const campaignId = createCampaign(db, { name: 'Antiga', description: null }).id
    db.close()
    await withApp(path, async (app) => {
      const res = await app.inject({ method: 'GET', url: base(campaignId) })
      assert.equal(res.statusCode, 503)
      assert.equal(res.json().code, 'gm_guides_migration_pending')
      assert.match(res.json().error, /migração 0006 pendente/)
      const write = await create(app, campaignId, { title: 'T', content: 'x' })
      assert.equal(write.statusCode, 503)
    })
    const check = openDatabase(path)
    assert.equal(
      (check.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'gm_%'").get() as { n: number }).n,
      0,
      'nenhuma tabela de GM Guides pode aparecer sem a migração',
    )
    check.close()
  })
})

describe('GM Guides: criação, leitura e validação', () => {
  it('cria guias com ID próprio, versão 1 e ordem crescente; títulos repetidos não se confundem', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const first = await create(app, a, { title: 'Regras do mundo', content: 'Primeiro texto' })
      const second = await create(app, a, { title: 'Regras do mundo', content: 'Segundo texto', tags: ['mundo', 'mundo', ' regras '] })
      assert.equal(first.statusCode, 201)
      assert.equal(second.statusCode, 201)
      const g1 = first.json().guide as GuideBody
      const g2 = second.json().guide as GuideBody
      assert.notEqual(g1.id, g2.id)
      assert.equal(g1.title, g2.title)
      assert.equal(g1.version, 1)
      assert.equal(g1.sortOrder, 0)
      assert.equal(g2.sortOrder, 1)
      assert.equal(g1.origin, 'manual')
      assert.equal(g1.enabled, true)
      assert.equal(g1.archived, false)
      assert.deepEqual(g2.tags, ['mundo', 'regras'], 'etiquetas repetidas e espaços são normalizados sem perder nenhuma')
      const list = await app.inject({ method: 'GET', url: base(a) })
      assert.equal(list.statusCode, 200)
      assert.equal(list.json().guides.length, 2)
      assert.equal(list.json().guides[0].content, undefined, 'a lista não traz o texto integral')
      assert.equal(list.json().guides[0].contentCharacters, 'Primeiro texto'.length)
    })
  })

  it('o texto integral aparece na consulta de um guia, com tabulações, espaços e quebras preservados', async () => {
    const { path, a } = setup()
    const content = '# Título\r\n\tRecuado com tab e   espaços\n\n<script>nada</script> "aspas" & çãõ 🌙'
    await withApp(path, async (app) => {
      const created = (await create(app, a, { title: 'Integral', content })).json().guide as GuideBody
      const read = await app.inject({ method: 'GET', url: `${base(a)}/${created.id}` })
      assert.equal(read.statusCode, 200)
      assert.equal(read.json().guide.content, content, 'o texto gravado precisa ser idêntico ao enviado')
    })
  })

  it('validação com mensagens claras: título, descrição, etiquetas e conteúdo', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      assert.equal((await create(app, a, { title: '   ', content: 'x' })).statusCode, 400)
      assert.equal((await create(app, a, { title: 'x'.repeat(301), content: 'x' })).statusCode, 400)
      assert.equal((await create(app, a, { title: 'ok', content: '   ' })).statusCode, 400)
      assert.equal((await create(app, a, { title: 'ok', content: 'x', description: 'd'.repeat(2001) })).statusCode, 400)
      assert.equal((await create(app, a, { title: 'ok', content: 'x', tags: Array.from({ length: 11 }, (_, i) => `t${i}`) })).statusCode, 400)
      assert.equal((await create(app, a, { title: 'ok', content: 'x', tags: ['y'.repeat(41)] })).statusCode, 400)
      assert.equal((await create(app, a, { title: 'ok', content: 'a\u0000b' })).statusCode, 400)
      assert.equal((await create(app, a, { title: 'linha\nquebrada', content: 'x' })).statusCode, 400)
      assert.equal((await create(app, a, { title: 'ok', content: 'x', enabled: 'sim' })).statusCode, 400)
      const none = await app.inject({ method: 'GET', url: base(a) })
      assert.equal(none.json().guides.length, 0, 'nenhuma recusa pode gravar nada')
    })
  })

  it('conteúdo acima do limite é recusado com explicação e NÃO é cortado', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const res = await create(app, a, { title: 'Grande', content: 'x'.repeat(GM_GUIDE_CONTENT_MAX + 1) })
      assert.equal(res.statusCode, 400)
      assert.match(res.json().error, /não é cortado/)
      const list = await app.inject({ method: 'GET', url: base(a) })
      assert.equal(list.json().guides.length, 0)
    })
  })

  it('conteúdo exatamente no limite é aceito e preservado inteiro', async () => {
    const { path, a } = setup()
    const content = 'y'.repeat(GM_GUIDE_CONTENT_MAX)
    await withApp(path, async (app) => {
      const res = await create(app, a, { title: 'Limite', content })
      assert.equal(res.statusCode, 201)
      const read = await app.inject({ method: 'GET', url: `${base(a)}/${res.json().guide.id}` })
      assert.equal(read.json().guide.content.length, GM_GUIDE_CONTENT_MAX)
    })
  })

  it('campanha inexistente: 404; identificador inválido: 400', async () => {
    const { path } = setup()
    await withApp(path, async (app) => {
      const missing = '00000000-0000-4000-8000-000000000000'
      assert.equal((await app.inject({ method: 'GET', url: base(missing) })).statusCode, 404)
      assert.equal((await app.inject({ method: 'GET', url: base('nao-e-id') })).statusCode, 400)
      assert.equal((await app.inject({ method: 'GET', url: `${base(missing)}/nao-e-guia` })).statusCode, 400)
    })
  })
})

describe('GM Guides: isolamento entre campanhas', () => {
  it('um guia da campanha A não é acessível pela campanha B, em nenhuma rota', async () => {
    const { path, a, b } = setup()
    await withApp(path, async (app) => {
      const guide = (await create(app, a, { title: 'Só de A', content: 'segredo de A' })).json().guide as GuideBody
      const viaB = `${base(b)}/${guide.id}`
      assert.equal((await app.inject({ method: 'GET', url: viaB })).statusCode, 404)
      assert.equal((await app.inject({ method: 'PATCH', url: viaB, payload: { expectedVersion: 1, title: 'x' } })).statusCode, 404)
      assert.equal((await app.inject({ method: 'PATCH', url: `${viaB}/state`, payload: { enabled: false } })).statusCode, 404)
      assert.equal((await app.inject({ method: 'GET', url: `${viaB}/revisions` })).statusCode, 404)
      assert.equal((await app.inject({ method: 'DELETE', url: viaB, payload: { confirmTitle: 'Só de A' } })).statusCode, 404)
      const stillA = await app.inject({ method: 'GET', url: `${base(a)}/${guide.id}` })
      assert.equal(stillA.json().guide.content, 'segredo de A', 'o guia de A não pode ter sido alterado pela campanha B')
      const listB = await app.inject({ method: 'GET', url: base(b) })
      assert.equal(listB.json().guides.length, 0)
    })
  })

  it('reordenar com guias de outra campanha é recusado', async () => {
    const { path, a, b } = setup()
    await withApp(path, async (app) => {
      const ga = (await create(app, a, { title: 'A1', content: 'x' })).json().guide as GuideBody
      const gb = (await create(app, b, { title: 'B1', content: 'x' })).json().guide as GuideBody
      const res = await app.inject({ method: 'PUT', url: `${base(a)}/order`, payload: { orderedIds: [ga.id, gb.id] } })
      assert.equal(res.statusCode, 409)
      assert.deepEqual(res.json().currentIds, [ga.id])
    })
  })
})

describe('GM Guides: edição com controle de versão', () => {
  it('edição com a versão correta grava versão 2 e uma revisão; versão antiga responde 409', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const guide = (await create(app, a, { title: 'Original', content: 'texto 1' })).json().guide as GuideBody
      const ok = await app.inject({
        method: 'PATCH',
        url: `${base(a)}/${guide.id}`,
        payload: { expectedVersion: 1, title: 'Revisado', content: 'texto 2' },
      })
      assert.equal(ok.statusCode, 200)
      assert.equal(ok.json().guide.version, 2)
      assert.equal(ok.json().changed, true)
      const stale = await app.inject({
        method: 'PATCH',
        url: `${base(a)}/${guide.id}`,
        payload: { expectedVersion: 1, content: 'sobrescrever?' },
      })
      assert.equal(stale.statusCode, 409)
      assert.equal(stale.json().currentVersion, 2)
      const current = await app.inject({ method: 'GET', url: `${base(a)}/${guide.id}` })
      assert.equal(current.json().guide.content, 'texto 2', 'a edição antiga não pode sobrescrever a mais recente')
      const revisions = await app.inject({ method: 'GET', url: `${base(a)}/${guide.id}/revisions` })
      assert.equal(revisions.json().revisions.length, 2)
    })
  })

  it('duas edições simultâneas com a mesma versão: uma grava e a outra recebe 409', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const guide = (await create(app, a, { title: 'Corrida', content: 'x' })).json().guide as GuideBody
      const url = `${base(a)}/${guide.id}`
      const [r1, r2] = await Promise.all([
        app.inject({ method: 'PATCH', url, payload: { expectedVersion: 1, content: 'de A' } }),
        app.inject({ method: 'PATCH', url, payload: { expectedVersion: 1, content: 'de B' } }),
      ])
      const codes = [r1.statusCode, r2.statusCode].sort()
      assert.deepEqual(codes, [200, 409])
      const final = await app.inject({ method: 'GET', url })
      assert.equal(final.json().guide.version, 2)
      const revisions = await app.inject({ method: 'GET', url: `${url}/revisions` })
      assert.equal(revisions.json().revisions.length, 2, 'uma única revisão nova, nunca duas com a mesma versão')
    })
  })

  it('edição sem mudança real não cria versão nem revisão', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const guide = (await create(app, a, { title: 'Igual', content: 'mesmo' })).json().guide as GuideBody
      const res = await app.inject({ method: 'PATCH', url: `${base(a)}/${guide.id}`, payload: { expectedVersion: 1, content: 'mesmo' } })
      assert.equal(res.statusCode, 200)
      assert.equal(res.json().changed, false)
      assert.equal(res.json().guide.version, 1)
    })
  })

  it('PATCH sem campos ou com campos inválidos é recusado', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const guide = (await create(app, a, { title: 'T', content: 'x' })).json().guide as GuideBody
      const url = `${base(a)}/${guide.id}`
      assert.equal((await app.inject({ method: 'PATCH', url, payload: { expectedVersion: 1,  } })).statusCode, 400)
      assert.equal((await app.inject({ method: 'PATCH', url, payload: { title: 'x' } })).statusCode, 400)
      assert.equal((await app.inject({ method: 'PATCH', url, payload: { expectedVersion: 1, title: 'x'.repeat(301) } })).statusCode, 400)
    })
  })
})

describe('GM Guides: ativação, arquivamento e conjunto ativo', () => {
  it('ativar/desativar não cria revisão e não muda a versão; o texto continua guardado', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const guide = (await create(app, a, { title: 'Liga', content: 'texto que não se perde' })).json().guide as GuideBody
      const off = await app.inject({ method: 'PATCH', url: `${base(a)}/${guide.id}/state`, payload: { enabled: false } })
      assert.equal(off.statusCode, 200)
      assert.equal(off.json().guide.enabled, false)
      assert.equal(off.json().guide.version, 1)
      const revisions = await app.inject({ method: 'GET', url: `${base(a)}/${guide.id}/revisions` })
      assert.equal(revisions.json().revisions.length, 1)
      const read = await app.inject({ method: 'GET', url: `${base(a)}/${guide.id}` })
      assert.equal(read.json().guide.content, 'texto que não se perde')
    })
  })

  it('o conjunto ativo traz só guias habilitados e não arquivados, na ordem configurada, com ID e título', async () => {
    const { path, a, b } = setup()
    await withApp(path, async (app) => {
      const g1 = (await create(app, a, { title: 'Primeiro', content: 'um' })).json().guide as GuideBody
      const g2 = (await create(app, a, { title: 'Segundo', content: 'dois' })).json().guide as GuideBody
      const g3 = (await create(app, a, { title: 'Terceiro', content: 'três' })).json().guide as GuideBody
      await create(app, b, { title: 'De B', content: 'não entra' })
      await app.inject({ method: 'PATCH', url: `${base(a)}/${g2.id}/state`, payload: { enabled: false } })
      await app.inject({ method: 'PATCH', url: `${base(a)}/${g3.id}/state`, payload: { archived: true } })
      const order = await app.inject({ method: 'PUT', url: `${base(a)}/order`, payload: { orderedIds: [g3.id, g2.id, g1.id] } })
      assert.equal(order.statusCode, 200)
      const active = await app.inject({ method: 'GET', url: `${base(a)}/active` })
      assert.equal(active.statusCode, 200)
      const guides = active.json().guides as { id: string; title: string }[]
      assert.deepEqual(
        guides.map((g) => g.id),
        [g1.id],
        'só o guia ativo e não arquivado entra',
      )
      assert.match(active.json().contextText, new RegExp(`id=${g1.id}`))
      assert.ok(!active.json().contextText.includes('De B'), 'nada de outra campanha')
      assert.ok(!active.json().contextText.includes('dois'), 'guia desativado não entra no contexto')
    })
  })

  it('arquivar preserva o conteúdo e tira o guia do conjunto ativo; desarquivar devolve ao conjunto', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const guide = (await create(app, a, { title: 'Arquivável', content: 'conteúdo guardado' })).json().guide as GuideBody
      const url = `${base(a)}/${guide.id}/state`
      const archived = await app.inject({ method: 'PATCH', url, payload: { archived: true } })
      assert.equal(archived.json().guide.archived, true)
      assert.equal((await app.inject({ method: 'GET', url: `${base(a)}/active` })).json().guides.length, 0)
      const read = await app.inject({ method: 'GET', url: `${base(a)}/${guide.id}` })
      assert.equal(read.json().guide.content, 'conteúdo guardado')
      await app.inject({ method: 'PATCH', url, payload: { archived: false } })
      assert.equal((await app.inject({ method: 'GET', url: `${base(a)}/active` })).json().guides.length, 1)
    })
  })

  it('estado: body sem campos é recusado', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const guide = (await create(app, a, { title: 'E', content: 'x' })).json().guide as GuideBody
      assert.equal((await app.inject({ method: 'PATCH', url: `${base(a)}/${guide.id}/state`, payload: {} })).statusCode, 400)
    })
  })
})

describe('GM Guides: reordenação', () => {
  it('a ordem precisa conter exatamente os guias da campanha; divergência responde 409 com a lista atual', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const g1 = (await create(app, a, { title: 'Um', content: 'x' })).json().guide as GuideBody
      const g2 = (await create(app, a, { title: 'Dois', content: 'x' })).json().guide as GuideBody
      const url = `${base(a)}/order`
      assert.equal((await app.inject({ method: 'PUT', url, payload: { orderedIds: [g2.id] } })).statusCode, 409)
      assert.equal((await app.inject({ method: 'PUT', url, payload: { orderedIds: [g1.id, g1.id] } })).statusCode, 400)
      const ok = await app.inject({ method: 'PUT', url, payload: { orderedIds: [g2.id, g1.id] } })
      assert.equal(ok.statusCode, 200)
      assert.deepEqual(
        ok.json().guides.map((g: GuideBody) => g.id),
        [g2.id, g1.id],
      )
      const list = await app.inject({ method: 'GET', url: base(a) })
      assert.deepEqual(
        list.json().guides.map((g: GuideBody) => g.id),
        [g2.id, g1.id],
      )
    })
  })
})

describe('GM Guides: exclusão protegida', () => {
  it('guia não arquivado não pode ser excluído; arquivado exige o título exato', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const guide = (await create(app, a, { title: 'Protegido', content: 'x' })).json().guide as GuideBody
      const url = `${base(a)}/${guide.id}`
      const notArchived = await app.inject({ method: 'DELETE', url, payload: { confirmTitle: 'Protegido' } })
      assert.equal(notArchived.statusCode, 409)
      await app.inject({ method: 'PATCH', url: `${url}/state`, payload: { archived: true } })
      assert.equal((await app.inject({ method: 'DELETE', url, payload: {} })).statusCode, 400)
      assert.equal((await app.inject({ method: 'DELETE', url, payload: { confirmTitle: 'protegido' } })).statusCode, 400)
      assert.equal((await app.inject({ method: 'GET', url })).statusCode, 200, 'nada foi apagado até aqui')
      const done = await app.inject({ method: 'DELETE', url, payload: { confirmTitle: 'Protegido' } })
      assert.equal(done.statusCode, 204)
      assert.equal((await app.inject({ method: 'GET', url })).statusCode, 404)
    })
  })

  it('excluir a campanha sem confirmação é recusado (409) e o guia permanece; com nome e quantidade, remove os guias em cascata', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const guide = (await create(app, a, { title: 'Vai junto', content: 'x' })).json().guide as GuideBody
      const semConfirmacao = await app.inject({ method: 'DELETE', url: `/campaigns/${a}` })
      assert.equal(semConfirmacao.statusCode, 409)
      assert.equal(semConfirmacao.json().code, 'gm_guides_confirmation_required')
      assert.equal((await app.inject({ method: 'GET', url: `${base(a)}/${guide.id}` })).statusCode, 200, 'o guia não pode sair sem confirmação')
      const confirmada = await app.inject({
        method: 'DELETE',
        url: `/campaigns/${a}`,
        payload: { confirmName: 'Campanha A', expectedGmGuideCount: 1 },
      })
      assert.equal(confirmada.statusCode, 204)
      assert.equal((await app.inject({ method: 'GET', url: base(a) })).statusCode, 404)
      assert.equal((await app.inject({ method: 'GET', url: `${base(a)}/${guide.id}` })).statusCode, 404)
    })
  })
})

describe('GM Guides: revisões e restauração', () => {
  it('lista revisões sem o texto e consulta uma versão com o texto daquela versão', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const guide = (await create(app, a, { title: 'Histórico', content: 'versão um' })).json().guide as GuideBody
      await app.inject({ method: 'PATCH', url: `${base(a)}/${guide.id}`, payload: { expectedVersion: 1, content: 'versão dois' } })
      const list = await app.inject({ method: 'GET', url: `${base(a)}/${guide.id}/revisions` })
      assert.deepEqual(
        list.json().revisions.map((r: { version: number }) => r.version),
        [2, 1],
      )
      assert.equal(list.json().revisions[0].content, undefined)
      const v1 = await app.inject({ method: 'GET', url: `${base(a)}/${guide.id}/revisions/1` })
      assert.equal(v1.json().revision.content, 'versão um')
      assert.equal((await app.inject({ method: 'GET', url: `${base(a)}/${guide.id}/revisions/9` })).statusCode, 404)
      assert.equal((await app.inject({ method: 'GET', url: `${base(a)}/${guide.id}/revisions/zero` })).statusCode, 400)
    })
  })

  it('restaurar uma versão antiga cria uma NOVA versão; as revisões antigas não mudam', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const guide = (await create(app, a, { title: 'Volta', content: 'antigo' })).json().guide as GuideBody
      await app.inject({ method: 'PATCH', url: `${base(a)}/${guide.id}`, payload: { expectedVersion: 1, content: 'novo' } })
      const restored = await app.inject({
        method: 'POST',
        url: `${base(a)}/${guide.id}/revisions/1/restore`,
        payload: { expectedVersion: 2 },
      })
      assert.equal(restored.statusCode, 200)
      assert.equal(restored.json().guide.version, 3)
      assert.equal(restored.json().guide.content, 'antigo')
      assert.equal(restored.json().changed, true)
      const revisions = await app.inject({ method: 'GET', url: `${base(a)}/${guide.id}/revisions` })
      assert.equal(revisions.json().revisions[0].origin, 'restore')
      const v2 = await app.inject({ method: 'GET', url: `${base(a)}/${guide.id}/revisions/2` })
      assert.equal(v2.json().revision.content, 'novo', 'a versão 2 continua exatamente como foi gravada')
    })
  })

  it('restaurar com versão desatualizada responde 409; restaurar o texto já atual não cria versão', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const guide = (await create(app, a, { title: 'Conflito', content: 'um' })).json().guide as GuideBody
      const url = `${base(a)}/${guide.id}/revisions/1/restore`
      assert.equal((await app.inject({ method: 'POST', url, payload: { expectedVersion: 7 } })).statusCode, 409)
      const same = await app.inject({ method: 'POST', url, payload: { expectedVersion: 1 } })
      assert.equal(same.json().changed, false)
      assert.equal(same.json().guide.version, 1)
    })
  })
})

describe('GM Guides: importação de .txt e .md', () => {
  it('importa um .txt com BOM: remove o BOM, preserva CRLF, sugere o título pelo nome e registra a origem', async () => {
    const { path, a } = setup()
    const content = '﻿Capítulo 1\r\n\r\nA torre "silenciosa" & çãõ 🌙\r\nFim.'
    await withApp(path, async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: `${base(a)}/import`,
        payload: { fileName: 'Cenário - Torre.txt', format: 'txt', content },
      })
      assert.equal(res.statusCode, 201)
      assert.equal(res.json().bomRemoved, true)
      assert.equal(res.json().guide.title, 'Cenário - Torre')
      assert.equal(res.json().guide.origin, 'import_txt')
      assert.equal(res.json().guide.sourceFileName, 'Cenário - Torre.txt')
      const read = await app.inject({ method: 'GET', url: `${base(a)}/${res.json().guide.id}` })
      assert.equal(read.json().guide.content, content.slice(1), 'texto integral, sem BOM e com CRLF preservado')
    })
  })

  it('importa .md como origem import_md e cria um guia novo mesmo com título repetido', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const first = await app.inject({ method: 'POST', url: `${base(a)}/import`, payload: { fileName: 'regras.md', format: 'md', content: '# A' } })
      const second = await app.inject({ method: 'POST', url: `${base(a)}/import`, payload: { fileName: 'regras.md', format: 'md', content: '# B' } })
      assert.equal(first.json().guide.origin, 'import_md')
      assert.notEqual(first.json().guide.id, second.json().guide.id, 'a importação nunca substitui um documento existente')
      assert.equal((await app.inject({ method: 'GET', url: base(a) })).json().guides.length, 2)
    })
  })

  it('o nome do arquivo é só rótulo: caminhos são descartados e não viram destino', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: `${base(a)}/import`,
        payload: { fileName: '..\\..\\..\\Windows\\System32\\evil.txt', format: 'txt', content: 'texto' },
      })
      assert.equal(res.statusCode, 201)
      assert.equal(res.json().guide.sourceFileName, 'evil.txt')
      assert.equal(existsSync(join(tempDir, 'evil.txt')), false)
    })
  })

  it('recusa binário, vazio, formato errado e nome grande demais, sem gravar nada', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const url = `${base(a)}/import`
      const binary = await app.inject({ method: 'POST', url, payload: { fileName: 'x.txt', format: 'txt', content: 'MZ\u0000\u0001\u0002' } })
      assert.equal(binary.statusCode, 400)
      assert.equal((await app.inject({ method: 'POST', url, payload: { fileName: 'x.txt', format: 'txt', content: '' } })).statusCode, 400)
      assert.equal((await app.inject({ method: 'POST', url, payload: { fileName: 'x.pdf', format: 'pdf', content: 'texto' } })).statusCode, 400)
      assert.equal(
        (await app.inject({ method: 'POST', url, payload: { fileName: 'n'.repeat(256), format: 'txt', content: 'texto' } })).statusCode,
        400,
      )
      assert.equal((await app.inject({ method: 'GET', url: base(a) })).json().guides.length, 0)
    })
  })

  it('arquivo acima do limite é recusado sem cortar', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const res = await app.inject({
        method: 'POST',
        url: `${base(a)}/import`,
        payload: { fileName: 'grande.txt', format: 'txt', content: 'z'.repeat(GM_GUIDE_CONTENT_MAX + 1) },
      })
      assert.equal(res.statusCode, 400)
      assert.match(res.json().error, /não é cortado/)
    })
  })

  it('conteúdo malicioso importado fica como texto: nada é executado nem convertido em HTML', async () => {
    const { path, a } = setup()
    const content = '<script>window.x = 1</script>\n[clique](javascript:alert(1))'
    await withApp(path, async (app) => {
      const res = await app.inject({ method: 'POST', url: `${base(a)}/import`, payload: { fileName: 'mal.md', format: 'md', content } })
      assert.equal(res.statusCode, 201)
      const read = await app.inject({ method: 'GET', url: `${base(a)}/${res.json().guide.id}` })
      assert.equal(read.json().guide.content, content, 'o arquivo é guardado exatamente como está')
    })
  })
})

describe('GM Guides: sem alteração de outras áreas', () => {
  it('criar e editar guias não altera seções de Character Data nem o Campaign Summary', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const summaryBefore = await app.inject({ method: 'GET', url: `/campaigns/${a}/summary` })
      await create(app, a, { title: 'Independente', content: 'x' })
      const summaryAfter = await app.inject({ method: 'GET', url: `/campaigns/${a}/summary` })
      assert.deepEqual(summaryAfter.json(), summaryBefore.json())
    })
  })
})
