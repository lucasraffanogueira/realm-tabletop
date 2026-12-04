import { useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactElement } from 'react'
import { FEATURE_LABEL, type FeatureKind, type ProposalFeature } from '../api/locationSuggestionsApi'
import { KIND_COLOR } from '../api/tabletopApi'
import { cellLabel } from '../utils/tabletopGeometry'

// Planta 2D (vista de cima) do cenário proposto: a prévia que o usuário confere antes de aprovar. Quem valida a geometria é o
// servidor; aqui só se ajusta a posição. Arrastar move um objeto ou personagem casa a casa. Com o foco no item, as setas
// movem uma casa. Nada é gravado aqui: cada mudança volta ao diálogo, que confere no servidor.

const CELL = 26
const PAD = 6

export interface PlanToken {
  id: string
  name: string
  kind: string
  x: number
  y: number
  // true: escolhido para entrar neste cenário ao criar (cheio). false: sugerido pela narrativa, ainda não se move (tracejado).
  chosen: boolean
}

export interface PlanCell {
  x: number
  y: number
}

interface LocationPlanPreviewProps {
  cols: number
  rows: number
  features: ProposalFeature[]
  tokens: PlanToken[]
  disabled?: boolean
  onMoveFeature: (index: number, cell: PlanCell) => void
  onMoveToken: (id: string, cell: PlanCell) => void
}

// Cores fixas da planta (a prévia não depende do tema). A legenda usa as mesmas cores.
const PLAN_PALETTE: Record<FeatureKind, string> = {
  wall: '#58525e',
  obstacle: '#7b6f5f',
  tree: '#3f7a4a',
  water: '#2f6f9f',
  difficult: '#8f7a3a',
  door: '#c08a50',
  stairs: '#b9a88e',
  bar: '#8a5a2b',
  table: '#a8794a',
  window: '#9fd4f5',
  decor: '#d4b06a',
}

const KEY_STEP: Record<string, [number, number]> = {
  ArrowRight: [1, 0],
  ArrowLeft: [-1, 0],
  ArrowDown: [0, 1],
  ArrowUp: [0, -1],
}

type Target = { type: 'feature'; index: number } | { type: 'token'; id: string }

const sameTarget = (a: Target, b: Target): boolean => (a.type === 'feature' && b.type === 'feature' ? a.index === b.index : a.type === 'token' && b.type === 'token' && a.id === b.id)
const clamp = (value: number, max: number): number => Math.min(Math.max(0, value), max)
const initialOf = (name: string): string => (Array.from(name.trim())[0] ?? '?').toUpperCase()

// Forma de cada objeto, dentro da casa (x, y). Desenhada com a cor fixa da planta.
function FeatureShape({ kind, x, y }: { kind: FeatureKind; x: number; y: number }) {
  const left = PAD + x * CELL
  const top = PAD + y * CELL
  const fill = PLAN_PALETTE[kind]
  const inset = (n: number) => ({ x: left + n, y: top + n, size: CELL - 2 * n })
  switch (kind) {
    case 'wall':
      return <rect x={left} y={top} width={CELL} height={CELL} fill={fill} />
    case 'obstacle': {
      const r = inset(3)
      return <rect x={r.x} y={r.y} width={r.size} height={r.size} rx={3} fill={fill} stroke="#3e3730" strokeWidth={0.6} />
    }
    case 'tree':
      return <circle cx={left + CELL / 2} cy={top + CELL / 2} r={CELL * 0.36} fill={fill} stroke="#1f3d25" strokeWidth={0.6} />
    case 'water':
      return <rect x={left} y={top} width={CELL} height={CELL} fill={fill} opacity={0.85} />
    case 'difficult':
      return <rect x={left + 2} y={top + 2} width={CELL - 4} height={CELL - 4} fill={fill} opacity={0.5} stroke="#8f7a3a" strokeWidth={0.8} strokeDasharray="2 2" />
    case 'door':
      return <rect x={left + CELL * 0.12} y={top + CELL * 0.36} width={CELL * 0.76} height={CELL * 0.28} fill={fill} stroke="#5c3d1e" strokeWidth={0.6} />
    case 'stairs':
      return (
        <g>
          {[0.25, 0.45, 0.65, 0.85].map((f) => (
            <line key={f} x1={left + 4} x2={left + CELL - 4} y1={top + CELL * f} y2={top + CELL * f} stroke={fill} strokeWidth={1.4} />
          ))}
        </g>
      )
    case 'bar': {
      const r = inset(2)
      return <rect x={r.x} y={r.y} width={r.size} height={r.size} rx={2} fill={fill} stroke="#4a2e14" strokeWidth={0.8} />
    }
    case 'table':
      return <ellipse cx={left + CELL / 2} cy={top + CELL / 2} rx={CELL * 0.34} ry={CELL * 0.26} fill={fill} stroke="#5c3d1e" strokeWidth={0.8} />
    case 'window':
      return <rect x={left + CELL * 0.08} y={top + CELL * 0.42} width={CELL * 0.84} height={CELL * 0.16} fill={fill} />
    case 'decor':
      return <circle cx={left + CELL / 2} cy={top + CELL / 2} r={3} fill={fill} />
    default:
      return null
  }
}

