// Testes unitários do estado das NPC Cards: rascunho, envio só do que mudou, validação com os limites do servidor,
// filtro e busca, e o reducer (alterações não salvas, conflitos, criação, exclusão e ordem).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { NpcCard, NpcCardSummary } from '../../src/api/npcCardsApi.ts'
import {
  INITIAL_FILTER,
  allTags,
  isReorderBlocked,
  sortCards,
  draftFromCard,
  filterCards,
  hasUnsavedNpc,
  initialNpcCardsState,
  isDraftDirty,
  isFiltering,
  moveId,
  npcCardsReducer,
  parseTagsText,
  patchFromDraft,
  statusOf,
  validateDraft,
  type NpcCardsState,
} from '../../src/utils/npcCardState.ts'

const BASE_CARD: NpcCard = {
  id: '11111111-1111-4111-8111-111111111111',
  campaignId: '22222222-2222-4222-8222-222222222222',
  name: 'Capitã Mira',
  color: '#E0B25A',
  description: 'Comanda a guarda do porto.',
  role: 'Antagonista secundária',
  appearance: 'Cicatriz no queixo',
  personality: 'Desconfiada',
  relations: 'Deve favores ao tabernário',
  notes: 'Segredo: conhece a passagem',
  tags: ['guarda', 'porto'],
  enabled: true,
  archived: false,
  archivedAt: null,
  sortOrder: 0,
  version: 3,
  createdAt: '2026-11-21T12:00:00.000Z',
  updatedAt: '2026-11-21T12:00:00.000Z',
}

function summaryOf(card: NpcCard): NpcCardSummary {
  const { description, role, appearance, personality, relations, notes, ...rest } = card
  void description
  void role
  void appearance
  void personality
  void relations
  void notes
  return rest
}

describe('rascunho: o que é enviado ao servidor', () => {
  it('um rascunho igual à ficha salva não tem alterações e não envia nada', () => {
    const draft = draftFromCard(BASE_CARD)
    assert.equal(isDraftDirty(draft, BASE_CARD), false)
    assert.deepEqual(patchFromDraft(draft, BASE_CARD), {})
  })

  it('envia somente os campos alterados, com a cor normalizada e as etiquetas tratadas', () => {
    const draft = { ...draftFromCard(BASE_CARD), role: 'Aliada', color: '#56ccf2', tags: ' guarda ,  novo , guarda ' }
    assert.equal(isDraftDirty(draft, BASE_CARD), true)
    assert.deepEqual(patchFromDraft(draft, BASE_CARD), { role: 'Aliada', color: '#56CCF2', tags: ['guarda', 'novo'] })
  })

  it('o nome vai aparado; uma cor inválida no rascunho não entra no envio', () => {
    const draft = { ...draftFromCard(BASE_CARD), name: '  Mira  ', color: 'azul' }
    assert.deepEqual(patchFromDraft(draft, BASE_CARD), { name: 'Mira' })
  })

  it('etiquetas: sem vazias, sem repetição e aparadas', () => {
    assert.deepEqual(parseTagsText(' a ,, b, a , ,c '), ['a', 'b', 'c'])
  })
})

describe('validação com os limites do servidor', () => {
  it('nome vazio e cor inválida são problemas com mensagem clara', () => {
    assert.match(validateDraft({ ...draftFromCard(BASE_CARD), name: '  ' }) ?? '', /nome não pode ficar vazio/)
    assert.match(validateDraft({ ...draftFromCard(BASE_CARD), color: 'vermelho' }) ?? '', /hexadecimal/)
  })

  it('texto acima do limite é recusado com a mensagem, sem corte', () => {
    const message = validateDraft({ ...draftFromCard(BASE_CARD), notes: 'n'.repeat(20001) })
    assert.match(message ?? '', /Notas livres tem 20\.001 caracteres; o limite é 20\.000\. O texto não é cortado\./)
  })

  it('mais de 10 etiquetas, ou etiqueta longa demais, é recusado', () => {
    const many = Array.from({ length: 11 }, (_, i) => `t${i}`).join(', ')
    assert.match(validateDraft({ ...draftFromCard(BASE_CARD), tags: many }) ?? '', /no máximo 10 etiquetas/)
    assert.match(validateDraft({ ...draftFromCard(BASE_CARD), tags: 'x'.repeat(41) }) ?? '', /no máximo 40 caracteres/)
  })

  it('uma ficha válida não tem problema', () => {
    assert.equal(validateDraft(draftFromCard(BASE_CARD)), null)
  })
})

