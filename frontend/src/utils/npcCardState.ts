// Estado e regras puras das NPC Cards (sem React e sem rede). Os limites são os mesmos do servidor (backend/src/npcCardInput.ts).
import {
  NPC_NAME_LIMIT,
  NPC_TAGS_LIMIT,
  NPC_TAG_LIMIT,
  NPC_TEXT_LIMITS,
  type NpcCard,
  type NpcCardPatch,
  type NpcCardSummary,
  type NpcCardTextFields,
} from '../api/npcCardsApi.ts'
import { normalizeHexColor } from './npcColor.ts'

export const NPC_TEXT_FIELDS = ['description', 'role', 'appearance', 'personality', 'relations', 'notes'] as const
export type NpcTextKey = (typeof NPC_TEXT_FIELDS)[number]

export const NPC_FIELD_LABEL: Record<NpcTextKey, string> = {
  description: 'Descrição',
  role: 'Papel na história',
  appearance: 'Aparência',
  personality: 'Personalidade',
  relations: 'Relações',
  notes: 'Notas livres',
}

export interface NpcDraft extends NpcCardTextFields {
  name: string
  color: string
  // Etiquetas digitadas separadas por vírgula.
  tags: string
}

export type NpcStatus = 'active' | 'inactive' | 'archived'

export const NPC_STATUS_LABEL: Record<NpcStatus, string> = {
  active: 'Ativo',
  inactive: 'Inativo',
  archived: 'Arquivado',
}

export function statusOf(card: Pick<NpcCardSummary, 'enabled' | 'archived'>): NpcStatus {
  if (card.archived) return 'archived'
  return card.enabled ? 'active' : 'inactive'
}

export function countChars(text: string): number {
  return Array.from(text).length
}

export function formatCharacters(count: number): string {
  return count.toLocaleString('pt-BR')
}

