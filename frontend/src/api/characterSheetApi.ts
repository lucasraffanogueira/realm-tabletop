// Cliente da Character Sheet (COMANDO 075). Mensagens compreensíveis, sem detalhes técnicos. Um estado próprio indica
// "recurso indisponível porque a migração 0008 ainda não foi aplicada" (nada é criado silenciosamente).

export type CharacterSheetFieldType = 'text' | 'longText' | 'number' | 'boolean'

export const CHARACTER_SHEET_FIELD_TYPE_LABELS: Record<CharacterSheetFieldType, string> = {
  text: 'Texto curto',
  longText: 'Texto longo',
  number: 'Número',
  boolean: 'Sim/não',
}

export interface CharacterSheetField {
  id: string
  label: string
  fieldType: CharacterSheetFieldType
  value: string
  sortOrder: number
}

export interface CharacterSheetSection {
  id: string
  title: string
  sortOrder: number
  fields: CharacterSheetField[]
}

export interface CharacterSheet {
  campaignId: string
  // 0 quando a campanha ainda não tem ficha gravada.
  version: number
  updatedAt: string | null
  sections: CharacterSheetSection[]
}

export interface CharacterSheetLimits {
  maxSections: number
  maxFieldsPerSection: number
  maxFieldsTotal: number
  sectionTitleMax: number
  fieldLabelMax: number
  textValueMax: number
  longTextValueMax: number
  numberValueMax: number
  bodyLimitBytes: number
}

export interface CharacterSheetRevisionSummary {
  version: number
  origin: 'save' | 'restore'
  createdAt: string
  sectionCount: number
  fieldCount: number
}

export interface CharacterSheetRevision {
  version: number
  origin: 'save' | 'restore'
  createdAt: string
  sections: CharacterSheetSection[]
}

export interface CharacterSheetSaveInput {
  expectedVersion: number
  sections: Array<{
    id?: string
    title: string
    fields: Array<{ id?: string; label: string; fieldType: CharacterSheetFieldType; value: string }>
  }>
}

// Resultado de uma chamada. unavailable indica migração pendente; conflict indica versão desatualizada.
export type CharacterSheetApiResult<T> =
  | { ok: true; value: T }
  | { ok: false; message: string; unavailable?: true; conflict?: true; currentVersion?: number | null }

const TIMEOUT_MS = 10000
const CONNECTION_MESSAGE = 'Não foi possível conectar ao servidor local. Verifique se ele está disponível e tente novamente.'
const UNAVAILABLE_CODE = 'character_sheet_migration_pending'
const CONFLICT_CODE = 'character_sheet_conflict'
const UNEXPECTED_MESSAGE = 'Resposta inesperada do servidor. Tente novamente.'

interface Reply {
  status: number
  data: unknown
}

function field(data: unknown, key: string): unknown {
  return typeof data === 'object' && data !== null ? (data as Record<string, unknown>)[key] : undefined
}

function serverMessage(data: unknown): string | null {
  const value = field(data, 'error')
  return typeof value === 'string' ? value : null
}

function base(campaignId: string): string {
  return `/api/campaigns/${encodeURIComponent(campaignId)}/character-sheet`
}

async function call(url: string, method: string, body?: unknown): Promise<Reply> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const response = await fetch(url, {
      method,
      headers: body === undefined ? { Accept: 'application/json' } : { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    })
    const data: unknown = await response.json().catch(() => null)
    return { status: response.status, data }
  } finally {
    clearTimeout(timer)
  }
}

