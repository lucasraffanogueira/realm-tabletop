// Exclusão completa: arquivos da campanha em %APPDATA%\RealmTabletop (rolagens, pastas de guias, diário de memória,
// entrada nas preferências e retratos) saem junto com a campanha; os da outra campanha ficam. Usa os stores reais
// para criar os arquivos, então o teste confere os nomes que o aplicativo de fato grava.
// Somente pastas temporárias de teste.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { after, describe, it } from 'node:test'
import { buildApp } from './app.js'
import { removeCampaignFiles } from './campaignFiles.js'
import { createCampaign } from './db/campaignRepository.js'
import { openDatabase } from './db/connection.js'
import { migrations, runMigrations } from './db/migrations.js'
import { createTestSandbox } from './db/writeGuard.js'
import { DiceStore } from './dice/diceStore.js'
import { parseRollSpec } from './dice/diceEngine.js'
import { DEFAULT_MEMORY_PREFERENCES, DEFAULT_NOMENCLATURE, FileMemoryStore, type MemoryPreferences } from './memory/memoryStore.js'
import { GuideFolderStore } from './gmGuideFolders.js'
import { createNarratorRuntime } from './narrativeTurnRoutes.js'
import type { NarratorProvider } from './narrator/provider.js'

const tempDir = createTestSandbox('realm-tabletop-campaign-files-test-')
after(() => rmSync(tempDir, { recursive: true, force: true }))

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

let counter = 0
// Pasta própria de um teste: %APPDATA%\RealmTabletop (a mesma que o servidor usa).
function newRoot(): string {
  counter += 1
  const root = join(tempDir, `appdata-${counter}`, 'RealmTabletop')
  mkdirSync(root, { recursive: true })
  return root
}

const EMPTY_PROVIDER: NarratorProvider = {
  kind: 'gemini',
  label: 'teste sem chamadas',
  async generateTurn() {
    return { ok: false, code: 'provider_error', retryable: false, message: 'não usado' }
  },
}

// Cria, com os próprios stores, todos os arquivos que a campanha pode ter fora do banco.
function seedFilesFor(root: string, campaignId: string): void {
  new DiceStore(join(root, 'dice')).freeRoll(campaignId, parseRollSpec({ faces: 20 }))
  new GuideFolderStore(join(root, 'organization')).createFolder(campaignId, 'Pasta de teste')
  new FileMemoryStore(join(root, 'memory')).appendJournal(campaignId, { type: 'consolidation', at: '2026-11-22T00:00:00.000Z' })
  mkdirSync(join(root, 'portraits'), { recursive: true })
  writeFileSync(join(root, 'portraits', `${campaignId}-player.png`), PNG)
  writeFileSync(join(root, 'portraits', `${campaignId}-narrator.png`), PNG)
}

function preferencesWith(campaignIds: string[]): MemoryPreferences {
  const prefs = structuredClone(DEFAULT_MEMORY_PREFERENCES)
  for (const id of campaignIds) {
    prefs.campaigns[id] = {
      inherit: false,
      autoSummary: { enabled: false, stylePreference: 'preferência de teste' },
      autoUpdate: { enabled: true, focus: '' },
      nomenclature: { ...DEFAULT_NOMENCLATURE },
    }
  }
  return prefs
}

