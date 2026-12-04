// Regras puras do formulário de seções de Character Data (criação e edição).
// Sem React, sem HTTP e sem imports de tempo de execução: assim podem ser testadas diretamente
// (ver frontend/tests/unit/sectionDraft.test.ts).

// Mesmo limite do título usado no backend e em api/characterDataApi.ts.
export const TITLE_MAX_LENGTH = 300

// Valores do formulário. A ordem é digitada, então fica como texto até ser validada.
export interface SectionDraft {
  title: string
  content: string
  sortOrderText: string
  enabled: boolean
}

// Valores que a seção tem (no servidor, quando o editor foi aberto).
export interface SectionValues {
  title: string
  content: string
  sortOrder: number
  enabled: boolean
}

// Somente os campos que mudaram. Nunca inclui id, campaignId, createdAt, updatedAt ou version.
export interface SectionChanges {
  title?: string
  content?: string
  sortOrder?: number
  enabled?: boolean
}

export interface CreateValues {
  title: string
  content: string
  enabled: boolean
  sortOrder?: number
}

export interface DraftErrors {
  title: string | null
  sortOrder: string | null
}

export function emptyDraft(): SectionDraft {
  return { title: '', content: '', sortOrderText: '', enabled: true }
}

export function draftFromValues(values: SectionValues): SectionDraft {
  return {
    title: values.title,
    content: values.content,
    sortOrderText: String(values.sortOrder),
    enabled: values.enabled,
  }
}

// Conta caracteres como o usuário vê (um emoji conta como um caractere).
export function countCharacters(text: string): number {
  return Array.from(text).length
}

export function isIntegerText(text: string): boolean {
  return /^-?\d+$/.test(text) && Number.isSafeInteger(Number(text))
}

// Na criação, a ordem é opcional (o servidor usa 0). Na edição, ela é obrigatória, para nunca alterar a ordem em silêncio.
export function validateDraft(draft: SectionDraft, mode: 'create' | 'edit'): DraftErrors {
  const title = draft.title.trim()
  let titleError: string | null = null
  if (title.length === 0) {
    titleError = 'Informe um título para a seção.'
  } else if (countCharacters(title) > TITLE_MAX_LENGTH) {
    titleError = `O título pode ter no máximo ${TITLE_MAX_LENGTH} caracteres.`
  }

  const order = draft.sortOrderText.trim()
  let sortOrderError: string | null = null
  if (order.length === 0) {
    if (mode === 'edit') sortOrderError = 'Informe a ordem da seção (um número inteiro).'
  } else if (!isIntegerText(order)) {
    sortOrderError = 'A ordem deve ser um número inteiro.'
  }

  return { title: titleError, sortOrder: sortOrderError }
}

// Compara o rascunho com a seção original e devolve só o que mudou.
// O título é comparado sem espaços nas pontas; o Markdown é comparado exatamente como foi digitado.
export function diffDraft(draft: SectionDraft, base: SectionValues): SectionChanges {
  const changes: SectionChanges = {}
  const title = draft.title.trim()
  if (draft.title !== base.title && title !== base.title.trim()) changes.title = title
  if (draft.content !== base.content) changes.content = draft.content
  const order = draft.sortOrderText.trim()
  if (isIntegerText(order) && Number(order) !== base.sortOrder) changes.sortOrder = Number(order)
  if (draft.enabled !== base.enabled) changes.enabled = draft.enabled
  return changes
}

// Há alterações não salvas? Para a criação (base null), qualquer texto ou mudança de ordem/estado conta.
// Para a edição, conta qualquer campo diferente da seção original ou uma ordem inválida ou vazia.
export function hasUnsavedChanges(draft: SectionDraft, base: SectionValues | null): boolean {
  if (base === null) {
    return draft.title.trim() !== '' || draft.content !== '' || draft.sortOrderText.trim() !== '' || !draft.enabled
  }
  const orderPending = !isIntegerText(draft.sortOrderText.trim())
  return orderPending || Object.keys(diffDraft(draft, base)).length > 0
}

// Monta o corpo da criação: título sem espaços nas pontas, Markdown exatamente como digitado.
export function buildCreatePayload(draft: SectionDraft): CreateValues {
  const payload: CreateValues = {
    title: draft.title.trim(),
    content: draft.content,
    enabled: draft.enabled,
  }
  const order = draft.sortOrderText.trim()
  if (order.length > 0) payload.sortOrder = Number(order)
  return payload
}
