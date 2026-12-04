// Cliente das pastas dos GM Guides (COMANDO 079, item 5). Só organização: nenhum conteúdo de guia passa por aqui.
export interface GuideFolder {
  id: string
  name: string
  collapsed: boolean
}

export interface GuideFolderState {
  folders: GuideFolder[]
  assignments: Record<string, string>
}

export type FolderApiResult<T> = { ok: true; value: T } | { ok: false; message: string }

export const FOLDER_NAME_LIMIT = 80

const NETWORK_MESSAGE = 'Não foi possível falar com o servidor local.'

async function call<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<FolderApiResult<T>> {
  try {
    const response = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? { Accept: 'application/json' } : { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const data: unknown = await response.json().catch(() => null)
    if (!response.ok) {
      const message = typeof data === 'object' && data !== null && typeof (data as { error?: unknown }).error === 'string' ? (data as { error: string }).error : 'Não foi possível concluir a operação.'
      return { ok: false, message }
    }
    return { ok: true, value: data as T }
  } catch {
    return { ok: false, message: NETWORK_MESSAGE }
  }
}

const base = (campaignId: string) => `/campaigns/${encodeURIComponent(campaignId)}/gm-guides`

export const fetchGuideFolders = (campaignId: string) => call<GuideFolderState>('GET', `${base(campaignId)}/folders`)

export const createGuideFolder = (campaignId: string, name: string) => call<{ folder: GuideFolder }>('POST', `${base(campaignId)}/folders`, { name })

export const setGuideFolderCollapsed = (campaignId: string, folderId: string, collapsed: boolean) =>
  call<{ folder: GuideFolder }>('PUT', `${base(campaignId)}/folders/${encodeURIComponent(folderId)}/collapsed`, { collapsed })

export const deleteGuideFolder = (campaignId: string, folderId: string) =>
  call<{ movedGuides: number; state: GuideFolderState }>('DELETE', `${base(campaignId)}/folders/${encodeURIComponent(folderId)}`)

export const assignGuideFolder = (campaignId: string, guideId: string, folderId: string | null) =>
  call<GuideFolderState>('PUT', `${base(campaignId)}/${encodeURIComponent(guideId)}/folder`, { folderId })
