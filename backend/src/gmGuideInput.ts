// Validação dos GM Guides. Limites são recusas com mensagem clara: nenhum texto é cortado para caber.
// Nome de arquivo é apenas um rótulo: nunca vira caminho, identificador ou destino de gravação.
import { GM_GUIDE_CONTENT_MAX, GM_GUIDE_DESCRIPTION_MAX, GM_GUIDE_TITLE_MAX } from './db/gmGuideRepository.js'

export const GM_GUIDE_BODY_LIMIT_BYTES = 8 * 1024 * 1024
export const GM_GUIDE_TAGS_MAX = 10
export const GM_GUIDE_TAG_MAX = 40
export const GM_GUIDE_FILE_NAME_MAX = 255
export const GM_GUIDE_DEFAULT_TITLE = 'Guia importado'

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

const GUIDE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Controles que não devem aparecer em texto: NUL e os controles C0 exceto tabulação, quebra de linha e retorno.
const BINARY_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/
// Título e etiquetas são de uma linha só.
const LINE_CONTROL = /[\u0000-\u001F\u007F]/

export function parseGuideId(text: string): ParseResult<string> {
  if (!GUIDE_ID.test(text)) return { ok: false, error: 'Identificador de guia inválido.' }
  return { ok: true, value: text.toLowerCase() }
}

export function parseRevisionVersion(text: string): ParseResult<number> {
  if (!/^[1-9]\d{0,8}$/.test(text)) return { ok: false, error: 'Número de versão inválido.' }
  return { ok: true, value: Number(text) }
}

// Conta caracteres (pontos de código), o mesmo critério do banco.
export function countCharacters(text: string): number {
  return Array.from(text).length
}

function asObject(body: unknown): Record<string, unknown> | null {
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null
}

function parseTitle(value: unknown): ParseResult<string> {
  if (typeof value !== 'string') return { ok: false, error: 'O título é obrigatório e deve ser texto.' }
  const title = value.trim()
  if (title.length === 0) return { ok: false, error: 'O título não pode ficar vazio.' }
  if (LINE_CONTROL.test(title)) return { ok: false, error: 'O título não pode ter quebras de linha nem caracteres de controle.' }
  const size = countCharacters(title)
  if (size > GM_GUIDE_TITLE_MAX) {
    return { ok: false, error: `O título tem ${size} caracteres; o limite é ${GM_GUIDE_TITLE_MAX}. Nada foi alterado.` }
  }
  return { ok: true, value: title }
}

function parseDescription(value: unknown): ParseResult<string> {
  if (value === undefined || value === null) return { ok: true, value: '' }
  if (typeof value !== 'string') return { ok: false, error: 'A descrição deve ser texto.' }
  const size = countCharacters(value)
  if (size > GM_GUIDE_DESCRIPTION_MAX) {
    return { ok: false, error: `A descrição tem ${size} caracteres; o limite é ${GM_GUIDE_DESCRIPTION_MAX}. Nada foi alterado.` }
  }
  return { ok: true, value: value.trim() }
}

// Conteúdo: texto integral. Recusa vazio, binário e acima do limite. Nunca corta.
export function parseContent(value: unknown, action: 'gravado' | 'importado' = 'gravado'): ParseResult<string> {
  if (typeof value !== 'string') return { ok: false, error: 'O conteúdo do guia é obrigatório e deve ser texto.' }
  if (value.trim().length === 0) return { ok: false, error: 'O conteúdo do guia não pode ficar vazio.' }
  if (BINARY_CONTROL.test(value)) {
    return { ok: false, error: `O texto contém caracteres de controle que não são aceitos. Nada foi ${action}.` }
  }
  const size = countCharacters(value)
  if (size > GM_GUIDE_CONTENT_MAX) {
    return {
      ok: false,
      error: `O texto tem ${size.toLocaleString('pt-BR')} caracteres; o limite é ${GM_GUIDE_CONTENT_MAX.toLocaleString('pt-BR')}. Nada foi ${action}: o texto não é cortado. Divida o guia em dois.`,
    }
  }
  return { ok: true, value }
}

