// Linha de visão e cobertura (Fase 3). Funções puras.
// Regra: a visão entre duas células é desobstruída quando NENHUMA célula intermediária bloqueia a visão e nenhuma é
// mais alta que as duas pontas, nos DOIS sentidos (A vê B e B vê A). Assim o resultado não depende de quem olha primeiro.
// Tokens não bloqueiam visão. Cobertura: a maior cobertura entre as células intermediárias (quando a visão passa).

import { cellKey, COVER_RANK, type CoverLevel, type GridCell, TERRAIN_LABEL } from './terrain.js'

export interface Cell2 {
  x: number
  y: number
}

// Bresenham com as duas pontas incluídas. Determinístico.
export function linePath(x0: number, y0: number, x1: number, y1: number): Cell2[] {
  const out: Cell2[] = []
  let x = x0
  let y = y0
  const dx = Math.abs(x1 - x0)
  const dy = -Math.abs(y1 - y0)
  const sx = x0 < x1 ? 1 : -1
  const sy = y0 < y1 ? 1 : -1
  let err = dx + dy
  for (let guard = 0; guard < 10000; guard += 1) {
    out.push({ x, y })
    if (x === x1 && y === y1) break
    const e2 = 2 * err
    if (e2 >= dy) {
      err += dy
      x += sx
    }
    if (e2 <= dx) {
      err += dx
      y += sy
    }
  }
  return out
}

export interface OneWaySight {
  clear: boolean
  // Primeira célula que bloqueia (e o motivo), quando não há visão.
  blockedBy: { x: number; y: number; reason: string } | null
  cover: CoverLevel
  coverCells: Cell2[]
}

function oneWay(cells: ReadonlyMap<string, GridCell>, from: Cell2, to: Cell2): OneWaySight {
  const line = linePath(from.x, from.y, to.x, to.y)
  const endpointElevation = Math.max(cells.get(cellKey(from.x, from.y))?.elevation ?? 0, cells.get(cellKey(to.x, to.y))?.elevation ?? 0)
  let cover: CoverLevel = 'none'
  const coverCells: Cell2[] = []
  for (const point of line.slice(1, -1)) {
    const cell = cells.get(cellKey(point.x, point.y))
    if (!cell) continue
    if (cell.blocksSight) {
      return { clear: false, blockedBy: { x: point.x, y: point.y, reason: `${TERRAIN_LABEL[cell.terrain].toLowerCase()} bloqueia a visão` }, cover, coverCells }
    }
    if (cell.elevation > endpointElevation) {
      return { clear: false, blockedBy: { x: point.x, y: point.y, reason: 'terreno mais alto bloqueia a visão' }, cover, coverCells }
    }
    if (cell.cover !== 'none') {
      coverCells.push(point)
      if (COVER_RANK[cell.cover] > COVER_RANK[cover]) cover = cell.cover
    }
  }
  return { clear: true, blockedBy: null, cover, coverCells }
}

export interface Sight {
  clear: boolean
  blockedBy: { x: number; y: number; reason: string } | null
  // Maior cobertura entre os dois sentidos.
  cover: CoverLevel
  coverCells: Cell2[]
}

export function sight(cells: ReadonlyMap<string, GridCell>, a: Cell2, b: Cell2): Sight {
  if (a.x === b.x && a.y === b.y) return { clear: true, blockedBy: null, cover: 'none', coverCells: [] }
  const ab = oneWay(cells, a, b)
  const ba = oneWay(cells, b, a)
  const blocked = !ab.clear ? ab.blockedBy : !ba.clear ? ba.blockedBy : null
  const cover = COVER_RANK[ab.cover] >= COVER_RANK[ba.cover] ? ab.cover : ba.cover
  const seen = new Set<string>()
  const coverCells: Cell2[] = []
  for (const point of [...ab.coverCells, ...ba.coverCells]) {
    const key = cellKey(point.x, point.y)
    if (!seen.has(key)) {
      seen.add(key)
      coverCells.push(point)
    }
  }
  return { clear: ab.clear && ba.clear, blockedBy: blocked, cover, coverCells }
}
