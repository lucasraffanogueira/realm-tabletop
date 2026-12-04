// Cliente dos GM Guides. Não expõe detalhes técnicos: devolve mensagens compreensíveis e um estado próprio para
// "recurso indisponível porque a migração 0006 ainda não foi aplicada" (sem criar banco nem tabela silenciosamente).

export interface GmGuideSummary {
  id: string
  campaignId: string
  title: string
  description: string
  tags: string[]
  enabled: boolean
  archived: boolean
  archivedAt: string | null
  sortOrder: number
  origin: 'manual' | 'import_txt' | 'import_md'
  sourceFileName: string | null
  version: number
  contentCharacters: number
  createdAt: string
  updatedAt: string
}

export interface GmGuide extends GmGuideSummary {
  content: string
}

export interface GmGuideRevisionInfo {
  id: string
  guideId: string
  version: number
  origin: 'create' | 'update' | 'restore' | 'import'
  title: string
  contentCharacters: number
  createdAt: string
}

export interface GmGuideRevision extends GmGuideRevisionInfo {
  description: string
  tags: string[]
  content: string
}

export interface ActiveGuidesResponse {
  campaignId: string
  guides: (GmGuide & { characters: number; origin: GmGuide['origin'] })[]
  totalCharacters: number
  contextText: string
}

export interface GmGuidePatch {
  title?: string
  description?: string
  content?: string
  tags?: string[]
}

// Resultado de uma chamada. Em erro, unavailable indica migração pendente; conflict indica versão desatualizada.
export type GmApiResult<T> =
  | { ok: true; value: T }
  | { ok: false; message: string; unavailable?: true; conflict?: true; currentVersion?: number | null; currentIds?: string[] | null }

export const GM_GUIDE_CONTENT_LIMIT = 1_000_000
export const GM_GUIDE_TITLE_LIMIT = 300
export const GM_GUIDE_DESCRIPTION_LIMIT = 2000
export const GM_GUIDE_FILE_BYTES_LIMIT = 4 * 1024 * 1024
export const GM_GUIDE_TAGS_LIMIT = 10
export const GM_GUIDE_TAG_LIMIT = 40

const TIMEOUT_MS = 10000
const CONNECTION_MESSAGE = 'Não foi possível conectar ao servidor local. Verifique se ele está disponível e tente novamente.'
const UNAVAILABLE_CODE = 'gm_guides_migration_pending'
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
  return `/api/campaigns/${encodeURIComponent(campaignId)}/gm-guides`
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
    const data: unknown = response.status === 204 ? null : await response.json().catch(() => null)
    return { status: response.status, data }
  } finally {
    clearTimeout(timer)
  }
}

function failure<T>(reply: Reply, fallback: string): GmApiResult<T> {
  const message = serverMessage(reply.data)
  if (reply.status === 503 && field(reply.data, 'code') === UNAVAILABLE_CODE) {
    return {
      ok: false,
      unavailable: true,
      message: 'Os GM Guides ainda não estão disponíveis neste banco: a migração 0006 não foi aplicada. Nada foi alterado.',
    }
  }
  if (reply.status === 404) return { ok: false, message: message ?? 'Não encontrado nesta campanha. Atualize a lista.' }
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
  okStatuses: number[] = [200, 201],
): Promise<GmApiResult<T>> {
  let reply: Reply
  try {
    reply = await call(url, method, body)
  } catch {
    return { ok: false, message: CONNECTION_MESSAGE }
  }
  if (okStatuses.includes(reply.status)) {
    const value = pick(reply.data)
    if (value === null) return { ok: false, message: UNEXPECTED_MESSAGE }
    return { ok: true, value }
  }
  if (reply.status === 409) {
    const currentVersion = field(reply.data, 'currentVersion')
    const currentIds = field(reply.data, 'currentIds')
    return {
      ok: false,
      conflict: true,
      message: serverMessage(reply.data) ?? 'Este guia foi alterado em outra operação. Recarregue e tente novamente.',
      currentVersion: typeof currentVersion === 'number' ? currentVersion : null,
      currentIds: Array.isArray(currentIds) ? (currentIds as string[]) : null,
    }
  }
  return failure<T>(reply, fallback)
}

function asGuide(data: unknown): GmGuide | null {
  const guide = field(data, 'guide')
  return typeof guide === 'object' && guide !== null && typeof (guide as GmGuide).id === 'string' ? (guide as GmGuide) : null
}

function asGuideSummaries(data: unknown): GmGuideSummary[] | null {
  const list = field(data, 'guides')
  return Array.isArray(list) ? (list as GmGuideSummary[]) : null
}

export async function listGmGuides(campaignId: string): Promise<GmApiResult<GmGuideSummary[]>> {
  return request(base(campaignId), 'GET', undefined, 'Não foi possível carregar os guias. Tente novamente.', asGuideSummaries, [200])
}

