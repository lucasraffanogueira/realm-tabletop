// Cliente das seções de Character Data. Não expõe detalhes técnicos: devolve apenas mensagens compreensíveis.

export interface CharacterDataSection {
  id: string
  campaignId: string
  title: string
  content: string
  sortOrder: number
  enabled: boolean
  version: number
  createdAt: string
  updatedAt: string
  // Hierarquia (migração 0011). Ausentes em bancos sem a migração: a seção é tratada como solta.
  folderId?: string | null
  folderEnabled?: boolean
}

export interface CharacterDataFolder {
  id: string
  campaignId: string
  title: string
  sortOrder: number
  enabled: boolean
  version: number
  createdAt: string
  updatedAt: string
}

export interface NewCharacterDataSectionPayload {
  title: string
  content: string
  sortOrder?: number
  enabled: boolean
  // Pasta onde criar a seção (ausente/null: solta).
  folderId?: string | null
}

export const SECTION_TITLE_MAX_LENGTH = 300
// Mesmo limite do backend para o corpo da requisição (5 MiB).
export const MAX_SECTION_BODY_BYTES = 5 * 1024 * 1024

const TIMEOUT_MS = 10000
const TOO_LARGE_MESSAGE = 'O conteúdo é grande demais para ser salvo (limite de 5 MiB). Reduza o texto e tente novamente.'

export type SectionsResult = { ok: true; sections: CharacterDataSection[] } | { ok: false; message: string }
// "conflict" é true somente quando o servidor responde 409 na edição (a seção mudou desde que o editor foi aberto).
export type SaveSectionResult = { ok: true; section: CharacterDataSection } | { ok: false; message: string; conflict?: boolean }

