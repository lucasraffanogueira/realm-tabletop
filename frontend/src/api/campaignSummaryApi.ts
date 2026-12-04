// Cliente do Campaign Summary. Não expõe detalhes técnicos: devolve somente mensagens compreensíveis.
// Rotas: GET e PUT em /summary; GET em /summary/revisions e /summary/revisions/:version; POST em /summary/restore.

export type SummaryOrigin = 'manual' | 'automatic' | 'restore'

export interface CampaignSummary {
  id: string
  campaignId: string
  content: string
  version: number
  createdAt: string
  updatedAt: string
}

// Metadados de uma versão do histórico (sem o conteúdo).
export interface RevisionInfo {
  id: string
  campaignId: string
  version: number
  origin: SummaryOrigin
  createdAt: string
}

// Uma versão completa, com o conteúdo.
export interface RevisionDetail extends RevisionInfo {
  content: string
}

export interface SaveSummaryResponse {
  summary: CampaignSummary
  // false quando o texto enviado era igual ao atual: nenhuma versão nova foi criada.
  changed: boolean
}

export interface RestoreSummaryResponse {
  summary: CampaignSummary
  changed: boolean
  restoredFromVersion: number
}

// Em conflito (409), conflict é true e currentVersion traz a versão atual quando o servidor a informa.
export type ApiResult<T> = { ok: true; value: T } | { ok: false; message: string; conflict?: true; currentVersion?: number | null }

// Mesmo limite do backend para o corpo do PUT (12 MiB, backend/src/campaignSummaryInput.ts).
export const SUMMARY_BODY_LIMIT_BYTES = 12 * 1024 * 1024

const TIMEOUT_MS = 10000
const TOO_LARGE_MESSAGE = 'O resumo é grande demais para ser salvo. Reduza o texto e tente novamente.'
const CONFLICT_MESSAGE = 'Este resumo foi alterado em outra operação. Seu texto continua aqui e ainda não foi salvo.'
const SAVE_FAILED_MESSAGE = 'Ocorreu um erro ao salvar o resumo. Seu texto continua aqui; tente novamente.'
const SAVE_CONNECTION_MESSAGE =
  'Não foi possível salvar o resumo. Seu texto continua aqui; verifique se o servidor local está disponível e tente novamente.'
const LOAD_FAILED_MESSAGE = 'Não foi possível carregar o resumo. Tente novamente.'
const LOAD_CONNECTION_MESSAGE = 'Não foi possível conectar ao servidor local. Verifique se ele está disponível.'
const UNEXPECTED_MESSAGE = 'Resposta inesperada do servidor. Tente novamente.'
const REVISION_NOT_FOUND_MESSAGE = 'Esta versão não foi encontrada nesta campanha. Atualize o histórico.'
const RESTORE_NOT_FOUND_MESSAGE = 'A versão ou a campanha não foi encontrada. Atualize o histórico e tente de novo.'

const ORIGINS: SummaryOrigin[] = ['manual', 'automatic', 'restore']

interface Reply {
  status: number
  data: unknown
}

function summaryUrl(campaignId: string): string {
  return `/api/campaigns/${encodeURIComponent(campaignId)}/summary`
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

function fieldOf(data: unknown, key: string): unknown {
  return typeof data === 'object' && data !== null ? (data as Record<string, unknown>)[key] : undefined
}

function serverMessage(data: unknown): string | null {
  const message = fieldOf(data, 'error')
  return typeof message === 'string' ? message : null
}

function serverCurrentVersion(data: unknown): number | null {
  const version = fieldOf(data, 'currentVersion')
  return typeof version === 'number' ? version : null
}

// Envia a requisição com tempo limite. Falhas de rede são propagadas para quem chama tratar com a mensagem certa.
async function call(url: string, method: string, body?: string): Promise<Reply> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const response = await fetch(url, {
      method,
      headers: body === undefined ? { Accept: 'application/json' } : { 'Content-Type': 'application/json', Accept: 'application/json' },
      body,
      signal: controller.signal,
    })
    const data: unknown = await response.json().catch(() => null)
    return { status: response.status, data }
  } finally {
    clearTimeout(timer)
  }
}

// Mensagens comuns a todas as rotas. Erros específicos (409 e 404 de versão) são tratados em cada função.
function commonFailure(status: number, data: unknown, fallback: string): { ok: false; message: string } {
  if (status === 400) return { ok: false, message: serverMessage(data) ?? 'Os dados enviados são inválidos.' }
  if (status === 404) return { ok: false, message: 'Esta campanha não foi encontrada. Atualize a lista de campanhas.' }
  if (status === 413) return { ok: false, message: TOO_LARGE_MESSAGE }
  if (status === 503) return { ok: false, message: 'O banco de dados não está disponível. Tente novamente em instantes.' }
  return { ok: false, message: fallback }
}

function isSummary(value: unknown): value is CampaignSummary {
  if (typeof value !== 'object' || value === null) return false
  const s = value as Record<string, unknown>
  return (
    typeof s.id === 'string' &&
    typeof s.campaignId === 'string' &&
    typeof s.content === 'string' &&
    typeof s.version === 'number' &&
    typeof s.createdAt === 'string' &&
    typeof s.updatedAt === 'string'
  )
}

