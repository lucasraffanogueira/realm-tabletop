// Assistentes de IA (Character Data e NPC) com provedor FALSO: nenhuma chamada real. Prova: a prévia não grava nada,
// aplicar só com confirmação, validação (ids, duplicatas, versões), atomicidade, cancelar = nada gravado e inferências separadas.
import { createTestSandbox } from '../db/writeGuard.js'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../app.js'
import { createCampaign } from '../db/campaignRepository.js'
import { createCharacterDataFolder, createCharacterDataSection, listCharacterDataFolders, listCharacterDataSections } from '../db/characterDataRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from '../db/connection.js'
import { migrations, runMigrations } from '../db/migrations.js'
import { MemoryMemoryStore } from '../memory/memoryStore.js'
import type { UpdateProvider } from '../memory/autoUpdate.js'
import { createNarratorRuntime } from '../narrativeTurnRoutes.js'
import { createNpcCard, getNpcCard, listNpcCards } from '../db/npcCardRepository.js'

const tempDir = createTestSandbox('realm-tabletop-assistants-')
after(() => rmSync(tempDir, { recursive: true, force: true }))
let counter = 0
const headers = { host: '127.0.0.1:3001' }

function fake(answers: string[], calls: Array<{ system: string; user: string }> = []): UpdateProvider {
  return {
    label: 'modelo-falso',
    extract: async (system, user) => {
      calls.push({ system, user })
      const next = answers.shift()
      return next === undefined ? { ok: false, code: 'network_error', message: 'sem resposta' } : { ok: true, text: next }
    },
  }
}