export function LocationPlanPreview({ cols, rows, features, tokens, disabled = false, onMoveFeature, onMoveToken }: LocationPlanPreviewProps) {
  const svgRef = useRef<SVGSVGElement>(null)
  const drag = useRef<{ target: Target; origin: PlanCell; cell: PlanCell } | null>(null)
  // Posição enquanto se arrasta (só para desenhar). A posição final só vai ao diálogo ao soltar.
  const [live, setLive] = useState<{ target: Target; cell: PlanCell } | null>(null)

  const width = cols * CELL + PAD * 2
  const height = rows * CELL + PAD * 2

  function cellAt(clientX: number, clientY: number): PlanCell | null {
    const svg = svgRef.current
    if (!svg) return null
    const rect = svg.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    // preserveAspectRatio "xMidYMid meet": com a altura limitada (max-height), o desenho fica centralizado com margens.
    const scale = Math.min(rect.width / width, rect.height / height)
    const offsetX = (rect.width - width * scale) / 2
    const offsetY = (rect.height - height * scale) / 2
    const vx = (clientX - rect.left - offsetX) / scale - PAD
    const vy = (clientY - rect.top - offsetY) / scale - PAD
    return { x: clamp(Math.floor(vx / CELL), cols - 1), y: clamp(Math.floor(vy / CELL), rows - 1) }
  }

  function positionOf(target: Target, fallback: PlanCell): PlanCell {
    return live !== null && sameTarget(live.target, target) ? live.cell : fallback
  }

  function commit(target: Target, cell: PlanCell) {
    if (target.type === 'feature') onMoveFeature(target.index, cell)
    else onMoveToken(target.id, cell)
  }

  function beginDrag(event: ReactPointerEvent<SVGGElement>, target: Target, origin: PlanCell) {
    if (disabled || event.button !== 0) return
    event.stopPropagation()
    drag.current = { target, origin, cell: origin }
    if (typeof event.currentTarget.setPointerCapture === 'function') event.currentTarget.setPointerCapture(event.pointerId)
  }

  function moveDrag(event: ReactPointerEvent<SVGSVGElement>) {
    const state = drag.current
    if (!state) return
    const cell = cellAt(event.clientX, event.clientY)
    if (cell === null || (cell.x === state.cell.x && cell.y === state.cell.y)) return
    state.cell = cell
    setLive({ target: state.target, cell })
  }

  // Só grava se a casa final for diferente da de origem: soltar no mesmo lugar não escolhe nem move nada.
  function endDrag() {
    const state = drag.current
    drag.current = null
    setLive(null)
    if (state !== null && (state.cell.x !== state.origin.x || state.cell.y !== state.origin.y)) commit(state.target, state.cell)
  }

  function cancelDrag() {
    drag.current = null
    setLive(null)
  }

  function onKey(event: KeyboardEvent<SVGGElement>, target: Target, origin: PlanCell) {
    if (disabled) return
    const step = KEY_STEP[event.key]
    if (!step) return
    event.preventDefault()
    event.stopPropagation()
    const next = { x: clamp(origin.x + step[0], cols - 1), y: clamp(origin.y + step[1], rows - 1) }
    if (next.x === origin.x && next.y === origin.y) return
    commit(target, next)
  }

  const cellsGrid: ReactElement[] = []
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < cols; x += 1) {
      cellsGrid.push(<rect key={`${x},${y}`} className="plan-cell" x={PAD + x * CELL} y={PAD + y * CELL} width={CELL} height={CELL} />)
    }
  }

  const kinds = Array.from(new Set(features.map((f) => f.kind)))

  return (
    <div className="plan-wrap" role="group" aria-label="Planta do cenário proposto">
      <svg ref={svgRef} className="plan-svg" viewBox={`0 0 ${width} ${height}`} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={cancelDrag} data-testid="plan-svg">
        <g className="plan-grid">{cellsGrid}</g>
        <g className="plan-features">
          {features.map((feature, index) => {
            const target: Target = { type: 'feature', index }
            const cell = positionOf(target, { x: feature.x, y: feature.y })
            const label = feature.label.trim() || FEATURE_LABEL[feature.kind]
            return (
              <g
                key={`f${index}`}
                data-plan-feature={index}
                className={`plan-feature plan-${feature.kind}`}
                role="button"
                tabIndex={disabled ? -1 : 0}
                aria-label={`${label}, ${cellLabel(cell.x, cell.y)}. Arraste ou use as setas para mover uma casa.`}
                onPointerDown={(event) => beginDrag(event, target, { x: feature.x, y: feature.y })}
                onKeyDown={(event) => onKey(event, target, { x: feature.x, y: feature.y })}
              >
                <FeatureShape kind={feature.kind} x={cell.x} y={cell.y} />
                <rect className="plan-hit" x={PAD + cell.x * CELL} y={PAD + cell.y * CELL} width={CELL} height={CELL} fill="transparent" />
              </g>
            )
          })}
        </g>
        <g className="plan-tokens">
          {tokens.map((token) => {
            const target: Target = { type: 'token', id: token.id }
            const cell = positionOf(target, { x: token.x, y: token.y })
            const cx = PAD + cell.x * CELL + CELL / 2
            const cy = PAD + cell.y * CELL + CELL / 2
            const color = (KIND_COLOR as Record<string, string>)[token.kind] ?? '#E0B25A'
            const status = token.chosen ? 'Entra neste cenário ao criar.' : 'Posição sugerida pela narrativa: ainda não se move.'
            return (
              <g
                key={`t${token.id}`}
                data-plan-token={token.id}
                className={`plan-token ${token.chosen ? 'is-chosen' : 'is-suggested'}`}
                role="button"
                tabIndex={disabled ? -1 : 0}
                aria-label={`${token.name}, ${cellLabel(cell.x, cell.y)}. ${status} Arraste ou use as setas para mover uma casa.`}
                onPointerDown={(event) => beginDrag(event, target, { x: token.x, y: token.y })}
                onKeyDown={(event) => onKey(event, target, { x: token.x, y: token.y })}
              >
                <circle cx={cx} cy={cy} r={CELL * 0.38} fill={color} />
                <text x={cx} y={cy + 4} textAnchor="middle">
                  {initialOf(token.name)}
                </text>
              </g>
            )
          })}
        </g>
      </svg>
      <ul className="plan-legend" aria-label="Legenda da planta">
        {kinds.map((kind) => (
          <li key={kind}>
            <span className="plan-swatch" style={{ background: PLAN_PALETTE[kind] }} aria-hidden="true" />
            {FEATURE_LABEL[kind]}
          </li>
        ))}
        <li>
          <span className="plan-swatch is-token" aria-hidden="true" />
          Personagem (tracejado: sugerido, ainda não se move)
        </li>
      </ul>
    </div>
  )
}
