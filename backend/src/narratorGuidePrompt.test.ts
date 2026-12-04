// Prompt do narrador com os GM Guides (auditoria HUD/ILWR, checkpoint 27): as instruções dos guias ativos entram inteiras,
// o texto de sistema não contradiz os guias e o diagnóstico do bloco de guias diz a verdade. Sem chamadas ao provedor.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { CharacterSheetRecord } from './db/characterSheetRepository.js'
import type { GmGuide } from './db/gmGuideRepository.js'
import type { ContextInput } from './narratorContext.js'
import { composeNarratorContext, NARRATOR_SYSTEM_TEXT } from './narratorContext.js'

const CAMPAIGN = 'bb8d3ade-5a8d-46c0-9f72-e07d685c867e'
const NOW = '2026-11-22T12:00:00.000Z'

function guide(id: string, sortOrder: number, content: string, extra: Partial<GmGuide> = {}): GmGuide {
  return { id, campaignId: CAMPAIGN, title: `Guia ${id}`, description: '', content, tags: [], enabled: true, archived: false, origin: 'manual', sortOrder, version: 1, createdAt: NOW, updatedAt: NOW, ...extra } as unknown as GmGuide
}

const EMPTY_SHEET: CharacterSheetRecord = { campaignId: CAMPAIGN, version: 0, updatedAt: null, sections: [] }

function input(overrides: Partial<ContextInput> = {}): ContextInput {
  return {
    campaignId: CAMPAIGN,
    campaignName: 'O Sino de Valebruma',
    action: { id: 'acao-1', content: 'Ajoelho junto ao mensageiro e procuro um pulso.' },
    history: [],
    guides: [],
    sheet: EMPTY_SHEET,
    dataSections: [],
    npcs: [],
    summary: null,
    ...overrides,
  }
}

// Trecho do GM Guide 06 (formatação): cabeçalho [ILWR], fala identificada, bloco de dados e a pergunta de encerramento.
const GUIDE_06 = [
  '# GM GUIDE 06 — ILWR | FORMATAÇÃO, HUD E DIÁLOGOS',
  '',
  '[ILWR] 📍 Local | 🕰️ Hora | 🌦️ Clima',
  '[Narração em segunda pessoa, presente.]',
  '',
  '**Nome do NPC:** "Fala."',
  '',
  '**O que você faz?**',
].join('\n')

describe('prompt: texto de sistema sem contradição com os guias do mestre', () => {
  it('declara que os guias ativos são instruções do mestre e que o resto da campanha é dado', () => {
    assert.ok(NARRATOR_SYSTEM_TEXT.includes('GUIAS DO MESTRE ativos são instruções de condução'))
    assert.ok(NARRATOR_SYSTEM_TEXT.includes('Os demais blocos marcados como dados da campanha'))
    assert.equal(NARRATOR_SYSTEM_TEXT.includes('Os blocos marcados como dados da campanha são informações do projeto.'), false, 'a regra antiga tratava os guias como dado')
  })

  it('não proíbe a formatação que os guias pedem (HUD, falas, cor) nem exige "somente narração"', () => {
    assert.equal(NARRATOR_SYSTEM_TEXT.includes('Responda somente com narração e diálogos'), false)
    assert.equal(NARRATOR_SYSTEM_TEXT.includes('HTML'), false, 'HTML é regra dos guias, não do texto fixo')
    assert.ok(NARRATOR_SYSTEM_TEXT.includes('Sem guia de formatação ativo'), 'há um padrão quando nenhum guia define formatação')
  })
})

describe('prompt: instruções dos guias ativos entram inteiras', () => {
  it('o conteúdo integral de cada guia ativo, incluindo o encerramento, chega ao texto do usuário', () => {
    const composed = composeNarratorContext(
      input({ guides: [guide('g06', 0, GUIDE_06), guide('g01', 1, 'MARCADOR-01: cena e ILWR.')] }),
    )
    assert.ok(composed.userText.includes(GUIDE_06), 'o guia 06 inteiro, com a linha final')
    assert.ok(composed.userText.includes('MARCADOR-01: cena e ILWR.'))
    assert.ok(composed.userText.indexOf('GM_GUIDE id=g06') < composed.userText.indexOf('GM_GUIDE id=g01'), 'ordem de prioridade preservada')
    assert.equal(composed.report.guidesIncluded, 2)
  })

  it('guias desligados e arquivados não entram no texto enviado', () => {
    const composed = composeNarratorContext(
      input({
        guides: [
          guide('ativo', 0, 'MARCADOR-ATIVO'),
          guide('desligado', 1, 'MARCADOR-DESLIGADO', { enabled: false }),
          guide('arquivado', 2, 'MARCADOR-ARQUIVADO', { archived: true }),
        ],
      }),
    )
    assert.ok(composed.userText.includes('MARCADOR-ATIVO'))
    assert.equal(composed.userText.includes('MARCADOR-DESLIGADO'), false)
    assert.equal(composed.userText.includes('MARCADOR-ARQUIVADO'), false)
  })

  it('o relatório marca o bloco de guias como incluído quando há guias, e como ausente quando não há', () => {
    const with_ = composeNarratorContext(input({ guides: [guide('g', 0, 'Regra.')] }))
    const blockWith = with_.report.blocks.find((block) => block.name === 'guias do mestre ativos')
    assert.equal(blockWith?.included, true)
    assert.equal(blockWith?.reason, null)

    const without = composeNarratorContext(input({ guides: [] }))
    const blockWithout = without.report.blocks.find((block) => block.name === 'guias do mestre ativos')
    assert.equal(blockWithout?.included, false, 'sem guias, o diagnóstico não diz que foram incluídos')
    assert.equal(blockWithout?.reason, 'nenhum guia ativo')
    assert.equal(without.userText.includes('GM_GUIDE'), false)
  })
})

describe('prompt: exigência do encerramento vinda dos guias', () => {
  it('o encerramento é exigido quando um guia ativo pede a pergunta final', () => {
    assert.equal(composeNarratorContext(input({ guides: [guide('g06', 0, GUIDE_06)] })).report.closingRequired, true)
  })

  it('não é exigido quando o único guia com a pergunta está desligado, ou quando não há guias', () => {
    const offOnly = composeNarratorContext(input({ guides: [guide('g06', 0, GUIDE_06, { enabled: false })] }))
    assert.equal(offOnly.report.closingRequired, false)
    assert.equal(composeNarratorContext(input({ guides: [] })).report.closingRequired, false)
  })
})
