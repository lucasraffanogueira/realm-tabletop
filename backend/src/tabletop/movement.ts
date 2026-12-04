// Movimento real no grid (Fase 3). Caminho de menor custo com terreno, paredes, ocupação e regra diagonal.
// Funções puras: o servidor (rotas, assistente) e os testes usam exatamente este código.
//
// Regras de diagonal (configuráveis por mapa, sem sistema obrigatório):
//   none        — só as 4 direções ortogonais.
//   uniform     — diagonal custa o mesmo que a célula de entrada (1 casa = 1 casa).
//   alternating — diagonais alternam custo ×1 e ×2 (1ª, 2ª, 3ª…), como a regra 5-10-5 de muitos jogos. Opcional.
// Ocupação: nenhum token pode terminar numa célula ocupada e nenhum caminho passa por outro token.

import { cellKey, type GridCell, TERRAIN_LABEL } from './terrain.js'

export const DIAGONAL_RULES = ['none', 'uniform', 'alternating'] as const
export type DiagonalRule = (typeof DIAGONAL_RULES)[number]
export const DIAGONAL_RULE_LABEL: Record<DiagonalRule, string> = {
  none: 'sem diagonal',
  uniform: 'diagonal conta como ortogonal (1 casa)',
  alternating: 'diagonal alterna 1 e 2 casas',
}

export function isDiagonalRule(value: unknown): value is DiagonalRule {
  return typeof value === 'string' && (DIAGONAL_RULES as readonly string[]).includes(value)
}

export interface Pos {
  x: number
  y: number
}
export interface StepCost extends Pos {
  // Custo acumulado até esta célula (inclusive).
  cost: number
}

export interface MovementContext {
  cols: number
  rows: number
  cells: ReadonlyMap<string, GridCell>
  rule: DiagonalRule
  // Células que não podem ser atravessadas nem ocupadas (tokens de outras criaturas).
  occupied: ReadonlySet<string>
  // Nome de quem ocupa cada célula (só para mensagens claras).
  occupiedNames?: ReadonlyMap<string, string>
}

const ORTHO: Array<[number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
]
const DIAG: Array<[number, number]> = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
]

// Heap binário mínimo, pequeno e sem dependências.
class MinHeap {
  private items: Array<{ key: number; value: string }> = []
  get size(): number {
    return this.items.length
  }
  push(key: number, value: string): void {
    this.items.push({ key, value })
    let i = this.items.length - 1
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (this.items[parent].key <= this.items[i].key) break
      ;[this.items[parent], this.items[i]] = [this.items[i], this.items[parent]]
      i = parent
    }
  }
  pop(): { key: number; value: string } | undefined {
    const top = this.items[0]
    const last = this.items.pop()
    if (this.items.length > 0 && last) {
      this.items[0] = last
      let i = 0
      for (;;) {
        const l = i * 2 + 1
        const r = l + 1
        let smallest = i
        if (l < this.items.length && this.items[l].key < this.items[smallest].key) smallest = l
        if (r < this.items.length && this.items[r].key < this.items[smallest].key) smallest = r
        if (smallest === i) break
        ;[this.items[smallest], this.items[i]] = [this.items[i], this.items[smallest]]
        i = smallest
      }
    }
    return top
  }
}

// Estado de busca: posição + paridade de diagonais (usada só pela regra "alternating").
interface State {
  x: number
  y: number
  parity: 0 | 1
}
const stateKey = (s: State) => `${s.x},${s.y},${s.parity}`
const parseState = (key: string): State => {
  const [x, y, p] = key.split(',').map(Number)
  return { x, y, parity: p as 0 | 1 }
}

export interface Explored {
  // Menor custo para chegar a (x,y), ou null se não há caminho.
  costTo(x: number, y: number): number | null
  // Caminho até (x,y) com custo acumulado por passo, ou null.
  pathTo(x: number, y: number): StepCost[] | null
  // Todas as células alcançáveis com custo <= budget (budget null = sem limite), exceto a origem.
  reachable(budget: number | null): StepCost[]
}

