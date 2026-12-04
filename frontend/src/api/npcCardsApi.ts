// Cliente das NPC Cards (COMANDO 074). Mensagens compreensíveis, sem detalhes técnicos. Um estado próprio indica
// "recurso indisponível porque a migração 0007 ainda não foi aplicada" (sem criar nada silenciosamente).

// Situação do retrato local da ficha (arquivo gerenciado pela aplicação). version muda a cada troca de imagem.
export interface NpcPortraitInfo {
  hasPortrait: boolean
  hasThumb: boolean
  version: number | null
}

export interface NpcCardSummary {
  id: string
  campaignId: string
  name: string
  color: string
  tags: string[]
  enabled: boolean
  archived: boolean
  archivedAt: string | null
  sortOrder: number
  version: number
  createdAt: string
  updatedAt: string
  // Trecho curto da descrição para a grade e situação do retrato (ausentes em respostas antigas).
  excerpt?: string
  portrait?: NpcPortraitInfo
}

export interface NpcCardTextFields {
  description: string
  role: string
  appearance: string
  personality: string
  relations: string
  notes: string
}

export interface NpcCard extends NpcCardSummary, NpcCardTextFields {}

export interface NpcCardRevisionInfo {
  id: string
  cardId: string
  version: number
  origin: 'create' | 'update' | 'restore'
  name: string
  color: string
  createdAt: string
}

export interface NpcCardRevision extends NpcCardRevisionInfo, NpcCardTextFields {
  tags: string[]
}

export interface NpcCardPatch extends Partial<NpcCardTextFields> {
  name?: string
  color?: string
  tags?: string[]
}

export interface NewNpcCardInput extends NpcCardTextFields {
  name: string
  color: string | null
  tags: string[]
  enabled: boolean
}

// Resultado de uma chamada. unavailable indica migração pendente; conflict indica versão desatualizada.
export type NpcApiResult<T> =
  | { ok: true; value: T }
  | { ok: false; message: string; unavailable?: true; conflict?: true; currentVersion?: number | null; currentIds?: string[] | null }

export const NPC_TEXT_LIMITS = {
  description: 2000,
  role: 2000,
  appearance: 4000,
  personality: 4000,
  relations: 4000,
  notes: 20000,
} as const
export const NPC_NAME_LIMIT = 120
export const NPC_TAGS_LIMIT = 10
export const NPC_TAG_LIMIT = 40

const TIMEOUT_MS = 10000
const CONNECTION_MESSAGE = 'Não foi possível conectar ao servidor local. Verifique se ele está disponível e tente novamente.'
const UNAVAILABLE_CODE = 'npc_cards_migration_pending'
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
  return `/api/campaigns/${encodeURIComponent(campaignId)}/npc-cards`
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

function failure<T>(reply: Reply, fallback: string): NpcApiResult<T> {
  const message = serverMessage(reply.data)
  if (reply.status === 503 && field(reply.data, 'code') === UNAVAILABLE_CODE) {
    return {
      ok: false,
      unavailable: true,
      message: 'As NPC Cards ainda não estão disponíveis neste banco: a migração 0007 não foi aplicada. Nada foi alterado.',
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
): Promise<NpcApiResult<T>> {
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
      message: serverMessage(reply.data) ?? 'Esta ficha foi alterada em outra operação. Recarregue e tente novamente.',
      currentVersion: typeof currentVersion === 'number' ? currentVersion : null,
      currentIds: Array.isArray(currentIds) ? (currentIds as string[]) : null,
    }
  }
  return failure<T>(reply, fallback)
}

function asCard(data: unknown): NpcCard | null {
  const card = field(data, 'card')
  return typeof card === 'object' && card !== null && typeof (card as NpcCard).id === 'string' ? (card as NpcCard) : null
}

function asSummaries(data: unknown): NpcCardSummary[] | null {
  const list = field(data, 'cards')
  return Array.isArray(list) ? (list as NpcCardSummary[]) : null
}