export function isCharacterDataSection(value: unknown): value is CharacterDataSection {
  if (typeof value !== 'object' || value === null) return false
  const s = value as Record<string, unknown>
  return (
    typeof s.id === 'string' &&
    typeof s.campaignId === 'string' &&
    typeof s.title === 'string' &&
    typeof s.content === 'string' &&
    typeof s.sortOrder === 'number' &&
    typeof s.enabled === 'boolean' &&
    typeof s.version === 'number' &&
    typeof s.createdAt === 'string' &&
    typeof s.updatedAt === 'string'
  )
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

function sectionsUrl(campaignId: string): string {
  return `/api/campaigns/${encodeURIComponent(campaignId)}/character-data-sections`
}

function serverMessage(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null
  const message = (data as { error?: unknown }).error
  return typeof message === 'string' ? message : null
}

// Consulta as seções de uma campanha. O sinal externo cancela a consulta quando ela deixa de ser necessária.
export async function fetchCharacterDataSections(campaignId: string, signal?: AbortSignal): Promise<SectionsResult> {
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal?.addEventListener('abort', abort)
  const timer = setTimeout(abort, TIMEOUT_MS)
  try {
    const response = await fetch(sectionsUrl(campaignId), {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
    if (response.status === 404) return { ok: false, message: 'Esta campanha não foi encontrada. Atualize a lista de campanhas.' }
    if (!response.ok) return { ok: false, message: 'Não foi possível carregar as seções. Tente novamente.' }
    const data: unknown = await response.json()
    const list = typeof data === 'object' && data !== null ? (data as { sections?: unknown }).sections : undefined
    if (!Array.isArray(list) || !list.every(isCharacterDataSection)) {
      return { ok: false, message: 'Resposta inesperada do servidor. Tente novamente.' }
    }
    return { ok: true, sections: list }
  } catch {
    return { ok: false, message: 'Não foi possível conectar ao servidor local. Verifique se ele está disponível.' }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

// Cria uma seção. O ID, a versão e as datas são gerados pelo servidor.
export async function createCharacterDataSection(
  campaignId: string,
  payload: NewCharacterDataSectionPayload,
): Promise<SaveSectionResult> {
  if (utf8ByteLength(JSON.stringify(payload)) > MAX_SECTION_BODY_BYTES) {
    return { ok: false, message: TOO_LARGE_MESSAGE }
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const response = await fetch(sectionsUrl(campaignId), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
    const data: unknown = await response.json().catch(() => null)

    if (response.status === 201) {
      const section = typeof data === 'object' && data !== null ? (data as { section?: unknown }).section : undefined
      if (isCharacterDataSection(section)) return { ok: true, section }
      return { ok: false, message: 'Resposta inesperada do servidor. Verifique se a seção foi salva antes de tentar de novo.' }
    }
    if (response.status === 400) {
      return { ok: false, message: serverMessage(data) ?? 'Os dados da seção são inválidos. Revise o formulário.' }
    }
    if (response.status === 404) {
      return { ok: false, message: 'Esta campanha não foi encontrada. Atualize a lista de campanhas.' }
    }
    if (response.status === 413) {
      return { ok: false, message: TOO_LARGE_MESSAGE }
    }
    if (response.status === 503) {
      return { ok: false, message: 'O banco de dados não está disponível. Tente novamente em instantes.' }
    }
    return { ok: false, message: 'Ocorreu um erro ao salvar a seção. Tente novamente.' }
  } catch {
    return { ok: false, message: 'Não foi possível salvar a seção. Verifique se o servidor local está disponível e tente novamente.' }
  } finally {
    clearTimeout(timer)
  }
}

export interface UpdateCharacterDataSectionPayload {
  // Versão que o editor carregou. O servidor compara com a versão atual antes de gravar.
  version: number
  title?: string
  content?: string
  sortOrder?: number
  enabled?: boolean
  // Mover para uma pasta (id) ou para fora de qualquer pasta (null). Ausente: não mexe.
  folderId?: string | null
}

// Edita somente os campos enviados; os demais permanecem como estão. Se a seção mudou desde que o editor foi aberto,
// o servidor responde 409 e não altera nada (resultado com conflict: true).
export async function updateCharacterDataSection(
  campaignId: string,
  sectionId: string,
  payload: UpdateCharacterDataSectionPayload,
): Promise<SaveSectionResult> {
  if (utf8ByteLength(JSON.stringify(payload)) > MAX_SECTION_BODY_BYTES) {
    return { ok: false, message: TOO_LARGE_MESSAGE }
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const response = await fetch(`${sectionsUrl(campaignId)}/${encodeURIComponent(sectionId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
    const data: unknown = await response.json().catch(() => null)

    if (response.status === 200) {
      const section = typeof data === 'object' && data !== null ? (data as { section?: unknown }).section : undefined
      if (isCharacterDataSection(section)) return { ok: true, section }
      return { ok: false, message: 'Resposta inesperada do servidor. Atualize a lista para conferir o que foi salvo.' }
    }
    if (response.status === 409) {
      return { ok: false, conflict: true, message: 'Esta seção foi modificada desde que o editor foi aberto.' }
    }
    if (response.status === 400) {
      return { ok: false, message: serverMessage(data) ?? 'Os dados da seção são inválidos. Revise o formulário.' }
    }
    if (response.status === 404) {
      return {
        ok: false,
        message: 'Esta seção não foi encontrada nesta campanha. Ela pode ter sido excluída. Atualize a lista.',
      }
    }
    if (response.status === 413) {
      return { ok: false, message: TOO_LARGE_MESSAGE }
    }
    if (response.status === 503) {
      return { ok: false, message: 'O banco de dados não está disponível. Tente novamente em instantes.' }
    }
    return { ok: false, message: 'Ocorreu um erro ao salvar a seção. Tente novamente.' }
  } catch {
    return {
      ok: false,
      message: 'Não foi possível confirmar o salvamento. Verifique se o servidor local está disponível e tente novamente.',
    }
  } finally {
    clearTimeout(timer)
  }
}

export type DeleteSectionResult = { ok: true } | { ok: false; message: string }

// Exclui uma seção pelo ID único. Nunca usa o título nem a posição na lista.
export async function deleteCharacterDataSection(campaignId: string, sectionId: string): Promise<DeleteSectionResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const response = await fetch(`${sectionsUrl(campaignId)}/${encodeURIComponent(sectionId)}`, {
      method: 'DELETE',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
    if (response.status === 204) return { ok: true }
    if (response.status === 400) {
      return { ok: false, message: 'Não foi possível identificar esta seção. Atualize a lista e tente novamente.' }
    }
    if (response.status === 404) {
      return { ok: false, message: 'Esta seção não foi encontrada nesta campanha. Ela pode já ter sido excluída. Atualize a lista.' }
    }
    if (response.status === 503) {
      return { ok: false, message: 'O banco de dados não está disponível. Tente novamente em instantes.' }
    }
    return { ok: false, message: 'Ocorreu um erro ao excluir a seção. Tente novamente.' }
  } catch {
    return { ok: false, message: 'Não foi possível excluir a seção. Verifique se o servidor local está disponível e tente novamente.' }
  } finally {
    clearTimeout(timer)
  }
}
// ---------------------------------------------------------------- Pastas (migração 0011)

export type FolderApiResult<T> = { ok: true; value: T } | { ok: false; message: string; conflict?: boolean }

const FOLDER_NETWORK = 'Não foi possível falar com o servidor local. Nada foi alterado.'

function foldersUrl(campaignId: string): string {
  return `/api/campaigns/${encodeURIComponent(campaignId)}/character-data-folders`
}

export function isCharacterDataFolder(value: unknown): value is CharacterDataFolder {
  if (typeof value !== 'object' || value === null) return false
  const f = value as Record<string, unknown>
  return typeof f.id === 'string' && typeof f.title === 'string' && typeof f.sortOrder === 'number' && typeof f.enabled === 'boolean' && typeof f.version === 'number' && typeof f.createdAt === 'string'
}

async function folderCall<T>(method: string, url: string, body: unknown, pick: (data: unknown) => T | null): Promise<FolderApiResult<T>> {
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
    if (response.ok) {
      const value = pick(data)
      return value === null ? { ok: false, message: 'Resposta inesperada do servidor. Recarregue para conferir.' } : { ok: true, value }
    }
    return { ok: false, conflict: response.status === 409, message: serverMessage(data) ?? 'Não foi possível concluir a operação. Nada foi alterado.' }
  } catch {
    return { ok: false, message: FOLDER_NETWORK }
  } finally {
    clearTimeout(timer)
  }
}

// Lista as pastas. Falha (inclusive banco sem a migração) devolve lista vazia: as seções continuam visíveis, soltas.
export async function fetchCharacterDataFolders(campaignId: string, signal?: AbortSignal): Promise<CharacterDataFolder[]> {
  try {
    const response = await fetch(foldersUrl(campaignId), { headers: { Accept: 'application/json' }, signal })
    if (!response.ok) return []
    const data: unknown = await response.json()
    const list = typeof data === 'object' && data !== null ? (data as { folders?: unknown }).folders : undefined
    return Array.isArray(list) && list.every(isCharacterDataFolder) ? list : []
  } catch {
    return []
  }
}

const pickFolder = (data: unknown): CharacterDataFolder | null => {
  const folder = typeof data === 'object' && data !== null ? (data as { folder?: unknown }).folder : undefined
  return isCharacterDataFolder(folder) ? folder : null
}

export const createCharacterDataFolder = (campaignId: string, title: string) => folderCall('POST', foldersUrl(campaignId), { title }, pickFolder)

export const updateCharacterDataFolder = (campaignId: string, folderId: string, payload: { version: number; title?: string; enabled?: boolean }) =>
  folderCall('PATCH', `${foldersUrl(campaignId)}/${encodeURIComponent(folderId)}`, payload, pickFolder)

// keep: as seções ficam soltas. delete: as seções da pasta são excluídas junto.
export const deleteCharacterDataFolder = (campaignId: string, folderId: string, sections: 'keep' | 'delete') =>
  folderCall('DELETE', `${foldersUrl(campaignId)}/${encodeURIComponent(folderId)}?sections=${sections}`, undefined, (data) =>
    typeof data === 'object' && data !== null && typeof (data as { sectionsAffected?: unknown }).sectionsAffected === 'number' ? { sectionsAffected: (data as { sectionsAffected: number }).sectionsAffected } : null,
  )

export const saveCharacterDataOrder = (campaignId: string, order: { folders: string[]; groups: Array<{ folderId: string | null; sectionIds: string[] }> }) =>
  folderCall('PUT', `/api/campaigns/${encodeURIComponent(campaignId)}/character-data-order`, order, (data) => (typeof data === 'object' && data !== null && (data as { ok?: unknown }).ok === true ? true : null))
