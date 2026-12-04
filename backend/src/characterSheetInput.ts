// Validação da Character Sheet (COMANDO 075). Funções puras: não acessam banco nem HTTP.
// A ficha é definida pelo usuário: seções e campos com nome e tipo escolhidos por ele. Nenhum campo é obrigatório.

export const CHARACTER_SHEET_FIELD_TYPES = ['text', 'longText', 'number', 'boolean'] as const
export type CharacterSheetFieldType = (typeof CHARACTER_SHEET_FIELD_TYPES)[number]

// Limites explícitos. Os mesmos valores são usados pela interface e pelos testes.
export const CHARACTER_SHEET_LIMITS = {
  maxSections: 200,
  maxFieldsPerSection: 200,
  maxFieldsTotal: 2000,
  sectionTitleMax: 200,
  fieldLabelMax: 200,
  textValueMax: 2000,
  longTextValueMax: 20000,
  numberValueMax: 40,
  bodyLimitBytes: 2 * 1024 * 1024,
} as const

export interface SheetFieldInput {
  id?: string
  label: string
  fieldType: CharacterSheetFieldType
  value: string
}

export interface SheetSectionInput {
  id?: string
  title: string
  fields: SheetFieldInput[]
}

export interface SaveCharacterSheetInput {
  expectedVersion: number
  sections: SheetSectionInput[]
}

export type CharacterSheetParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Surrogates isolados não sobrevivem ao armazenamento: o SQLite os trocaria em silêncio.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
const NUMBER_PATTERN = /^-?\d+(\.\d+)?$/

function countCharacters(text: string): number {
  return Array.from(text).length
}

function fail<T>(error: string): CharacterSheetParseResult<T> {
  return { ok: false, error }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseOptionalId(value: unknown, label: string): CharacterSheetParseResult<string | undefined> {
  if (value === undefined) return { ok: true, value: undefined }
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    return fail(`O identificador de ${label} é inválido.`)
  }
  return { ok: true, value: value.toLowerCase() }
}

function parseName(value: unknown, what: string, max: number): CharacterSheetParseResult<string> {
  if (value === undefined) return fail(`${what} é obrigatório.`)
  if (typeof value !== 'string') return fail(`${what} deve ser texto.`)
  const trimmed = value.trim()
  if (trimmed.length === 0) return fail(`${what} não pode ser vazio.`)
  if (countCharacters(trimmed) > max) return fail(`${what} deve ter no máximo ${max} caracteres.`)
  if (LONE_SURROGATE.test(trimmed)) return fail(`${what} contém caracteres inválidos.`)
  return { ok: true, value: trimmed }
}

function parseFieldValue(fieldType: CharacterSheetFieldType, value: unknown): CharacterSheetParseResult<string> {
  if (value === undefined) return { ok: true, value: '' }
  if (typeof value !== 'string') return fail('O valor do campo deve ser texto.')
  if (LONE_SURROGATE.test(value)) return fail('O valor do campo contém caracteres inválidos.')
  // Sem trim: o conteúdo digitado pelo usuário é preservado exatamente.
  if (fieldType === 'text') {
    if (value.includes('\n') || value.includes('\r')) return fail('Texto curto não pode conter quebra de linha. Use Texto longo.')
    if (countCharacters(value) > CHARACTER_SHEET_LIMITS.textValueMax) {
      return fail(`Texto curto deve ter no máximo ${CHARACTER_SHEET_LIMITS.textValueMax} caracteres.`)
    }
    return { ok: true, value }
  }
  if (fieldType === 'longText') {
    if (countCharacters(value) > CHARACTER_SHEET_LIMITS.longTextValueMax) {
      return fail(`Texto longo deve ter no máximo ${CHARACTER_SHEET_LIMITS.longTextValueMax} caracteres.`)
    }
    return { ok: true, value }
  }
  if (fieldType === 'number') {
    if (value === '') return { ok: true, value }
    if (value.length > CHARACTER_SHEET_LIMITS.numberValueMax || !NUMBER_PATTERN.test(value) || !Number.isFinite(Number(value))) {
      return fail('Número inválido. Use apenas dígitos, com ponto decimal opcional.')
    }
    return { ok: true, value }
  }
  // boolean: vazio (sem resposta), 'true' ou 'false'
  if (value !== '' && value !== 'true' && value !== 'false') return fail('Sim/não aceita apenas vazio, "true" ou "false".')
  return { ok: true, value }
}

function parseField(input: unknown): CharacterSheetParseResult<SheetFieldInput> {
  if (!isPlainObject(input)) return fail('Cada campo deve ser um objeto.')
  for (const key of Object.keys(input)) {
    if (!['id', 'label', 'fieldType', 'value'].includes(key)) {
      return fail('A ficha contém um campo não permitido. Use apenas "id", "label", "fieldType" e "value" nos campos.')
    }
  }
  const id = parseOptionalId(input.id, 'campo')
  if (!id.ok) return id
  const label = parseName(input.label, 'O nome do campo', CHARACTER_SHEET_LIMITS.fieldLabelMax)
  if (!label.ok) return label
  if (typeof input.fieldType !== 'string' || !(CHARACTER_SHEET_FIELD_TYPES as readonly string[]).includes(input.fieldType)) {
    return fail('O tipo do campo é inválido. Use texto curto, texto longo, número ou sim/não.')
  }
  const fieldType = input.fieldType as CharacterSheetFieldType
  const value = parseFieldValue(fieldType, input.value)
  if (!value.ok) return value
  return { ok: true, value: { id: id.value, label: label.value, fieldType, value: value.value } }
}

