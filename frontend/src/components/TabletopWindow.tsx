// Janela flutuante do Tabletop, sobreposta à campanha (o chat continua visível atrás).
// Arrastar pela barra de título, redimensionar pelas bordas e cantos, minimizar, maximizar/restaurar e fechar.
// Tamanho e posição ficam salvos neste navegador (preferência de tela, não dado da campanha).
// Em tela estreita a janela ocupa a área toda e não pode ser arrastada.
import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type CSSProperties, type ReactNode } from 'react'

type WindowMode = 'normal' | 'minimized' | 'maximized'
interface Rect {
  x: number
  y: number
  w: number
  h: number
}
interface WindowState {
  rect: Rect
  mode: WindowMode
}
type Edge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
const EDGES: readonly Edge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']

export const TABLETOP_WINDOW_KEY = 'realm-tabletop:janela-v1'
export const WINDOW_MIN_W = 360
export const WINDOW_MIN_H = 260
const TITLE_H = 40
const NARROW_MAX = 760

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high))

// Encaixa o retângulo na área disponível, respeitando o tamanho mínimo quando a área permite.
export function fitRect(rect: Rect, width: number, height: number): Rect {
  const w = clamp(rect.w, Math.min(WINDOW_MIN_W, width), width)
  const h = clamp(rect.h, Math.min(WINDOW_MIN_H, height), height)
  return { w, h, x: clamp(rect.x, 0, width - w), y: clamp(rect.y, 0, Math.max(0, height - TITLE_H)) }
}

// Janela compacta no canto direito, com margem. Nunca maior que a área.
export function defaultRect(width: number, height: number): Rect {
  const w = Math.min(640, Math.max(WINDOW_MIN_W, width - 24))
  const h = Math.min(560, Math.max(WINDOW_MIN_H, height - 24))
  return fitRect({ x: width - w - 12, y: 12, w, h }, width, height)
}

// Redimensiona pela borda ou pelo canto arrastado, sem passar do tamanho mínimo nem da área.
export function resizeRect(start: Rect, edge: Edge, dx: number, dy: number, width: number, height: number): Rect {
  let left = start.x
  let top = start.y
  let right = start.x + start.w
  let bottom = start.y + start.h
  if (edge.includes('e')) right = clamp(right + dx, left + WINDOW_MIN_W, width)
  if (edge.includes('w')) left = clamp(left + dx, 0, right - WINDOW_MIN_W)
  if (edge.includes('s')) bottom = clamp(bottom + dy, top + WINDOW_MIN_H, height)
  if (edge.includes('n')) top = clamp(top + dy, 0, bottom - WINDOW_MIN_H)
  return { x: left, y: top, w: right - left, h: bottom - top }
}

