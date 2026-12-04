// Validação dos dados enviados para criar uma seção de Character Data. Função pura: não acessa banco nem HTTP.

export interface NewCharacterDataSectionInput {
  title: string
  content: string
  sortOrder: number
  enabled: boolean
  folderId: string | null
}

export const FOLDER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type CharacterDataParseResult =
  | { ok: true; data: NewCharacterDataSectionInput }
  | { ok: false; error: string }

// Limite do título (é um nome, não o conteúdo). O conteúdo Markdown não tem limite próprio.
export const SECTION_TITLE_MAX_LENGTH = 300

// Limite técnico do corpo da requisição de criação de seção (5 MiB). Acima disso, a resposta é 413.
export const CHARACTER_DATA_BODY_LIMIT_BYTES = 5 * 1024 * 1024

const ALLOWED_FIELDS = new Set(['title', 'content', 'sortOrder', 'enabled', 'folderId'])

// Surrogates isolados não sobrevivem ao armazenamento: o SQLite os trocaria em silêncio.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

function countCharacters(text: string): number {
  return Array.from(text).length
}

function fail(error: string): CharacterDataParseResult {
  return { ok: false, error }
}

export function parseNewCharacterDataSection(body: unknown): CharacterDataParseResult {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return fail('Envie um objeto JSON com o campo "title".')
  }

  const record = body as Record<string, unknown>

  // Campos como id, campaignId, version, createdAt e updatedAt são gerados pelo servidor e são rejeitados aqui.
  for (const key of Object.keys(record)) {
    if (!ALLOWED_FIELDS.has(key)) {
      return fail('A requisição contém um campo não permitido. Use apenas "title", "content", "sortOrder", "enabled" e "folderId".')
    }
  }

  if (record.title === undefined) {
    return fail('O campo "title" é obrigatório.')
  }
  if (typeof record.title !== 'string') {
    return fail('O campo "title" deve ser texto.')
  }
  const title = record.title.trim()
  if (title.length === 0) {
    return fail('O título da seção não pode ser vazio.')
  }
  if (countCharacters(title) > SECTION_TITLE_MAX_LENGTH) {
    return fail(`O título da seção deve ter no máximo ${SECTION_TITLE_MAX_LENGTH} caracteres.`)
  }
  if (LONE_SURROGATE.test(title)) {
    return fail('O título contém caracteres inválidos.')
  }

  let content = ''
  if (record.content !== undefined) {
    if (typeof record.content !== 'string') {
      return fail('O campo "content" deve ser texto.')
    }
    if (LONE_SURROGATE.test(record.content)) {
      return fail('O conteúdo contém caracteres inválidos.')
    }
    // Sem trim: o Markdown é preservado exatamente como foi enviado.
    content = record.content
  }

  let sortOrder = 0
  if (record.sortOrder !== undefined) {
    if (typeof record.sortOrder !== 'number' || !Number.isSafeInteger(record.sortOrder)) {
      return fail('O campo "sortOrder" deve ser um número inteiro.')
    }
    sortOrder = record.sortOrder
  }

  let enabled = true
  if (record.enabled !== undefined) {
    if (typeof record.enabled !== 'boolean') {
      return fail('O campo "enabled" deve ser verdadeiro ou falso.')
    }
    enabled = record.enabled
  }

  let folderId: string | null = null
  if (record.folderId !== undefined && record.folderId !== null) {
    if (typeof record.folderId !== 'string' || !FOLDER_ID_PATTERN.test(record.folderId)) {
      return fail('O campo "folderId" deve ser o identificador de uma pasta ou nulo.')
    }
    folderId = record.folderId.toLowerCase()
  }

  return { ok: true, data: { title, content, sortOrder, enabled, folderId } }
}

export interface CharacterDataSectionPatchInput {
  title?: string
  content?: string
  sortOrder?: number
  enabled?: boolean
  folderId?: string | null
}

export type CharacterDataPatchParseResult =
  | { ok: true; expectedVersion: number; patch: CharacterDataSectionPatchInput }
  | { ok: false; error: string }

const PATCH_FIELDS = new Set(['title', 'content', 'sortOrder', 'enabled', 'version', 'folderId'])
// Campos que o servidor controla e que nunca podem ser alterados pelo cliente.
const PROTECTED_FIELDS = new Set(['id', 'campaignId', 'createdAt', 'updatedAt'])

// Valida uma atualização parcial. Só os campos enviados são alterados; "version" é obrigatório.
export function parseCharacterDataPatch(body: unknown): CharacterDataPatchParseResult {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, error: 'Envie um objeto JSON com o campo "version" e ao menos um campo para atualizar.' }
  }
  const record = body as Record<string, unknown>

  for (const key of Object.keys(record)) {
    if (PROTECTED_FIELDS.has(key)) {
      return { ok: false, error: `O campo "${key}" não pode ser alterado.` }
    }
    if (!PATCH_FIELDS.has(key)) {
      return { ok: false, error: 'A requisição contém um campo não permitido. Use apenas "version", "title", "content", "sortOrder", "enabled" e "folderId".' }
    }
  }

  if (record.version === undefined) {
    return { ok: false, error: 'O campo "version" é obrigatório para editar uma seção.' }
  }
  if (typeof record.version !== 'number' || !Number.isSafeInteger(record.version) || record.version < 1) {
    return { ok: false, error: 'O campo "version" deve ser um número inteiro maior que zero.' }
  }

  const patch: CharacterDataSectionPatchInput = {}

  if (record.title !== undefined) {
    if (typeof record.title !== 'string') return { ok: false, error: 'O campo "title" deve ser texto.' }
    const title = record.title.trim()
    if (title.length === 0) return { ok: false, error: 'O título da seção não pode ser vazio.' }
    if (countCharacters(title) > SECTION_TITLE_MAX_LENGTH) {
      return { ok: false, error: `O título da seção deve ter no máximo ${SECTION_TITLE_MAX_LENGTH} caracteres.` }
    }
    if (LONE_SURROGATE.test(title)) return { ok: false, error: 'O título contém caracteres inválidos.' }
    patch.title = title
  }

  if (record.content !== undefined) {
    if (typeof record.content !== 'string') return { ok: false, error: 'O campo "content" deve ser texto.' }
    if (LONE_SURROGATE.test(record.content)) return { ok: false, error: 'O conteúdo contém caracteres inválidos.' }
    // Sem trim: o Markdown é preservado exatamente como foi enviado.
    patch.content = record.content
  }

  if (record.sortOrder !== undefined) {
    if (typeof record.sortOrder !== 'number' || !Number.isSafeInteger(record.sortOrder)) {
      return { ok: false, error: 'O campo "sortOrder" deve ser um número inteiro.' }
    }
    patch.sortOrder = record.sortOrder
  }

  if (record.enabled !== undefined) {
    if (typeof record.enabled !== 'boolean') return { ok: false, error: 'O campo "enabled" deve ser verdadeiro ou falso.' }
    patch.enabled = record.enabled
  }

  if (record.folderId !== undefined) {
    if (record.folderId === null) patch.folderId = null
    else if (typeof record.folderId === 'string' && FOLDER_ID_PATTERN.test(record.folderId)) patch.folderId = record.folderId.toLowerCase()
    else return { ok: false, error: 'O campo "folderId" deve ser o identificador de uma pasta ou nulo.' }
  }

  if (Object.keys(patch).length === 0) {
    return { ok: false, error: 'Envie ao menos um campo para atualizar: "title", "content", "sortOrder" ou "enabled".' }
  }

  return { ok: true, expectedVersion: record.version, patch }
}