// Character Data hierárquico (migração 0011): preservação na migração, pastas, seções soltas, ordem, ativação e contexto.
import { createTestSandbox } from './db/writeGuard.js'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { buildApp } from './app.js'
import { createCampaign } from './db/campaignRepository.js'
import { createCharacterDataSection, listCharacterDataSections } from './db/characterDataRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './db/connection.js'
import { migrations, runMigrations } from './db/migrations.js'
import type { CharacterDataFolderRecord, CharacterDataSectionRecord } from './db/schema.js'

const tempDir = createTestSandbox('realm-tabletop-cd-folders-')
let counter = 0
function newPath(): string {
  counter += 1
  const path = join(tempDir, `cd-folders-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH)
  return path
}
after(() => rmSync(tempDir, { recursive: true, force: true }))

function seedCampaign() {
  const path = newPath()
  const db = openDatabase(path)
  runMigrations(db)
  const campaign = createCampaign(db, { name: 'Campanha de pastas', description: null })
  db.close()
  return { path, id: campaign.id }
}

async function call(path: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) {
  const app = buildApp({ databasePath: path, logger: false })
  const res = await app.inject({ method, url, payload: payload as object | undefined })
  await app.close()
  return res
}

const folderUrl = (id: string) => `/campaigns/${id}/character-data-folders`
const sectionUrl = (id: string) => `/campaigns/${id}/character-data-sections`

describe('Character Data hierárquico: migração 0011', () => {
  it('preserva id, conteúdo, ordem, ativação e versão das seções existentes (todas soltas)', () => {
    const path = newPath()
    const db = openDatabase(path)
    runMigrations(db, migrations.slice(0, 10))
    const campaign = createCampaign(db, { name: 'Antiga', description: null })
    const a = createCharacterDataSection(db, { campaignId: campaign.id, title: 'Perfil', content: '# Oi\n', sortOrder: 2, enabled: true })
    const b = createCharacterDataSection(db, { campaignId: campaign.id, title: 'Segredos', content: 'x', sortOrder: 1, enabled: false })
    // Sem a migração 0011 as pastas não existem, mas as seções funcionam.
    assert.equal(listCharacterDataSections(db, campaign.id).length, 2)
    const applied = runMigrations(db)
    assert.deepEqual(applied, ['0011_character_data_folders', '0012_create_tabletop', '0013_create_tabletop_terrain', '0014_tabletop_scenarios', '0015_tabletop_images_and_snapshots', '0016_tabletop_location_suggestions', '0017_tabletop_token_scale_and_appearance', '0018_tabletop_token_back_image'])
    assert.deepEqual(runMigrations(db), [], 'reexecutar não faz nada')
    const after = listCharacterDataSections(db, campaign.id)
    db.close()
    assert.deepEqual(after.map((s) => s.id), [b.id, a.id])
    assert.equal(after[0].enabled, false)
    assert.equal(after[1].content, '# Oi\n')
    assert.equal(after[1].version, 1)
    assert.ok(after.every((s) => s.folderId === null))
  })
})

describe('API de pastas e seções', () => {
  it('cria pasta, 3 seções dentro e 1 solta; edita, reorganiza, desliga e tudo persiste', async () => {
    const { path, id } = seedCampaign()
    const folder = ((await call(path, 'POST', folderUrl(id), { title: 'Protagonista' })).json() as { folder: CharacterDataFolderRecord }).folder
    const mk = async (title: string, folderId: string | null) =>
      ((await call(path, 'POST', sectionUrl(id), { title, content: `texto ${title}`, folderId })).json() as { section: CharacterDataSectionRecord }).section
    const s1 = await mk('Aparência', folder.id)
    const s2 = await mk('Histórico', folder.id)
    const s3 = await mk('Poderes', folder.id)
    const loose = await mk('Solta', null)
    assert.equal(s1.folderId, folder.id)
    assert.equal(loose.folderId, null)

    // renomear pasta + editar seção
    const renamed = await call(path, 'PATCH', `${folderUrl(id)}/${folder.id}`, { version: 1, title: 'Personagem' })
    assert.equal(renamed.statusCode, 200)
    const edited = await call(path, 'PATCH', `${sectionUrl(id)}/${s2.id}`, { version: 1, content: 'novo histórico' })
    assert.equal(edited.statusCode, 200)

    // reordenar: Poderes primeiro; mover "Solta" para dentro da pasta e Aparência para fora
    const order = await call(path, 'PUT', `/campaigns/${id}/character-data-order`, {
      folders: [folder.id],
      groups: [
        { folderId: folder.id, sectionIds: [s3.id, s2.id, loose.id] },
        { folderId: null, sectionIds: [s1.id] },
      ],
    })
    assert.equal(order.statusCode, 200)

    // desligar a pasta: nada é apagado
    assert.equal((await call(path, 'PATCH', `${folderUrl(id)}/${folder.id}`, { version: 2, enabled: false })).statusCode, 200)

    // "recarregar": nova leitura completa
    const sections = ((await call(path, 'GET', sectionUrl(id))).json() as { sections: CharacterDataSectionRecord[] }).sections
    const folders = ((await call(path, 'GET', folderUrl(id))).json() as { folders: CharacterDataFolderRecord[] }).folders
    assert.equal(sections.length, 4)
    assert.equal(folders[0].title, 'Personagem')
    assert.equal(folders[0].enabled, false)
    const inFolder = sections.filter((s) => s.folderId === folder.id).sort((a, b) => a.sortOrder - b.sortOrder)
    assert.deepEqual(inFolder.map((s) => s.title), ['Poderes', 'Histórico', 'Solta'])
    assert.equal(sections.find((s) => s.id === s2.id)?.content, 'novo histórico')
    assert.equal(sections.find((s) => s.id === s1.id)?.folderId, null)
    assert.ok(inFolder.every((s) => s.folderEnabled === false), 'seções herdam o estado da pasta')
    // reorganizar não muda a versão de conteúdo da seção
    assert.equal(sections.find((s) => s.id === s3.id)?.version, 1)
  })

  it('recusa pasta de outra campanha, ID repetido e ordem com seção estranha, sem gravar nada', async () => {
    const a = seedCampaign()
    const folderA = ((await call(a.path, 'POST', folderUrl(a.id), { title: 'A' })).json() as { folder: CharacterDataFolderRecord }).folder
    const b = seedCampaign()
    const bad = await call(b.path, 'POST', sectionUrl(b.id), { title: 'x', folderId: folderA.id })
    assert.equal(bad.statusCode, 409)
    const section = ((await call(a.path, 'POST', sectionUrl(a.id), { title: 'y' })).json() as { section: CharacterDataSectionRecord }).section
    const dup = await call(a.path, 'PUT', `/campaigns/${a.id}/character-data-order`, { folders: [folderA.id], groups: [{ folderId: null, sectionIds: [section.id, section.id] }] })
    assert.equal(dup.statusCode, 400)
    const stranger = await call(a.path, 'PUT', `/campaigns/${a.id}/character-data-order`, { folders: [], groups: [{ folderId: null, sectionIds: ['99999999-9999-4999-8999-999999999999'] }] })
    assert.equal(stranger.statusCode, 400)
    const move = await call(a.path, 'PATCH', `${sectionUrl(a.id)}/${section.id}`, { version: 1, folderId: '99999999-9999-4999-8999-999999999999' })
    assert.equal(move.statusCode, 404)
  })

  it('excluir pasta: "keep" solta as seções; "delete" leva as seções; conflito de versão não grava', async () => {
    const { path, id } = seedCampaign()
    const f1 = ((await call(path, 'POST', folderUrl(id), { title: 'F1' })).json() as { folder: CharacterDataFolderRecord }).folder
    const f2 = ((await call(path, 'POST', folderUrl(id), { title: 'F2' })).json() as { folder: CharacterDataFolderRecord }).folder
    const s1 = ((await call(path, 'POST', sectionUrl(id), { title: 'dentro 1', folderId: f1.id })).json() as { section: CharacterDataSectionRecord }).section
    await call(path, 'POST', sectionUrl(id), { title: 'dentro 2', folderId: f2.id })
    assert.equal((await call(path, 'PATCH', `${folderUrl(id)}/${f1.id}`, { version: 9, title: 'x' })).statusCode, 409)
    const keep = await call(path, 'DELETE', `${folderUrl(id)}/${f1.id}`)
    assert.equal(keep.statusCode, 200)
    assert.equal((keep.json() as { sectionsAffected: number }).sectionsAffected, 1)
    const del = await call(path, 'DELETE', `${folderUrl(id)}/${f2.id}?sections=delete`)
    assert.equal((del.json() as { sectionsAffected: number }).sectionsAffected, 1)
    const left = ((await call(path, 'GET', sectionUrl(id))).json() as { sections: CharacterDataSectionRecord[] }).sections
    assert.deepEqual(left.map((s) => [s.id, s.folderId]), [[s1.id, null]])
    assert.equal(((await call(path, 'GET', folderUrl(id))).json() as { folders: unknown[] }).folders.length, 0)
  })
})
