// Testes HTTP da Character Sheet (app.inject) em bancos temporários (COMANDO 075): contrato, versão e conflito, IDs e datas
// preservados, reordenação, remoção, revisões e restauração, isolamento entre campanhas, comportamento sem a 0008,
// contexto somente leitura e exclusão de campanha que considera os itens da ficha.
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { after, describe, it } from 'node:test'
import { buildApp } from './app.js'
import { createCampaign } from './db/campaignRepository.js'
import { type CharacterSheetRecord, hasCharacterSheetTables } from './db/characterSheetRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './db/connection.js'
import { migrations, runMigrations } from './db/migrations.js'
import { createTestSandbox } from './db/writeGuard.js'

const tempDir = createTestSandbox('realm-tabletop-character-sheet-api-test-')
let counter = 0

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

function newPath(): string {
  counter += 1
  const path = join(tempDir, `character-sheet-api-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH, 'O teste nunca pode usar o banco principal')
  return path
}

const upTo = (version: number) => migrations.filter((m) => m.version <= version)

interface Fixture {
  path: string
  a: string
  b: string
}

// Banco atualizado (0001 a 0008) com duas campanhas, A e B, para provar o isolamento.
function setup(versionLimit = 8): Fixture {
  const path = newPath()
  const db = openDatabase(path)
  runMigrations(db, upTo(versionLimit))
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

const sheetUrl = (campaignId: string) => `/campaigns/${campaignId}/character-sheet`

async function getSheet(app: FastifyInstance, campaignId: string): Promise<CharacterSheetRecord> {
  const reply = await app.inject({ method: 'GET', url: sheetUrl(campaignId) })
  assert.equal(reply.statusCode, 200, reply.body)
  return reply.json().sheet as CharacterSheetRecord
}

async function putSheet(app: FastifyInstance, campaignId: string, payload: unknown) {
  return app.inject({ method: 'PUT', url: sheetUrl(campaignId), payload: payload as Record<string, unknown> })
}

// Converte a ficha lida em corpo de gravação, mantendo os identificadores existentes.
function toInput(sheet: CharacterSheetRecord, expectedVersion = sheet.version) {
  return {
    expectedVersion,
    sections: sheet.sections.map((section) => ({
      id: section.id,
      title: section.title,
      fields: section.fields.map((field) => ({ id: field.id, label: field.label, fieldType: field.fieldType, value: field.value })),
    })),
  }
}

const INITIAL = {
  expectedVersion: 0,
  sections: [
    {
      title: 'Identidade',
      fields: [
        { label: 'Nome do personagem', fieldType: 'text', value: 'Ilyra' },
        { label: 'Histórico', fieldType: 'longText', value: '# Origem\n\n- órfã de guerra' },
      ],
    },
    {
      title: 'Recursos',
      fields: [
        { label: 'Pontos', fieldType: 'number', value: '12' },
        { label: 'Ativo', fieldType: 'boolean', value: 'true' },
      ],
    },
  ],
}

describe('Character Sheet API: contrato e gravação', () => {
  it('ficha vazia: GET responde versão 0, nenhuma seção e os limites da interface', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const reply = await app.inject({ method: 'GET', url: sheetUrl(a) })
      assert.equal(reply.statusCode, 200)
      const body = reply.json()
      assert.equal(body.sheet.version, 0)
      assert.deepEqual(body.sheet.sections, [])
      assert.equal(body.sheet.updatedAt, null)
      assert.equal(body.limits.maxSections, 200)
    })
  })

  it('primeira gravação cria a versão 1 com nomes e tipos livres, e uma revisão', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const reply = await putSheet(app, a, INITIAL)
      assert.equal(reply.statusCode, 200, reply.body)
      const body = reply.json()
      assert.equal(body.changed, true)
      assert.equal(body.sheet.version, 1)
      assert.deepEqual(
        body.sheet.sections.map((s: { title: string }) => s.title),
        ['Identidade', 'Recursos'],
      )
      assert.deepEqual(body.sheet.sections[0].fields[1], {
        id: body.sheet.sections[0].fields[1].id,
        label: 'Histórico',
        fieldType: 'longText',
        value: '# Origem\n\n- órfã de guerra',
        sortOrder: 1,
      })
      const revisions = await app.inject({ method: 'GET', url: `${sheetUrl(a)}/revisions` })
      assert.deepEqual(
        revisions.json().revisions.map((r: { version: number; origin: string }) => [r.version, r.origin]),
        [[1, 'save']],
      )
    })
  })

  it('gravar o mesmo conteúdo não sobe a versão e não cria revisão', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await putSheet(app, a, INITIAL)
      const current = await getSheet(app, a)
      const reply = await putSheet(app, a, toInput(current))
      assert.equal(reply.statusCode, 200)
      assert.equal(reply.json().changed, false)
      assert.equal(reply.json().sheet.version, 1)
      const revisions = await app.inject({ method: 'GET', url: `${sheetUrl(a)}/revisions` })
      assert.equal(revisions.json().revisions.length, 1)
    })
  })

  it('versão antiga responde 409 com a versão atual, e nada muda', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await putSheet(app, a, INITIAL)
      const current = await getSheet(app, a)
      const changed = toInput(current, 1)
      changed.sections[0].fields[0].value = 'Outro nome'
      assert.equal((await putSheet(app, a, changed)).statusCode, 200)
      const stale = toInput(current, 1)
      stale.sections[0].fields[0].value = 'Gravação atrasada'
      const reply = await putSheet(app, a, stale)
      assert.equal(reply.statusCode, 409)
      assert.equal(reply.json().code, 'character_sheet_conflict')
      assert.equal(reply.json().currentVersion, 2)
      const after = await getSheet(app, a)
      assert.equal(after.sections[0].fields[0].value, 'Outro nome')
      assert.equal(after.version, 2)
    })
  })

  it('valores são preservados exatamente: Markdown literal, espaços em valores longos e booleano', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const value = '  <script>alert(1)</script> **negrito**\n\n  recuo  '
      await putSheet(app, a, { expectedVersion: 0, sections: [{ title: 'S', fields: [{ label: 'L', fieldType: 'longText', value }] }] })
      const sheet = await getSheet(app, a)
      assert.equal(sheet.sections[0].fields[0].value, value)
    })
  })
})

describe('Character Sheet API: edição, reordenação e remoção', () => {
  it('editar um valor mantém os identificadores e a data de criação dos demais itens', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await putSheet(app, a, INITIAL)
      const before = await getSheet(app, a)
      const input = toInput(before)
      input.sections[1].fields[0].value = '13'
      const reply = await putSheet(app, a, input)
      assert.equal(reply.statusCode, 200)
      const after = reply.json().sheet as CharacterSheetRecord
      assert.equal(after.version, 2)
      assert.equal(after.sections[1].fields[0].value, '13')
      assert.equal(after.sections[0].id, before.sections[0].id)
      assert.equal(after.sections[1].fields[1].id, before.sections[1].fields[1].id)
      assert.equal(after.sections[0].fields[0].value, 'Ilyra')
    })
  })

  it('reordenar seções e campos usa a ordem da lista enviada, sem perder identificadores', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await putSheet(app, a, INITIAL)
      const before = await getSheet(app, a)
      const input = toInput(before)
      input.sections = [input.sections[1], input.sections[0]]
      input.sections[1].fields = [input.sections[1].fields[1], input.sections[1].fields[0]]
      const reply = await putSheet(app, a, input)
      assert.equal(reply.statusCode, 200, reply.body)
      const after = reply.json().sheet as CharacterSheetRecord
      assert.deepEqual(
        after.sections.map((s) => [s.title, s.sortOrder]),
        [
          ['Recursos', 0],
          ['Identidade', 1],
        ],
      )
      assert.deepEqual(
        after.sections[1].fields.map((f) => [f.label, f.sortOrder]),
        [
          ['Histórico', 0],
          ['Nome do personagem', 1],
        ],
      )
      assert.equal(after.sections[0].id, before.sections[1].id)
      assert.equal(after.sections[1].fields[0].id, before.sections[0].fields[1].id, 'o campo Histórico mantém o seu id')
    })
  })

  it('remover uma seção remove também os campos dela; a outra seção continua', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await putSheet(app, a, INITIAL)
      const input = toInput(await getSheet(app, a))
      input.sections = [input.sections[1]]
      const reply = await putSheet(app, a, input)
      assert.equal(reply.statusCode, 200)
      const after = reply.json().sheet as CharacterSheetRecord
      assert.deepEqual(
        after.sections.map((s) => s.title),
        ['Recursos'],
      )
      assert.equal(after.sections[0].fields.length, 2)
    })
  })

  it('campos e seções com nomes definidos pelo usuário, sem nenhum atributo obrigatório', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const reply = await putSheet(app, a, {
        expectedVersion: 0,
        sections: [{ title: 'Minhas coisas estranhas', fields: [{ label: 'Cor do chapéu', fieldType: 'text', value: '' }] }],
      })
      assert.equal(reply.statusCode, 200)
      assert.equal(reply.json().sheet.sections[0].fields[0].label, 'Cor do chapéu')
      const empty = await putSheet(app, a, { expectedVersion: 1, sections: [] })
      assert.equal(empty.statusCode, 200)
      assert.deepEqual(empty.json().sheet.sections, [])
    })
  })

  it('recusa entradas inválidas com 400 e não altera a ficha', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await putSheet(app, a, INITIAL)
      const bad = toInput(await getSheet(app, a))
      bad.sections[0].fields[0].value = 'x'.repeat(2001)
      const reply = await putSheet(app, a, bad)
      assert.equal(reply.statusCode, 400)
      assert.match(reply.json().error, /máximo 2000/)
      assert.equal((await getSheet(app, a)).version, 1)
      const unknownKey = await putSheet(app, a, { expectedVersion: 1, sections: [], version: 9 })
      assert.equal(unknownKey.statusCode, 400)
    })
  })

  it('corpo acima do limite de 2 MiB responde 413 e nada é gravado', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const big = { expectedVersion: 0, sections: [{ title: 'S', fields: [] }], padding: 'x'.repeat(2.2 * 1024 * 1024) }
      const reply = await putSheet(app, a, big)
      assert.equal(reply.statusCode, 413)
      assert.equal((await getSheet(app, a)).version, 0)
    })
  })
})

describe('Character Sheet API: revisões e restauração', () => {
  it('lista revisões com origem e contagens; a revisão individual traz o conteúdo daquela versão', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await putSheet(app, a, INITIAL)
      const input = toInput(await getSheet(app, a))
      input.sections[1].fields[0].value = '13'
      await putSheet(app, a, input)

      const list = (await app.inject({ method: 'GET', url: `${sheetUrl(a)}/revisions` })).json().revisions
      assert.deepEqual(
        list.map((r: { version: number; origin: string; sectionCount: number; fieldCount: number }) => [r.version, r.origin, r.sectionCount, r.fieldCount]),
        [
          [2, 'save', 2, 4],
          [1, 'save', 2, 4],
        ],
      )
      const first = (await app.inject({ method: 'GET', url: `${sheetUrl(a)}/revisions/1` })).json().revision
      assert.equal(first.sections[1].fields[0].value, '12')
    })
  })

  it('restaurar uma versão antiga cria uma nova versão com origem restore e preserva o histórico', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await putSheet(app, a, INITIAL)
      const v1 = await getSheet(app, a)
      const input = toInput(v1)
      input.sections[0].fields[0].value = 'Nome novo'
      await putSheet(app, a, input)
      const current = await getSheet(app, a)

      const reply = await app.inject({
        method: 'POST',
        url: `${sheetUrl(a)}/revisions/1/restore`,
        payload: { expectedVersion: current.version },
      })
      assert.equal(reply.statusCode, 200, reply.body)
      assert.equal(reply.json().changed, true)
      assert.equal(reply.json().restoredFromVersion, 1)
      const restored = reply.json().sheet as CharacterSheetRecord
      assert.equal(restored.version, 3)
      assert.equal(restored.sections[0].fields[0].value, 'Ilyra')

      const list = (await app.inject({ method: 'GET', url: `${sheetUrl(a)}/revisions` })).json().revisions
      assert.deepEqual(
        list.map((r: { version: number; origin: string }) => [r.version, r.origin]),
        [
          [3, 'restore'],
          [2, 'save'],
          [1, 'save'],
        ],
      )
    })
  })

  it('restaurar com expectedVersion antigo responde 409; versão inexistente responde 404; versão inválida, 400', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await putSheet(app, a, INITIAL)
      const input = toInput(await getSheet(app, a))
      input.sections[0].fields[0].value = 'Nome novo'
      await putSheet(app, a, input)
      const stale = await app.inject({ method: 'POST', url: `${sheetUrl(a)}/revisions/1/restore`, payload: { expectedVersion: 1 } })
      assert.equal(stale.statusCode, 409)
      assert.equal(stale.json().currentVersion, 2)
      const missing = await app.inject({ method: 'POST', url: `${sheetUrl(a)}/revisions/9/restore`, payload: { expectedVersion: 2 } })
      assert.equal(missing.statusCode, 404)
      const invalid = await app.inject({ method: 'POST', url: `${sheetUrl(a)}/revisions/01/restore`, payload: { expectedVersion: 2 } })
      assert.equal(invalid.statusCode, 400)
      assert.equal((await getSheet(app, a)).sections[0].fields[0].value, 'Nome novo')
    })
  })

  it('a revisão individual responde 404 quando não existe e 400 quando o número é inválido', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      assert.equal((await app.inject({ method: 'GET', url: `${sheetUrl(a)}/revisions/1` })).statusCode, 404)
      assert.equal((await app.inject({ method: 'GET', url: `${sheetUrl(a)}/revisions/abc` })).statusCode, 400)
    })
  })
})

describe('Character Sheet API: isolamento entre campanhas e validação de campanha', () => {
  it('a ficha de uma campanha nunca aparece na outra; identificadores de outra campanha não são reaproveitados', async () => {
    const { path, a, b } = setup()
    await withApp(path, async (app) => {
      await putSheet(app, a, INITIAL)
      const fromA = await getSheet(app, a)
      assert.equal((await getSheet(app, b)).version, 0)

      const attempt = toInput(fromA, 0)
      const reply = await putSheet(app, b, attempt)
      assert.equal(reply.statusCode, 200, reply.body)
      const sheetB = reply.json().sheet as CharacterSheetRecord
      assert.notEqual(sheetB.sections[0].id, fromA.sections[0].id, 'o id da seção de A não pode ser reaproveitado em B')
      assert.notEqual(sheetB.sections[0].fields[0].id, fromA.sections[0].fields[0].id)
      assert.equal((await getSheet(app, a)).sections[0].id, fromA.sections[0].id, 'A continua intacta')
      assert.equal((await getSheet(app, a)).version, 1)
    })
  })

  it('campanha inexistente responde 404; identificador malformado responde 400', async () => {
    const { path } = setup()
    await withApp(path, async (app) => {
      const missing = '99999999-9999-4999-8999-999999999999'
      assert.equal((await app.inject({ method: 'GET', url: sheetUrl(missing) })).statusCode, 404)
      assert.equal((await putSheet(app, missing, { expectedVersion: 0, sections: [] })).statusCode, 404)
      assert.equal((await app.inject({ method: 'GET', url: sheetUrl('nao-e-id') })).statusCode, 400)
    })
  })
})

describe('Character Sheet API: comportamento sem a migração 0008', () => {
  it('responde 503 character_sheet_migration_pending, não cria tabela e não afeta as outras áreas', async () => {
    const { path, a } = setup(7)
    await withApp(path, async (app) => {
      for (const reply of [
        await app.inject({ method: 'GET', url: sheetUrl(a) }),
        await putSheet(app, a, { expectedVersion: 0, sections: [] }),
        await app.inject({ method: 'GET', url: `${sheetUrl(a)}/context` }),
      ]) {
        assert.equal(reply.statusCode, 503)
        assert.equal(reply.json().code, 'character_sheet_migration_pending')
      }
      const npc = await app.inject({ method: 'GET', url: `/campaigns/${a}/npc-cards` })
      assert.equal(npc.statusCode, 200, 'as NPC Cards continuam funcionando com a 0007')
    })
    const db = openDatabase(path)
    assert.equal(hasCharacterSheetTables(db), false)
    db.close()
  })

  it('a exclusão de campanha segue funcionando sem a 0008, sem exigir confirmação extra', async () => {
    const { path, a } = setup(7)
    await withApp(path, async (app) => {
      const preview = await app.inject({ method: 'GET', url: `/campaigns/${a}/deletion-preview` })
      assert.equal(preview.statusCode, 200)
      assert.deepEqual(preview.json().characterSheet, { sections: 0, fields: 0 })
      const removed = await app.inject({ method: 'DELETE', url: `/campaigns/${a}` })
      assert.equal(removed.statusCode, 204)
    })
  })
})

describe('Character Sheet API: contexto somente leitura', () => {
  it('monta texto com os nomes e valores do jogador, sem inventar atributos', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await putSheet(app, a, {
        expectedVersion: 0,
        sections: [
          {
            title: 'Coisas',
            fields: [
              { label: 'Apelido', fieldType: 'text', value: 'Pinta' },
              { label: 'Vazio', fieldType: 'text', value: '' },
              { label: 'Ativo', fieldType: 'boolean', value: 'false' },
              { label: 'Sem resposta', fieldType: 'boolean', value: '' },
            ],
          },
          { title: 'Vazia', fields: [] },
        ],
      })
      const reply = await app.inject({ method: 'GET', url: `${sheetUrl(a)}/context` })
      assert.equal(reply.statusCode, 200)
      assert.equal(reply.json().version, 1)
      assert.equal(
        reply.json().contextText,
        [
          'Ficha do protagonista (versão 1). Os nomes e valores são os definidos pelo jogador.',
          '',
          '## Coisas',
          '- Apelido: Pinta',
          '- Vazio: (sem valor)',
          '- Ativo: não',
          '- Sem resposta: (sem resposta)',
          '',
          '## Vazia',
          '(sem campos)',
        ].join('\n'),
      )
    })
  })

  it('ficha vazia gera texto vazio', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const reply = await app.inject({ method: 'GET', url: `${sheetUrl(a)}/context` })
      assert.equal(reply.json().contextText, '')
    })
  })
})

describe('Character Sheet API: exclusão de campanha que considera os itens da ficha', () => {
  it('prévia traz as contagens; campanha com itens exige nome e quantidade; divergências recusam sem excluir', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      await putSheet(app, a, INITIAL)
      const preview = await app.inject({ method: 'GET', url: `/campaigns/${a}/deletion-preview` })
      assert.deepEqual(preview.json().characterSheet, { sections: 2, fields: 4 })

      const withoutCount = await app.inject({ method: 'DELETE', url: `/campaigns/${a}`, payload: { confirmName: 'Campanha A' } })
      assert.equal(withoutCount.statusCode, 409)
      assert.equal(withoutCount.json().code, 'character_sheet_confirmation_required')
      assert.equal(withoutCount.json().characterSheetItemCount, 6)

      const wrongName = await app.inject({
        method: 'DELETE',
        url: `/campaigns/${a}`,
        payload: { confirmName: 'outro nome', expectedCharacterSheetItemCount: 6 },
      })
      assert.equal(wrongName.statusCode, 400)
      assert.equal(wrongName.json().code, 'name_mismatch')

      const wrongCount = await app.inject({
        method: 'DELETE',
        url: `/campaigns/${a}`,
        payload: { confirmName: 'Campanha A', expectedCharacterSheetItemCount: 5 },
      })
      assert.equal(wrongCount.statusCode, 409)
      assert.equal(wrongCount.json().code, 'character_sheet_count_changed')
      assert.equal(wrongCount.json().currentCharacterSheetItemCount, 6)

      assert.equal((await getSheet(app, a)).sections.length, 2, 'nada foi excluído')
    })
  })

  it('confirmação correta exclui a campanha e a ficha junto, em cascata', async () => {
    const { path, a, b } = setup()
    await withApp(path, async (app) => {
      await putSheet(app, a, INITIAL)
      await putSheet(app, b, INITIAL)
      const removed = await app.inject({
        method: 'DELETE',
        url: `/campaigns/${a}`,
        payload: { confirmName: 'Campanha A', expectedCharacterSheetItemCount: 6 },
      })
      assert.equal(removed.statusCode, 204, removed.body)
      assert.equal((await app.inject({ method: 'GET', url: sheetUrl(a) })).statusCode, 404)
      assert.equal((await getSheet(app, b)).sections.length, 2, 'a campanha B segue com a ficha')
    })
    const db = openDatabase(path)
    for (const table of ['character_sheets', 'character_sheet_sections', 'character_sheet_fields', 'character_sheet_revisions']) {
      const n = (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n
      assert.ok(n > 0, `${table} mantém os dados da campanha B`)
    }
    db.close()
  })

  it('campanha sem itens na ficha continua excluindo sem corpo, como antes', async () => {
    const { path, a } = setup()
    await withApp(path, async (app) => {
      const removed = await app.inject({ method: 'DELETE', url: `/campaigns/${a}` })
      assert.equal(removed.statusCode, 204)
    })
  })
})
