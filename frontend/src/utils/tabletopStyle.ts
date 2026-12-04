// Aparência do terreno (Fase 3). SÓ DESENHO: cor e altura saem do tipo que o servidor informa. Nenhuma regra de
// movimento ou visão mora aqui: quem decide é o servidor (backend/src/tabletop/terrain.ts). Trocar uma cor não muda
// nenhum comportamento.
import type { CoverLevel, GridCell, TerrainType } from '../api/tabletopApi'

export interface TerrainStyle {
  // Cores do chão (três variações para não ficar repetitivo; a variação vem do servidor).
  floor: [string, string, string]
  // Altura desenhada (px) de objetos sobre o chão. 0 = chão plano.
  height: number
  // Cor das faces laterais de objetos altos.
  side: string
}

export const TERRAIN_STYLE: Record<TerrainType, TerrainStyle> = {
  normal: { floor: ['#3b5a3a', '#3f6140', '#37553a'], height: 0, side: '#2d4a2d' },
  difficult: { floor: ['#5a5a34', '#5e5f38', '#555633'], height: 0, side: '#44442a' },
  wall: { floor: ['#4a4f55', '#454a50', '#4d5258'], height: 26, side: '#3a3f44' },
  water: { floor: ['#2f5b7a', '#2c5470', '#335f80'], height: 0, side: '#22435c' },
  tree: { floor: ['#3b5a3a', '#3f6140', '#37553a'], height: 30, side: '#2a4a2a' },
  obstacle: { floor: ['#5d5a52', '#625e55', '#58554d'], height: 14, side: '#44413a' },
}

// Altura extra por elevação (cada nível sobe o chão). Só desenho.
export const ELEVATION_PX = 12

// Elemento estruturado reconhecido pelo rótulo da casa (sem acento e sem caixa). Rótulo livre: null (casa comum).
export type StructureKind = 'door' | 'stairs' | 'bar' | 'table' | 'window' | 'decor'
export function structureOf(label: string): StructureKind | null {
  const text = label
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
  if (text.startsWith('porta')) return 'door'
  if (text.startsWith('escada')) return 'stairs'
  if (text.startsWith('balcao')) return 'bar'
  if (text.startsWith('mesa')) return 'table'
  if (text.startsWith('janela')) return 'window'
  if (text.startsWith('decoracao')) return 'decor'
  return null
}

export function floorColor(cell: Pick<GridCell, 'terrain' | 'variant'>): string {
  // Índice sempre entre 0 e 2, mesmo que a variação chegue negativa: uma cor indefinida derrubava o mapa inteiro.
  const index = ((cell.variant % 3) + 3) % 3
  return TERRAIN_STYLE[cell.terrain].floor[index]
}

export function objectHeight(cell: Pick<GridCell, 'terrain' | 'elevation'>): number {
  return TERRAIN_STYLE[cell.terrain].height + cell.elevation * ELEVATION_PX
}

// Cor de destaque de cobertura (contorno sobre a célula que dá cobertura).
export const COVER_OUTLINE: Record<CoverLevel, string> = {
  none: 'transparent',
  half: '#e0b25a',
  three_quarters: '#f2994a',
  full: '#f28b82',
}

export function shade(hex: string, factor: number): string {
  const value = hex.replace('#', '')
  const channel = (index: number) => Math.max(0, Math.min(255, Math.round(parseInt(value.slice(index, index + 2), 16) * factor)))
  return `rgb(${channel(0)}, ${channel(2)}, ${channel(4)})`
}
