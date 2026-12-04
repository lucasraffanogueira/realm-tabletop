// Validação das entradas do Campaign Summary: corpo JSON das rotas e parâmetro de versão.
// Funções puras: não acessam banco nem rede.

// Limite técnico do Campaign Summary, em caracteres Unicode (não em bytes). É bem maior que os 300 mil caracteres
// testados, mas não é um tamanho garantido para qualquer texto.
// COMANDO 079: capacidade total de 160.000 caracteres, para edição manual e consolidação automática.
// Conteúdo legado acima do limite nunca é truncado nem apagado: apenas um novo salvamento acima do limite é recusado.
export const SUMMARY_MAX_CHARACTERS = 160_000

// Limite de corpo só para as rotas de Summary (PUT). O pior caso de 1 milhão de caracteres, com cada caractere fora
// do BMP escrito como dois escapes \uXXXX (12 bytes), ocupa 12.000.000 bytes, mais o envelope JSON.
export const SUMMARY_BODY_LIMIT_BYTES = 12 * 1024 * 1024

// Caracteres de controle proibidos: NUL e C0, exceto tabulação, quebra de linha e retorno de carro.
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/
// Surrogates isolados (metade de um par UTF-16 sem a outra) não formam texto válido.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

const SAVE_FIELDS = ['content', 'expectedVersion']
const RESTORE_FIELDS = ['sourceVersion', 'expectedVersion']

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

export interface SaveSummaryBody {
  content: string
  expectedVersion: number
}

export interface RestoreSummaryBody {
  sourceVersion: number
  expectedVersion: number
}

const NOT_AN_OBJECT = 'Corpo da requisição inválido: envie um objeto JSON.'

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// expectedVersion: 0 significa "ainda não existe Summary". Aceita somente inteiros, sem texto.
function isVersionValue(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isPositiveVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

// Conta caracteres Unicode (code points). Um par substituto válido conta como um caractere.
export function countCharacters(text: string): number {
  let count = 0
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) index += 1
    }
    count += 1
  }
  return count
}

function unexpectedField(body: Record<string, unknown>, allowed: string[]): string | null {
  const extra = Object.keys(body).find((key) => !allowed.includes(key))
  return extra === undefined ? null : `Campo não permitido: ${extra}.`
}

export function parseSaveSummaryBody(body: unknown): ParseResult<SaveSummaryBody> {
  if (!isPlainObject(body)) return { ok: false, error: NOT_AN_OBJECT }
  const extra = unexpectedField(body, SAVE_FIELDS)
  if (extra !== null) return { ok: false, error: extra }

  const content = body.content
  const expectedVersion = body.expectedVersion
  if (typeof content !== 'string') return { ok: false, error: 'O conteúdo deve ser um texto.' }
  if (!isVersionValue(expectedVersion)) {
    return { ok: false, error: 'expectedVersion deve ser um número inteiro igual ou maior que 0.' }
  }
  if (CONTROL_CHARACTERS.test(content)) {
    return { ok: false, error: 'O conteúdo contém caracteres de controle não permitidos.' }
  }
  if (LONE_SURROGATE.test(content)) {
    return { ok: false, error: 'O conteúdo contém caracteres Unicode inválidos.' }
  }
  if (countCharacters(content) > SUMMARY_MAX_CHARACTERS) {
    return { ok: false, error: `O conteúdo passa do limite de ${SUMMARY_MAX_CHARACTERS} caracteres.` }
  }
  return { ok: true, value: { content, expectedVersion } }
}

export function parseRestoreSummaryBody(body: unknown): ParseResult<RestoreSummaryBody> {
  if (!isPlainObject(body)) return { ok: false, error: NOT_AN_OBJECT }
  const extra = unexpectedField(body, RESTORE_FIELDS)
  if (extra !== null) return { ok: false, error: extra }

  const sourceVersion = body.sourceVersion
  const expectedVersion = body.expectedVersion
  if (!isPositiveVersion(sourceVersion)) {
    return { ok: false, error: 'sourceVersion deve ser um número inteiro maior que 0.' }
  }
  if (!isVersionValue(expectedVersion)) {
    return { ok: false, error: 'expectedVersion deve ser um número inteiro igual ou maior que 0.' }
  }
  return { ok: true, value: { sourceVersion, expectedVersion } }
}

// Versão vinda da URL (texto). Aceita somente dígitos, sem sinal, sem zeros à esquerda e maior que 0.
export function parseVersionParam(text: string): ParseResult<number> {
  if (!/^[1-9][0-9]{0,15}$/.test(text)) {
    return { ok: false, error: 'Versão inválida: use um número inteiro maior que 0.' }
  }
  const value = Number(text)
  if (!Number.isSafeInteger(value)) {
    return { ok: false, error: 'Versão inválida: use um número inteiro maior que 0.' }
  }
  return { ok: true, value }
}
