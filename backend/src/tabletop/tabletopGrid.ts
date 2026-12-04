// Grade do Tabletop: funções puras (sem banco, sem HTTP). Servem à validação, ao resumo para a IA e aos testes.
//
// Convenção de coordenadas (a mesma do frontend):
//   x = coluna (0 é a primeira, letra A), y = linha (0 é a primeira, número 1). A célula (0,0) chama-se "A1".
//   Colunas passam de Z para AA, AB… (o mapa tem no máximo 40 colunas: até "AN").
//   No mapa isométrico, x cresce para baixo-direita e y cresce para baixo-esquerda; A1 fica no canto de cima.

import type { GridCell } from './terrain.js'
import type { DiagonalRule } from './movement.js'
import { tacticalLines } from './tactical.js'

export const TABLETOP_MIN_SIDE = 4
export const TABLETOP_MAX_SIDE = 40
export const TABLETOP_DEFAULT_COLS = 16
export const TABLETOP_DEFAULT_ROWS = 12
export const TABLETOP_MAX_TOKENS = 100

// Mapas locais prontos (o desenho de cada um fica no frontend; aqui só o que é válido guardar).
export const TABLETOP_PRESETS = ['campo', 'masmorra', 'vazio'] as const
export type TabletopPreset = (typeof TABLETOP_PRESETS)[number]
export const TABLETOP_DEFAULT_PRESET: TabletopPreset = 'campo'

export const TOKEN_KINDS = ['player', 'npc', 'enemy', 'marker'] as const
export type TokenKind = (typeof TOKEN_KINDS)[number]

export const KIND_LABEL: Record<TokenKind, string> = {
  player: 'Jogador',
  npc: 'NPC',
  enemy: 'Inimigo',
  marker: 'Marcador',
}

export function isPreset(value: unknown): value is TabletopPreset {
  return typeof value === 'string' && (TABLETOP_PRESETS as readonly string[]).includes(value)
}

export function isTokenKind(value: unknown): value is TokenKind {
  return typeof value === 'string' && (TOKEN_KINDS as readonly string[]).includes(value)
}

// 0 -> A, 25 -> Z, 26 -> AA, 27 -> AB…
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

// "C4" -> { x: 2, y: 3 }. Aceita minúsculas. Retorna null se não for uma célula bem formada.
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

// Distância em casas com diagonais (8 direções, cada passo conta 1).
export function distanceWithDiagonals(ax: number, ay: number, bx: number, by: number): number {
  return Math.max(Math.abs(ax - bx), Math.abs(ay - by))
}

// Distância em casas sem diagonais (só 4 direções).
export function distanceOrthogonal(ax: number, ay: number, bx: number, by: number): number {
  return Math.abs(ax - bx) + Math.abs(ay - by)
}

// Primeira célula livre, em espiral a partir do centro do mapa (para criar token sem posição).
export function firstFreeCell(cols: number, rows: number, occupied: ReadonlySet<string>): { x: number; y: number } | null {
  const cx = Math.floor((cols - 1) / 2)
  const cy = Math.floor((rows - 1) / 2)
  const cells: Array<{ x: number; y: number; d: number }> = []
  for (let y = 0; y < rows; y += 1) for (let x = 0; x < cols; x += 1) cells.push({ x, y, d: distanceWithDiagonals(x, y, cx, cy) })
  cells.sort((a, b) => a.d - b.d || a.y - b.y || a.x - b.x)
  const found = cells.find((cell) => !occupied.has(`${cell.x},${cell.y}`))
  return found ? { x: found.x, y: found.y } : null
}

export interface SummaryToken {
  id: string
  name: string
  kind: TokenKind
  x: number
  y: number
}

export interface TabletopSummary {
  map: { title: string; preset: string; cols: number; rows: number; firstCell: string; lastCell: string; cellCount: number }
  legend: string
  tokens: Array<SummaryToken & { cell: string; kindLabel: string }>
  // Distâncias entre cada par de tokens (só quando há poucos tokens, para não crescer sem limite).
  distances: Array<{ from: string; to: string; withDiagonals: number; orthogonal: number }>
  // Texto pronto para a IA/narrador ler (não é enviado a nenhum modelo nesta fase).
  text: string
}

const MAX_TOKENS_FOR_DISTANCES = 12

// Resumo estruturado do estado do mapa, pensado para a IA no futuro: posições, distâncias e uma legenda das coordenadas.
export function summarizeTabletop(map: { title: string; preset: string; cols: number; rows: number }, tokens: readonly SummaryToken[], tactical?: { cells: readonly GridCell[]; rule: DiagonalRule }): TabletopSummary {
  const firstCell = cellLabel(0, 0)
  const lastCell = cellLabel(map.cols - 1, map.rows - 1)
  const legend = `Células nomeadas por coluna (letra) e linha (número): ${firstCell} é o canto de trás; ${lastCell} é o canto da frente. Cada casa é um quadrado; um passo em qualquer das 8 direções conta 1 casa.`
  const listed = tokens.map((token) => ({ ...token, cell: cellLabel(token.x, token.y), kindLabel: KIND_LABEL[token.kind] }))
  const distances: TabletopSummary['distances'] = []
  if (listed.length <= MAX_TOKENS_FOR_DISTANCES) {
    for (let i = 0; i < listed.length; i += 1) {
      for (let j = i + 1; j < listed.length; j += 1) {
        const a = listed[i]
        const b = listed[j]
        distances.push({ from: a.name, to: b.name, withDiagonals: distanceWithDiagonals(a.x, a.y, b.x, b.y), orthogonal: distanceOrthogonal(a.x, a.y, b.x, b.y) })
      }
    }
  }
  const lines = [`Mapa "${map.title}" (${map.cols}×${map.rows} casas, de ${firstCell} a ${lastCell}).`, legend]
  if (listed.length === 0) lines.push('Nenhum token no mapa.')
  else lines.push(`Posições: ${listed.map((t) => `${t.name} (${t.kindLabel}) em ${t.cell}`).join('; ')}.`)
  if (distances.length > 0) lines.push(`Distâncias (casas, com diagonais): ${distances.map((d) => `${d.from}–${d.to} ${d.withDiagonals}`).join('; ')}.`)
  if (tactical) lines.push(...tacticalLines(tactical.cells, tactical.rule, listed.map((t) => ({ id: t.id, name: t.name, x: t.x, y: t.y }))))
  return { map: { title: map.title, preset: map.preset, cols: map.cols, rows: map.rows, firstCell, lastCell, cellCount: map.cols * map.rows }, legend, tokens: listed, distances, text: lines.join('\n') }
}
