// Pastas dos GM Guides (COMANDO 079, item 5): organização sem alterar conteúdo, persistência e exclusão segura.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { after, describe, it } from 'node:test'
import { buildApp } from './app.js'
import { createCampaign } from './db/campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './db/connection.js'
import { migrations, runMigrations } from './db/migrations.js'
import { createTestSandbox } from './db/writeGuard.js'
import { createNarratorRuntime } from './narrativeTurnRoutes.js'
import { GuideFolderStore } from './gmGuideFolders.js'

const sandbox = createTestSandbox('realm-tabletop-folders-')
const dirs: string[] = []
after(() => {
  rmSync(sandbox, { recursive: true, force: true })
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})
let counter = 0

function setup(): { path: string; campaignId: string } {
  counter += 1
  const path = join(sandbox, `folders-${counter}.sqlite`)
  if (path === MAIN_DATABASE_PATH) throw new Error('nunca o banco principal')
  const db = openDatabase(path)
  runMigrations(db, migrations)
  const campaignId = createCampaign(db, { name: 'Campanha de pastas', description: null }).id
  db.close()
  return { path, campaignId }
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'realm-folders-'))
  dirs.push(dir)
  return dir
}

describe('Pastas dos GM Guides: operações', () => {
  it('cria pasta, recusa nome vazio e nome repetido sem diferenciar maiúsculas', async () => {
    const { path, campaignId } = setup()
    const app = buildApp({ databasePath: path, logger: false, narrator: createNarratorRuntime({ provider: null, environment: {} }) })
    const url = `/campaigns/${campaignId}/gm-guides/folders`
    const created = await app.inject({ method: 'POST', url, payload: { name: 'Lore' } })
    assert.equal(created.statusCode, 201)
    assert.equal((await app.inject({ method: 'POST', url, payload: { name: '   ' } })).statusCode, 400)
    assert.equal((await app.inject({ method: 'POST', url, payload: { name: 'lore' } })).statusCode, 409)
    assert.equal((await app.inject({ method: 'GET', url })).json().folders.length, 1)
    await app.close()
  })

  it('move um guia para pasta e de volta para a raiz, sem tocar em outros campos', async () => {
    const { path, campaignId } = setup()
    const app = buildApp({ databasePath: path, logger: false, narrator: createNarratorRuntime({ provider: null, environment: {} }) })
    const folder = (await app.inject({ method: 'POST', url: `/campaigns/${campaignId}/gm-guides/folders`, payload: { name: 'Regras' } })).json().folder
    const guideId = 'guia-1'
    const into = await app.inject({ method: 'PUT', url: `/campaigns/${campaignId}/gm-guides/${guideId}/folder`, payload: { folderId: folder.id } })
    assert.equal(into.json().assignments[guideId], folder.id)
    const root = await app.inject({ method: 'PUT', url: `/campaigns/${campaignId}/gm-guides/${guideId}/folder`, payload: { folderId: null } })
    assert.equal(root.json().assignments[guideId], undefined)
    assert.equal((await app.inject({ method: 'PUT', url: `/campaigns/${campaignId}/gm-guides/${guideId}/folder`, payload: { folderId: '00000000-0000-4000-8000-000000000000' } })).statusCode, 404)
    await app.close()
  })

  it('apagar pasta não apaga guias: eles voltam para a raiz', () => {
    const store = new GuideFolderStore(null)
    const campaignId = '2f4c1a9e-7b3d-4e5f-8a6b-1c2d3e4f5a6b'
    const folder = store.createFolder(campaignId, 'Personagens')
    if (!folder.ok) throw new Error('falha ao criar')
    store.assign(campaignId, 'g1', folder.value.id)
    store.assign(campaignId, 'g2', folder.value.id)
    const removed = store.deleteFolder(campaignId, folder.value.id)
    assert.ok(removed.ok)
    if (removed.ok) assert.equal(removed.value.movedGuides, 2)
    assert.deepEqual(store.read(campaignId).assignments, {})
    assert.deepEqual(store.read(campaignId).folders, [])
  })

  it('recolher/expandir persiste e sobrevive a reinício (novo armazenamento no mesmo diretório)', () => {
    const dir = tempDir()
    const campaignId = '2f4c1a9e-7b3d-4e5f-8a6b-1c2d3e4f5a6b'
    const first = new GuideFolderStore(dir)
    const folder = first.createFolder(campaignId, 'Mundo')
    if (!folder.ok) throw new Error('falha ao criar')
    first.setCollapsed(campaignId, folder.value.id, true)
    first.assign(campaignId, 'g9', folder.value.id)
    const second = new GuideFolderStore(dir)
    const state = second.read(campaignId)
    assert.equal(state.folders[0].collapsed, true)
    assert.equal(state.assignments.g9, folder.value.id)
  })

  it('uma pasta inexistente nunca recebe guias, e id de campanha inválido é recusado pela própria store', () => {
    const store = new GuideFolderStore(null)
    const campaignId = '2f4c1a9e-7b3d-4e5f-8a6b-1c2d3e4f5a6b'
    const result = store.assign(campaignId, 'g1', 'nao-existe')
    assert.equal(result.ok, false)
    assert.throws(() => store.read('nao-e-uuid'))
  })
})