function setup() {
  counter += 1
  const path = join(tempDir, `db-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH)
  const db = openDatabase(path)
  runMigrations(db, migrations)
  const campaign = createCampaign(db, { name: 'Assistentes', description: null }).id
  const folder = createCharacterDataFolder(db, { campaignId: campaign, title: 'Protagonista' })
  const perfil = createCharacterDataSection(db, { campaignId: campaign, title: 'Perfil', content: 'Nome: Kael', folderId: folder.id, sortOrder: 0 })
  const solta = createCharacterDataSection(db, { campaignId: campaign, title: 'Anotações', content: 'Texto solto', sortOrder: 0 })
  db.close()
  return { path, campaign, folder, perfil, solta }
}

async function withApp<T>(path: string, provider: UpdateProvider | null, run: (app: FastifyInstance) => Promise<T>): Promise<T> {
  const runtime = createNarratorRuntime({ provider: null, memory: { store: new MemoryMemoryStore(), summaryProvider: () => null, updateProvider: () => provider } })
  const app = buildApp({ databasePath: path, logger: false, narrator: runtime })
  await app.ready()
  try {
    return await run(app)
  } finally {
    await app.close()
  }
}

const state = (path: string, campaign: string) => {
  const db = openDatabase(path)
  const out = { folders: listCharacterDataFolders(db, campaign), sections: listCharacterDataSections(db, campaign) }
  db.close()
  return out
}

const plan = (app: FastifyInstance, campaign: string, instruction = 'organize') => app.inject({ method: 'POST', url: `/campaigns/${campaign}/assistants/character-data/plan`, headers, payload: { instruction } })
const apply = (app: FastifyInstance, campaign: string, payload: unknown) => app.inject({ method: 'POST', url: `/campaigns/${campaign}/assistants/character-data/apply`, headers, payload: payload as object })

describe('assistente de Character Data', () => {
  it('a prévia não grava nada; só aplicar (com confirmação) grava; criar pasta + seção + mover + desativar em uma transação', async () => {
    const { path, campaign, folder, perfil, solta } = setup()
    const calls: Array<{ system: string; user: string }> = []
    const answer = JSON.stringify({
      operations: [
        { op: 'create_folder', title: 'Aliados' },
        { op: 'create_section', title: 'Zoro', content: 'Espadachim', folderTitle: 'Aliados' },
        { op: 'update_section', sectionId: perfil.id, content: 'Idade: 25', mode: 'append' },
        { op: 'move_section', sectionId: solta.id, folderId: folder.id, position: 0 },
        { op: 'set_enabled', target: 'section', id: solta.id, enabled: false },
      ],
    })
    await withApp(path, fake([answer], calls), async (app) => {
      const before = state(path, campaign)
      const res = await plan(app, campaign, 'crie uma pasta Aliados com o Zoro')
      assert.equal(res.statusCode, 200)
      const body = res.json() as { items: Array<{ status: string }>; operations: unknown[]; expected: unknown; provider: string }
      assert.deepEqual(body.items.map((i) => i.status), ['ok', 'ok', 'ok', 'ok', 'ok'])
      assert.equal(body.provider, 'modelo-falso')
      assert.match(calls[0].user, new RegExp(perfil.id), 'o modelo recebe os ids reais')
      assert.deepEqual(state(path, campaign), before, 'a prévia não escreve nada')

      const noConfirm = await apply(app, campaign, { operations: body.operations, expected: body.expected })
      assert.equal(noConfirm.statusCode, 400)
      assert.deepEqual(state(path, campaign), before, 'sem confirmação nada muda')

      const done = await apply(app, campaign, { operations: body.operations, expected: body.expected, confirm: true })
      assert.equal(done.statusCode, 200)
      assert.equal(done.json().applied, 5)
      const after = state(path, campaign)
      assert.deepEqual(after.folders.map((f) => f.title), ['Protagonista', 'Aliados'])
      const zoro = after.sections.find((s) => s.title === 'Zoro')!
      assert.equal(zoro.folderId, after.folders[1].id)
      assert.equal(after.sections.find((s) => s.id === perfil.id)!.content, 'Nome: Kael\nIdade: 25')
      assert.equal(after.sections.find((s) => s.id === perfil.id)!.version, 2)
      const moved = after.sections.find((s) => s.id === solta.id)!
      assert.equal(moved.folderId, folder.id)
      assert.equal(moved.sortOrder, 0)
      assert.equal(moved.enabled, false)
      assert.equal(after.sections.find((s) => s.id === perfil.id)!.sortOrder, 1, 'grupo renumerado')
    })
  })

  it('recusa duplicata, id inventado, operação desconhecida e exclusão; o resto do plano continua válido', async () => {
    const { path, campaign, perfil } = setup()
    const answer = JSON.stringify({
      operations: [
        { op: 'create_section', title: 'perfil', content: 'x', folderTitle: 'Protagonista' },
        { op: 'update_section', sectionId: '11111111-1111-4111-8111-111111111111', content: 'x' },
        { op: 'delete_section', sectionId: perfil.id },
        { op: 'create_folder', title: 'PROTAGONISTA' },
        { op: 'update_section', sectionId: perfil.id, title: 'Perfil completo' },
      ],
    })
    await withApp(path, fake([answer]), async (app) => {
      const body = (await plan(app, campaign)).json() as { items: Array<{ status: string; reason: string | null }>; operations: unknown[] }
      assert.deepEqual(body.items.map((i) => i.status), ['rejected', 'rejected', 'rejected', 'rejected', 'ok'])
      assert.match(body.items[0].reason ?? '', /duplicata/)
      assert.match(body.items[1].reason ?? '', /id inexistente/)
      assert.match(body.items[2].reason ?? '', /desconhecida/)
      assert.match(body.items[3].reason ?? '', /duplicata/)
      assert.equal(body.operations.length, 1)
    })
  })

  it('plano velho (seção mudou depois da prévia) é recusado inteiro e nada é gravado; plano adulterado também', async () => {
    const { path, campaign, perfil, solta } = setup()
    const answer = JSON.stringify({ operations: [{ op: 'update_section', sectionId: perfil.id, content: 'Reescrito', mode: 'replace' }, { op: 'create_folder', title: 'Nova' }] })
    await withApp(path, fake([answer]), async (app) => {
      const body = (await plan(app, campaign)).json() as { operations: unknown[]; expected: unknown }
      // alguém edita a seção depois da prévia
      const db = openDatabase(path)
      db.prepare('UPDATE character_data_sections SET content = ?, version = version + 1 WHERE id = ?').run('Editado por mim', perfil.id)
      db.close()
      const stale = await apply(app, campaign, { operations: body.operations, expected: body.expected, confirm: true })
      assert.equal(stale.statusCode, 409)
      assert.equal(stale.json().code, 'plan_stale')
      const s = state(path, campaign)
      assert.equal(s.sections.find((x) => x.id === perfil.id)!.content, 'Editado por mim', 'sem sobrescrita silenciosa')
      assert.equal(s.folders.length, 1, 'a criação de pasta do mesmo plano também não foi aplicada')
      // operação adulterada no corpo (id que não existe) é recusada pela validação de novo
      const forged = await apply(app, campaign, { operations: [{ op: 'update_section', sectionId: solta.id.replace(/.$/, '0'), content: 'x' }], expected: { folders: {}, sections: {} }, confirm: true })
      assert.equal(forged.statusCode, 400)
      const rawSql = await apply(app, campaign, { operations: [{ op: 'sql', text: 'DROP TABLE campaigns' }], expected: {}, confirm: true })
      assert.equal(rawSql.statusCode, 400, 'JSON livre não vira escrita')
    })
  })

  it('sem narrador configurado: 409 e nada muda; saída inválida do modelo: 502 e nada muda', async () => {
    const { path, campaign } = setup()
    await withApp(path, null, async (app) => {
      const res = await plan(app, campaign)
      assert.equal(res.statusCode, 409)
      assert.equal(res.json().code, 'assistant_unavailable')
    })
    await withApp(path, fake(['isto não é JSON']), async (app) => {
      const res = await plan(app, campaign)
      assert.equal(res.statusCode, 502)
      assert.equal(res.json().code, 'invalid_output')
    })
    await withApp(path, fake([JSON.stringify({ operations: Array.from({ length: 41 }, () => ({ op: 'create_folder', title: 'x' })) })]), async (app) => {
      assert.equal((await plan(app, campaign)).statusCode, 502)
    })
  })

  it('reordenar e mover com posição ficam consistentes; host de fora é bloqueado', async () => {
    const { path, campaign, folder, perfil } = setup()
    const db = openDatabase(path)
    const extra = createCharacterDataSection(db, { campaignId: campaign, title: 'Extra', content: '', folderId: folder.id, sortOrder: 1 })
    db.close()
    const answer = JSON.stringify({ operations: [{ op: 'reorder_section', sectionId: extra.id, position: 0 }] })
    await withApp(path, fake([answer]), async (app) => {
      const body = (await plan(app, campaign)).json() as { operations: unknown[]; expected: unknown }
      assert.equal((await apply(app, campaign, { operations: body.operations, expected: body.expected, confirm: true })).statusCode, 200)
      const inFolder = state(path, campaign).sections.filter((s) => s.folderId === folder.id).sort((a, b) => a.sortOrder - b.sortOrder)
      assert.deepEqual(inFolder.map((s) => s.id), [extra.id, perfil.id])
      const foreign = await app.inject({ method: 'POST', url: `/campaigns/${campaign}/assistants/character-data/plan`, headers: { host: 'example.com' }, payload: { instruction: 'x' } })
      assert.equal(foreign.statusCode, 403)
    })
  })
})

const npcPlan = (app: FastifyInstance, campaign: string, payload: unknown) => app.inject({ method: 'POST', url: `/campaigns/${campaign}/assistants/npc/plan`, headers, payload: payload as object })
const npcApply = (app: FastifyInstance, campaign: string, payload: unknown) => app.inject({ method: 'POST', url: `/campaigns/${campaign}/assistants/npc/apply`, headers, payload: payload as object })

function seedNpc(path: string, campaign: string) {
  const db = openDatabase(path)
  const result = createNpcCard(db, campaign, { name: 'Shanks', color: null, description: 'Imperador ruivo.', role: '', appearance: '', personality: '', relations: '', notes: 'Nota antiga.', tags: ['pirata'], enabled: true })
  db.close()
  if (result.status !== 'created') throw new Error('falha ao criar NPC de teste')
  return result.card
}

describe('assistente de NPC', () => {
  it('cria por ficha colada separando fato de inferência; recusa duplicata; aplica só com confirmação', async () => {
    const { path, campaign } = setup()
    const shanks = seedNpc(path, campaign)
    const calls: Array<{ system: string; user: string }> = []
    const answer = JSON.stringify({
      operations: [
        { op: 'create_npc', fields: { name: 'Garp', description: 'Vice-almirante da Marinha.', tags: ['marinha'] }, inferences: ['Provavelmente é muito forte', 'Provavelmente é muito forte'] },
        { op: 'create_npc', fields: { name: 'shanks', description: 'de novo' }, inferences: [] },
        { op: 'create_npc', fields: { name: 'Garp' }, inferences: [] },
      ],
    })
    await withApp(path, fake([answer], calls), async (app) => {
      const res = await npcPlan(app, campaign, { mode: 'create', sourceText: 'Garp: vice-almirante da Marinha.' })
      assert.equal(res.statusCode, 200)
      const body = res.json() as { items: Array<{ status: string; reason: string | null; inferences: string[] }>; operations: unknown[]; expected: unknown }
      assert.deepEqual(body.items.map((i) => i.status), ['ok', 'rejected', 'rejected'])
      assert.match(body.items[1].reason ?? '', /duplicata/)
      assert.match(body.items[2].reason ?? '', /duplicata/)
      assert.deepEqual(body.items[0].inferences, ['Provavelmente é muito forte'], 'inferência repetida sai')
      assert.match(calls[0].user, new RegExp(shanks.id), 'o modelo vê as fichas existentes (para não duplicar)')
      let db = openDatabase(path)
      assert.equal(listNpcCards(db, campaign).length, 1, 'prévia não grava')
      db.close()
      assert.equal((await npcApply(app, campaign, { operations: body.operations, expected: body.expected })).statusCode, 400)
      const done = await npcApply(app, campaign, { operations: body.operations, expected: body.expected, confirm: true })
      assert.equal(done.statusCode, 200)
      assert.deepEqual(done.json(), { created: 1, updated: 0 })
      db = openDatabase(path)
      const cards = listNpcCards(db, campaign)
      const garp = getNpcCard(db, campaign, cards.find((c) => c.name === 'Garp')!.id)!
      db.close()
      assert.equal(garp.description, 'Vice-almirante da Marinha.', 'o fato fica no campo')
      assert.match(garp.notes, /## Inferências \(a confirmar\)\n- Provavelmente é muito forte/, 'a inferência fica separada, nas notas')
      assert.ok(!garp.description.includes('forte'))
    })
  })

  it('atualiza pelo contexto sem apagar o que existia; conflito de versão recusa tudo', async () => {
    const { path, campaign } = setup()
    const shanks = seedNpc(path, campaign)
    const answer = JSON.stringify({ operations: [{ op: 'update_npc', cardId: shanks.id, fields: { description: 'Imperador ruivo. Perdeu o braço esquerdo.' }, inferences: ['Pode ter protegido Luffy'] }, { op: 'update_npc', cardId: shanks.id, fields: { role: 'x' } }, { op: 'update_npc', cardId: 'inexistente', fields: { role: 'x' } }] })
    await withApp(path, fake([answer, answer]), async (app) => {
      const body = (await npcPlan(app, campaign, { mode: 'update', useCampaignContext: true })).json() as { items: Array<{ status: string; reason: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null }>; operations: unknown[]; expected: unknown }
      assert.deepEqual(body.items.map((i) => i.status), ['ok', 'rejected', 'rejected'])
      assert.match(body.items[1].reason ?? '', /outra operação/)
      assert.equal(body.items[0].before?.description, 'Imperador ruivo.')
      assert.match(String(body.items[0].after?.notes), /Nota antiga\.\n\n## Inferências/, 'notas antigas preservadas')
      // alguém edita a ficha depois da prévia
      const db = openDatabase(path)
      db.prepare('UPDATE npc_cards SET version = version + 1 WHERE id = ?').run(shanks.id)
      db.close()
      const stale = await npcApply(app, campaign, { operations: body.operations, expected: body.expected, confirm: true })
      assert.equal(stale.statusCode, 409)
      const fresh = (await npcPlan(app, campaign, { mode: 'update', instruction: 'atualize' })).json() as { operations: unknown[]; expected: unknown }
      const ok = await npcApply(app, campaign, { operations: fresh.operations, expected: fresh.expected, confirm: true })
      assert.deepEqual(ok.json(), { created: 0, updated: 1 })
      const db2 = openDatabase(path)
      const card = getNpcCard(db2, campaign, shanks.id)!
      db2.close()
      assert.equal(card.description, 'Imperador ruivo. Perdeu o braço esquerdo.')
      assert.match(card.notes, /Nota antiga\./)
      assert.match(card.notes, /- Pode ter protegido Luffy/)
      assert.equal(card.version, 3)
    })
  })

  it('validações da ficha valem no assistente: nome vazio, campo desconhecido e texto acima do limite', async () => {
    const { path, campaign } = setup()
    const answer = JSON.stringify({ operations: [{ op: 'create_npc', fields: { name: '  ' } }, { op: 'create_npc', fields: { name: 'Ok', imagem: 'x.png' } }, { op: 'create_npc', fields: { name: 'Longo', description: 'a'.repeat(2001) } }, { op: 'archive_npc', cardId: 'x' }] })
    await withApp(path, fake([answer]), async (app) => {
      const body = (await npcPlan(app, campaign, { mode: 'create', instruction: 'x' })).json() as { items: Array<{ status: string; reason: string | null }> }
      assert.deepEqual(body.items.map((i) => i.status), ['rejected', 'rejected', 'rejected', 'rejected'])
      assert.match(body.items[1].reason ?? '', /campo não permitido/)
      assert.match(body.items[3].reason ?? '', /desconhecida/)
      assert.equal((await npcPlan(app, campaign, { mode: 'create' })).statusCode, 400, 'sem fonte nem instrução')
    })
  })
})