function parseSection(input: unknown): CharacterSheetParseResult<SheetSectionInput> {
  if (!isPlainObject(input)) return fail('Cada seção deve ser um objeto.')
  for (const key of Object.keys(input)) {
    if (!['id', 'title', 'fields'].includes(key)) {
      return fail('A ficha contém um campo não permitido. Use apenas "id", "title" e "fields" nas seções.')
    }
  }
  const id = parseOptionalId(input.id, 'seção')
  if (!id.ok) return id
  const title = parseName(input.title, 'O título da seção', CHARACTER_SHEET_LIMITS.sectionTitleMax)
  if (!title.ok) return title
  if (input.fields !== undefined && !Array.isArray(input.fields)) return fail('Os campos da seção devem ser uma lista.')
  const rawFields = (input.fields as unknown[] | undefined) ?? []
  if (rawFields.length > CHARACTER_SHEET_LIMITS.maxFieldsPerSection) {
    return fail(`Uma seção pode ter no máximo ${CHARACTER_SHEET_LIMITS.maxFieldsPerSection} campos.`)
  }
  const fields: SheetFieldInput[] = []
  for (const raw of rawFields) {
    const parsed = parseField(raw)
    if (!parsed.ok) return parsed
    fields.push(parsed.value)
  }
  return { ok: true, value: { id: id.value, title: title.value, fields } }
}

// Valida o corpo da gravação completa da ficha. A ordem das seções e dos campos é a ordem da lista enviada.
export function parseSaveCharacterSheet(body: unknown): CharacterSheetParseResult<SaveCharacterSheetInput> {
  if (!isPlainObject(body)) return fail('Envie um objeto JSON com "expectedVersion" e "sections".')
  for (const key of Object.keys(body)) {
    if (key !== 'expectedVersion' && key !== 'sections') {
      return fail('A requisição contém um campo não permitido. Use apenas "expectedVersion" e "sections".')
    }
  }
  if (body.expectedVersion === undefined) return fail('O campo "expectedVersion" é obrigatório.')
  if (typeof body.expectedVersion !== 'number' || !Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 0) {
    return fail('O campo "expectedVersion" deve ser um número inteiro igual ou maior que zero.')
  }
  if (!Array.isArray(body.sections)) return fail('O campo "sections" deve ser uma lista.')
  if (body.sections.length > CHARACTER_SHEET_LIMITS.maxSections) {
    return fail(`A ficha pode ter no máximo ${CHARACTER_SHEET_LIMITS.maxSections} seções.`)
  }

  const sections: SheetSectionInput[] = []
  const seenIds = new Set<string>()
  let totalFields = 0
  for (const raw of body.sections) {
    const parsed = parseSection(raw)
    if (!parsed.ok) return parsed
    for (const candidate of [parsed.value.id, ...parsed.value.fields.map((f) => f.id)]) {
      if (candidate === undefined) continue
      if (seenIds.has(candidate)) return fail('Um identificador aparece mais de uma vez na ficha.')
      seenIds.add(candidate)
    }
    totalFields += parsed.value.fields.length
    sections.push(parsed.value)
  }
  if (totalFields > CHARACTER_SHEET_LIMITS.maxFieldsTotal) {
    return fail(`A ficha pode ter no máximo ${CHARACTER_SHEET_LIMITS.maxFieldsTotal} campos.`)
  }

  return { ok: true, value: { expectedVersion: body.expectedVersion, sections } }
}

// Número de versão de revisão na URL: inteiro positivo, sem sinais e sem zeros à esquerda.
export function parseCharacterSheetRevisionVersion(raw: string): CharacterSheetParseResult<number> {
  if (!/^[1-9]\d*$/.test(raw)) return fail('A versão deve ser um número inteiro maior que zero.')
  const version = Number(raw)
  if (!Number.isSafeInteger(version)) return fail('A versão deve ser um número inteiro maior que zero.')
  return { ok: true, value: version }
}

export function parseCharacterSheetRestore(body: unknown): CharacterSheetParseResult<{ expectedVersion: number }> {
  if (!isPlainObject(body)) return fail('Envie um objeto JSON com "expectedVersion".')
  for (const key of Object.keys(body)) {
    if (key !== 'expectedVersion') return fail('A requisição contém um campo não permitido. Use apenas "expectedVersion".')
  }
  if (typeof body.expectedVersion !== 'number' || !Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 0) {
    return fail('O campo "expectedVersion" deve ser um número inteiro igual ou maior que zero.')
  }
  return { ok: true, value: { expectedVersion: body.expectedVersion } }
}

// Forma canônica do conteúdo, sem identificadores. Duas fichas com a mesma forma canônica têm o mesmo conteúdo.
// Usada para decidir se uma gravação realmente altera a ficha (sem alteração, a versão não sobe).
export function canonicalSheetContent(sections: ReadonlyArray<{ title: string; fields: ReadonlyArray<{ label: string; fieldType: string; value: string }> }>): string {
  return JSON.stringify(
    sections.map((section) => ({
      title: section.title,
      fields: section.fields.map((field) => ({ label: field.label, fieldType: field.fieldType, value: field.value })),
    })),
  )
}