// Dijkstra a partir de `origin`. A origem não é contada e não precisa ser transitável (o token já está nela).
export function explore(ctx: MovementContext, origin: Pos): Explored {
  const dist = new Map<string, number>()
  const parent = new Map<string, string | null>()
  const start: State = { x: origin.x, y: origin.y, parity: 0 }
  const startKey = stateKey(start)
  dist.set(startKey, 0)
  parent.set(startKey, null)
  const heap = new MinHeap()
  heap.push(0, startKey)
  const dirs = ctx.rule === 'none' ? ORTHO : [...ORTHO, ...DIAG]

  while (heap.size > 0) {
    const top = heap.pop()
    if (!top) break
    const state = parseState(top.value)
    const d = dist.get(top.value) ?? Infinity
    if (top.key > d) continue
    for (const [dx, dy] of dirs) {
      const nx = state.x + dx
      const ny = state.y + dy
      if (nx < 0 || ny < 0 || nx >= ctx.cols || ny >= ctx.rows) continue
      const key = cellKey(nx, ny)
      const cell = ctx.cells.get(key)
      if (!cell || !cell.walkable || ctx.occupied.has(key)) continue
      const diagonal = dx !== 0 && dy !== 0
      let step = cell.moveCost
      let parity: 0 | 1 = state.parity
      if (diagonal && ctx.rule === 'alternating') {
        step = cell.moveCost * (state.parity === 0 ? 1 : 2)
        parity = state.parity === 0 ? 1 : 0
      }
      const next: State = { x: nx, y: ny, parity }
      const nextKey = stateKey(next)
      const candidate = d + step
      if (candidate < (dist.get(nextKey) ?? Infinity)) {
        dist.set(nextKey, candidate)
        parent.set(nextKey, top.value)
        heap.push(candidate, nextKey)
      }
    }
  }

  // Melhor paridade por célula (a de menor custo).
  const bestState = (x: number, y: number): { key: string; cost: number } | null => {
    let best: { key: string; cost: number } | null = null
    for (const p of [0, 1] as const) {
      const key = stateKey({ x, y, parity: p })
      const cost = dist.get(key)
      if (cost !== undefined && (best === null || cost < best.cost)) best = { key, cost }
    }
    return best
  }

  return {
    costTo(x, y) {
      if (x === origin.x && y === origin.y) return 0
      return bestState(x, y)?.cost ?? null
    },
    pathTo(x, y) {
      if (x === origin.x && y === origin.y) return []
      const best = bestState(x, y)
      if (!best) return null
      const steps: StepCost[] = []
      let key: string | null | undefined = best.key
      while (key && key !== startKey) {
        const s = parseState(key)
        steps.unshift({ x: s.x, y: s.y, cost: dist.get(key) ?? 0 })
        key = parent.get(key)
      }
      return steps
    },
    reachable(budget) {
      const out: StepCost[] = []
      for (let y = 0; y < ctx.rows; y += 1) {
        for (let x = 0; x < ctx.cols; x += 1) {
          if (x === origin.x && y === origin.y) continue
          const cost = bestState(x, y)?.cost
          if (cost !== undefined && (budget === null || cost <= budget)) out.push({ x, y, cost })
        }
      }
      return out
    },
  }
}

export type MoveCode = 'out_of_bounds' | 'same_cell' | 'destination_blocked' | 'destination_occupied' | 'no_route' | 'out_of_speed'

export interface MoveVerdict {
  ok: boolean
  code: MoveCode | null
  message: string | null
  // Caminho e custo (quando existe, mesmo que o movimento seja recusado por deslocamento).
  steps: StepCost[] | null
  cost: number | null
}

const cellName = (x: number, y: number) => {
  let letters = ''
  let value = x
  do {
    letters = String.fromCharCode(65 + (value % 26)) + letters
    value = Math.floor(value / 26) - 1
  } while (value >= 0)
  return `${letters}${y + 1}`
}

// Valida um movimento de um token até (tx,ty). `speed` null = sem limite de deslocamento.
export function validateMove(ctx: MovementContext, from: Pos, target: Pos, speed: number | null): MoveVerdict {
  const label = cellName(target.x, target.y)
  if (target.x < 0 || target.y < 0 || target.x >= ctx.cols || target.y >= ctx.rows) {
    return { ok: false, code: 'out_of_bounds', message: `A célula ${label} fica fora do mapa.`, steps: null, cost: null }
  }
  if (target.x === from.x && target.y === from.y) {
    return { ok: false, code: 'same_cell', message: 'O token já está nessa célula.', steps: [], cost: 0 }
  }
  const cell = ctx.cells.get(cellKey(target.x, target.y))
  if (cell && !cell.walkable) {
    return { ok: false, code: 'destination_blocked', message: `A célula ${label} é bloqueada (${TERRAIN_LABEL[cell.terrain].toLowerCase()}).`, steps: null, cost: null }
  }
  if (ctx.occupied.has(cellKey(target.x, target.y))) {
    const who = ctx.occupiedNames?.get(cellKey(target.x, target.y))
    return { ok: false, code: 'destination_occupied', message: who ? `A célula ${label} já está ocupada por ${who}.` : `A célula ${label} já está ocupada.`, steps: null, cost: null }
  }
  const explored = explore(ctx, from)
  const cost = explored.costTo(target.x, target.y)
  const steps = explored.pathTo(target.x, target.y)
  if (cost === null || steps === null) {
    return {
      ok: false,
      code: 'no_route',
      message: `Não há caminho até ${label}: paredes, obstáculos ou outros tokens bloqueiam o caminho.`,
      steps: null,
      cost: null,
    }
  }
  if (speed !== null && cost > speed) {
    return {
      ok: false,
      code: 'out_of_speed',
      message: `O caminho até ${label} custa ${cost} e o deslocamento é ${speed}.`,
      steps,
      cost,
    }
  }
  return { ok: true, code: null, message: null, steps, cost }
}
