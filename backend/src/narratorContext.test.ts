import { buildGrid } from './tabletop/terrain.js'
// Motor de contexto do narrador (COMANDO 076): orçamento, prioridade, avisos, isolamento e ausência de corte silencioso.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { CharacterSheetRecord } from './db/characterSheetRepository.js'
import type { GmGuide } from './db/gmGuideRepository.js'
import type { NpcCard } from './db/npcCardRepository.js'
import type { CampaignSummaryRecord, CharacterDataSectionRecord, NarrativeMessageRecord } from './db/schema.js'
import { composeNarratorContext, CONTEXT_HISTORY_MAX_MESSAGES, type ContextInput } from './narratorContext.js'
import { GuideCampaignMismatchError } from './gmGuideContext.js'

const CAMPAIGN = 'bb8d3ade-5a8d-46c0-9f72-e07d685c867e'
const NOW = '2026-11-21T12:00:00.000Z'

function message(sequence: number, role: 'player' | 'gm', content: string): NarrativeMessageRecord {
  return {
    id: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
    campaignId: CAMPAIGN,
    sequence,
    role,
    kind: role === 'player' ? 'action' : 'narration',
    authorName: null,
    content,
    replyToId: null,
    regeneratesId: null,
    createdAt: NOW,
  }
}

function guide(id: string, sortOrder: number, content: string, extra: Partial<GmGuide> = {}): GmGuide {
  return { id, campaignId: CAMPAIGN, title: `Guia ${id}`, description: '', content, tags: [], enabled: true, archived: false, origin: 'manual', sortOrder, version: 1, createdAt: NOW, updatedAt: NOW, ...extra } as unknown as GmGuide
}

function npc(id: string, name: string, sortOrder: number, extra: Partial<NpcCard> = {}): NpcCard {
  return { id, campaignId: CAMPAIGN, name, color: '#E0B25A', description: `Descrição de ${name}`, role: '', appearance: '', personality: '', relations: '', notes: '', tags: [], enabled: true, archived: false, archivedAt: null, sortOrder, version: 1, createdAt: NOW, updatedAt: NOW, ...extra } as unknown as NpcCard
}

const EMPTY_SHEET: CharacterSheetRecord = { campaignId: CAMPAIGN, version: 0, updatedAt: null, sections: [] }

function input(overrides: Partial<ContextInput> = {}): ContextInput {
  return {
    campaignId: CAMPAIGN,
    campaignName: 'Campanha de teste',
    action: { id: 'acao-1', content: 'Eu entro na taverna.' },
    history: [],
    guides: [],
    sheet: EMPTY_SHEET,
    dataSections: [],
    npcs: [],
    summary: null,
    ...overrides,
  }
}

describe('composição do contexto: campanha vazia e núcleo', () => {
  it('campanha vazia: envia somente instruções, campanha e ação, sem avisos', () => {
    const composed = composeNarratorContext(input())
    assert.ok(composed.userText.includes('[AÇÃO ATUAL DO JOGADOR]\nEu entro na taverna.\n[/AÇÃO ATUAL DO JOGADOR]'))
    assert.equal(composed.previousNarration, null)
    assert.equal(composed.report.historyTotal, 0)
    assert.deepEqual(composed.report.notices, [])
    assert.equal(composed.report.summaryIncluded, false)
  })

  it('ficha do protagonista preserva nomes e valores definidos pelo jogador', () => {
    const sheet: CharacterSheetRecord = {
      campaignId: CAMPAIGN,
      version: 2,
      updatedAt: NOW,
      sections: [{ id: 's1', title: 'Minhas coisas', sortOrder: 0, fields: [{ id: 'f1', label: 'Cor do chapéu', fieldType: 'text', value: 'Verde-musgo', sortOrder: 0 }] }],
    }
    const composed = composeNarratorContext(input({ sheet }))
    assert.ok(composed.userText.includes('Cor do chapéu: Verde-musgo'))
    assert.ok(composed.userText.includes('## Minhas coisas'))
  })

  it('guias ativos entram em ordem de prioridade; guias desligados ou arquivados não entram', () => {
    const composed = composeNarratorContext(
      input({
        guides: [
          guide('g2', 2, 'Regra B'),
          guide('g1', 1, 'Regra A'),
          guide('g3', 0, 'Desligado', { enabled: false }),
          guide('g4', 0, 'Arquivado', { archived: true }),
        ],
      }),
    )
    const a = composed.userText.indexOf('Regra A')
    const b = composed.userText.indexOf('Regra B')
    assert.ok(a > 0 && b > a, 'o guia de ordem 1 vem antes do de ordem 2')
    assert.equal(composed.userText.includes('Desligado'), false)
    assert.equal(composed.userText.includes('Arquivado'), false)
    assert.equal(composed.report.guidesIncluded, 2)
  })

  // COMANDO 078-C: não existe teto global de caracteres. Conteúdo grande não é recusado nem cortado.
  it('guia ativo grande (150 mil caracteres) entra inteiro: não há recusa por tamanho', () => {
    const huge = 'x'.repeat(150_000)
    const composed = composeNarratorContext(input({ guides: [guide('g1', 1, huge)] }))
    assert.ok(composed.userText.includes(huge), 'o guia inteiro chega ao texto enviado')
    assert.equal(composed.report.guidesIncluded, 1)
    assert.ok(composed.report.usedCharacters > 150_000)
  })

  it('guia de outra campanha é recusado (isolamento)', () => {
    assert.throws(() => composeNarratorContext(input({ guides: [guide('g1', 1, 'Regra', { campaignId: 'outra-campanha' } as Partial<GmGuide>)] })), GuideCampaignMismatchError)
  })
})

