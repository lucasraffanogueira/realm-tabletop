// Estrutura hierárquica da Character Data: pastas (com suas seções) e seções soltas. Funções puras, sem rede.
import type { CharacterDataFolder, CharacterDataSection } from '../api/characterDataApi'

export interface FolderNode {
  folder: CharacterDataFolder
  sections: CharacterDataSection[]
}

export interface Layout {
  folders: FolderNode[]
  loose: CharacterDataSection[]
}

const bySort = <T extends { sortOrder: number; createdAt: string; id: string }>(a: T, b: T) =>
  a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)

// Monta a árvore. Seção que aponta para pasta inexistente aparece solta (nada some da tela).
export function buildLayout(folders: CharacterDataFolder[], sections: CharacterDataSection[]): Layout {
  const nodes = [...folders].sort(bySort).map((folder) => ({ folder, sections: [] as CharacterDataSection[] }))
  const byId = new Map(nodes.map((node) => [node.folder.id, node]))
  const loose: CharacterDataSection[] = []
  for (const section of [...sections].sort(bySort)) {
    const node = section.folderId ? byId.get(section.folderId) : undefined
    if (node) node.sections.push(section)
    else loose.push(section)
  }
  return { folders: nodes, loose }
}

// Move uma seção para uma pasta (ou para fora, com null), na posição indicada (index no destino, já sem a própria seção).
export function moveSection(layout: Layout, sectionId: string, targetFolderId: string | null, index: number): Layout {
  let moved: CharacterDataSection | undefined
  const strip = (list: CharacterDataSection[]) =>
    list.filter((item) => {
      if (item.id === sectionId) {
        moved = item
        return false
      }
      return true
    })
  const folders = layout.folders.map((node) => ({ folder: node.folder, sections: strip(node.sections) }))
  const loose = strip(layout.loose)
  if (!moved) return layout
  const target = targetFolderId === null ? loose : folders.find((node) => node.folder.id === targetFolderId)?.sections
  if (!target) return layout
  const at = Math.max(0, Math.min(index, target.length))
  target.splice(at, 0, { ...moved, folderId: targetFolderId })
  return { folders, loose }
}

// Sobe (-1) ou desce (+1) uma seção dentro do próprio grupo.
export function shiftSection(layout: Layout, sectionId: string, delta: -1 | 1): Layout {
  const group = locateSection(layout, sectionId)
  if (!group) return layout
  const position = group.list.findIndex((item) => item.id === sectionId)
  const next = position + delta
  if (next < 0 || next >= group.list.length) return layout
  return moveSection(layout, sectionId, group.folderId, next)
}

export function shiftFolder(layout: Layout, folderId: string, delta: -1 | 1): Layout {
  const position = layout.folders.findIndex((node) => node.folder.id === folderId)
  const next = position + delta
  if (position < 0 || next < 0 || next >= layout.folders.length) return layout
  const folders = [...layout.folders]
  const [node] = folders.splice(position, 1)
  folders.splice(next, 0, node)
  return { folders, loose: layout.loose }
}

export function moveFolderBefore(layout: Layout, folderId: string, beforeFolderId: string | null): Layout {
  const position = layout.folders.findIndex((node) => node.folder.id === folderId)
  if (position < 0 || folderId === beforeFolderId) return layout
  const folders = [...layout.folders]
  const [node] = folders.splice(position, 1)
  const at = beforeFolderId === null ? folders.length : folders.findIndex((item) => item.folder.id === beforeFolderId)
  folders.splice(at < 0 ? folders.length : at, 0, node)
  return { folders, loose: layout.loose }
}

export function locateSection(layout: Layout, sectionId: string): { folderId: string | null; list: CharacterDataSection[] } | null {
  for (const node of layout.folders) if (node.sections.some((item) => item.id === sectionId)) return { folderId: node.folder.id, list: node.sections }
  if (layout.loose.some((item) => item.id === sectionId)) return { folderId: null, list: layout.loose }
  return null
}

// Corpo do PUT de ordem: todas as pastas e todos os grupos (inclusive pastas vazias e as soltas).
export function layoutToOrder(layout: Layout): { folders: string[]; groups: Array<{ folderId: string | null; sectionIds: string[] }> } {
  return {
    folders: layout.folders.map((node) => node.folder.id),
    groups: [
      ...layout.folders.map((node) => ({ folderId: node.folder.id as string | null, sectionIds: node.sections.map((s) => s.id) })),
      { folderId: null, sectionIds: layout.loose.map((s) => s.id) },
    ],
  }
}

export function normalizeSearch(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}

// Busca por título e conteúdo (sem acento, sem diferença de caixa). Pasta aparece se o nome bate ou se alguma seção bate.
export function filterLayout(layout: Layout, query: string): Layout {
  const q = normalizeSearch(query)
  if (q === '') return layout
  const matches = (section: CharacterDataSection) => normalizeSearch(section.title).includes(q) || normalizeSearch(section.content).includes(q)
  const folders: FolderNode[] = []
  for (const node of layout.folders) {
    const folderHit = normalizeSearch(node.folder.title).includes(q)
    const sections = folderHit ? node.sections : node.sections.filter(matches)
    if (folderHit || sections.length > 0) folders.push({ folder: node.folder, sections })
  }
  return { folders, loose: layout.loose.filter(matches) }
}

export function countSections(layout: Layout): number {
  return layout.loose.length + layout.folders.reduce((total, node) => total + node.sections.length, 0)
}
