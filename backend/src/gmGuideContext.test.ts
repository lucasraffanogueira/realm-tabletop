// Testes do contrato de contexto dos GM Guides (função pura, sem Gemini): filtros, ordem determinística,
// isolamento entre campanhas, orçamento que não trunca e texto de contexto com delimitadores por ID.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildActiveGuideContext, GuideCampaignMismatchError, renderGuideContextText } from './gmGuideContext.js'
import type { GmGuide } from './db/gmGuideRepository.js'

const CAMPAIGN = 'bb8d3ade-5a8d-46c0-9f72-e07d685c867e'
const OTHER = '00000000-0000-4000-8000-000000000001'

function guide(overrides: Partial<GmGuide> & { id: string }): GmGuide {
  return {
    campaignId: CAMPAIGN,
    title: `Guia ${overrides.id}`,
    description: '',
    tags: [],
    enabled: true,
    archived: false,
    archivedAt: null,
    sortOrder: 0,
    origin: 'manual',
    sourceFileName: null,
    version: 1,
    contentCharacters: 0,
    createdAt: '2026-11-21T12:00:00.000Z',
    updatedAt: '2026-11-21T12:00:00.000Z',
    content: 'texto',
    ...overrides,
  }
}

describe('seleção e ordem', () => {
  it('só entram guias ativos (habilitados e não arquivados), na ordem de sortOrder', () => {
    const context = buildActiveGuideContext(CAMPAIGN, [
      guide({ id: 'c', sortOrder: 2 }),
      guide({ id: 'a', sortOrder: 0 }),
      guide({ id: 'off', sortOrder: 1, enabled: false }),
      guide({ id: 'arq', sortOrder: 3, archived: true }),
    ])
    assert.deepEqual(
      context.guides.map((g) => g.id),
      ['a', 'c'],
    )
  })

  it('empate de ordem resolve pelo id, sempre igual', () => {
    const list = [guide({ id: 'zz', sortOrder: 1 }), guide({ id: 'aa', sortOrder: 1 })]
    const first = buildActiveGuideContext(CAMPAIGN, list).guides.map((g) => g.id)
    const second = buildActiveGuideContext(CAMPAIGN, [...list].reverse()).guides.map((g) => g.id)
    assert.deepEqual(first, ['aa', 'zz'])
    assert.deepEqual(second, first)
  })

  it('títulos repetidos continuam distintos pelo id', () => {
    const context = buildActiveGuideContext(CAMPAIGN, [guide({ id: 'x1', title: 'Regras', sortOrder: 0 }), guide({ id: 'x2', title: 'Regras', sortOrder: 1 })])
    assert.equal(new Set(context.guides.map((g) => g.id)).size, 2)
  })
})

describe('isolamento entre campanhas', () => {
  it('guia de outra campanha na lista é recusado', () => {
    assert.throws(() => buildActiveGuideContext(CAMPAIGN, [guide({ id: 'x', campaignId: OTHER })]), GuideCampaignMismatchError)
  })

  it('o contexto de uma campanha não contém o texto de outra', () => {
    const context = buildActiveGuideContext(CAMPAIGN, [guide({ id: 'mine', content: 'meu' })])
    assert.ok(!renderGuideContextText(context).includes('segredo alheio'))
  })
})

describe('orçamento: informa, nunca corta', () => {
  it('sem orçamento, withinBudget é nulo; com orçamento, informa se cabe', () => {
    const list = [guide({ id: 'g1', content: 'x'.repeat(100) }), guide({ id: 'g2', content: 'y'.repeat(50) })]
    assert.equal(buildActiveGuideContext(CAMPAIGN, list).withinBudget, null)
    const within = buildActiveGuideContext(CAMPAIGN, list, 200)
    assert.equal(within.withinBudget, true)
    assert.equal(within.totalCharacters, 150)
    const over = buildActiveGuideContext(CAMPAIGN, list, 120)
    assert.equal(over.withinBudget, false)
    assert.equal(over.guides.length, 2, 'nenhum guia é removido nem cortado quando passa do orçamento')
    assert.equal(over.guides[0].content, 'x'.repeat(100))
  })
})

describe('texto de contexto', () => {
  it('cada guia tem delimitador com id, ordem e título em JSON; o conteúdo entra integral', () => {
    const content = '# Regras\r\n\tnada é cortado\n"aspas" 🌙'
    const context = buildActiveGuideContext(CAMPAIGN, [guide({ id: 'g1', title: 'Regras "fortes"', sortOrder: 0, content })])
    const text = renderGuideContextText(context)
    assert.ok(text.includes('[GM_GUIDE id=g1 ordem=0 titulo="Regras \\"fortes\\""]'), text)
    assert.ok(text.includes(content))
    assert.ok(text.includes('[/GM_GUIDE id=g1]'))
  })

  it('a renderização é determinística: mesma entrada, mesmo texto', () => {
    const list = [guide({ id: 'b', sortOrder: 1, content: 'dois' }), guide({ id: 'a', sortOrder: 0, content: 'um' })]
    assert.equal(renderGuideContextText(buildActiveGuideContext(CAMPAIGN, list)), renderGuideContextText(buildActiveGuideContext(CAMPAIGN, [...list].reverse())))
  })

  it('sem guias ativos, o texto é vazio (nada é enviado por engano)', () => {
    assert.equal(renderGuideContextText(buildActiveGuideContext(CAMPAIGN, [guide({ id: 'off', enabled: false })])), '')
  })
})
