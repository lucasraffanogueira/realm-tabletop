// Validação das entradas do histórico narrativo. Funções puras: não acessam banco nem rede.
// O texto narrativo NÃO tem limite de caracteres imposto pelo projeto. Só existe o limite de transporte da requisição
// (NARRATIVE_BODY_LIMIT_BYTES): quando ele é excedido, a requisição é recusada com 413. Nunca há truncamento.
import type { NarrativeKind, NarrativeRole } from './db/schema.js'

export const NARRATIVE_BODY_LIMIT_BYTES = 8 * 1024 * 1024

export const NARRATIVE_ROLES: readonly NarrativeRole[] = ['player', 'gm']
export const NARRATIVE_KINDS: readonly NarrativeKind[] = ['action', 'dialogue', 'narration', 'roll', 'note']

const AUTHOR_NAME_MAX_LENGTH = 150
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Caracteres de controle proibidos: NUL e C0, exceto tabulação, quebra de linha e retorno de carro.
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/
// Surrogates isolados não formam texto válido.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

export const NARRATIVE_DEFAULT_PAGE_LIMIT = 100
export const NARRATIVE_MAX_PAGE_LIMIT = 500

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

export interface CreateNarrativeMessageInput {
  role: NarrativeRole
  kind: NarrativeKind
  authorName: string | null
  content: string
  replyToId: string | null
  regeneratesId: string | null
}

export interface NarrativeEditInput {
  content: string
  expectedEditCount: number
}

const CREATE_FIELDS = ['role', 'kind', 'authorName', 'content', 'replyToId', 'regeneratesId']
const EDIT_FIELDS = ['content', 'expectedEditCount']
const NOT_AN_OBJECT = 'Corpo da requisição inválido: envie um objeto JSON.'

export function isNarrativeUuid(value: string): boolean {
  return UUID_PATTERN.test(value)
}