// Etiquetas: sem espaços nas bordas, sem vazias e sem repetição.
export function parseTagsText(text: string): string[] {
  const tags: string[] = []
  for (const part of text.split(',')) {
    const tag = part.trim()
    if (tag.length > 0 && !tags.includes(tag)) tags.push(tag)
  }
  return tags
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

export function draftFromCard(card: NpcCard): NpcDraft {
  return {
    name: card.name,
    color: card.color,
    description: card.description,
    role: card.role,
    appearance: card.appearance,
    personality: card.personality,
    relations: card.relations,
    notes: card.notes,
    tags: card.tags.join(', '),
  }
}

export function emptyDraft(color: string): NpcDraft {
  return { name: '', color, description: '', role: '', appearance: '', personality: '', relations: '', notes: '', tags: '' }
}

// Só os campos que mudaram em relação à ficha salva. Campo igual não entra no envio.
export function patchFromDraft(draft: NpcDraft, card: NpcCard): NpcCardPatch {
  const patch: NpcCardPatch = {}
  if (draft.name.trim() !== card.name) patch.name = draft.name.trim()
  const color = normalizeHexColor(draft.color)
  if (color !== null && color !== card.color) patch.color = color
  for (const key of NPC_TEXT_FIELDS) {
    if (draft[key] !== card[key]) patch[key] = draft[key]
  }
  const tags = parseTagsText(draft.tags)
  if (!sameList(tags, card.tags)) patch.tags = tags
  return patch
}

export function isDraftDirty(draft: NpcDraft | null, card: NpcCard | null): boolean {
  if (!draft || !card) return false
  return Object.keys(patchFromDraft(draft, card)).length > 0
}

// Primeiro problema encontrado no rascunho, ou null quando ele pode ser salvo.
export function validateDraft(draft: NpcDraft): string | null {
  const name = draft.name.trim()
  if (name.length === 0) return 'O nome não pode ficar vazio.'
  if (countChars(name) > NPC_NAME_LIMIT) return `O nome tem ${countChars(name)} caracteres; o limite é ${NPC_NAME_LIMIT}.`
  if (normalizeHexColor(draft.color) === null) return 'A cor precisa ser hexadecimal, no formato #RRGGBB (ou #RGB).'
  for (const key of NPC_TEXT_FIELDS) {
    const size = countChars(draft[key])
    if (size > NPC_TEXT_LIMITS[key]) {
      return `${NPC_FIELD_LABEL[key]} tem ${formatCharacters(size)} caracteres; o limite é ${formatCharacters(NPC_TEXT_LIMITS[key])}. O texto não é cortado.`
    }
  }
  const tags = parseTagsText(draft.tags)
  if (tags.length > NPC_TAGS_LIMIT) return `Use no máximo ${NPC_TAGS_LIMIT} etiquetas por ficha.`
  if (tags.some((tag) => countChars(tag) > NPC_TAG_LIMIT)) return `Cada etiqueta tem no máximo ${NPC_TAG_LIMIT} caracteres.`
  return null
}

export type FilterStatus = 'live' | 'enabled' | 'disabled' | 'archived'

export const FILTER_LABEL: Record<FilterStatus, string> = {
  live: 'Não arquivadas',
  enabled: 'Ativas',
  disabled: 'Inativas',
  archived: 'Arquivadas',
}

export type NpcSort = 'manual' | 'name' | 'recent'

export const SORT_LABEL: Record<NpcSort, string> = {
  manual: 'Prioridade (ordem manual)',
  name: 'Nome (A–Z)',
  recent: 'Atualizadas recentemente',
}

export interface NpcFilter {
  query: string
  status: FilterStatus
  // Etiqueta exata ('' = todas) e ordenação da biblioteca.
  tag: string
  sort: NpcSort
}

export const INITIAL_FILTER: NpcFilter = { query: '', status: 'live', tag: '', sort: 'manual' }

// Busca por nome e etiquetas (sem diferenciar maiúsculas e acentos é excessivo aqui: usa minúsculas e espaços aparados).
export function filterCards(cards: NpcCardSummary[], filter: NpcFilter): NpcCardSummary[] {
  const query = filter.query.trim().toLocaleLowerCase('pt-BR')
  return cards.filter((card) => {
    const status = statusOf(card)
    const byStatus =
      filter.status === 'live'
        ? status !== 'archived'
        : filter.status === 'enabled'
          ? status === 'active'
          : filter.status === 'disabled'
            ? status === 'inactive'
            : status === 'archived'
    if (!byStatus) return false
    if (filter.tag !== '' && !card.tags.includes(filter.tag)) return false
    if (query.length === 0) return true
    return card.name.toLocaleLowerCase('pt-BR').includes(query) || card.tags.some((tag) => tag.toLocaleLowerCase('pt-BR').includes(query))
  })
}

// Reordenar só faz sentido com a lista completa: com busca ou filtro, a posição visível não é a posição real.
export function isFiltering(filter: NpcFilter): boolean {
  return filter.query.trim().length > 0 || filter.status !== 'live' || filter.tag !== ''
}

// A ordem manual (prioridade) só pode ser mexida quando a lista está na ordem manual.
export function isReorderBlocked(filter: NpcFilter): boolean {
  return isFiltering(filter) || filter.sort !== 'manual'
}

// Ordena só a exibição; a prioridade gravada não muda.
export function sortCards(cards: NpcCardSummary[], sort: NpcSort): NpcCardSummary[] {
  if (sort === 'manual') return cards
  const copy = cards.slice()
  if (sort === 'name') return copy.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' }))
  return copy.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

// Todas as etiquetas usadas nas fichas, sem repetição e em ordem alfabética.
export function allTags(cards: NpcCardSummary[]): string[] {
  return [...new Set(cards.flatMap((card) => card.tags))].sort((a, b) => a.localeCompare(b, 'pt-BR', { sensitivity: 'base' }))
}

export function moveId(ids: string[], id: string, delta: -1 | 1): string[] {
  const index = ids.indexOf(id)
  const target = index + delta
  if (index < 0 || target < 0 || target >= ids.length) return ids
  const next = ids.slice()
  ;[next[index], next[target]] = [next[target], next[index]]
  return next
}

// ----- Estado da tela (reducer puro) -----

export interface NpcCardsState {
  campaignId: string | null
  list: { status: 'idle' | 'loading' | 'ready' | 'error' | 'unavailable'; cards: NpcCardSummary[]; message: string | null }
  filter: NpcFilter
  selectedId: string | null
  detail: { status: 'idle' | 'loading' | 'ready' | 'error'; card: NpcCard | null; message: string | null }
  draft: NpcDraft | null
  mode: 'view' | 'edit'
  creating: boolean
  save: { status: 'idle' | 'saving' | 'saved' | 'error' | 'conflict'; message: string | null; currentVersion: number | null }
  notice: string | null
}

export function initialNpcCardsState(campaignId: string | null): NpcCardsState {
  return {
    campaignId,
    list: { status: 'idle', cards: [], message: null },
    filter: INITIAL_FILTER,
    selectedId: null,
    detail: { status: 'idle', card: null, message: null },
    draft: null,
    mode: 'view',
    creating: false,
    save: { status: 'idle', message: null, currentVersion: null },
    notice: null,
  }
}

export type NpcCardsAction =
  | { type: 'campaign'; campaignId: string | null }
  | { type: 'list-start' }
  | { type: 'list-ok'; cards: NpcCardSummary[] }
  | { type: 'list-error'; message: string; unavailable?: boolean }
  | { type: 'filter'; change: Partial<NpcFilter> }
  | { type: 'select'; id: string }
  | { type: 'detail-ok'; card: NpcCard }
  | { type: 'detail-error'; message: string }
  | { type: 'mode'; mode: 'view' | 'edit' }
  | { type: 'creating'; creating: boolean }
  | { type: 'draft'; change: Partial<NpcDraft> }
  | { type: 'discard' }
  | { type: 'save-start' }
  | { type: 'save-ok'; card: NpcCard; changed: boolean }
  | { type: 'save-conflict'; message: string; currentVersion: number | null }
  | { type: 'save-error'; message: string }
  | { type: 'summary'; card: NpcCardSummary }
  | { type: 'list-replace'; cards: NpcCardSummary[] }
  | { type: 'card-removed'; id: string }
  | { type: 'notice'; message: string | null }

function summaryOf(card: NpcCard): NpcCardSummary {
  const summary: Partial<NpcCard> = { ...card }
  for (const key of NPC_TEXT_FIELDS) delete summary[key]
  return summary as NpcCardSummary
}

export function npcCardsReducer(state: NpcCardsState, action: NpcCardsAction): NpcCardsState {
  switch (action.type) {
    case 'campaign':
      return initialNpcCardsState(action.campaignId)
    case 'list-start':
      return { ...state, list: { ...state.list, status: 'loading', message: null } }
    case 'list-ok':
      return { ...state, list: { status: 'ready', cards: action.cards, message: null } }
    case 'list-error':
      return { ...state, list: { status: action.unavailable ? 'unavailable' : 'error', cards: [], message: action.message } }
    case 'filter':
      return { ...state, filter: { ...state.filter, ...action.change } }
    case 'select':
      return {
        ...state,
        selectedId: action.id,
        creating: false,
        mode: 'view',
        detail: { status: 'loading', card: null, message: null },
        draft: null,
        save: { status: 'idle', message: null, currentVersion: null },
        notice: null,
      }
    case 'detail-ok':
      return {
        ...state,
        selectedId: action.card.id,
        detail: { status: 'ready', card: action.card, message: null },
        draft: draftFromCard(action.card),
        save: { status: 'idle', message: null, currentVersion: null },
      }
    case 'detail-error':
      return { ...state, detail: { status: 'error', card: null, message: action.message }, draft: null }
    case 'mode':
      return { ...state, mode: action.mode, save: { status: 'idle', message: null, currentVersion: null } }
    case 'creating':
      return { ...state, creating: action.creating, selectedId: action.creating ? null : state.selectedId }
    case 'draft':
      return state.draft
        ? { ...state, draft: { ...state.draft, ...action.change }, save: { status: 'idle', message: null, currentVersion: null } }
        : state
    case 'discard':
      return state.detail.card
        ? { ...state, draft: draftFromCard(state.detail.card), save: { status: 'idle', message: null, currentVersion: null } }
        : state
    case 'save-start':
      return { ...state, save: { status: 'saving', message: null, currentVersion: null } }
    case 'save-ok':
      return {
        ...state,
        detail: { status: 'ready', card: action.card, message: null },
        draft: draftFromCard(action.card),
        list: {
          ...state.list,
          cards: state.list.cards.map((item) => (item.id === action.card.id ? summaryOf(action.card) : item)),
        },
        save: {
          status: 'saved',
          message: action.changed ? `Alterações salvas. Versão ${action.card.version}.` : 'Nenhuma alteração para salvar.',
          currentVersion: action.card.version,
        },
      }
    case 'save-conflict':
      return { ...state, save: { status: 'conflict', message: action.message, currentVersion: action.currentVersion } }
    case 'save-error':
      return { ...state, save: { status: 'error', message: action.message, currentVersion: null } }
    case 'summary':
      return {
        ...state,
        list: { ...state.list, cards: state.list.cards.map((item) => (item.id === action.card.id ? action.card : item)) },
        detail:
          state.detail.card && state.detail.card.id === action.card.id
            ? { ...state.detail, card: { ...state.detail.card, ...action.card } }
            : state.detail,
      }
    case 'list-replace':
      return { ...state, list: { ...state.list, cards: action.cards } }
    case 'card-removed': {
      const removingSelected = state.selectedId === action.id
      return {
        ...state,
        list: { ...state.list, cards: state.list.cards.filter((item) => item.id !== action.id) },
        selectedId: removingSelected ? null : state.selectedId,
        detail: removingSelected ? { status: 'idle', card: null, message: null } : state.detail,
        draft: removingSelected ? null : state.draft,
        mode: removingSelected ? 'view' : state.mode,
      }
    }
    case 'notice':
      return { ...state, notice: action.message }
  }
}

// Há alterações não salvas? A janela de notas consulta isso antes de trocar de ficha, aba ou campanha.
export function hasUnsavedNpc(state: NpcCardsState): boolean {
  return isDraftDirty(state.draft, state.detail.card)
}
