// Geometria do Tabletop: projeção isométrica 2:1, coordenadas das células e distâncias. Funções puras, sem DOM.
//
// Convenção (a mesma do backend, backend/src/tabletop/tabletopGrid.ts):
//   x = coluna (letra, A…), y = linha (número, 1…); A1 = (0,0) fica no canto de CIMA do mapa.
//   Na tela, x cresce para baixo-direita e y cresce para baixo-esquerda. Cada célula é um QUADRADO no espaço do mapa
//   (aparece como losango por causa da inclinação isométrica).

export const TILE_W = 64
export const TILE_H = 32

export const MIN_SIDE = 4
export const MAX_SIDE = 40

// 0 -> A, 25 -> Z, 26 -> AA…
export function columnLetters(x: number): string {
  let value = x
  let out = ''
  do {
    out = String.fromCharCode(65 + (value % 26)) + out
    value = Math.floor(value / 26) - 1
  } while (value >= 0)
  return out
}

export function cellLabel(x: number, y: number): string {
  return `${columnLetters(x)}${y + 1}`
}

export function parseCellLabel(label: string): { x: number; y: number } | null {
  const match = /^([A-Za-z]{1,2})([1-9][0-9]{0,2})$/.exec(label.trim())
  if (!match) return null
  let x = 0
  for (const letter of match[1].toUpperCase()) x = x * 26 + (letter.charCodeAt(0) - 64)
  return { x: x - 1, y: Number(match[2]) - 1 }
}

export function inBounds(x: number, y: number, cols: number, rows: number): boolean {
  return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < cols && y < rows
}

// Vértice de cima do losango da célula (x,y), em unidades do mapa.
export function cellOrigin(x: number, y: number): { px: number; py: number } {
  return { px: ((x - y) * TILE_W) / 2, py: ((x + y) * TILE_H) / 2 }
}

// Centro da célula (onde o token "pisa").
export function cellCenter(x: number, y: number): { cx: number; cy: number } {
  const { px, py } = cellOrigin(x, y)
  return { cx: px, cy: py + TILE_H / 2 }
}

// Os 4 vértices do losango, como texto de `points` do SVG. `lift` sobe a figura (para o topo de paredes e blocos).
export function diamondPoints(x: number, y: number, lift = 0): string {
  const { px, py } = cellOrigin(x, y)
  const top = py - lift
  return `${px},${top} ${px + TILE_W / 2},${top + TILE_H / 2} ${px},${top + TILE_H} ${px - TILE_W / 2},${top + TILE_H / 2}`
}

// Que célula está sob o ponto (sx, sy) do mapa? null fora do mapa.
export function cellAtPoint(sx: number, sy: number, cols: number, rows: number): { x: number; y: number } | null {
  const u = sx / (TILE_W / 2)
  const v = sy / (TILE_H / 2)
  const x = Math.floor((u + v) / 2)
  const y = Math.floor((v - u) / 2)
  return inBounds(x, y, cols, rows) ? { x, y } : null
}

// Retângulo que contém o mapa inteiro (com folga para paredes, árvores e rótulos).
export function mapBounds(cols: number, rows: number, pad = 56): { minX: number; minY: number; width: number; height: number } {
  const minX = -(rows * TILE_W) / 2 - pad
  const maxX = (cols * TILE_W) / 2 + pad
  const minY = -pad - 34
  const maxY = ((cols + rows) * TILE_H) / 2 + pad
  return { minX, minY, width: maxX - minX, height: maxY - minY }
}

// Distância em casas com diagonais (8 direções, cada passo conta 1).
export function distanceWithDiagonals(ax: number, ay: number, bx: number, by: number): number {
  return Math.max(Math.abs(ax - bx), Math.abs(ay - by))
}

// Distância em casas sem diagonais (4 direções).
export function distanceOrthogonal(ax: number, ay: number, bx: number, by: number): number {
  return Math.abs(ax - bx) + Math.abs(ay - by)
}

// Células ao alcance de `range` casas (com diagonais) a partir de (x,y), dentro do mapa, sem incluir a própria célula.
export function cellsInRange(x: number, y: number, range: number, cols: number, rows: number): Array<{ x: number; y: number }> {
  const out: Array<{ x: number; y: number }> = []
  const r = Math.max(0, Math.floor(range))
  for (let cy = Math.max(0, y - r); cy <= Math.min(rows - 1, y + r); cy += 1) {
    for (let cx = Math.max(0, x - r); cx <= Math.min(cols - 1, x + r); cx += 1) {
      if (cx === x && cy === y) continue
      out.push({ x: cx, y: cy })
    }
  }
  return out
}

// Ordem de desenho de trás para frente: células com (x+y) menor ficam atrás. Em empate, a de menor y primeiro.
export function drawOrder<T extends { x: number; y: number }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => a.x + a.y - (b.x + b.y) || a.y - b.y)
}
