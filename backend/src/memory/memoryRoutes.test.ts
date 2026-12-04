// Auto-Summary pela API (COMANDO 079): disparo automático após a 15ª mensagem do jogador salva, rotas de status, diário,
// execução manual e preferências. Provedor FALSO, banco temporário, nenhuma chamada real.
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { buildApp } from '../app.js'
import { createCampaign } from '../db/campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from '../db/connection.js'
import { getCampaignSummary } from '../db/campaignSummaryRepository.js'
import { migrations, runMigrations } from '../db/migrations.js'
import { createTestSandbox } from '../db/writeGuard.js'
import { createNarratorRuntime } from '../narrativeTurnRoutes.js'
import type { ConsolidationOutcome, SummaryProvider } from './autoSummary.js'
import { MemoryMemoryStore } from './memoryStore.js'

const tempDir = createTestSandbox('realm-tabletop-memory-api-')
// Limpeza best-effort: no Windows, uma conexão ainda aberta pode atrasar a remoção.
after(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // pasta temporária mantida; o sistema a limpa depois
  }
})
let counter = 0

function fakeSummary(): SummaryProvider {
  return {
    label: 'provedor-falso-api',
    async consolidate(input): Promise<ConsolidationOutcome> {
      return {
        ok: true,
        summary: `[6] Ponto de retomada: até a mensagem ${input.toPlayerMessage}.`,
        delta: { added: [`bloco ${input.toPlayerMessage}`], changed: [], resolved: [], discarded: [] },
        audit: { ambiguities: [], contradictions: [], possibleLosses: [] },
        archive: [],
      }
    },
  }
}

function setup() {
  counter += 1
  const path = join(tempDir, `api-${counter}.sqlite`)
  if (path === MAIN_DATABASE_PATH) throw new Error('nunca o banco principal')
  const db = openDatabase(path)
  runMigrations(db, migrations)
  const campaignId = createCampaign(db, { name: 'Campanha pela API', description: null }).id
  db.close()
  const store = new MemoryMemoryStore()
  const runtime = createNarratorRuntime({ provider: null, memory: { store, summaryProvider: () => fakeSummary(), updateProvider: () => null } })
  const app = buildApp({ databasePath: path, logger: false, narrator: runtime })
  return { path, campaignId, store, app }
}

const local = { host: '127.0.0.1:3001' }

function summaryAt(path: string, campaignId: string) {
  const db = openDatabase(path)
  try {
    return getCampaignSummary(db, campaignId)
  } finally {
    db.close()
  }
}

async function postPlayer(app: ReturnType<typeof setup>['app'], campaignId: string, n: number) {
  return app.inject({
    method: 'POST',
    url: `/campaigns/${campaignId}/narrative/messages`,
    payload: { role: 'player', kind: 'action', authorName: null, content: `Ação ${n} pela API.`, replyToId: null, regeneratesId: null },
  })
}

