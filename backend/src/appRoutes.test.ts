import { createTestSandbox } from './db/writeGuard.js'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { buildApp } from './app.js'
import { MAIN_DATABASE_PATH, openDatabase } from './db/connection.js'
import { runMigrations } from './db/migrations.js'

const tempDir = createTestSandbox('realm-tabletop-routes-test-')
after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

// Rotas que existem hoje. Se alguma sumir ou mudar de caminho, este teste falha.
const EXPECTED_ROUTES: { method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH'; url: string }[] = [
  { method: 'GET', url: '/health' },
  { method: 'GET', url: '/campaigns' },
  { method: 'POST', url: '/campaigns' },
  { method: 'DELETE', url: '/campaigns/:id' },
  { method: 'GET', url: '/campaigns/:campaignId/character-data-sections' },
  { method: 'POST', url: '/campaigns/:campaignId/character-data-sections' },
  { method: 'DELETE', url: '/campaigns/:campaignId/character-data-sections/:sectionId' },
  { method: 'PATCH', url: '/campaigns/:campaignId/character-data-sections/:sectionId' },
  { method: 'GET', url: '/campaigns/:campaignId/summary' },
  { method: 'PUT', url: '/campaigns/:campaignId/summary' },
  { method: 'GET', url: '/campaigns/:campaignId/summary/revisions' },
  { method: 'GET', url: '/campaigns/:campaignId/summary/revisions/:version' },
  { method: 'POST', url: '/campaigns/:campaignId/summary/restore' },
]

describe('rotas HTTP existentes', () => {
  it('continuam registradas com os mesmos métodos e caminhos', async () => {
    const path = join(tempDir, 'rotas.sqlite')
    assert.notEqual(path, MAIN_DATABASE_PATH)
    const db = openDatabase(path)
    runMigrations(db)
    db.close()

    const app = buildApp({ databasePath: path, logger: false })
    await app.ready()
    try {
      for (const route of EXPECTED_ROUTES) {
        assert.equal(app.hasRoute(route), true, `rota ausente: ${route.method} ${route.url}`)
      }
    } finally {
      await app.close()
    }
  })
})