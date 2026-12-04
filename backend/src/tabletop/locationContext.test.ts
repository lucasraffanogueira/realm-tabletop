// Contexto arquitetônico (etapa 4): as fontes vêm só da própria campanha, com ids S1, S2, ..., relevância pelo nome do lugar,
// guias arquivados fora, limites de tamanho e isolamento entre campanhas. Bancos temporários da pasta protegida de testes.
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createCampaign } from '../db/campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from '../db/connection.js'
import { createGmGuide, type NewGmGuide } from '../db/gmGuideRepository.js'
import { createNarrativeMessage } from '../db/narrativeRepository.js'
import { runMigrations } from '../db/migrations.js'
import { saveCampaignSummary } from '../db/campaignSummaryRepository.js'
import { createScenario, type ScenarioInput } from '../db/tabletopScenarios.js'
import { createTestSandbox } from '../db/writeGuard.js'
import { CONTEXT_LIMITS, gatherLocationContext } from './locationContext.js'

const tempDir = createTestSandbox('realm-tabletop-location-context-test-')
let counter = 0

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

type Db = ReturnType<typeof openDatabase>

function newDb(): { db: Db; path: string } {
  counter += 1
  const path = join(tempDir, `ctx-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH, 'O teste nunca pode usar o banco principal')
  const db = openDatabase(path)
  runMigrations(db)
  return { db, path }
}

function guide(title: string, content: string): NewGmGuide {
  return { title, description: '', content, tags: [], enabled: true, origin: 'manual', sourceFileName: null }
}

function scenario(name: string, narrativeLocation: string, description: string): ScenarioInput {
  return { name, description, narrativeLocation, environment: 'interior', preset: 'vazio', cols: 10, rows: 8, metersPerCell: 1.5, diagonalRule: 'uniform' }
}

describe('contexto arquitetônico: fontes da campanha', () => {
  it('sem nenhuma informação na campanha, não há fontes (nada é inventado)', () => {
    const { db } = newDb()
    const campaign = createCampaign(db, { name: 'Vazia', description: null }).id
    assert.deepEqual(gatherLocationContext(db, campaign, { name: 'Palácio de Alinor', narrativeLocation: 'Alinor', scenarioId: null }), [])
    db.close()
  })

  it('reúne narrativa, memória, notas e descrições relevantes, numeradas S1, S2, ... na ordem de prioridade', () => {
    const { db } = newDb()
    const campaign = createCampaign(db, { name: 'Alinor', description: null }).id
    createNarrativeMessage(db, campaign, { role: 'player', kind: 'action', authorName: 'Lia', content: 'Lia sobe a escadaria do Palácio de Alinor.', replyToId: null, regeneratesId: null })
    saveCampaignSummary(db, { campaignId: campaign, content: 'O reino de Alinor tem capital no palácio, de mármore branco.', expectedVersion: 0 })
    createGmGuide(db, campaign, guide('Palácio de Alinor', 'Três andares; os aposentos reais ficam no último.'))
    createGmGuide(db, campaign, guide('Floresta sombria', 'Árvores antigas e uma trilha perdida.'))
    createScenario(db, campaign, scenario('Palácio de Alinor', 'Alinor, capital', 'Salão do trono com colunas.'), { activate: false })

    const sources = gatherLocationContext(db, campaign, { name: 'Aposentos de Liander', narrativeLocation: 'Palácio de Alinor', scenarioId: null })
    assert.deepEqual(
      sources.map((s) => s.id),
      sources.map((_, i) => `S${i + 1}`),
      'ids sequenciais',
    )
    const kinds = sources.map((s) => s.kind)
    assert.deepEqual(kinds, ['narrativa', 'memoria', 'cenario', 'nota'], 'ordem: narrativa, memória, cenários, notas')
    assert.ok(sources.find((s) => s.label === 'Memória da campanha')?.text.includes('mármore branco'))
    assert.ok(sources.find((s) => s.label === 'Nota do mestre: Palácio de Alinor')?.text.includes('aposentos reais'))
    assert.equal(sources.some((s) => s.label.includes('Floresta sombria')), false, 'nota sem relação com o lugar não entra')
    assert.ok(sources.find((s) => s.kind === 'cenario')?.label.startsWith('Cenário relacionado: Palácio de Alinor'))
    db.close()
  })

  it('a descrição anterior do próprio local (retorno) entra como fonte', () => {
    const { db } = newDb()
    const campaign = createCampaign(db, { name: 'Retorno', description: null }).id
    const created = createScenario(db, campaign, scenario('Taverna do Javali', 'Vila Brume', 'Balcão de carvalho e lareira no fundo.'), { activate: false })
    assert.equal(created.status, 'created')
    const id = created.status === 'created' ? created.scenario.id : ''
    const sources = gatherLocationContext(db, campaign, { name: 'Taverna do Javali', narrativeLocation: 'Vila Brume', scenarioId: id })
    const own = sources.find((s) => s.label === 'Descrição anterior: Taverna do Javali')
    assert.ok(own, 'a descrição anterior do próprio cenário aparece')
    assert.ok(own?.text.includes('Balcão de carvalho'))
    db.close()
  })

  it('guia arquivado ou desligado não entra, mesmo que cite o lugar', () => {
    const { db } = newDb()
    const campaign = createCampaign(db, { name: 'Arquivo', description: null }).id
    const created = createGmGuide(db, campaign, guide('Alinor antigo', 'Texto sobre Alinor.'))
    assert.equal(created.status, 'created')
    if (created.status === 'created') db.prepare('UPDATE gm_guides SET archivedAt = ? WHERE id = ?').run('2026-11-20T10:00:00.000Z', created.guide.id)
    createGmGuide(db, campaign, { ...guide('Alinor desligado', 'Texto sobre Alinor.'), enabled: false })
    assert.deepEqual(gatherLocationContext(db, campaign, { name: 'Alinor', narrativeLocation: '', scenarioId: null }), [])
    db.close()
  })

  it('isola campanhas: informação de outra campanha, mesmo com o mesmo nome do lugar, não entra', () => {
    const { db } = newDb()
    const mine = createCampaign(db, { name: 'Minha', description: null }).id
    const other = createCampaign(db, { name: 'Outra', description: null }).id
    createGmGuide(db, other, guide('Alinor secreto', 'Os cofres de Alinor ficam no porão.'))
    saveCampaignSummary(db, { campaignId: other, content: 'Alinor cai na outra campanha.', expectedVersion: 0 })
    assert.deepEqual(gatherLocationContext(db, mine, { name: 'Alinor', narrativeLocation: '', scenarioId: null }), [])
    db.close()
  })

  it('respeita os limites: memória e notas são cortadas, e o total não passa do teto', () => {
    const { db } = newDb()
    const campaign = createCampaign(db, { name: 'Longa', description: null }).id
    saveCampaignSummary(db, { campaignId: campaign, content: 'Alinor. '.repeat(1000), expectedVersion: 0 })
    for (let i = 0; i < 6; i += 1) createGmGuide(db, campaign, guide(`Alinor ${i + 1}`, `Alinor ${'x'.repeat(2000)}`))
    const sources = gatherLocationContext(db, campaign, { name: 'Alinor', narrativeLocation: '', scenarioId: null })
    const total = sources.reduce((sum, s) => sum + s.text.length, 0)
    assert.ok(total <= CONTEXT_LIMITS.total, `total ${total} passa do teto ${CONTEXT_LIMITS.total}`)
    const memory = sources.find((s) => s.kind === 'memoria')
    assert.ok(memory && memory.text.length <= CONTEXT_LIMITS.memory, 'memória cortada no limite')
    assert.ok(sources.filter((s) => s.kind === 'nota').length <= CONTEXT_LIMITS.noteCount, 'no máximo as notas configuradas')
    db.close()
  })
})
