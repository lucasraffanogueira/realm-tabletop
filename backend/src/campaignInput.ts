// Validação dos dados enviados para criar uma campanha. Função pura: não acessa o banco nem o HTTP.

export interface NewCampaignInput {
  name: string
  description: string | null
}

export type ParseResult = { ok: true; data: NewCampaignInput } | { ok: false; error: string }

export const NAME_MAX_LENGTH = 150
export const DESCRIPTION_MAX_LENGTH = 10000

const ALLOWED_FIELDS = new Set(['name', 'description'])

// Conta caracteres reais (code points), e não unidades de código UTF-16.
function countCharacters(text: string): number {
  return Array.from(text).length
}

function fail(error: string): ParseResult {
  return { ok: false, error }
}

export function parseNewCampaign(body: unknown): ParseResult {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return fail('Envie um objeto JSON com o campo "name".')
  }

  const record = body as Record<string, unknown>

  for (const key of Object.keys(record)) {
    if (!ALLOWED_FIELDS.has(key)) {
      return fail('A requisição contém um campo não permitido. Use apenas "name" e "description".')
    }
  }

  if (record.name === undefined) {
    return fail('O campo "name" é obrigatório.')
  }
  if (typeof record.name !== 'string') {
    return fail('O campo "name" deve ser texto.')
  }

  const name = record.name.trim()
  if (name.length === 0) {
    return fail('O nome da campanha não pode ser vazio.')
  }
  if (countCharacters(name) > NAME_MAX_LENGTH) {
    return fail(`O nome da campanha deve ter no máximo ${NAME_MAX_LENGTH} caracteres.`)
  }

  let description: string | null = null
  if (record.description !== undefined && record.description !== null) {
    if (typeof record.description !== 'string') {
      return fail('O campo "description" deve ser texto ou null.')
    }
    const trimmed = record.description.trim()
    if (countCharacters(trimmed) > DESCRIPTION_MAX_LENGTH) {
      return fail(`A descrição deve ter no máximo ${DESCRIPTION_MAX_LENGTH} caracteres.`)
    }
    description = trimmed.length > 0 ? trimmed : null
  }

  return { ok: true, data: { name, description } }
}

// Identificador de campanha: UUID no formato padrão (aceita maiúsculas e minúsculas).
const CAMPAIGN_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isValidCampaignId(value: unknown): value is string {
  return typeof value === 'string' && CAMPAIGN_ID_PATTERN.test(value)
}