function failure<T>(reply: Reply, fallback: string): CharacterSheetApiResult<T> {
  const message = serverMessage(reply.data)
  if (reply.status === 503 && field(reply.data, 'code') === UNAVAILABLE_CODE) {
    return {
      ok: false,
      unavailable: true,
      message: 'A Character Sheet ainda não está disponível neste banco: a migração 0008 não foi aplicada. Nada foi alterado.',
    }
  }
  if (reply.status === 409 && field(reply.data, 'code') === CONFLICT_CODE) {
    const current = field(reply.data, 'currentVersion')
    return {
      ok: false,
      conflict: true,
      currentVersion: typeof current === 'number' ? current : null,
      message: message ?? 'A ficha foi alterada em outra janela. Recarregue a ficha antes de salvar.',
    }
  }
  if (reply.status === 404) return { ok: false, message: message ?? 'Não encontrado nesta campanha. Atualize a ficha.' }
  if (reply.status === 400) return { ok: false, message: message ?? 'Os dados enviados são inválidos.' }
  if (reply.status === 413) return { ok: false, message: 'O envio é grande demais. Nada foi alterado.' }
  if (reply.status === 503) return { ok: false, message: 'O banco de dados não está disponível. Tente novamente em instantes.' }
  return { ok: false, message: message ?? fallback }
}

async function request<T>(
  url: string,
  method: string,
  body: unknown,
  fallback: string,
  pick: (data: unknown) => T | null,
  okStatuses: number[] = [200],
): Promise<CharacterSheetApiResult<T>> {
  let reply: Reply
  try {
    reply = await call(url, method, body)
  } catch {
    return { ok: false, message: CONNECTION_MESSAGE }
  }
  if (!okStatuses.includes(reply.status)) return failure<T>(reply, fallback)
  const value = pick(reply.data)
  if (value === null) return { ok: false, message: UNEXPECTED_MESSAGE }
  return { ok: true, value }
}

function isSheet(data: unknown): data is CharacterSheet {
  return typeof field(data, 'version') === 'number' && Array.isArray(field(data, 'sections'))
}

export async function fetchCharacterSheet(campaignId: string): Promise<CharacterSheetApiResult<{ sheet: CharacterSheet; limits: CharacterSheetLimits }>> {
  return request(base(campaignId), 'GET', undefined, 'Não foi possível carregar a ficha.', (data) => {
    const sheet = field(data, 'sheet')
    const limits = field(data, 'limits')
    if (!isSheet(sheet) || typeof limits !== 'object' || limits === null) return null
    return { sheet, limits: limits as CharacterSheetLimits }
  })
}

export async function saveCharacterSheet(campaignId: string, input: CharacterSheetSaveInput): Promise<CharacterSheetApiResult<{ sheet: CharacterSheet; changed: boolean }>> {
  return request(base(campaignId), 'PUT', input, 'Não foi possível salvar a ficha.', (data) => {
    const sheet = field(data, 'sheet')
    const changed = field(data, 'changed')
    if (!isSheet(sheet) || typeof changed !== 'boolean') return null
    return { sheet, changed }
  })
}

export async function fetchCharacterSheetRevisions(campaignId: string): Promise<CharacterSheetApiResult<CharacterSheetRevisionSummary[]>> {
  return request(`${base(campaignId)}/revisions`, 'GET', undefined, 'Não foi possível carregar o histórico.', (data) => {
    const revisions = field(data, 'revisions')
    return Array.isArray(revisions) ? (revisions as CharacterSheetRevisionSummary[]) : null
  })
}

export async function fetchCharacterSheetRevision(campaignId: string, version: number): Promise<CharacterSheetApiResult<CharacterSheetRevision>> {
  return request(`${base(campaignId)}/revisions/${version}`, 'GET', undefined, 'Não foi possível carregar a versão.', (data) => {
    const revision = field(data, 'revision')
    return typeof revision === 'object' && revision !== null ? (revision as CharacterSheetRevision) : null
  })
}

export async function restoreCharacterSheetRevision(
  campaignId: string,
  version: number,
  expectedVersion: number,
): Promise<CharacterSheetApiResult<{ sheet: CharacterSheet; changed: boolean; restoredFromVersion: number }>> {
  return request(
    `${base(campaignId)}/revisions/${version}/restore`,
    'POST',
    { expectedVersion },
    'Não foi possível restaurar esta versão.',
    (data) => {
      const sheet = field(data, 'sheet')
      const changed = field(data, 'changed')
      const restoredFromVersion = field(data, 'restoredFromVersion')
      if (!isSheet(sheet) || typeof changed !== 'boolean' || typeof restoredFromVersion !== 'number') return null
      return { sheet, changed, restoredFromVersion }
    },
  )
}