export async function listNpcCards(campaignId: string): Promise<NpcApiResult<NpcCardSummary[]>> {
  return request(base(campaignId), 'GET', undefined, 'Não foi possível carregar as fichas. Tente novamente.', asSummaries, [200])
}

export async function getNpcCard(campaignId: string, cardId: string): Promise<NpcApiResult<NpcCard>> {
  return request(`${base(campaignId)}/${cardId}`, 'GET', undefined, 'Não foi possível carregar a ficha. Tente novamente.', asCard, [200])
}

export async function createNpcCard(campaignId: string, input: NewNpcCardInput): Promise<NpcApiResult<NpcCard>> {
  return request(base(campaignId), 'POST', input, 'Não foi possível criar a ficha. Nada foi alterado.', asCard)
}

export async function updateNpcCard(
  campaignId: string,
  cardId: string,
  expectedVersion: number,
  patch: NpcCardPatch,
): Promise<NpcApiResult<{ card: NpcCard; changed: boolean }>> {
  return request(
    `${base(campaignId)}/${cardId}`,
    'PATCH',
    { expectedVersion, ...patch },
    'Não foi possível salvar a ficha. Seu texto continua aqui; tente novamente.',
    (data) => {
      const card = asCard(data)
      return card ? { card, changed: field(data, 'changed') !== false } : null
    },
    [200],
  )
}

export async function setNpcCardState(
  campaignId: string,
  cardId: string,
  change: { enabled?: boolean; archived?: boolean },
): Promise<NpcApiResult<NpcCard>> {
  return request(`${base(campaignId)}/${cardId}/state`, 'PATCH', change, 'Não foi possível alterar o estado da ficha.', asCard, [200])
}

export async function reorderNpcCards(campaignId: string, orderedIds: string[]): Promise<NpcApiResult<NpcCardSummary[]>> {
  return request(`${base(campaignId)}/order`, 'PUT', { orderedIds }, 'Não foi possível reordenar as fichas.', asSummaries, [200])
}

export async function deleteNpcCard(campaignId: string, cardId: string, confirmName: string): Promise<NpcApiResult<null>> {
  let reply: Reply
  try {
    reply = await call(`${base(campaignId)}/${cardId}`, 'DELETE', { confirmName })
  } catch {
    return { ok: false, message: CONNECTION_MESSAGE }
  }
  if (reply.status === 204) return { ok: true, value: null }
  return failure<null>(reply, 'Não foi possível excluir a ficha. Nada foi apagado.')
}

export async function listNpcCardRevisions(campaignId: string, cardId: string): Promise<NpcApiResult<NpcCardRevisionInfo[]>> {
  return request(
    `${base(campaignId)}/${cardId}/revisions`,
    'GET',
    undefined,
    'Não foi possível carregar o histórico da ficha.',
    (data) => {
      const list = field(data, 'revisions')
      return Array.isArray(list) ? (list as NpcCardRevisionInfo[]) : null
    },
    [200],
  )
}

export async function getNpcCardRevision(campaignId: string, cardId: string, version: number): Promise<NpcApiResult<NpcCardRevision>> {
  return request(
    `${base(campaignId)}/${cardId}/revisions/${version}`,
    'GET',
    undefined,
    'Não foi possível abrir esta versão.',
    (data) => {
      const revision = field(data, 'revision')
      return typeof revision === 'object' && revision !== null ? (revision as NpcCardRevision) : null
    },
    [200],
  )
}

export async function restoreNpcCardRevision(
  campaignId: string,
  cardId: string,
  version: number,
  expectedVersion: number,
): Promise<NpcApiResult<{ card: NpcCard; changed: boolean }>> {
  return request(
    `${base(campaignId)}/${cardId}/revisions/${version}/restore`,
    'POST',
    { expectedVersion },
    'Não foi possível restaurar esta versão. Nada foi alterado.',
    (data) => {
      const card = asCard(data)
      return card ? { card, changed: field(data, 'changed') !== false } : null
    },
    [200],
  )
}