export async function getGmGuide(campaignId: string, guideId: string): Promise<GmApiResult<GmGuide>> {
  return request(`${base(campaignId)}/${guideId}`, 'GET', undefined, 'Não foi possível carregar o guia. Tente novamente.', asGuide, [200])
}

export async function createGmGuide(
  campaignId: string,
  input: { title: string; description: string; content: string; tags: string[]; enabled: boolean },
): Promise<GmApiResult<GmGuide>> {
  return request(base(campaignId), 'POST', input, 'Não foi possível criar o guia. Nada foi alterado.', asGuide)
}

export async function importGmGuide(
  campaignId: string,
  input: { fileName: string; format: 'txt' | 'md'; content: string; title?: string; bomRemoved?: boolean },
): Promise<GmApiResult<{ guide: GmGuide; bomRemoved: boolean }>> {
  return request(
    `${base(campaignId)}/import`,
    'POST',
    input,
    'Não foi possível importar o arquivo. Nada foi importado.',
    (data) => {
      const guide = asGuide(data)
      return guide ? { guide, bomRemoved: field(data, 'bomRemoved') === true } : null
    },
  )
}

export async function updateGmGuide(
  campaignId: string,
  guideId: string,
  expectedVersion: number,
  patch: GmGuidePatch,
): Promise<GmApiResult<{ guide: GmGuide; changed: boolean }>> {
  return request(
    `${base(campaignId)}/${guideId}`,
    'PATCH',
    { expectedVersion, ...patch },
    'Não foi possível salvar o guia. Seu texto continua aqui; tente novamente.',
    (data) => {
      const guide = asGuide(data)
      return guide ? { guide, changed: field(data, 'changed') !== false } : null
    },
    [200],
  )
}

export async function setGmGuideState(
  campaignId: string,
  guideId: string,
  change: { enabled?: boolean; archived?: boolean },
): Promise<GmApiResult<GmGuide>> {
  return request(`${base(campaignId)}/${guideId}/state`, 'PATCH', change, 'Não foi possível alterar o estado do guia.', asGuide, [200])
}

export async function reorderGmGuides(campaignId: string, orderedIds: string[]): Promise<GmApiResult<GmGuideSummary[]>> {
  return request(`${base(campaignId)}/order`, 'PUT', { orderedIds }, 'Não foi possível reordenar os guias.', asGuideSummaries, [200])
}

export async function deleteGmGuide(campaignId: string, guideId: string, confirmTitle: string): Promise<GmApiResult<null>> {
  let reply: Reply
  try {
    reply = await call(`${base(campaignId)}/${guideId}`, 'DELETE', { confirmTitle })
  } catch {
    return { ok: false, message: CONNECTION_MESSAGE }
  }
  if (reply.status === 204) return { ok: true, value: null }
  return failure<null>(reply, 'Não foi possível excluir o guia. Nada foi apagado.')
}

export async function listGmGuideRevisions(campaignId: string, guideId: string): Promise<GmApiResult<GmGuideRevisionInfo[]>> {
  return request(
    `${base(campaignId)}/${guideId}/revisions`,
    'GET',
    undefined,
    'Não foi possível carregar o histórico do guia.',
    (data) => {
      const list = field(data, 'revisions')
      return Array.isArray(list) ? (list as GmGuideRevisionInfo[]) : null
    },
    [200],
  )
}

export async function getGmGuideRevision(campaignId: string, guideId: string, version: number): Promise<GmApiResult<GmGuideRevision>> {
  return request(
    `${base(campaignId)}/${guideId}/revisions/${version}`,
    'GET',
    undefined,
    'Não foi possível abrir esta versão.',
    (data) => {
      const revision = field(data, 'revision')
      return typeof revision === 'object' && revision !== null ? (revision as GmGuideRevision) : null
    },
    [200],
  )
}

export async function restoreGmGuideRevision(
  campaignId: string,
  guideId: string,
  version: number,
  expectedVersion: number,
): Promise<GmApiResult<{ guide: GmGuide; changed: boolean }>> {
  return request(
    `${base(campaignId)}/${guideId}/revisions/${version}/restore`,
    'POST',
    { expectedVersion },
    'Não foi possível restaurar esta versão. Nada foi alterado.',
    (data) => {
      const guide = asGuide(data)
      return guide ? { guide, changed: field(data, 'changed') !== false } : null
    },
    [200],
  )
}

export async function getActiveGmGuides(campaignId: string): Promise<GmApiResult<ActiveGuidesResponse>> {
  return request(
    `${base(campaignId)}/active`,
    'GET',
    undefined,
    'Não foi possível carregar o conjunto ativo.',
    (data) => (typeof data === 'object' && data !== null ? (data as ActiveGuidesResponse) : null),
    [200],
  )
}
