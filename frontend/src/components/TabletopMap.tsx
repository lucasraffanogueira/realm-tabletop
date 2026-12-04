import { useEffect, useId, useMemo, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { KIND_COLOR, type GridCell, type NpcOption, type TabletopMapInfo, type TabletopToken } from '../api/tabletopApi'
import { npcPortraitUrl } from '../api/npcPortraitsApi'
import { TILE_H, TILE_W, cellCenter, cellLabel, cellOrigin, columnLetters, diamondPoints, mapBounds } from '../utils/tabletopGeometry'
import type { Cell, LosOverlay, RouteOverlay } from '../utils/tabletopOverlays'
import { COVER_OUTLINE, TERRAIN_STYLE, floorColor, objectHeight, shade, structureOf, type StructureKind } from '../utils/tabletopStyle'
import type { TokenSprite } from '../utils/tokenSprite'

export type { Cell, LosOverlay, RouteOverlay }

export interface MapView {
  zoom: number
  panX: number
  panY: number
}
export const INITIAL_VIEW: MapView = { zoom: 1, panX: 0, panY: 0 }
export const MIN_ZOOM = 0.1
export const MAX_ZOOM = 12

// Camada de arte do cenário (Fase 4): só visual. Nunca altera casas, terreno, presenças ou rotas.
export interface MapArt {
  src: string
  x: number
  y: number
  width: number
  height: number
  opacity: number
  visible: boolean
}

interface TabletopMapProps {
  art?: MapArt | null
  // Boneco do token por personagem (characterId -> sprite recortado). Sem entrada, vale o marcador genérico.
  tokenSprites?: Record<string, TokenSprite>
  // Tamanho dos tokens: 1 = normal (1,8 m na escala do cenário); 2 = o dobro.
  tokenScale?: number
  // Personagens com o token girado (espelhado para o outro lado). Só visual.
  tokenFlips?: Record<string, boolean>
  campaignId: string
  map: TabletopMapInfo
  tokens: TabletopToken[]
  cells: GridCell[]
  npcs: ReadonlyMap<string, NpcOption>
  selectedTokenId: string | null
  selectedCell: Cell | null
  hoverCell: Cell | null
  // Alcance percorrível do token selecionado (vindo do servidor), com o custo de cada célula.
  reach: ReadonlyMap<string, number>
  route: RouteOverlay | null
  los: LosOverlay | null
  editSelection: ReadonlySet<string>
  showGrid: boolean
  showCoords: boolean
  showBlocked: boolean
  showReach: boolean
  view: MapView
  onViewChange: (view: MapView) => void
  onCellClick: (cell: Cell) => void
  onTokenClick: (tokenId: string) => void
  onHover: (cell: Cell | null) => void
  onArrow: (dx: number, dy: number) => void
}

const initialOf = (name: string): string => (Array.from(name.trim())[0] ?? '?').toUpperCase()

// Token em pé: o boneco pisa na base (elipse) no centro da casa. Medidas em unidades do mapa.
// Proporção: a casa tem TILE_W de largura e vale `metersPerCell` metros. Um personagem de TOKEN_HEIGHT_METERS cabe nessa
// mesma escala, então o tamanho do token acompanha os metros por casa do cenário (o mapa e o token ficam coerentes).
const TOKEN_HEIGHT_METERS = 1.8
const SPRITE_MAX_WIDTH = TILE_W * 0.9
const BASE_OFFSET = 2
const DISC_RADIUS = 9
function tokenHeightUnits(metersPerCell: number): number {
  const meters = metersPerCell > 0 ? metersPerCell : 1.5
  return (TOKEN_HEIGHT_METERS * TILE_W) / meters
}
function spriteSize(sprite: TokenSprite, height: number, scale: number): { width: number; height: number } {
  const fit = Math.min(height / sprite.height, (SPRITE_MAX_WIDTH * scale) / sprite.width)
  return { width: sprite.width * fit, height: sprite.height * fit }
}

// Marcas do piso para elementos transitáveis: porta com vão, escada com degraus, decoração (não bloqueia nada).
function floorMarker(kind: StructureKind, cx: number, cy: number) {
  if (kind === 'door') {
    return (
      <g>
        <rect x={cx - 5} y={cy - 6} width={10} height={10} fill="#3a2a1c" stroke="#d9b98a" strokeWidth={1} />
        <line x1={cx} y1={cy - 6} x2={cx} y2={cy + 4} stroke="#d9b98a" strokeWidth={0.8} />
      </g>
    )
  }
  if (kind === 'stairs') {
    return <g>{[-6, -2, 2, 6].map((o) => <line key={o} x1={cx - 9} y1={cy + o} x2={cx + 9} y2={cy + o} stroke="#8a7a66" strokeWidth={1.4} />)}</g>
  }
  if (kind === 'decor') return <circle cx={cx} cy={cy} r={2.5} fill="#c9a86a" opacity={0.85} />
  return null
}

// Marcas do topo de um objeto físico: balcão (tampo), mesa (tampo redondo), janela (vidro na parede).
function topMarker(kind: StructureKind | null, x: number, y: number, h: number) {
  if (kind === null) return null
  const { cx, cy } = cellCenter(x, y)
  const top = cy - h
  if (kind === 'bar') return <rect x={cx - 9} y={top - 3} width={18} height={6} fill="#b98a4f" stroke="#5c3d1e" strokeWidth={0.8} />
  if (kind === 'table') return <ellipse cx={cx} cy={top} rx={8} ry={4} fill="#a8794a" stroke="#5c3d1e" strokeWidth={0.8} />
  if (kind === 'window') return <line x1={cx - 8} y1={top} x2={cx + 8} y2={top} stroke="#bfe6ff" strokeWidth={2} />
  return null
}
const keyOf = (c: Cell) => `${c.x},${c.y}`

// Mapa isométrico em SVG. Camadas: chão (uma célula por losango, cor do terreno) → destaques (bloqueios, alcance,
// rota, seleção) → objetos e tokens em ordem de profundidade → linha de visão → rótulos.
export function TabletopMap(props: TabletopMapProps) {
  const { art, tokenSprites, tokenScale, tokenFlips, campaignId, map, tokens, cells, npcs, selectedTokenId, selectedCell, hoverCell, reach, route, los, editSelection, showGrid, showCoords, showBlocked, showReach, view, onViewChange, onCellClick, onTokenClick, onHover, onArrow } = props
  // Com a imagem do cenário visível, ela já mostra as estruturas (paredes, árvores, mesas): elas não são desenhadas por cima.
  const artVisible = Boolean(art?.visible)
  const uid = useId().replace(/:/g, '')
  const svgRef = useRef<SVGSVGElement>(null)
  const drag = useRef<{ startX: number; startY: number; panX: number; panY: number; moved: boolean; scale: number } | null>(null)
  const justDragged = useRef(false)
  // Referências para os ouvintes nativos (roda e arrasto) lerem o estado atual sem recriá-los a cada render.
  const viewRef = useRef(view)
  const onViewChangeRef = useRef(onViewChange)
  useEffect(() => {
    viewRef.current = view
    onViewChangeRef.current = onViewChange
  })

  const bounds = useMemo(() => mapBounds(map.cols, map.rows), [map.cols, map.rows])
  // Escala escolhida pelo usuário (1 = 100%). Multiplica a altura do boneco e tudo que é do token.
  const scale = tokenScale ?? 1
  const figureHeight = tokenHeightUnits(map.metersPerCell) * scale
  const centerX = bounds.minX + bounds.width / 2
  const centerY = bounds.minY + bounds.height / 2
  const cellByKey = useMemo(() => new Map(cells.map((c) => [keyOf(c), c])), [cells])

  // Objetos (qualquer célula com altura) e tokens, de trás para frente.
  const entities = useMemo(() => {
    type Entity = { x: number; y: number; layer: 0 | 1; cell?: GridCell; token?: TabletopToken }
    const list: Entity[] = []
    for (const cell of cells) if (objectHeight(cell) > 0) list.push({ x: cell.x, y: cell.y, layer: 0, cell })
    for (const token of tokens) list.push({ x: token.x, y: token.y, layer: 1, token })
    return list.sort((a, b) => a.x + a.y - (b.x + b.y) || a.y - b.y || a.layer - b.layer)
  }, [cells, tokens])

  // Zoom com a roda do mouse (listener nativo: o do React é passivo e não pode impedir a rolagem da página).
  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, viewRef.current.zoom * (event.deltaY < 0 ? 1.1 : 1 / 1.1)))
      onViewChangeRef.current({ ...viewRef.current, zoom: next })
    }
    svg.addEventListener('wheel', onWheel, { passive: false })
    return () => svg.removeEventListener('wheel', onWheel)
  }, [])

  // Arrastar o fundo move o mapa. Os ouvintes da janela só existem enquanto o botão está apertado.
  function startDrag(event: ReactPointerEvent<SVGSVGElement>) {
    if (event.button !== 0) return
    const rect = svgRef.current?.getBoundingClientRect()
    const scale = rect && rect.width > 0 ? bounds.width / rect.width : 1
    drag.current = { startX: event.clientX, startY: event.clientY, panX: view.panX, panY: view.panY, moved: false, scale }
    const onMove = (move: PointerEvent) => {
      const state = drag.current
      if (!state) return
      const dx = move.clientX - state.startX
      const dy = move.clientY - state.startY
      if (!state.moved && Math.hypot(dx, dy) < 5) return
      state.moved = true
      onViewChangeRef.current({ ...viewRef.current, panX: state.panX + dx * state.scale, panY: state.panY + dy * state.scale })
    }
    const onUp = () => {
      justDragged.current = drag.current?.moved === true
      drag.current = null
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.setTimeout(() => {
        justDragged.current = false
      }, 0)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  function handleClick(event: MouseEvent<SVGSVGElement>) {
    if (justDragged.current) return
    const target = event.target as Element
    const tokenEl = target.closest('[data-token-id]')
    if (tokenEl) {
      onTokenClick(tokenEl.getAttribute('data-token-id') ?? '')
      return
    }
    const cellEl = target.closest('[data-cell]')
    if (cellEl) onCellClick({ x: Number(cellEl.getAttribute('data-x')), y: Number(cellEl.getAttribute('data-y')) })
  }

  function handleMove(event: MouseEvent<SVGSVGElement>) {
    const cellEl = (event.target as Element).closest('[data-cell]')
    if (!cellEl) return
    const x = Number(cellEl.getAttribute('data-x'))
    const y = Number(cellEl.getAttribute('data-y'))
    if (!hoverCell || hoverCell.x !== x || hoverCell.y !== y) onHover({ x, y })
  }

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    const arrows: Record<string, [number, number]> = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }
    const delta = arrows[event.key]
    if (delta) {
      event.preventDefault()
      onArrow(delta[0], delta[1])
    } else if (event.key === '+' || event.key === '=') {
      onViewChange({ ...view, zoom: Math.min(MAX_ZOOM, view.zoom * 1.2) })
    } else if (event.key === '-') {
      onViewChange({ ...view, zoom: Math.max(MIN_ZOOM, view.zoom / 1.2) })
    } else if (event.key === '0') {
      onViewChange(INITIAL_VIEW)
    }
  }

  const transform = `translate(${centerX + view.panX} ${centerY + view.panY}) scale(${view.zoom}) translate(${-centerX} ${-centerY})`
  const routePoints = route ? [route.origin, ...route.steps].map((c) => cellCenter(c.x, c.y)) : []

  return (
    <div
      className={`tabletop-map${showGrid ? '' : ' is-grid-off'}`}
      tabIndex={0}
      role="application"
      aria-label={`Mapa do Tabletop, ${map.cols} por ${map.rows} casas. Setas movem o token selecionado; + e - dão zoom; 0 centraliza.`}
      onKeyDown={handleKey}
    >
      <svg
        ref={svgRef}
        className="tabletop-svg"
        viewBox={`${bounds.minX} ${bounds.minY} ${bounds.width} ${bounds.height}`}
        preserveAspectRatio="xMidYMid meet"
        onPointerDown={startDrag}
        onClick={handleClick}
        onMouseMove={handleMove}
        onMouseLeave={() => onHover(null)}
        data-testid="tabletop-svg"
      >
        <g transform={transform}>
          <g className="tt-floor">
            {cells.map((cell) => (
              <polygon
                key={`${cell.x},${cell.y}`}
                className={`tt-cell tt-terrain-${cell.terrain}${cell.walkable ? '' : ' is-blocked'}`}
                points={diamondPoints(cell.x, cell.y)}
                fill={floorColor(cell)}
                data-cell={cell.cell}
                data-x={cell.x}
                data-y={cell.y}
                data-terrain={cell.terrain}
                data-structure={structureOf(cell.label) ?? undefined}
              />
            ))}
          </g>
          {/* Elementos estruturados transitáveis (porta, escada, decoração) são marcados no piso; os físicos ganham
              detalhe no topo do objeto (ver a camada de objetos). Decoração é desenhada sem bloquear nada. */}
          <g className="tt-structure-floor" pointerEvents="none">
            {cells.map((cell) => {
              const kind = structureOf(cell.label)
              if (!kind || !cell.walkable) return null
              const { cx, cy } = cellCenter(cell.x, cell.y)
              return <g key={`s${cell.x},${cell.y}`} className={`tt-structure tt-structure-${kind}`}>{floorMarker(kind, cx, cy)}</g>
            })}
          </g>

          {art && art.visible && (
            <image className="tt-art" href={art.src} x={art.x} y={art.y} width={art.width} height={art.height} opacity={art.opacity} preserveAspectRatio="none" pointerEvents="none" />
          )}

          <g className="tt-highlights" pointerEvents="none">
            {showReach &&
              selectedTokenId &&
              cells
                .filter((c) => reach.has(keyOf(c)))
                .map((c) => (
                  <polygon key={`r${c.x},${c.y}`} className="tt-range" points={diamondPoints(c.x, c.y)} />
                ))}
            {showBlocked &&
              cells
                .filter((c) => !c.walkable)
                .map((c) => (
                  <polygon key={`b${c.x},${c.y}`} className="tt-blocked-mark" points={diamondPoints(c.x, c.y)} />
                ))}
            {[...editSelection].map((key) => {
              const [x, y] = key.split(',').map(Number)
              return <polygon key={`e${key}`} className="tt-edit-mark" points={diamondPoints(x, y)} />
            })}
            {selectedCell && <polygon className="tt-selected-cell" points={diamondPoints(selectedCell.x, selectedCell.y)} />}
            {hoverCell && <polygon className="tt-hover" points={diamondPoints(hoverCell.x, hoverCell.y)} />}
            {route && routePoints.length > 1 && (
              <polyline className={`tt-route${route.valid ? '' : ' is-invalid'}`} points={routePoints.map((p) => `${p.cx},${p.cy}`).join(' ')} />
            )}
            {route &&
              route.steps.map((step, index) => {
                const { cx, cy } = cellCenter(step.x, step.y)
                return (
                  <text key={`rc${index}`} x={cx} y={cy + 4} textAnchor="middle" className="tt-route-cost">
                    {step.cost}
                  </text>
                )
              })}
          </g>

          <g className="tt-entities">
            {entities.map((entity) => {
              // Os blocos 3D somem com a imagem visível. A grade, a marcação de bloqueio e os tokens continuam; as casas não mudam.
              if (entity.cell && artVisible) return null
              if (entity.cell) {
                const cell = entity.cell
                const { px, py } = cellOrigin(cell.x, cell.y)
                const h = objectHeight(cell)
                const style = TERRAIN_STYLE[cell.terrain]
                const left = { x: px - TILE_W / 2, y: py + TILE_H / 2 }
                const bottom = { x: px, y: py + TILE_H }
                const right = { x: px + TILE_W / 2, y: py + TILE_H / 2 }
                const common = { 'data-cell': cell.cell, 'data-x': cell.x, 'data-y': cell.y }
                if (cell.terrain === 'tree') {
                  const { cx, cy } = cellCenter(cell.x, cell.y)
                  return (
                    // Objetos não recebem clique: o topo de uma parede cobre a casa de trás, e o clique tem de cair
                    // no losango do chão sob o ponteiro (a grade é a verdade), não na parede da casa da frente.
                    <g key={`o${cell.x},${cell.y}`} className="tt-object tt-tree" pointerEvents="none" {...common}>
                      <ellipse cx={cx} cy={cy + 2} rx={11} ry={5} fill="rgba(0,0,0,.28)" />
                      <rect x={cx - 2.5} y={cy - 12} width={5} height={14} fill="#5b4631" />
                      <ellipse cx={cx} cy={cy - 20} rx={17} ry={15} fill="#2f6b3a" />
                      <ellipse cx={cx - 4} cy={cy - 24} rx={9} ry={7} fill="#3f8a4b" />
                    </g>
                  )
                }
                const top = floorColor(cell)
                return (
                  <g key={`o${cell.x},${cell.y}`} className={`tt-object tt-${cell.terrain}`} pointerEvents="none" {...common}>
                    <polygon points={`${left.x},${left.y} ${bottom.x},${bottom.y} ${bottom.x},${bottom.y - h} ${left.x},${left.y - h}`} fill={shade(style.side, 0.85)} />
                    <polygon points={`${bottom.x},${bottom.y} ${right.x},${right.y} ${right.x},${right.y - h} ${bottom.x},${bottom.y - h}`} fill={shade(style.side, 0.62)} />
                    <polygon points={diamondPoints(cell.x, cell.y, h)} fill={shade(top, 1.2)} />
                    {topMarker(structureOf(cell.label), cell.x, cell.y, h)}
                    {cell.elevation > 0 && <text x={cellCenter(cell.x, cell.y).cx} y={cellOrigin(cell.x, cell.y).py - h - 4} textAnchor="middle" className="tt-elev">{`▲${cell.elevation}`}</text>}
                  </g>
                )
              }
              const token = entity.token as TabletopToken
              const { cx, cy } = cellCenter(token.x, token.y)
              // A base fica no chão da casa; o boneco (ou o marcador) pisa nela. Nada flutua acima da casa.
              const baseY = cy + BASE_OFFSET
              const color = token.color ?? KIND_COLOR[token.kind]
              const npc = token.npcCardId ? npcs.get(token.npcCardId) : undefined
              const selected = token.id === selectedTokenId
              const clip = `tt-clip-${uid}-${token.id}`
              const sprite = tokenSprites?.[token.characterId ?? '']
              // Tamanho deste token: a escala geral vezes o tamanho salvo do personagem (1 = normal).
              const k = scale * (token.tokenScale ?? 1)
              const box = sprite ? spriteSize(sprite, (figureHeight / scale) * k, k) : null
              const portrait = !sprite && npc?.hasThumb ? npcPortraitUrl(campaignId, npc.id, 'thumb', npc.version) : null
              // Base, marcador, sombra e nome seguem a mesma escala do boneco, para o conjunto continuar proporcional.
              const baseRx = 12 * k
              const baseRy = 6 * k
              const disc = DISC_RADIUS * k
              return (
                <g key={`t${token.id}`} className={`tt-token is-${token.kind}${selected ? ' is-selected' : ''}`} data-token-id={token.id} data-cell={cellLabel(token.x, token.y)} data-x={token.x} data-y={token.y}>
                  <ellipse cx={cx} cy={baseY + k} rx={14 * k} ry={7 * k} fill="rgba(0,0,0,.35)" />
                  {selected && <ellipse cx={cx} cy={baseY} rx={18 * k} ry={9.5 * k} className="tt-token-selected-ring" />}
                  <ellipse cx={cx} cy={baseY} rx={baseRx} ry={baseRy} fill="#101315" stroke={color} strokeWidth={2.5} />
                  {sprite && box ? (
                    <image
                      href={sprite.href}
                      x={cx - box.width / 2}
                      y={baseY - box.height}
                      width={box.width}
                      height={box.height}
                      data-flipped={tokenFlips?.[token.characterId ?? ''] ? 'true' : undefined}
                      transform={tokenFlips?.[token.characterId ?? ''] ? `translate(${2 * cx} 0) scale(-1 1)` : undefined}
                    />
                  ) : portrait ? (
                    <>
                      <clipPath id={clip}>
                        <circle cx={cx} cy={baseY - disc} r={disc} />
                      </clipPath>
                      <image href={portrait} x={cx - disc} y={baseY - 2 * disc} width={2 * disc} height={2 * disc} preserveAspectRatio="xMidYMid slice" clipPath={`url(#${clip})`} />
                      <circle cx={cx} cy={baseY - disc} r={disc} fill="none" stroke={color} strokeWidth={2} />
                    </>
                  ) : (
                    <>
                      <circle cx={cx} cy={baseY - disc} r={disc} fill="#101315" stroke={color} strokeWidth={2.5} />
                      <text x={cx} y={baseY - 5 * k} textAnchor="middle" className="tt-token-icon" fill={color} style={{ fontSize: `${14 * k}px` }}>
                        {token.icon || initialOf(token.name)}
                      </text>
                    </>
                  )}
                  <text x={cx} y={baseY + baseRy + 9} textAnchor="middle" className="tt-token-name">
                    {token.name}
                  </text>
                </g>
              )
            })}
          </g>

          {los && (
            <g className={`tt-los ${los.clear ? 'is-clear' : 'is-blocked'}`} pointerEvents="none">
              {los.coverCells.map((c) => (
                <polygon key={`lc${c.x},${c.y}`} className="tt-los-cover" points={diamondPoints(c.x, c.y)} stroke={COVER_OUTLINE[cellByKey.get(keyOf(c))?.cover ?? 'half']} />
              ))}
              {los.blocked && <polygon className="tt-los-block" points={diamondPoints(los.blocked.x, los.blocked.y)} />}
              <line className="tt-los-line" x1={cellCenter(los.from.x, los.from.y).cx} y1={cellCenter(los.from.x, los.from.y).cy - 12} x2={cellCenter(los.to.x, los.to.y).cx} y2={cellCenter(los.to.x, los.to.y).cy - 12} />
            </g>
          )}

          <g className="tt-labels" pointerEvents="none" aria-hidden="true">
            {Array.from({ length: map.cols }, (_, x) => {
              const { px, py } = cellOrigin(x, 0)
              return (
                <text key={`c${x}`} x={px + TILE_W / 4 + 7} y={py + TILE_H / 4 - 5} textAnchor="middle" className="tt-axis">
                  {columnLetters(x)}
                </text>
              )
            })}
            {Array.from({ length: map.rows }, (_, y) => {
              const { px, py } = cellOrigin(0, y)
              return (
                <text key={`r${y}`} x={px - TILE_W / 4 - 7} y={py + TILE_H / 4 - 5} textAnchor="middle" className="tt-axis">
                  {y + 1}
                </text>
              )
            })}
            {showCoords &&
              cells.map((cell) => {
                const { cx, cy } = cellCenter(cell.x, cell.y)
                return (
                  <text key={`l${cell.x},${cell.y}`} x={cx} y={cy + 3} textAnchor="middle" className="tt-cell-label">
                    {cell.cell}
                  </text>
                )
              })}
          </g>
        </g>
      </svg>
    </div>
  )
}