// Etiquetas: texto de uma linha, sem repetição, até 10 etiquetas de até 40 caracteres. Excesso é recusado, não descartado.
export function parseTags(value: unknown): ParseResult<string[]> {
  if (value === undefined || value === null) return { ok: true, value: [] }
  if (!Array.isArray(value)) return { ok: false, error: 'As etiquetas devem ser uma lista de textos.' }
  const tags: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') return { ok: false, error: 'Cada etiqueta deve ser texto.' }
    const tag = item.trim()
    if (tag.length === 0) continue
    if (LINE_CONTROL.test(tag)) return { ok: false, error: 'As etiquetas não podem ter quebras de linha nem caracteres de controle.' }
    if (countCharacters(tag) > GM_GUIDE_TAG_MAX) return { ok: false, error: `Cada etiqueta tem no máximo ${GM_GUIDE_TAG_MAX} caracteres.` }
    if (!tags.includes(tag)) tags.push(tag)
  }
  if (tags.length > GM_GUIDE_TAGS_MAX) return { ok: false, error: `Use no máximo ${GM_GUIDE_TAGS_MAX} etiquetas por guia.` }
  return { ok: true, value: tags }
}

function parseExpectedVersion(value: unknown): ParseResult<number> {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    return { ok: false, error: 'expectedVersion deve ser o número de versão atual do guia.' }
  }
  return { ok: true, value }
}

function parseBoolean(value: unknown, field: string): ParseResult<boolean | undefined> {
  if (value === undefined) return { ok: true, value: undefined }
  if (typeof value !== 'boolean') return { ok: false, error: `${field} deve ser verdadeiro ou falso.` }
  return { ok: true, value }
}

export function parseCreateGmGuide(body: unknown): ParseResult<{ title: string; description: string; content: string; tags: string[]; enabled: boolean }> {
  const data = asObject(body)
  if (!data) return { ok: false, error: 'Corpo da requisição inválido.' }
  const title = parseTitle(data.title)
  if (!title.ok) return title
  const description = parseDescription(data.description)
  if (!description.ok) return description
  const content = parseContent(data.content)
  if (!content.ok) return content
  const tags = parseTags(data.tags)
  if (!tags.ok) return tags
  const enabled = parseBoolean(data.enabled, 'enabled')
  if (!enabled.ok) return enabled
  return {
    ok: true,
    value: { title: title.value, description: description.value, content: content.value, tags: tags.value, enabled: enabled.value ?? true },
  }
}

export interface GmGuidePatchInput {
  expectedVersion: number
  patch: { title?: string; description?: string; content?: string; tags?: string[] }
}

export function parsePatchGmGuide(body: unknown): ParseResult<GmGuidePatchInput> {
  const data = asObject(body)
  if (!data) return { ok: false, error: 'Corpo da requisição inválido.' }
  const expected = parseExpectedVersion(data.expectedVersion)
  if (!expected.ok) return expected
  const patch: GmGuidePatchInput['patch'] = {}
  if (data.title !== undefined) {
    const title = parseTitle(data.title)
    if (!title.ok) return title
    patch.title = title.value
  }
  if (data.description !== undefined) {
    const description = parseDescription(data.description)
    if (!description.ok) return description
    patch.description = description.value
  }
  if (data.content !== undefined) {
    const content = parseContent(data.content)
    if (!content.ok) return content
    patch.content = content.value
  }
  if (data.tags !== undefined) {
    const tags = parseTags(data.tags)
    if (!tags.ok) return tags
    patch.tags = tags.value
  }
  if (Object.keys(patch).length === 0) return { ok: false, error: 'Informe pelo menos um campo para alterar.' }
  return { ok: true, value: { expectedVersion: expected.value, patch } }
}

export function parseGmGuideState(body: unknown): ParseResult<{ enabled?: boolean; archived?: boolean }> {
  const data = asObject(body)
  if (!data) return { ok: false, error: 'Corpo da requisição inválido.' }
  const enabled = parseBoolean(data.enabled, 'enabled')
  if (!enabled.ok) return enabled
  const archived = parseBoolean(data.archived, 'archived')
  if (!archived.ok) return archived
  if (enabled.value === undefined && archived.value === undefined) {
    return { ok: false, error: 'Informe enabled ou archived.' }
  }
  return { ok: true, value: { enabled: enabled.value, archived: archived.value } }
}

export function parseGmGuideOrder(body: unknown): ParseResult<string[]> {
  const data = asObject(body)
  if (!data) return { ok: false, error: 'Corpo da requisição inválido.' }
  if (!Array.isArray(data.orderedIds)) return { ok: false, error: 'orderedIds deve ser uma lista de identificadores de guias.' }
  const ids: string[] = []
  for (const item of data.orderedIds) {
    if (typeof item !== 'string') return { ok: false, error: 'Cada identificador de guia deve ser texto.' }
    const parsed = parseGuideId(item)
    if (!parsed.ok) return parsed
    ids.push(parsed.value)
  }
  if (new Set(ids).size !== ids.length) return { ok: false, error: 'A lista de ordem não pode repetir guias.' }
  return { ok: true, value: ids }
}