// Mensagem de erro do texto narrativo, ou null quando o texto é aceito. Quebras e tabulações são preservadas.
export function narrativeTextError(text: string): string | null {
  if (text.trim().length === 0) return 'O conteúdo não pode ficar vazio.'
  if (CONTROL_CHARACTERS.test(text)) return 'O conteúdo contém caracteres de controle não permitidos.'
  if (LONE_SURROGATE.test(text)) return 'O conteúdo contém caracteres Unicode inválidos.'
  return null
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function unexpectedField(body: Record<string, unknown>, allowed: string[]): string | null {
  const extra = Object.keys(body).find((key) => !allowed.includes(key))
  return extra === undefined ? null : `Campo não permitido: ${extra}.`
}

function optionalUuid(value: unknown, field: string): ParseResult<string | null> {
  if (value === undefined || value === null) return { ok: true, value: null }
  if (typeof value !== 'string' || !isNarrativeUuid(value)) {
    return { ok: false, error: `${field} deve ser um identificador válido.` }
  }
  return { ok: true, value: value.toLowerCase() }
}

export function parseCreateNarrativeMessage(body: unknown): ParseResult<CreateNarrativeMessageInput> {
  if (!isPlainObject(body)) return { ok: false, error: NOT_AN_OBJECT }
  const extra = unexpectedField(body, CREATE_FIELDS)
  if (extra !== null) return { ok: false, error: extra }

  const role = body.role
  if (typeof role !== 'string' || !NARRATIVE_ROLES.includes(role as NarrativeRole)) {
    return { ok: false, error: 'role deve ser "player" ou "gm".' }
  }
  const kind = body.kind
  if (typeof kind !== 'string' || !NARRATIVE_KINDS.includes(kind as NarrativeKind)) {
    return { ok: false, error: 'kind deve ser "action", "dialogue", "narration", "roll" ou "note".' }
  }
  const content = body.content
  if (typeof content !== 'string') return { ok: false, error: 'O conteúdo deve ser um texto.' }
  const contentError = narrativeTextError(content)
  if (contentError !== null) return { ok: false, error: contentError }

  let authorName: string | null = null
  if (body.authorName !== undefined && body.authorName !== null) {
    if (typeof body.authorName !== 'string') return { ok: false, error: 'authorName deve ser um texto.' }
    const trimmed = body.authorName.trim()
    if (trimmed.length === 0 || Array.from(trimmed).length > AUTHOR_NAME_MAX_LENGTH) {
      return { ok: false, error: `authorName deve ter de 1 a ${AUTHOR_NAME_MAX_LENGTH} caracteres.` }
    }
    authorName = trimmed
  }

  const replyTo = optionalUuid(body.replyToId, 'replyToId')
  if (!replyTo.ok) return replyTo
  const regenerates = optionalUuid(body.regeneratesId, 'regeneratesId')
  if (!regenerates.ok) return regenerates

  if (replyTo.value !== null && role !== 'gm') {
    return { ok: false, error: 'Somente respostas do narrador ("gm") podem apontar para uma mensagem do jogador.' }
  }
  if (regenerates.value !== null && replyTo.value === null) {
    return { ok: false, error: 'Uma regeneração precisa informar replyToId (a mensagem do jogador respondida).' }
  }

  return {
    ok: true,
    value: {
      role: role as NarrativeRole,
      kind: kind as NarrativeKind,
      authorName,
      content,
      replyToId: replyTo.value,
      regeneratesId: regenerates.value,
    },
  }
}

export function parseNarrativeEdit(body: unknown): ParseResult<NarrativeEditInput> {
  if (!isPlainObject(body)) return { ok: false, error: NOT_AN_OBJECT }
  const extra = unexpectedField(body, EDIT_FIELDS)
  if (extra !== null) return { ok: false, error: extra }
  const content = body.content
  const expected = body.expectedEditCount
  if (typeof content !== 'string') return { ok: false, error: 'O conteúdo deve ser um texto.' }
  const contentError = narrativeTextError(content)
  if (contentError !== null) return { ok: false, error: contentError }
  if (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 0) {
    return { ok: false, error: 'expectedEditCount deve ser um número inteiro igual ou maior que 0.' }
  }
  return { ok: true, value: { content, expectedEditCount: expected } }
}

// Cursor da paginação: sequência da última mensagem já lida (0 = desde o início).
export function parseAfterSequence(text: string | undefined): ParseResult<number> {
  if (text === undefined) return { ok: true, value: 0 }
  if (!/^[0-9]{1,15}$/.test(text)) return { ok: false, error: 'afterSequence deve ser um número inteiro igual ou maior que 0.' }
  return { ok: true, value: Number(text) }
}

export function parseNarrativePageLimit(text: string | undefined): ParseResult<number> {
  if (text === undefined) return { ok: true, value: NARRATIVE_DEFAULT_PAGE_LIMIT }
  if (!/^[0-9]{1,4}$/.test(text) || Number(text) < 1 || Number(text) > NARRATIVE_MAX_PAGE_LIMIT) {
    return { ok: false, error: `limit deve ser um número entre 1 e ${NARRATIVE_MAX_PAGE_LIMIT}.` }
  }
  return { ok: true, value: Number(text) }
}

export function parseNarrativeMessageId(text: string): ParseResult<string> {
  if (!isNarrativeUuid(text)) return { ok: false, error: 'Identificador de mensagem inválido.' }
  return { ok: true, value: text.toLowerCase() }
}
// Cursor para trás (mensagens anteriores a esta sequência). Deve ser inteiro maior que 0.
export function parseBeforeSequence(text: string): ParseResult<number> {
  if (!/^[1-9][0-9]{0,14}$/.test(text)) return { ok: false, error: 'beforeSequence deve ser um número inteiro maior que 0.' }
  return { ok: true, value: Number(text) }
}

// Parâmetro latest: somente "true" (as mensagens mais recentes).
export function parseLatestFlag(text: string): ParseResult<true> {
  if (text !== 'true') return { ok: false, error: 'latest deve ser "true" quando informado.' }
  return { ok: true, value: true }
}
