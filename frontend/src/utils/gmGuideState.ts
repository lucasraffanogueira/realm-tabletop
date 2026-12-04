// Estado e regras puras dos GM Guides (sem React e sem rede). Mesmos limites do servidor (backend/src/gmGuideInput.ts).
import {
  GM_GUIDE_CONTENT_LIMIT,
  GM_GUIDE_DESCRIPTION_LIMIT,
  GM_GUIDE_TAG_LIMIT,
  GM_GUIDE_TAGS_LIMIT,
  GM_GUIDE_TITLE_LIMIT,
  type GmGuide,
  type GmGuidePatch,
  type GmGuideSummary,
} from '../api/gmGuidesApi.ts'

export interface GmGuideDraft {
  title: string
  description: string
  tags: string
  content: string
}

export type GuideStatus = 'active' | 'inactive' | 'archived'

export function countChars(text: string): number {
  return Array.from(text).length
}

// Etiquetas digitadas separadas por vírgula: sem espaços nas bordas, sem vazias e sem repetição.
export function parseTagsText(text: string): string[] {
  const tags: string[] = []
  for (const part of text.split(',')) {
    const tag = part.trim()
    if (tag.length > 0 && !tags.includes(tag)) tags.push(tag)
  }
  return tags
}

export function draftFromGuide(guide: Pick<GmGuide, 'title' | 'description' | 'tags' | 'content'>): GmGuideDraft {
  return { title: guide.title, description: guide.description, tags: guide.tags.join(', '), content: guide.content }
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

// Só os campos que mudaram em relação ao guia salvo. Campo igual não entra no envio.
export function patchFromDraft(draft: GmGuideDraft, guide: Pick<GmGuide, 'title' | 'description' | 'tags' | 'content'>): GmGuidePatch {
  const patch: GmGuidePatch = {}
  if (draft.title !== guide.title) patch.title = draft.title.trim()
  if (draft.description !== guide.description) patch.description = draft.description.trim()
  if (draft.content !== guide.content) patch.content = draft.content
  const tags = parseTagsText(draft.tags)
  if (!sameList(tags, guide.tags)) patch.tags = tags
  return patch
}

export function isDraftDirty(draft: GmGuideDraft | null, guide: GmGuide | null): boolean {
  if (!draft || !guide) return false
  return Object.keys(patchFromDraft(draft, guide)).length > 0
}

// Mensagem do primeiro problema encontrado, ou null quando o rascunho pode ser salvo.
export function validateDraft(draft: GmGuideDraft): string | null {
  const title = draft.title.trim()
  if (title.length === 0) return 'O título não pode ficar vazio.'
  if (countChars(title) > GM_GUIDE_TITLE_LIMIT) {
    return `O título tem ${countChars(title)} caracteres; o limite é ${GM_GUIDE_TITLE_LIMIT}.`
  }
  if (countChars(draft.description) > GM_GUIDE_DESCRIPTION_LIMIT) {
    return `A descrição tem ${countChars(draft.description)} caracteres; o limite é ${GM_GUIDE_DESCRIPTION_LIMIT}.`
  }
  if (draft.content.trim().length === 0) return 'O conteúdo do guia não pode ficar vazio.'
  if (countChars(draft.content) > GM_GUIDE_CONTENT_LIMIT) {
    return `O texto tem ${countChars(draft.content).toLocaleString('pt-BR')} caracteres; o limite é ${GM_GUIDE_CONTENT_LIMIT.toLocaleString('pt-BR')}. O texto não é cortado: divida o guia.`
  }
  const tags = parseTagsText(draft.tags)
  if (tags.length > GM_GUIDE_TAGS_LIMIT) return `Use no máximo ${GM_GUIDE_TAGS_LIMIT} etiquetas por guia.`
  if (tags.some((tag) => countChars(tag) > GM_GUIDE_TAG_LIMIT)) {
    return `Cada etiqueta tem no máximo ${GM_GUIDE_TAG_LIMIT} caracteres.`
  }
  return null
}

export function statusOf(guide: Pick<GmGuideSummary, 'enabled' | 'archived'>): GuideStatus {
  if (guide.archived) return 'archived'
  return guide.enabled ? 'active' : 'inactive'
}

export const STATUS_LABEL: Record<GuideStatus, string> = {
  active: 'Ativo',
  inactive: 'Inativo',
  archived: 'Arquivado',
}

// Guias ativos (habilitados e não arquivados), na ordem de prioridade atual.
export function activeGuides(guides: GmGuideSummary[]): GmGuideSummary[] {
  return guides.filter((guide) => statusOf(guide) === 'active')
}

// Move um guia uma posição (delta -1 para cima, +1 para baixo). Fora dos limites, devolve a mesma lista.
export function moveId(ids: string[], id: string, delta: -1 | 1): string[] {
  const index = ids.indexOf(id)
  const target = index + delta
  if (index < 0 || target < 0 || target >= ids.length) return ids
  const next = ids.slice()
  ;[next[index], next[target]] = [next[target], next[index]]
  return next
}

export function formatCharacters(count: number): string {
  return count.toLocaleString('pt-BR')
}

// ----- Estado da tela (reducer puro) -----

export interface GmGuidesState {
  campaignId: string | null
  list: { status: 'idle' | 'loading' | 'ready' | 'error' | 'unavailable'; guides: GmGuideSummary[]; message: string | null }
  selectedId: string | null
  detail: { status: 'idle' | 'loading' | 'ready' | 'error'; guide: GmGuide | null; message: string | null }
  draft: GmGuideDraft | null
  save: { status: 'idle' | 'saving' | 'saved' | 'error' | 'conflict'; message: string | null; currentVersion: number | null }
  notice: string | null
}

export function initialGmGuidesState(campaignId: string | null): GmGuidesState {
  return {
    campaignId,
    list: { status: 'idle', guides: [], message: null },
    selectedId: null,
    detail: { status: 'idle', guide: null, message: null },
    draft: null,
    save: { status: 'idle', message: null, currentVersion: null },
    notice: null,
  }
}

export type GmGuidesAction =
  | { type: 'campaign'; campaignId: string | null }
  | { type: 'list-start' }
  | { type: 'list-ok'; guides: GmGuideSummary[] }
  | { type: 'list-error'; message: string; unavailable?: boolean }
  | { type: 'select'; id: string }
  | { type: 'detail-ok'; guide: GmGuide }
  | { type: 'detail-error'; message: string }
  | { type: 'draft'; change: Partial<GmGuideDraft> }
  | { type: 'discard' }
  | { type: 'save-start' }
  | { type: 'save-ok'; guide: GmGuide; changed: boolean }
  | { type: 'save-conflict'; message: string; currentVersion: number | null }
  | { type: 'save-error'; message: string }
  | { type: 'summary'; guide: GmGuideSummary }
  | { type: 'list-replace'; guides: GmGuideSummary[] }
  | { type: 'guide-removed'; id: string }
  | { type: 'notice'; message: string | null }

function summaryOf(guide: GmGuide): GmGuideSummary {
  const summary: Partial<GmGuide> = { ...guide }
  delete summary.content
  return summary as GmGuideSummary
}

export function gmGuidesReducer(state: GmGuidesState, action: GmGuidesAction): GmGuidesState {
  switch (action.type) {
    case 'campaign':
      return initialGmGuidesState(action.campaignId)
    case 'list-start':
      return { ...state, list: { ...state.list, status: 'loading', message: null } }
    case 'list-ok':
      return { ...state, list: { status: 'ready', guides: action.guides, message: null }, notice: state.notice }
    case 'list-error':
      return {
        ...state,
        list: { status: action.unavailable ? 'unavailable' : 'error', guides: [], message: action.message },
      }
    case 'select':
      return {
        ...state,
        selectedId: action.id,
        detail: { status: 'loading', guide: null, message: null },
        draft: null,
        save: { status: 'idle', message: null, currentVersion: null },
        notice: null,
      }
    case 'detail-ok':
      return {
        ...state,
        selectedId: action.guide.id,
        detail: { status: 'ready', guide: action.guide, message: null },
        draft: draftFromGuide(action.guide),
        save: { status: 'idle', message: null, currentVersion: null },
      }
    case 'detail-error':
      return { ...state, detail: { status: 'error', guide: null, message: action.message }, draft: null }
    case 'draft':
      return state.draft ? { ...state, draft: { ...state.draft, ...action.change }, save: { status: 'idle', message: null, currentVersion: null } } : state
    case 'discard':
      return state.detail.guide
        ? { ...state, draft: draftFromGuide(state.detail.guide), save: { status: 'idle', message: null, currentVersion: null } }
        : state
    case 'save-start':
      return { ...state, save: { status: 'saving', message: null, currentVersion: null } }
    case 'save-ok':
      return {
        ...state,
        detail: { status: 'ready', guide: action.guide, message: null },
        draft: draftFromGuide(action.guide),
        list: {
          ...state.list,
          guides: state.list.guides.map((item) => (item.id === action.guide.id ? summaryOf(action.guide) : item)),
        },
        save: {
          status: 'saved',
          message: action.changed ? `Alterações salvas. Versão ${action.guide.version}.` : 'Nenhuma alteração para salvar.',
          currentVersion: action.guide.version,
        },
      }
    case 'save-conflict':
      return { ...state, save: { status: 'conflict', message: action.message, currentVersion: action.currentVersion } }
    case 'save-error':
      return { ...state, save: { status: 'error', message: action.message, currentVersion: null } }
    case 'summary':
      return {
        ...state,
        list: { ...state.list, guides: state.list.guides.map((item) => (item.id === action.guide.id ? action.guide : item)) },
        detail: state.detail.guide && state.detail.guide.id === action.guide.id
          ? { ...state.detail, guide: { ...state.detail.guide, ...action.guide } }
          : state.detail,
      }
    case 'list-replace':
      return { ...state, list: { ...state.list, guides: action.guides } }
    case 'guide-removed': {
      const removingSelected = state.selectedId === action.id
      return {
        ...state,
        list: { ...state.list, guides: state.list.guides.filter((item) => item.id !== action.id) },
        selectedId: removingSelected ? null : state.selectedId,
        detail: removingSelected ? { status: 'idle', guide: null, message: null } : state.detail,
        draft: removingSelected ? null : state.draft,
      }
    }
    case 'notice':
      return { ...state, notice: action.message }
  }
}

// Há alterações não salvas no guia aberto? Usado pela janela de notas antes de trocar de guia, aba ou campanha.
export function hasUnsavedGuide(state: GmGuidesState): boolean {
  return isDraftDirty(state.draft, state.detail.guide)
}
