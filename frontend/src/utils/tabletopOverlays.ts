// Tradução das respostas do servidor (rota, alcance e linha de visão) em formas para desenhar no mapa.
// Só converte: nenhuma regra de movimento ou visão é calculada aqui. Quem decide é o backend.
import type { LosInfo, ReachInfo, RouteInfo } from '../api/tabletopApi'
import { parseCellLabel } from './tabletopGeometry.ts'

export interface Cell {
  x: number
  y: number
}

export interface RouteOverlay {
  origin: Cell
  // Passos do caminho, em ordem, sem a origem. `cost` é o custo acumulado daquela casa? Não: é o custo do passo.
  steps: Array<Cell & { cost: number }>
  // Verdadeiro quando o servidor aceita o caminho para este token (existe e cabe no deslocamento).
  valid: boolean
}

export interface LosOverlay {
  from: Cell
  to: Cell
  clear: boolean
  // Casa que bloqueia a visão (null quando a visão está livre).
  blocked: Cell | null
  // Casas intermediárias que dão cobertura.
  coverCells: Cell[]
}

export const cellKey = (cell: Cell): string => `${cell.x},${cell.y}`

export function labelToCell(label: string): Cell | null {
  const parsed = parseCellLabel(label)
  return parsed ? { x: parsed.x, y: parsed.y } : null
}

// Mapa "x,y" -> custo de chegar ali, dentro do alcance pedido ao servidor.
export function reachMap(info: ReachInfo): Map<string, number> {
  return new Map(info.cells.map((entry) => [`${entry.x},${entry.y}`, entry.cost]))
}

export function routeOverlay(info: RouteInfo, origin: Cell): RouteOverlay | null {
  if (!info.steps) return null
  const steps: Array<Cell & { cost: number }> = []
  for (const step of info.steps) {
    const cell = labelToCell(step.cell)
    if (!cell) return null
    steps.push({ ...cell, cost: step.cost })
  }
  return { origin, steps, valid: info.ok && info.withinSpeed !== false }
}

export function losOverlay(info: LosInfo, from: Cell, to: Cell): LosOverlay {
  const blocked = info.blockedBy ? labelToCell(info.blockedBy.cell) : null
  const coverCells = info.coverCells.map(labelToCell).filter((cell): cell is Cell => cell !== null)
  return { from, to, clear: info.clear, blocked, coverCells }
}
