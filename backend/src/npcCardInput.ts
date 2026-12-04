// Validação das NPC Cards (COMANDO 074). Limites são recusas com mensagem clara: nenhum texto é cortado para caber.
// A cor é aceita em #RGB ou #RRGGBB e salva em #RRGGBB maiúsculas. Ausência de cor no cadastro = o servidor escolhe.
import { normalizeNpcColor } from './npcCardColors.js'
import { NPC_NAME_MAX, NPC_TEXT_FIELDS, NPC_TEXT_LIMITS, type NpcCardPatch, type NpcTextField } from './db/npcCardRepository.js'

export const NPC_CARD_BODY_LIMIT_BYTES = 512 * 1024
export const NPC_TAGS_MAX = 10
export const NPC_TAG_MAX = 40

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

const CARD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Controles que não devem aparecer em texto: NUL e os controles C0 exceto tabulação, quebra de linha e retorno.
const BINARY_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/
// Nome e etiquetas são de uma linha só.
const LINE_CONTROL = /[\u0000-\u001F\u007F]/

const TEXT_LABELS: Record<NpcTextField, string> = {
  description: 'Descrição',
  role: 'Papel na história',
  appearance: 'Aparência',
  personality: 'Personalidade',
  relations: 'Relações',
  notes: 'Notas livres',
}

export function countCharacters(text: string): number {
  return Array.from(text).length
}

export function parseNpcCardId(text: string): ParseResult<string> {
  if (!CARD_ID.test(text)) return { ok: false, error: 'Identificador de ficha inválido.' }
  return { ok: true, value: text.toLowerCase() }
}

export function parseNpcRevisionVersion(text: string): ParseResult<number> {
  if (!/^[1-9]\d{0,8}$/.test(text)) return { ok: false, error: 'Número de versão inválido.' }
  return { ok: true, value: Number(text) }
}

function asObject(body: unknown): Record<string, unknown> | null {
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null
}

export function parseNpcName(value: unknown): ParseResult<string> {
  if (typeof value !== 'string') return { ok: false, error: 'O nome é obrigatório e deve ser texto.' }
  const name = value.trim()
  if (name.length === 0) return { ok: false, error: 'O nome não pode ficar vazio.' }
  if (LINE_CONTROL.test(name)) return { ok: false, error: 'O nome não pode ter quebras de linha nem caracteres de controle.' }
  const size = countCharacters(name)
  if (size > NPC_NAME_MAX) return { ok: false, error: `O nome tem ${size} caracteres; o limite é ${NPC_NAME_MAX}. Nada foi alterado.` }
  return { ok: true, value: name }
}

// Cor: #RGB ou #RRGGBB. Ausente ou nula no cadastro = null (o servidor escolhe). Em alteração, ausente = não muda.
export function parseNpcColor(value: unknown): ParseResult<string | null> {
  if (value === undefined || value === null) return { ok: true, value: null }
  if (typeof value !== 'string') return { ok: false, error: 'A cor precisa ser um texto no formato #RRGGBB.' }
  const color = normalizeNpcColor(value.trim())
  if (color === null) return { ok: false, error: 'A cor precisa ser hexadecimal, no formato #RRGGBB (ou #RGB). Nada foi alterado.' }
  return { ok: true, value: color }
}

export function parseNpcText(field: NpcTextField, value: unknown): ParseResult<string> {
  if (value === undefined || value === null) return { ok: true, value: '' }
  if (typeof value !== 'string') return { ok: false, error: `${TEXT_LABELS[field]} deve ser texto.` }
  if (BINARY_CONTROL.test(value)) {
    return { ok: false, error: `${TEXT_LABELS[field]} contém caracteres de controle que não são aceitos. Nada foi alterado.` }
  }
  const size = countCharacters(value)
  const limit = NPC_TEXT_LIMITS[field]
  if (size > limit) {
    return {
      ok: false,
      error: `${TEXT_LABELS[field]} tem ${size.toLocaleString('pt-BR')} caracteres; o limite é ${limit.toLocaleString('pt-BR')}. Nada foi alterado: o texto não é cortado.`,
    }
  }
  return { ok: true, value: value.trim() }
}

// Etiquetas: texto de uma linha, sem repetição, até 10 de até 40 caracteres. Excesso é recusado, não descartado.
export function parseNpcTags(value: unknown): ParseResult<string[]> {
  if (value === undefined || value === null) return { ok: true, value: [] }
  if (!Array.isArray(value)) return { ok: false, error: 'As etiquetas devem ser uma lista de textos.' }
  const tags: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') return { ok: false, error: 'Cada etiqueta deve ser texto.' }
    const tag = item.trim()
    if (tag.length === 0) continue
    if (LINE_CONTROL.test(tag)) return { ok: false, error: 'As etiquetas não podem ter quebras de linha nem caracteres de controle.' }
    if (countCharacters(tag) > NPC_TAG_MAX) return { ok: false, error: `Cada etiqueta tem no máximo ${NPC_TAG_MAX} caracteres.` }
    if (!tags.includes(tag)) tags.push(tag)
  }
  if (tags.length > NPC_TAGS_MAX) return { ok: false, error: `Use no máximo ${NPC_TAGS_MAX} etiquetas por ficha.` }
  return { ok: true, value: tags }
}