// Exclusão definitiva exige o título exato do guia, digitado de novo (proteção contra ação acidental).
export function parseDeleteConfirmation(body: unknown): ParseResult<{ confirmTitle: string }> {
  const data = asObject(body)
  if (!data || typeof data.confirmTitle !== 'string') {
    return { ok: false, error: 'Para excluir definitivamente, confirme o título exato do guia.' }
  }
  return { ok: true, value: { confirmTitle: data.confirmTitle } }
}

export function parseRestoreRequest(body: unknown): ParseResult<{ expectedVersion: number }> {
  const data = asObject(body)
  if (!data) return { ok: false, error: 'Corpo da requisição inválido.' }
  const expected = parseExpectedVersion(data.expectedVersion)
  if (!expected.ok) return expected
  return { ok: true, value: { expectedVersion: expected.value } }
}

// Nome do arquivo: apenas um rótulo. Remove caminhos (pastas), controles e espaços das bordas.
export function sanitizeFileName(raw: string): ParseResult<string | null> {
  if (raw.length > 2048) return { ok: false, error: 'Nome de arquivo grande demais.' }
  const withoutControls = raw.replace(/[\u0000-\u001F\u007F]/g, '')
  const segments = withoutControls.split(/[\\/]/)
  const name = (segments[segments.length - 1] ?? '').trim()
  if (name.length === 0) return { ok: true, value: null }
  if (countCharacters(name) > GM_GUIDE_FILE_NAME_MAX) {
    return { ok: false, error: `O nome do arquivo tem mais de ${GM_GUIDE_FILE_NAME_MAX} caracteres.` }
  }
  return { ok: true, value: name }
}

// Título sugerido a partir do nome do arquivo (sem a extensão). É só uma sugestão: o usuário pode editar.
export function suggestTitleFromFileName(fileName: string | null): string {
  if (!fileName) return GM_GUIDE_DEFAULT_TITLE
  const dot = fileName.lastIndexOf('.')
  const base = (dot > 0 ? fileName.slice(0, dot) : fileName).replace(/[\u0000-\u001F\u007F]/g, '').trim()
  const limited = Array.from(base).slice(0, GM_GUIDE_TITLE_MAX).join('')
  return limited.length > 0 ? limited : GM_GUIDE_DEFAULT_TITLE
}

export interface ImportInput {
  fileName: string | null
  format: 'txt' | 'md'
  title: string
  description: string
  content: string
  bomRemoved: boolean
}

// Importação de arquivo local (.txt ou .md). O texto chega já lido pelo navegador; o servidor não abre arquivos.
// Um BOM UTF-8 no começo é retirado (é marca de codificação, não conteúdo) e informado em bomRemoved.
// Quebras de linha (CRLF ou LF) são preservadas exatamente como estão no arquivo.
export function parseImportGmGuide(body: unknown): ParseResult<ImportInput> {
  const data = asObject(body)
  if (!data) return { ok: false, error: 'Corpo da requisição inválido.' }
  if (data.format !== 'txt' && data.format !== 'md') return { ok: false, error: 'Formato aceito: .txt ou .md.' }
  if (typeof data.fileName !== 'string') return { ok: false, error: 'Nome do arquivo ausente.' }
  const fileName = sanitizeFileName(data.fileName)
  if (!fileName.ok) return fileName
  if (typeof data.content !== 'string') return { ok: false, error: 'O conteúdo do arquivo deve ser texto.' }
  // O navegador já lê o arquivo sem o BOM (TextDecoder); por isso ele envia bomRemoved. Se o texto ainda trouxer o BOM, também é retirado.
  if (data.bomRemoved !== undefined && typeof data.bomRemoved !== 'boolean') {
    return { ok: false, error: 'bomRemoved deve ser verdadeiro ou falso.' }
  }
  let content = data.content
  let bomRemoved = data.bomRemoved === true
  if (content.startsWith('﻿')) {
    content = content.slice(1)
    bomRemoved = true
  }
  if (content.length === 0) return { ok: false, error: 'O arquivo está vazio. Nada foi importado.' }
  const checked = parseContent(content, 'importado')
  if (!checked.ok) return checked
  const title = data.title === undefined || data.title === '' ? suggestTitleFromFileName(fileName.value) : data.title
  const parsedTitle = parseTitle(title)
  if (!parsedTitle.ok) return parsedTitle
  const description = parseDescription(data.description)
  if (!description.ok) return description
  return {
    ok: true,
    value: {
      fileName: fileName.value,
      format: data.format,
      title: parsedTitle.value,
      description: description.value,
      content: checked.value,
      bomRemoved,
    },
  }
}