// Lê o estado salvo. Valor inválido ou ausente = null (usa o padrão).
export function readWindowState(): WindowState | null {
  try {
    const raw = window.localStorage.getItem(TABLETOP_WINDOW_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<WindowState>
    const rect = parsed.rect
    if (!rect || ![rect.x, rect.y, rect.w, rect.h].every((value) => typeof value === 'number' && Number.isFinite(value))) return null
    if (parsed.mode !== 'normal' && parsed.mode !== 'minimized' && parsed.mode !== 'maximized') return null
    return { rect: { x: rect.x, y: rect.y, w: rect.w, h: rect.h }, mode: parsed.mode }
  } catch {
    return null
  }
}

function writeWindowState(state: WindowState): void {
  try {
    window.localStorage.setItem(TABLETOP_WINDOW_KEY, JSON.stringify(state))
  } catch {
    // sem armazenamento: a janela funciona, só não lembra a posição
  }
}

interface TabletopWindowProps {
  title: string
  onClose: () => void
  children: ReactNode
}

export function TabletopWindow({ title, onClose, children }: TabletopWindowProps) {
  const frameRef = useRef<HTMLElement | null>(null)
  const [area, setArea] = useState({ width: 0, height: 0 })
  const [state, setState] = useState<WindowState>({ rect: { x: 0, y: 0, w: 640, h: 560 }, mode: 'normal' })
  const latest = useRef(state)
  const gesture = useRef<{ edge: Edge | 'move'; startX: number; startY: number; start: Rect } | null>(null)

  const commit = (next: WindowState, persist: boolean) => {
    latest.current = next
    setState(next)
    if (persist) writeWindowState(next)
  }

  // Área disponível = o contêiner que contém a janela (a área do chat). Mede ao montar e a cada mudança de tamanho.
  useLayoutEffect(() => {
    const parent = frameRef.current?.parentElement
    if (!parent) return
    const measure = () => {
      const width = parent.clientWidth
      const height = parent.clientHeight
      setArea({ width, height })
      if (width > 0 && height > 0) commit({ ...latest.current, rect: fitRect(latest.current.rect, width, height) }, false)
    }
    const width = parent.clientWidth
    const height = parent.clientHeight
    const saved = readWindowState()
    const initial: WindowState = saved ?? { rect: defaultRect(width, height), mode: 'normal' }
    setArea({ width, height })
    commit(width > 0 && height > 0 ? { ...initial, rect: fitRect(initial.rect, width, height) } : initial, false)
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    observer?.observe(parent)
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
    // Só na montagem: o contêiner é observado depois.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const narrow = area.width > 0 && area.width < NARROW_MAX
  const mode: WindowMode = narrow ? 'maximized' : state.mode
  const style: CSSProperties | undefined =
    mode === 'maximized'
      ? undefined
      : { left: state.rect.x, top: state.rect.y, width: state.rect.w, height: mode === 'minimized' ? TITLE_H : state.rect.h }

  function startGesture(event: ReactPointerEvent<HTMLElement>, edge: Edge | 'move') {
    if (mode !== 'normal') return
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    gesture.current = { edge, startX: event.clientX, startY: event.clientY, start: latest.current.rect }
  }

  function moveGesture(event: ReactPointerEvent<HTMLElement>) {
    const current = gesture.current
    if (!current) return
    const dx = event.clientX - current.startX
    const dy = event.clientY - current.startY
    const { width, height } = area
    const rect =
      current.edge === 'move'
        ? fitRect({ ...current.start, x: current.start.x + dx, y: current.start.y + dy }, width, height)
        : resizeRect(current.start, current.edge, dx, dy, width, height)
    commit({ ...latest.current, rect }, false)
  }

  function endGesture() {
    if (!gesture.current) return
    gesture.current = null
    writeWindowState(latest.current)
  }

  const toggleMinimize = () => commit({ ...latest.current, mode: latest.current.mode === 'minimized' ? 'normal' : 'minimized' }, true)
  const toggleMaximize = () => commit({ ...latest.current, mode: latest.current.mode === 'maximized' ? 'normal' : 'maximized' }, true)

  return (
    <section
      ref={frameRef}
      className={`tt-window is-${mode}`}
      style={style}
      role="region"
      aria-label={`Janela: ${title}`}
      onPointerMove={moveGesture}
      onPointerUp={endGesture}
      onPointerCancel={endGesture}
    >
      <header
        className="tt-window-bar"
        onPointerDown={(event) => {
          if ((event.target as HTMLElement).closest('button')) return
          startGesture(event, 'move')
        }}
        onDoubleClick={(event) => {
          if (!(event.target as HTMLElement).closest('button') && !narrow) toggleMaximize()
        }}
      >
        <h2 className="tt-window-title">{title}</h2>
        <div className="tt-window-controls">
          <button type="button" className="tt-window-btn" onClick={toggleMinimize} aria-label={mode === 'minimized' ? 'Restaurar Tabletop' : 'Minimizar Tabletop'}>
            –
          </button>
          {!narrow && (
            <button
              type="button"
              className="tt-window-btn"
              onClick={toggleMaximize}
              aria-label={mode === 'maximized' ? 'Restaurar tamanho do Tabletop' : 'Maximizar Tabletop'}
            >
              {mode === 'maximized' ? '❐' : '□'}
            </button>
          )}
          <button type="button" className="tt-window-btn tt-window-close" onClick={onClose} aria-label="Fechar Tabletop">
            ×
          </button>
        </div>
      </header>
      <div className="tt-window-body" hidden={mode === 'minimized'}>
        {children}
      </div>
      {mode === 'normal' &&
        !narrow &&
        EDGES.map((edge) => (
          <div
            key={edge}
            className={`tt-grip tt-grip-${edge}`}
            aria-hidden="true"
            onPointerDown={(event) => startGesture(event, edge)}
          />
        ))}
    </section>
  )
}
