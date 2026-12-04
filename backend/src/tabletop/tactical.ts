// Resumo tático do Tabletop (Fase 3) para o narrador e a IA. Não envia o mapa inteiro: só o que importa para a cena.
//   - regra de movimento da mesa;
//   - terreno que está perto dos tokens (paredes, obstáculos, árvores, água, terreno difícil, cobertura);
//   - para cada par de tokens (até 12): distância geométrica, distância percorrível e linha de visão (com o bloqueio).
// Funções puras. Tudo sai das mesmas regras que validam os movimentos.

import { cellLabel, distanceOrthogonal, distanceWithDiagonals } from './tabletopGrid.js'
import { DIAGONAL_RULE_LABEL, explore, type DiagonalRule, type MovementContext } from './movement.js'
import { sight } from './sight.js'
import { COVER_LABEL, TERRAIN_LABEL, type GridCell, gridMap, cellKey } from './terrain.js'

export interface TacticalToken {
  id: string
  name: string
  x: number
  y: number
}

const NEAR = 2
const MAX_LOCAL_FEATURES = 30
const MAX_PAIRS = 12

export function tacticalLines(cells: readonly GridCell[], rule: DiagonalRule, tokens: readonly TacticalToken[]): string[] {
  const grid = gridMap(cells)
  const lines: string[] = [`Movimento: ${DIAGONAL_RULE_LABEL[rule]}. Células bloqueadas não podem ser atravessadas; outros tokens também não.`]

  // Terreno perto dos tokens (o que realmente muda a cena).
  const near = new Map<string, GridCell>()
  for (const token of tokens) {
    for (const cell of cells) {
      if (Math.max(Math.abs(cell.x - token.x), Math.abs(cell.y - token.y)) > NEAR) continue
      const notable = !cell.walkable || cell.blocksSight || cell.cover !== 'none' || cell.elevation > 0 || cell.moveCost > 1
      if (notable) near.set(cellKey(cell.x, cell.y), cell)
    }
  }
  if (near.size > 0) {
    const items = [...near.values()].slice(0, MAX_LOCAL_FEATURES).map((c) => {
      const flags: string[] = []
      if (!c.walkable) flags.push('bloqueia o movimento')
      if (c.blocksSight) flags.push('bloqueia a visão')
      if (c.cover !== 'none') flags.push(COVER_LABEL[c.cover])
      if (c.elevation > 0) flags.push(`altura ${c.elevation}`)
      if (c.walkable && c.moveCost > 1) flags.push(`custo ${c.moveCost} por casa`)
      return `${cellLabel(c.x, c.y)} (${TERRAIN_LABEL[c.terrain].toLowerCase()}: ${flags.join(', ')})`
    })
    lines.push(`Terreno perto dos tokens: ${items.join('; ')}${near.size > MAX_LOCAL_FEATURES ? ` e mais ${near.size - MAX_LOCAL_FEATURES}` : ''}.`)
  } else {
    lines.push('Terreno perto dos tokens: plano, sem bloqueios nem cobertura.')
  }

  // Cobertura onde cada token está.
  const standing = tokens
    .map((t) => ({ t, cell: grid.get(cellKey(t.x, t.y)) }))
    .filter((item) => item.cell && item.cell.cover !== 'none')
    .map((item) => `${item.t.name} em ${COVER_LABEL[item.cell!.cover]}`)
  if (standing.length > 0) lines.push(`Cobertura de quem está em terreno protegido: ${standing.join('; ')}.`)

  // Relações entre pares (só quando há poucos tokens, para não crescer sem limite).
  if (tokens.length >= 2 && tokens.length <= MAX_PAIRS) {
    const ctx: MovementContext = { cols: Math.max(...cells.map((c) => c.x)) + 1, rows: Math.max(...cells.map((c) => c.y)) + 1, cells: grid, rule, occupied: new Set() }
    const pairs: string[] = []
    for (let i = 0; i < tokens.length; i += 1) {
      for (let j = i + 1; j < tokens.length; j += 1) {
        const a = tokens[i]
        const b = tokens[j]
        const geometric = distanceWithDiagonals(a.x, a.y, b.x, b.y)
        const straight = distanceOrthogonal(a.x, a.y, b.x, b.y)
        const travel = explore(ctx, { x: a.x, y: a.y }).costTo(b.x, b.y)
        const seen = sight(grid, { x: a.x, y: a.y }, { x: b.x, y: b.y })
        const travelText = travel === null ? 'sem caminho (bloqueado)' : `${travel}`
        const visionText = seen.clear
          ? seen.cover === 'none'
            ? 'linha de visão livre'
            : `linha de visão livre, com ${COVER_LABEL[seen.cover]} no meio`
          : `linha de visão BLOQUEADA em ${seen.blockedBy ? cellLabel(seen.blockedBy.x, seen.blockedBy.y) : '?'}`
        pairs.push(`${a.name}–${b.name}: geométrica ${geometric}, percorrível ${travelText}, ${visionText} (reta ${straight})`)
      }
    }
    lines.push(`Relações entre tokens: ${pairs.join('; ')}.`)
  }
  return lines
}