function parseBoolean(value: unknown, field: string): ParseResult<boolean | undefined> {
  if (value === undefined) return { ok: true, value: undefined }
  if (typeof value !== 'boolean') return { ok: false, error: `${field} deve ser verdadeiro ou falso.` }
  return { ok: true, value }
}

function parseExpectedVersion(value: unknown): ParseResult<number> {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    return { ok: false, error: 'expectedVersion deve ser o número de versão atual da ficha.' }
  }
  return { ok: true, value }
}

export interface CreateNpcCardInput extends Record<NpcTextField, string> {
  name: string
  color: string | null
  tags: string[]
  enabled: boolean
}

export function parseCreateNpcCard(body: unknown): ParseResult<CreateNpcCardInput> {
  const data = asObject(body)
  if (!data) return { ok: false, error: 'Corpo da requisição inválido.' }
  const name = parseNpcName(data.name)
  if (!name.ok) return name
  const color = parseNpcColor(data.color)
  if (!color.ok) return color
  const texts = {} as Record<NpcTextField, string>
  for (const field of NPC_TEXT_FIELDS) {
    const parsed = parseNpcText(field, data[field])
    if (!parsed.ok) return parsed
    texts[field] = parsed.value
  }
  const tags = parseNpcTags(data.tags)
  if (!tags.ok) return tags
  const enabled = parseBoolean(data.enabled, 'enabled')
  if (!enabled.ok) return enabled
  return { ok: true, value: { name: name.value, color: color.value, ...texts, tags: tags.value, enabled: enabled.value ?? true } }
}

export interface PatchNpcCardInput {
  expectedVersion: number
  patch: NpcCardPatch
}

export function parsePatchNpcCard(body: unknown): ParseResult<PatchNpcCardInput> {
  const data = asObject(body)
  if (!data) return { ok: false, error: 'Corpo da requisição inválido.' }
  const expected = parseExpectedVersion(data.expectedVersion)
  if (!expected.ok) return expected
  const patch: NpcCardPatch = {}
  if (data.name !== undefined) {
    const name = parseNpcName(data.name)
    if (!name.ok) return name
    patch.name = name.value
  }
  if (data.color !== undefined) {
    const color = parseNpcColor(data.color)
    if (!color.ok) return color
    if (color.value === null) return { ok: false, error: 'A cor precisa ser hexadecimal, no formato #RRGGBB (ou #RGB). Nada foi alterado.' }
    patch.color = color.value
  }
  for (const field of NPC_TEXT_FIELDS) {
    if (data[field] === undefined) continue
    const parsed = parseNpcText(field, data[field])
    if (!parsed.ok) return parsed
    patch[field] = parsed.value
  }
  if (data.tags !== undefined) {
    const tags = parseNpcTags(data.tags)
    if (!tags.ok) return tags
    patch.tags = tags.value
  }
  if (Object.keys(patch).length === 0) return { ok: false, error: 'Informe pelo menos um campo para alterar.' }
  return { ok: true, value: { expectedVersion: expected.value, patch } }
}

export function parseNpcCardState(body: unknown): ParseResult<{ enabled?: boolean; archived?: boolean }> {
  const data = asObject(body)
  if (!data) return { ok: false, error: 'Corpo da requisição inválido.' }
  const enabled = parseBoolean(data.enabled, 'enabled')
  if (!enabled.ok) return enabled
  const archived = parseBoolean(data.archived, 'archived')
  if (!archived.ok) return archived
  if (enabled.value === undefined && archived.value === undefined) return { ok: false, error: 'Informe enabled ou archived.' }
  return { ok: true, value: { enabled: enabled.value, archived: archived.value } }
}

export function parseNpcCardOrder(body: unknown): ParseResult<string[]> {
  const data = asObject(body)
  if (!data) return { ok: false, error: 'Corpo da requisição inválido.' }
  if (!Array.isArray(data.orderedIds)) return { ok: false, error: 'orderedIds deve ser uma lista de identificadores de fichas.' }
  const ids: string[] = []
  for (const item of data.orderedIds) {
    if (typeof item !== 'string') return { ok: false, error: 'Cada identificador de ficha deve ser texto.' }
    const parsed = parseNpcCardId(item)
    if (!parsed.ok) return parsed
    ids.push(parsed.value)
  }
  if (new Set(ids).size !== ids.length) return { ok: false, error: 'A lista de ordem não pode repetir fichas.' }
  return { ok: true, value: ids }
}

// Exclusão definitiva exige o nome exato da ficha, digitado de novo (proteção contra ação acidental).
export function parseNpcDeleteConfirmation(body: unknown): ParseResult<{ confirmName: string }> {
  const data = asObject(body)
  if (!data || typeof data.confirmName !== 'string') {
    return { ok: false, error: 'Para excluir definitivamente, confirme o nome exato da ficha.' }
  }
  return { ok: true, value: { confirmName: data.confirmName } }
}

export function parseNpcRestoreRequest(body: unknown): ParseResult<{ expectedVersion: number }> {
  const data = asObject(body)
  if (!data) return { ok: false, error: 'Corpo da requisição inválido.' }
  const expected = parseExpectedVersion(data.expectedVersion)
  if (!expected.ok) return expected
  return { ok: true, value: { expectedVersion: expected.value } }
}