describe('filtro e busca', () => {
  const cards: NpcCardSummary[] = [
    { ...summaryOf(BASE_CARD), id: 'a', name: 'Capitã Mira', tags: ['guarda'], enabled: true, archived: false },
    { ...summaryOf(BASE_CARD), id: 'b', name: 'Torin', tags: ['taverna'], enabled: false, archived: false },
    { ...summaryOf(BASE_CARD), id: 'c', name: 'Velha Sara', tags: [], enabled: true, archived: true, archivedAt: '2026-11-21T13:00:00.000Z' },
  ]

  it('por padrão mostra as não arquivadas (ativas e inativas)', () => {
    assert.deepEqual(
      filterCards(cards, { ...INITIAL_FILTER, query: '', status: 'live' }).map((c) => c.id),
      ['a', 'b'],
    )
  })

  it('filtra por estado e busca por nome ou etiqueta, sem diferenciar maiúsculas', () => {
    assert.deepEqual(
      filterCards(cards, { ...INITIAL_FILTER, query: '', status: 'archived' }).map((c) => c.id),
      ['c'],
    )
    assert.deepEqual(
      filterCards(cards, { ...INITIAL_FILTER, query: '  TAVERNA ', status: 'live' }).map((c) => c.id),
      ['b'],
    )
    assert.deepEqual(
      filterCards(cards, { ...INITIAL_FILTER, query: 'mira', status: 'enabled' }).map((c) => c.id),
      ['a'],
    )
  })

  it('busca ou filtro ativos bloqueiam a reordenação (a posição visível não é a real)', () => {
    assert.equal(isFiltering({ ...INITIAL_FILTER, query: '', status: 'live' }), false)
    assert.equal(isFiltering({ ...INITIAL_FILTER, query: 'x', status: 'live' }), true)
    assert.equal(isFiltering({ ...INITIAL_FILTER, query: '', status: 'archived' }), true)
  })

  it('status: arquivada tem precedência sobre ativa/inativa', () => {
    assert.equal(statusOf({ enabled: true, archived: true }), 'archived')
    assert.equal(statusOf({ enabled: false, archived: false }), 'inactive')
  })

  it('moveId troca a posição e não sai dos limites', () => {
    assert.deepEqual(moveId(['a', 'b', 'c'], 'b', -1), ['b', 'a', 'c'])
    assert.deepEqual(moveId(['a', 'b', 'c'], 'a', -1), ['a', 'b', 'c'])
  })
})