describe('histórico, resumo, NPCs e Character Data: seleção sob orçamento', () => {
  it('histórico em ordem cronológica; quando passa do limite de mensagens, o aviso aparece e nada é apagado', () => {
    const history = Array.from({ length: CONTEXT_HISTORY_MAX_MESSAGES + 5 }, (_, index) => message(index + 1, index % 2 === 0 ? 'player' : 'gm', `Mensagem ${index + 1}`))
    const composed = composeNarratorContext(input({ history }))
    assert.equal(composed.report.historyIncluded, CONTEXT_HISTORY_MAX_MESSAGES)
    assert.equal(composed.report.historyOmitted, 5)
    assert.equal(composed.userText.includes('Mensagem 1\n'), false, 'a mais antiga fica de fora')
    assert.ok(composed.userText.indexOf('Mensagem 6') < composed.userText.indexOf(`Mensagem ${history.length}`), 'ordem cronológica')
    assert.ok(composed.report.notices.some((text) => text.includes('5 mensagem(ns) anterior(es) não foram enviadas')))
    assert.equal(history.length, CONTEXT_HISTORY_MAX_MESSAGES + 5, 'o histórico original não é alterado')
  })

  it('a última narração do narrador é usada como continuidade', () => {
    const composed = composeNarratorContext(input({ history: [message(1, 'player', 'Ação 1'), message(2, 'gm', 'Narração 1'), message(3, 'player', 'Ação 2')] }))
    assert.equal(composed.previousNarration, 'Narração 1')
  })

  it('fichas de NPC citadas na ação entram primeiro e carregam a cor', () => {
    const composed = composeNarratorContext(
      input({
        action: { id: 'a', content: 'Eu pergunto a Mira sobre o porto.' },
        npcs: [npc('n1', 'Guarda Torin', 0), npc('n2', 'Mira', 1, { color: '#56CCF2' })],
      }),
    )
    assert.ok(composed.report.npcsIncluded[0] === 'Mira', 'a NPC citada na ação vem primeiro')
    assert.ok(composed.userText.includes('nome="Mira" cor=#56CCF2'))
  })

  it('todas as fichas de NPC ativas entram, sem teto de quantidade (o usuário decide quais ficam ativas)', () => {
    const npcs = Array.from({ length: 12 }, (_, index) => npc(`n${index}`, `NPC ${index + 1}`, index))
    const composed = composeNarratorContext(input({ npcs }))
    assert.equal(composed.report.npcsIncluded.length, 12)
    assert.equal(composed.report.notices.some((text) => text.includes('Fichas de NPC')), false)
  })

  it('resumo entra quando cabe; personagem desligado não entra', () => {
    const summary: CampaignSummaryRecord = { id: 's', campaignId: CAMPAIGN, content: 'Resumo canônico.', version: 3, createdAt: NOW, updatedAt: NOW }
    const sections: CharacterDataSectionRecord[] = [
      { id: 'd1', campaignId: CAMPAIGN, title: 'Origem', content: 'Nasceu no porto.', sortOrder: 0, enabled: true, version: 1, createdAt: NOW, updatedAt: NOW },
      { id: 'd2', campaignId: CAMPAIGN, title: 'Oculto', content: 'Segredo.', sortOrder: 1, enabled: false, version: 1, createdAt: NOW, updatedAt: NOW },
    ]
    const composed = composeNarratorContext(input({ summary, dataSections: sections }))
    assert.equal(composed.report.summaryIncluded, true)
    assert.ok(composed.userText.includes('Resumo canônico.'))
    assert.ok(composed.userText.includes('Nasceu no porto.'))
    assert.equal(composed.userText.includes('Segredo.'), false)
  })

  it('seção sem conteúdo (só título) não vai ao narrador, mas aparece no relatório como "seção vazia"', () => {
    const base = { campaignId: CAMPAIGN, version: 1, createdAt: NOW, updatedAt: NOW, enabled: true, sortOrder: 0 }
    const sections: CharacterDataSectionRecord[] = [
      { ...base, id: 'vazia', title: 'Raça', content: '' },
      { ...base, id: 'espacos', title: 'Classe', content: '  \n ' },
      { ...base, id: 'cheia', title: 'Origem', content: 'Nasceu no porto.' },
    ]
    const composed = composeNarratorContext(input({ dataSections: sections }))
    assert.deepEqual(composed.report.dataIncluded, ['Origem'])
    assert.equal(composed.userText.includes('titulo="Raça"'), false)
    assert.ok(composed.userText.includes('Nasceu no porto.'))
    const skipped = composed.report.sources.filter((s) => s.kind === 'character_data' && !s.included)
    assert.deepEqual(skipped.map((s) => s.reason), ['seção vazia', 'seção vazia'])
  })

  it('Tabletop: com tokens no mapa o narrador recebe posições e distâncias (como informação, não ordem); sem tokens, nada', () => {
    const map = { title: 'Taverna', preset: 'masmorra', cols: 16, rows: 12 }
    const cells = buildGrid(16, 12, 'vazio', new Map())
    const withTokens = composeNarratorContext(input({ tabletop: { map, cells, rule: 'uniform', tokens: [{ id: 'a', name: 'Kael', kind: 'player', x: 2, y: 3 }, { id: 'b', name: 'Goblin', kind: 'enemy', x: 5, y: 3 }] } }))
    assert.ok(withTokens.userText.includes('[TABLETOP'))
    assert.ok(withTokens.userText.includes('Kael (Jogador) em C4'))
    assert.ok(withTokens.userText.includes('Kael–Goblin 3'))
    assert.ok(withTokens.userText.includes('não mova tokens'))
    const source = withTokens.report.sources.find((s) => s.kind === 'tabletop')
    assert.ok(source && source.included && source.position !== null)
    assert.equal(withTokens.report.blocks.find((b) => b.name === 'tabletop')?.included, true)
    // o bloco vem antes do histórico e da ação
    assert.ok(withTokens.userText.indexOf('[TABLETOP') < withTokens.userText.indexOf('Eu entro na taverna.'))
    for (const empty of [undefined, null, { map, tokens: [], cells, rule: 'uniform' }]) {
      const composed = composeNarratorContext(input({ tabletop: empty as never }))
      assert.equal(composed.userText.includes('[TABLETOP'), false)
      assert.equal(composed.report.sources.some((s) => s.kind === 'tabletop'), false)
      assert.equal(composed.report.blocks.find((b) => b.name === 'tabletop')?.included, false)
    }
  })
  it('seção em pasta desativada fica fora do contexto; pastas vêm antes das soltas, na ordem delas', () => {
    const base = { campaignId: CAMPAIGN, version: 1, createdAt: NOW, updatedAt: NOW }
    const sections: CharacterDataSectionRecord[] = [
      { ...base, id: 'solta', title: 'Solta', content: 'TEXTO-SOLTA', sortOrder: 0, enabled: true, folderId: null, folderEnabled: true, folderSortOrder: null },
      { ...base, id: 'b', title: 'B', content: 'TEXTO-B', sortOrder: 0, enabled: true, folderId: 'f2', folderEnabled: true, folderSortOrder: 1 },
      { ...base, id: 'a', title: 'A', content: 'TEXTO-A', sortOrder: 0, enabled: true, folderId: 'f1', folderEnabled: true, folderSortOrder: 0 },
      { ...base, id: 'off', title: 'Off', content: 'TEXTO-OFF', sortOrder: 0, enabled: true, folderId: 'f3', folderEnabled: false, folderSortOrder: 2 },
    ]
    const composed = composeNarratorContext(input({ dataSections: sections }))
    assert.deepEqual(composed.report.dataIncluded, ['A', 'B', 'Solta'])
    assert.equal(composed.userText.includes('TEXTO-OFF'), false)
  })

  // COMANDO 078-C: Character Data e resumo grandes entram inteiros; só o histórico e as fichas de NPC têm limite de quantidade.
  it('Character Data grande (150 mil caracteres) entra inteiro, sem omissão nem aviso de corte', () => {
    const big = 'y'.repeat(150_000)
    const sections: CharacterDataSectionRecord[] = [{ id: 'd1', campaignId: CAMPAIGN, title: 'Grande', content: big, sortOrder: 0, enabled: true, version: 1, createdAt: NOW, updatedAt: NOW }]
    const composed = composeNarratorContext(input({ dataSections: sections }))
    assert.deepEqual(composed.report.dataIncluded, ['Grande'])
    assert.deepEqual(composed.report.dataOmitted, [])
    assert.ok(composed.userText.includes(big), 'o bloco inteiro chega ao texto enviado')
    assert.equal(composed.report.notices.some((text) => text.includes('Grande')), false)
  })

  it('resumo da campanha grande (200 mil caracteres) entra inteiro', () => {
    const summary: CampaignSummaryRecord = { id: 's', campaignId: CAMPAIGN, content: 'r'.repeat(200_000), version: 1, createdAt: NOW, updatedAt: NOW }
    const composed = composeNarratorContext(input({ summary }))
    assert.equal(composed.report.summaryIncluded, true)
    assert.ok(composed.userText.includes('r'.repeat(200_000)))
  })
})