async function waitForSummary(path: string, campaignId: string, minVersion: number): Promise<number> {
  const deadline = Date.now() + 5000
  for (;;) {
    const db = openDatabase(path)
    try {
      const version = getCampaignSummary(db, campaignId)?.version ?? 0
      if (version >= minVersion) return version
    } finally {
      db.close()
    }
    if (Date.now() > deadline) return -1
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

describe('Auto-Summary pela API: disparo automático após a mensagem salva', () => {
  it('a 15ª mensagem do jogador salva pela rota de mensagens cria o resumo sem nenhuma ação extra', async () => {
    const { path, campaignId, store, app } = setup()
    await app.ready()
    try {
      for (let n = 1; n <= 14; n += 1) assert.equal((await postPlayer(app, campaignId, n)).statusCode, 201)
      assert.equal((await app.inject({ method: 'GET', url: `/campaigns/${campaignId}/memory/status` })).json().nextCheckpoint, 15)
      assert.equal((await postPlayer(app, campaignId, 15)).statusCode, 201)
      assert.equal(await waitForSummary(path, campaignId, 1), 1, 'a consolidação rodou em segundo plano')
      assert.equal(store.readJournal(campaignId).at(-1)?.type, 'consolidation')
    } finally {
      await app.close()
    }
  })

  it('o status informa o checkpoint, o que falta e se há provedor disponível, sem texto de narração', async () => {
    const { path, campaignId, app } = setup()
    await app.ready()
    try {
      for (let n = 1; n <= 15; n += 1) await postPlayer(app, campaignId, n)
      await waitForSummary(path, campaignId, 1)
      const status = (await app.inject({ method: 'GET', url: `/campaigns/${campaignId}/memory/status` })).json()
      assert.equal(status.playerMessages, 15)
      assert.equal(status.processedThrough, 15)
      assert.equal(status.nextCheckpoint, 30)
      assert.equal(status.pending, false)
      assert.equal(status.providerAvailable, true)
      assert.equal(status.capacityCharacters, 160000)
      assert.equal(JSON.stringify(status).includes('Ação 1 pela API'), false, 'o status não traz texto de narração')
    } finally {
      await app.close()
    }
  })

  it('o diário é consultável pela rota e não traz texto de narração', async () => {
    const { path, campaignId, app } = setup()
    await app.ready()
    try {
      for (let n = 1; n <= 15; n += 1) await postPlayer(app, campaignId, n)
      await waitForSummary(path, campaignId, 1)
      const journal = (await app.inject({ method: 'GET', url: `/campaigns/${campaignId}/memory/journal` })).json()
      assert.equal(journal.entries.length, 1)
      assert.equal(journal.entries[0].type, 'consolidation')
      assert.deepEqual(journal.entries[0].delta.added, ['bloco 15'])
    } finally {
      await app.close()
    }
  })

  it('a execução manual não repete um bloco já consolidado', async () => {
    const { path, campaignId, app } = setup()
    await app.ready()
    try {
      for (let n = 1; n <= 15; n += 1) await postPlayer(app, campaignId, n)
      await waitForSummary(path, campaignId, 1)
      const manual = await app.inject({ method: 'POST', url: `/campaigns/${campaignId}/memory/auto-summary/run`, headers: local })
      assert.equal(manual.statusCode, 200)
      assert.equal(manual.json().results[0].status, 'not_due')
      assert.equal(summaryAt(path, campaignId)?.version, 1)
    } finally {
      await app.close()
    }
  })

  it('campanha inexistente: 404 nas rotas de memória', async () => {
    const { app } = setup()
    await app.ready()
    try {
      const reply = await app.inject({ method: 'GET', url: '/campaigns/00000000-0000-4000-8000-000000000000/memory/status' })
      assert.equal(reply.statusCode, 404)
    } finally {
      await app.close()
    }
  })
})

describe('Preferências de memória pela API (personalizam, não substituem)', () => {
  it('global padrão: automação ligada e estilo vazio; PUT global valida e grava', async () => {
    const { app, store } = setup()
    await app.ready()
    try {
      const initial = (await app.inject({ method: 'GET', url: '/memory/preferences', headers: local })).json()
      assert.equal(initial.global.autoSummary.enabled, true)
      assert.equal(initial.global.autoSummary.stylePreference, '')
      const bad = await app.inject({ method: 'PUT', url: '/memory/preferences', headers: local, payload: { scope: 'global', enabled: 'sim', stylePreference: '' } })
      assert.equal(bad.statusCode, 400)
      // Sem teto de 2.000 caracteres: textos de 5, 10 e 20 mil voltam idênticos, em estilo e em foco.
      for (const size of [5000, 10000, 20000]) {
        const style = `Estilo ${size}: ` + 'regra de continuidade com acentuação ção. '.repeat(Math.ceil(size / 40)).slice(0, size)
        const focus = `Foco ${size}: ` + 'categoria de ficha e prioridade. '.repeat(Math.ceil(size / 30)).slice(0, size)
        const saved = await app.inject({ method: 'PUT', url: '/memory/preferences', headers: local, payload: { scope: 'global', enabled: true, stylePreference: style } })
        assert.equal(saved.statusCode, 200, saved.body)
        assert.equal(store.readPreferences().global.autoSummary.stylePreference, style, `estilo de ${size} intacto`)
        const savedFocus = await app.inject({ method: 'PUT', url: '/memory/preferences', headers: local, payload: { section: 'autoUpdate', scope: 'global', enabled: true, focus } })
        assert.equal(savedFocus.statusCode, 200, savedFocus.body)
        assert.equal(store.readPreferences().global.autoUpdate.focus, focus, `foco de ${size} intacto`)
        const reread = (await app.inject({ method: 'GET', url: '/memory/preferences', headers: local })).json()
        assert.equal(reread.global.autoSummary.stylePreference, style)
        assert.equal(reread.global.autoUpdate.focus, focus)
      }
      const ok = await app.inject({ method: 'PUT', url: '/memory/preferences', headers: local, payload: { scope: 'global', enabled: true, stylePreference: 'Foco em relações.' } })
      assert.equal(ok.statusCode, 200)
      assert.equal(store.readPreferences().global.autoSummary.stylePreference, 'Foco em relações.')
    } finally {
      await app.close()
    }
  })

  it('desligar para uma campanha impede a consolidação dela; herdar volta à preferência global', async () => {
    const { path, campaignId, app } = setup()
    await app.ready()
    try {
      const off = await app.inject({ method: 'PUT', url: '/memory/preferences', headers: local, payload: { scope: 'campaign', campaignId, inherit: false, enabled: false, stylePreference: '' } })
      assert.equal(off.statusCode, 200)
      for (let n = 1; n <= 15; n += 1) await postPlayer(app, campaignId, n)
      const manual = await app.inject({ method: 'POST', url: `/campaigns/${campaignId}/memory/auto-summary/run`, headers: local })
      assert.equal(manual.json().results[0].status, 'disabled')
      assert.equal(summaryAt(path, campaignId), null)
      await app.inject({ method: 'PUT', url: '/memory/preferences', headers: local, payload: { scope: 'campaign', campaignId, inherit: true, enabled: false, stylePreference: '' } })
      const again = await app.inject({ method: 'POST', url: `/campaigns/${campaignId}/memory/auto-summary/run`, headers: local })
      assert.equal(again.json().results[0].status, 'updated')
    } finally {
      await app.close()
    }
  })

  it('Nomenclaturas sem limite criativo: lista longa e texto cultural grande são gravados; nome com quebra de linha é recusado', async () => {
    const { store, campaignId, app } = setup()
    await app.ready()
    try {
      const names = Array.from({ length: 500 }, (_, i) => `Nome criativo ${i} de comprimento livre e generoso`)
      const cultural = 'Sons guturais e vogais longas. '.repeat(400)
      const ok = await app.inject({
        method: 'PUT',
        url: '/memory/preferences',
        headers: local,
        payload: { section: 'nomenclature', scope: 'campaign', campaignId, enabled: true, cultural, bannedNames: [], canonicalNames: names },
      })
      assert.equal(ok.statusCode, 200, ok.body)
      const saved = store.readPreferences().campaigns[campaignId.toLowerCase()].nomenclature
      assert.equal(saved.canonicalNames.length, 500, 'nenhum nome cortado por quantidade')
      assert.equal(saved.cultural, cultural, 'texto cultural integral')
      const bad = await app.inject({
        method: 'PUT',
        url: '/memory/preferences',
        headers: local,
        payload: { section: 'nomenclature', scope: 'campaign', campaignId, enabled: true, cultural: '', bannedNames: ['Ana\nIntrusa'], canonicalNames: [] },
      })
      assert.equal(bad.statusCode, 400)
      assert.match(bad.json().error, /um nome por linha/i)
    } finally {
      await app.close()
    }
  })

  it('preferências só aceitam o escopo informado e exigem acesso local', async () => {
    const { app } = setup()
    await app.ready()
    try {
      const badScope = await app.inject({ method: 'PUT', url: '/memory/preferences', headers: local, payload: { scope: 'outra', enabled: true, stylePreference: '' } })
      assert.equal(badScope.statusCode, 400)
      const foreign = await app.inject({ method: 'PUT', url: '/memory/preferences', headers: { host: 'exemplo.com' }, payload: { scope: 'global', enabled: true, stylePreference: '' } })
      assert.equal(foreign.statusCode, 403)
    } finally {
      await app.close()
    }
  })
})