describe('reducer da tela', () => {
  function withCard(): NpcCardsState {
    let state = initialNpcCardsState('c1')
    state = npcCardsReducer(state, { type: 'list-ok', cards: [summaryOf(BASE_CARD)] })
    state = npcCardsReducer(state, { type: 'select', id: BASE_CARD.id })
    return npcCardsReducer(state, { type: 'detail-ok', card: BASE_CARD })
  }

  it('abrir uma ficha começa em modo de visualização, com rascunho igual à ficha salva', () => {
    const state = withCard()
    assert.equal(state.mode, 'view')
    assert.equal(hasUnsavedNpc(state), false)
  })

  it('uma alteração no rascunho deixa a ficha com alterações não salvas, até o salvamento', () => {
    let state = withCard()
    state = npcCardsReducer(state, { type: 'draft', change: { personality: 'Calma' } })
    assert.equal(hasUnsavedNpc(state), true)
    const saved: NpcCard = { ...BASE_CARD, personality: 'Calma', version: 4 }
    state = npcCardsReducer(state, { type: 'save-ok', card: saved, changed: true })
    assert.equal(hasUnsavedNpc(state), false)
    assert.equal(state.save.status, 'saved')
  })

  it('descartar volta o rascunho para a ficha salva', () => {
    let state = withCard()
    state = npcCardsReducer(state, { type: 'draft', change: { role: 'Outra' } })
    state = npcCardsReducer(state, { type: 'discard' })
    assert.equal(hasUnsavedNpc(state), false)
    assert.equal(state.draft?.role, BASE_CARD.role)
  })

  it('conflito de versão guarda a mensagem e mantém o rascunho digitado', () => {
    let state = withCard()
    state = npcCardsReducer(state, { type: 'draft', change: { role: 'Digitada' } })
    state = npcCardsReducer(state, { type: 'save-conflict', message: 'Alterada em outra operação.', currentVersion: 4 })
    assert.equal(state.save.status, 'conflict')
    assert.equal(state.save.currentVersion, 4)
    assert.equal(state.draft?.role, 'Digitada')
  })

  it('criar: abre o formulário e sai dele sem ficha selecionada', () => {
    let state = withCard()
    state = npcCardsReducer(state, { type: 'creating', creating: true })
    assert.equal(state.creating, true)
    assert.equal(state.selectedId, null)
    state = npcCardsReducer(state, { type: 'creating', creating: false })
    assert.equal(state.creating, false)
  })

  it('resumo de estado (ativar, arquivar) não cria alterações no rascunho', () => {
    let state = withCard()
    state = npcCardsReducer(state, { type: 'summary', card: { ...summaryOf(BASE_CARD), archived: true, archivedAt: '2026-11-21T13:00:00.000Z' } })
    assert.equal(state.list.cards[0].archived, true)
    assert.equal(state.detail.card?.archived, true)
    assert.equal(hasUnsavedNpc(state), false)
  })

  it('excluir a ficha aberta limpa a seleção e volta ao modo de visualização', () => {
    let state = withCard()
    state = npcCardsReducer(state, { type: 'mode', mode: 'edit' })
    state = npcCardsReducer(state, { type: 'card-removed', id: BASE_CARD.id })
    assert.equal(state.selectedId, null)
    assert.equal(state.detail.card, null)
    assert.equal(state.mode, 'view')
    assert.deepEqual(state.list.cards, [])
  })

  it('troca de campanha zera a tela inteira', () => {
    const state = npcCardsReducer(withCard(), { type: 'campaign', campaignId: 'outra' })
    assert.equal(state.campaignId, 'outra')
    assert.equal(state.selectedId, null)
    assert.deepEqual(state.list.cards, [])
  })
})

describe('biblioteca: etiqueta, ordenação e grade', () => {
  const mk = (id: string, name: string, tags: string[], updatedAt: string) => ({ ...summaryOf(BASE_CARD), id, name, tags, updatedAt })
  const cards: NpcCardSummary[] = [mk('a', 'Zoro', ['pirata'], '2026-11-01T00:00:00.000Z'), mk('b', 'Álvaro', ['marinha', 'pirata'], '2026-11-03T00:00:00.000Z'), mk('c', 'Bia', [], '2026-11-02T00:00:00.000Z')]

  it('filtra por etiqueta exata e lista as etiquetas sem repetição', () => {
    assert.deepEqual(filterCards(cards, { ...INITIAL_FILTER, tag: 'pirata' }).map((c) => c.id), ['a', 'b'])
    assert.deepEqual(allTags(cards), ['marinha', 'pirata'])
  })

  it('ordena por nome (sem acento) e por atualização sem mexer na ordem original', () => {
    assert.deepEqual(sortCards(cards, 'name').map((c) => c.id), ['b', 'c', 'a'])
    assert.deepEqual(sortCards(cards, 'recent').map((c) => c.id), ['b', 'c', 'a'])
    assert.equal(sortCards(cards, 'manual'), cards)
    assert.deepEqual(cards.map((c) => c.id), ['a', 'b', 'c'])
  })

  it('ordenação, etiqueta e busca bloqueiam a prioridade manual', () => {
    assert.equal(isReorderBlocked(INITIAL_FILTER), false)
    assert.equal(isReorderBlocked({ ...INITIAL_FILTER, sort: 'name' }), true)
    assert.equal(isReorderBlocked({ ...INITIAL_FILTER, tag: 'pirata' }), true)
  })
})