describe('removeCampaignFiles: só os arquivos da campanha alvo', () => {
  it('remove rolagens, pastas, diário e retratos da campanha; a outra campanha e as preferências globais ficam', () => {
    const root = newRoot()
    seedFilesFor(root, A)
    seedFilesFor(root, B)
    new FileMemoryStore(join(root, 'memory')).writePreferences(preferencesWith([A, B]))

    const result = removeCampaignFiles(root, A)

    assert.deepEqual(result.failed, [])
    assert.ok(result.removed.includes(join(root, 'dice', `dice-${A}.json`)))
    assert.ok(result.removed.includes(join(root, 'organization', `gm-guide-folders-${A}.json`)))
    assert.ok(result.removed.includes(join(root, 'memory', `journal-${A}.jsonl`)))
    assert.ok(result.removed.includes(join(root, 'portraits', `${A}-player.png`)))
    assert.equal(existsSync(join(root, 'dice', `dice-${A}.json`)), false)
    assert.equal(existsSync(join(root, 'organization', `gm-guide-folders-${A}.json`)), false)
    assert.equal(existsSync(join(root, 'memory', `journal-${A}.jsonl`)), false)
    assert.equal(existsSync(join(root, 'portraits', `${A}-player.png`)), false)
    assert.equal(existsSync(join(root, 'portraits', `${A}-narrator.png`)), false)

    // A campanha B continua com tudo.
    assert.equal(existsSync(join(root, 'dice', `dice-${B}.json`)), true)
    assert.equal(existsSync(join(root, 'organization', `gm-guide-folders-${B}.json`)), true)
    assert.equal(existsSync(join(root, 'portraits', `${B}-player.png`)), true)

    // Preferências: sai a entrada de A; B e o padrão global ficam.
    const prefs = JSON.parse(readFileSync(join(root, 'memory', 'preferences.json'), 'utf8')) as MemoryPreferences
    assert.deepEqual(Object.keys(prefs.campaigns), [B])
    assert.deepEqual(prefs.global, DEFAULT_MEMORY_PREFERENCES.global)
  })

  it('sem nenhum arquivo, nada acontece e não há erro', () => {
    const root = newRoot()
    assert.deepEqual(removeCampaignFiles(root, A), { removed: [], failed: [] })
  })

  it('preferências ilegíveis: o arquivo não é reescrito e a falha é informada com o caminho', () => {
    const root = newRoot()
    mkdirSync(join(root, 'memory'), { recursive: true })
    const prefsPath = join(root, 'memory', 'preferences.json')
    writeFileSync(prefsPath, '{ isto não é json', 'utf8')
    const result = removeCampaignFiles(root, A)
    assert.equal(result.failed.length, 1)
    assert.equal(result.failed[0].path, prefsPath)
    assert.equal(readFileSync(prefsPath, 'utf8'), '{ isto não é json', 'o conteúdo original é preservado')
  })
})

describe('exclusão pela API: a campanha e os arquivos dela saem juntos', () => {
  it('DELETE com o nome exato remove o banco e os arquivos da campanha no APPDATA configurado', async () => {
    const appdata = join(tempDir, 'appdata-api')
    const root = join(appdata, 'RealmTabletop')
    mkdirSync(root, { recursive: true })
    const path = join(tempDir, 'api-delete.sqlite')
    const db = openDatabase(path)
    runMigrations(db, migrations)
    const campaignId = createCampaign(db, { name: 'Campanha de arquivos', description: null }).id
    db.close()
    seedFilesFor(root, campaignId)
    new FileMemoryStore(join(root, 'memory')).writePreferences(preferencesWith([campaignId]))

    const narrator = createNarratorRuntime({ provider: EMPTY_PROVIDER, environment: { APPDATA: appdata }, timeoutMs: 2000 })
    const app: FastifyInstance = buildApp({ databasePath: path, logger: false, narrator })
    await app.ready()
    try {
      const res = await app.inject({ method: 'DELETE', url: `/campaigns/${campaignId}`, payload: { confirmName: 'Campanha de arquivos' } })
      assert.equal(res.statusCode, 204, res.body)
    } finally {
      await app.close()
    }

    const check = openDatabase(path)
    try {
      assert.equal((check.prepare('SELECT COUNT(*) AS n FROM campaigns WHERE id = ?').get(campaignId) as { n: number }).n, 0)
    } finally {
      check.close()
    }
    assert.equal(existsSync(join(root, 'dice', `dice-${campaignId}.json`)), false)
    assert.equal(existsSync(join(root, 'organization', `gm-guide-folders-${campaignId}.json`)), false)
    assert.equal(existsSync(join(root, 'memory', `journal-${campaignId}.jsonl`)), false)
    assert.equal(existsSync(join(root, 'portraits', `${campaignId}-player.png`)), false)
    const prefs = JSON.parse(readFileSync(join(root, 'memory', 'preferences.json'), 'utf8')) as MemoryPreferences
    assert.equal(prefs.campaigns[campaignId], undefined)
  })
})