function isRevisionInfo(value: unknown): value is RevisionInfo {
  if (typeof value !== 'object' || value === null) return false
  const r = value as Record<string, unknown>
  return (
    typeof r.id === 'string' &&
    typeof r.campaignId === 'string' &&
    typeof r.version === 'number' &&
    typeof r.createdAt === 'string' &&
    typeof r.origin === 'string' &&
    ORIGINS.includes(r.origin as SummaryOrigin)
  )
}

function isRevisionDetail(value: unknown): value is RevisionDetail {
  return isRevisionInfo(value) && typeof (value as unknown as Record<string, unknown>).content === 'string'
}

// Consulta o Summary atual. Sem Summary, o valor é null (estado vazio, não é erro).
export async function fetchCampaignSummary(campaignId: string): Promise<ApiResult<CampaignSummary | null>> {
  try {
    const { status, data } = await call(summaryUrl(campaignId), 'GET')
    if (status === 200) {
      const summary = fieldOf(data, 'summary')
      if (summary === null) return { ok: true, value: null }
      if (isSummary(summary)) return { ok: true, value: summary }
      return { ok: false, message: UNEXPECTED_MESSAGE }
    }
    return commonFailure(status, data, LOAD_FAILED_MESSAGE)
  } catch {
    return { ok: false, message: LOAD_CONNECTION_MESSAGE }
  }
}

// Grava uma nova versão. expectedVersion é a versão que o editor carregou (0 quando ainda não existe Summary).
export async function saveCampaignSummary(
  campaignId: string,
  payload: { content: string; expectedVersion: number },
): Promise<ApiResult<SaveSummaryResponse>> {
  const body = JSON.stringify(payload)
  if (utf8ByteLength(body) > SUMMARY_BODY_LIMIT_BYTES) return { ok: false, message: TOO_LARGE_MESSAGE }
  try {
    const { status, data } = await call(summaryUrl(campaignId), 'PUT', body)
    if (status === 200 || status === 201) {
      const summary = fieldOf(data, 'summary')
      const changed = fieldOf(data, 'changed')
      if (isSummary(summary) && typeof changed === 'boolean') return { ok: true, value: { summary, changed } }
      return { ok: false, message: UNEXPECTED_MESSAGE }
    }
    if (status === 409) {
      return { ok: false, conflict: true, currentVersion: serverCurrentVersion(data), message: CONFLICT_MESSAGE }
    }
    return commonFailure(status, data, SAVE_FAILED_MESSAGE)
  } catch {
    return { ok: false, message: SAVE_CONNECTION_MESSAGE }
  }
}

// Lista o histórico (metadados), da versão mais nova para a mais antiga.
export async function fetchCampaignSummaryRevisions(campaignId: string): Promise<ApiResult<RevisionInfo[]>> {
  try {
    const { status, data } = await call(`${summaryUrl(campaignId)}/revisions`, 'GET')
    if (status === 200) {
      const revisions = fieldOf(data, 'revisions')
      if (Array.isArray(revisions) && revisions.every(isRevisionInfo)) return { ok: true, value: revisions }
      return { ok: false, message: UNEXPECTED_MESSAGE }
    }
    return commonFailure(status, data, LOAD_FAILED_MESSAGE)
  } catch {
    return { ok: false, message: LOAD_CONNECTION_MESSAGE }
  }
}

// Lê uma versão específica, com o conteúdo completo. Não altera o Summary atual.
export async function fetchCampaignSummaryRevision(campaignId: string, version: number): Promise<ApiResult<RevisionDetail>> {
  try {
    const { status, data } = await call(`${summaryUrl(campaignId)}/revisions/${version}`, 'GET')
    if (status === 200) {
      const revision = fieldOf(data, 'revision')
      if (isRevisionDetail(revision)) return { ok: true, value: revision }
      return { ok: false, message: UNEXPECTED_MESSAGE }
    }
    if (status === 404) return { ok: false, message: REVISION_NOT_FOUND_MESSAGE }
    return commonFailure(status, data, LOAD_FAILED_MESSAGE)
  } catch {
    return { ok: false, message: LOAD_CONNECTION_MESSAGE }
  }
}

// Restaura uma versão antiga como uma NOVA versão. expectedVersion é a versão atual que o editor conhece.
export async function restoreCampaignSummary(
  campaignId: string,
  payload: { sourceVersion: number; expectedVersion: number },
): Promise<ApiResult<RestoreSummaryResponse>> {
  try {
    const { status, data } = await call(`${summaryUrl(campaignId)}/restore`, 'POST', JSON.stringify(payload))
    if (status === 200) {
      const summary = fieldOf(data, 'summary')
      const changed = fieldOf(data, 'changed')
      const restoredFromVersion = fieldOf(data, 'restoredFromVersion')
      if (isSummary(summary) && typeof changed === 'boolean' && typeof restoredFromVersion === 'number') {
        return { ok: true, value: { summary, changed, restoredFromVersion } }
      }
      return { ok: false, message: UNEXPECTED_MESSAGE }
    }
    if (status === 409) {
      return {
        ok: false,
        conflict: true,
        currentVersion: serverCurrentVersion(data),
        message: 'O resumo mudou desde que você abriu o histórico. Atualize o resumo e tente restaurar de novo.',
      }
    }
    if (status === 404) return { ok: false, message: RESTORE_NOT_FOUND_MESSAGE }
    return commonFailure(status, data, 'Ocorreu um erro ao restaurar a versão. Tente novamente.')
  } catch {
    return { ok: false, message: 'Não foi possível restaurar a versão. Verifique se o servidor local está disponível.' }
  }
}
