// Pastas dos GM Guides (COMANDO 079, item 5). Só ORGANIZAÇÃO: não altera conteúdo, ativação nem contexto do narrador.
// Fica em %APPDATA%\RealmTabletop\organization\gm-guide-folders-<campanha>.json (sem migração no banco).
// Pastas e atribuições são guardadas por id de guia; um guia apagado deixa uma atribuição órfã, que é ignorada.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const FOLDER_NAME_MAX_CHARACTERS = 80
export const FOLDER_LIMIT = 100
const CAMPAIGN_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface GuideFolder {
  id: string
  name: string
  collapsed: boolean
}

export interface GuideFolderState {
  folders: GuideFolder[]
  // guideId -> folderId. Guia sem entrada fica na raiz.
  assignments: Record<string, string>
}

export type FolderResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string }

function emptyState(): GuideFolderState {
  return { folders: [], assignments: {} }
}

function normalizeState(raw: unknown): GuideFolderState {
  if (typeof raw !== 'object' || raw === null) return emptyState()
  const data = raw as Partial<GuideFolderState>
  const folders = Array.isArray(data.folders)
    ? data.folders
        .filter((f): f is GuideFolder => typeof f === 'object' && f !== null && typeof f.id === 'string' && typeof f.name === 'string')
        .map((f) => ({ id: f.id, name: f.name.slice(0, FOLDER_NAME_MAX_CHARACTERS), collapsed: f.collapsed === true }))
    : []
  const ids = new Set(folders.map((f) => f.id))
  const assignments: Record<string, string> = {}
  for (const [guideId, folderId] of Object.entries(data.assignments ?? {})) {
    if (typeof folderId === 'string' && ids.has(folderId)) assignments[guideId] = folderId
  }
  return { folders, assignments }
}

export class GuideFolderStore {
  // Diretório null = somente memória (testes).
  private readonly memory = new Map<string, GuideFolderState>()

  constructor(private readonly directory: string | null) {}

  private key(campaignId: string): string {
    if (!CAMPAIGN_ID_PATTERN.test(campaignId)) throw new Error('identificador de campanha inválido')
    return campaignId.toLowerCase()
  }

  read(campaignId: string): GuideFolderState {
    const id = this.key(campaignId)
    if (this.directory === null) return structuredClone(this.memory.get(id) ?? emptyState())
    const path = join(this.directory, `gm-guide-folders-${id}.json`)
    if (!existsSync(path)) return emptyState()
    try {
      return normalizeState(JSON.parse(readFileSync(path, 'utf8')))
    } catch {
      // Arquivo ilegível: não é sobrescrito por um estado vazio; a leitura cai no padrão sem apagar nada.
      return emptyState()
    }
  }

  private write(campaignId: string, state: GuideFolderState): void {
    const id = this.key(campaignId)
    if (this.directory === null) {
      this.memory.set(id, structuredClone(state))
      return
    }
    mkdirSync(this.directory, { recursive: true })
    const path = join(this.directory, `gm-guide-folders-${id}.json`)
    const temp = `${path}.tmp-${process.pid}`
    writeFileSync(temp, JSON.stringify(state, null, 2), 'utf8')
    renameSync(temp, path)
  }

  createFolder(campaignId: string, name: string): FolderResult<GuideFolder> {
    const trimmed = name.trim()
    if (trimmed.length === 0 || trimmed.length > FOLDER_NAME_MAX_CHARACTERS) return { ok: false, status: 400, error: `Informe o nome da pasta (até ${FOLDER_NAME_MAX_CHARACTERS} caracteres).` }
    const state = this.read(campaignId)
    if (state.folders.length >= FOLDER_LIMIT) return { ok: false, status: 409, error: `Limite de ${FOLDER_LIMIT} pastas atingido.` }
    if (state.folders.some((f) => f.name.toLowerCase() === trimmed.toLowerCase())) return { ok: false, status: 409, error: 'Já existe uma pasta com esse nome.' }
    const folder: GuideFolder = { id: randomUUID(), name: trimmed, collapsed: false }
    state.folders.push(folder)
    this.write(campaignId, state)
    return { ok: true, value: folder }
  }

  setCollapsed(campaignId: string, folderId: string, collapsed: boolean): FolderResult<GuideFolder> {
    const state = this.read(campaignId)
    const folder = state.folders.find((f) => f.id === folderId)
    if (!folder) return { ok: false, status: 404, error: 'Pasta não encontrada.' }
    folder.collapsed = collapsed
    this.write(campaignId, state)
    return { ok: true, value: folder }
  }

  // Apagar uma pasta NÃO apaga guias: eles voltam para a raiz.
  deleteFolder(campaignId: string, folderId: string): FolderResult<{ movedGuides: number }> {
    const state = this.read(campaignId)
    if (!state.folders.some((f) => f.id === folderId)) return { ok: false, status: 404, error: 'Pasta não encontrada.' }
    state.folders = state.folders.filter((f) => f.id !== folderId)
    let moved = 0
    for (const [guideId, assigned] of Object.entries(state.assignments)) {
      if (assigned === folderId) {
        delete state.assignments[guideId]
        moved += 1
      }
    }
    this.write(campaignId, state)
    return { ok: true, value: { movedGuides: moved } }
  }

  // Move um guia para uma pasta (ou para a raiz, com folderId null).
  assign(campaignId: string, guideId: string, folderId: string | null): FolderResult<GuideFolderState> {
    const state = this.read(campaignId)
    if (folderId !== null && !state.folders.some((f) => f.id === folderId)) return { ok: false, status: 404, error: 'Pasta não encontrada.' }
    if (folderId === null) delete state.assignments[guideId]
    else state.assignments[guideId] = folderId
    this.write(campaignId, state)
    return { ok: true, value: state }
  }
}
