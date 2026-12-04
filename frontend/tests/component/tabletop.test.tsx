// Tabletop (Fases 1 a 3): mapa isométrico com terreno, tokens, movimento com prévia de caminho e confirmação,
// alcance, linha de visão, editor de terreno, persistência pelo servidor e estados de erro. Servidor simulado COM estado.
// O servidor simulado repete as regras do backend (custo de terreno, diagonais uniformes, bloqueio de visão), mas só
// para os testes da tela: a regra de verdade está em backend/src/tabletop e é testada lá.
import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { CampaignHeader } from '../../src/components/CampaignHeader'
import { TabletopPanel } from '../../src/components/TabletopPanel'
import { cellLabel, parseCellLabel } from '../../src/utils/tabletopGeometry.ts'
import { installFetch, json, type RecordedCall, type Route } from './fetchMock.ts'

const CAMPAIGN = '2f4c1a9e-7b3d-4e5f-8a6b-1c2d3e4f5a6b'
const NOW = '2026-11-24T10:00:00.000Z'
const restorers: Array<() => void> = []

beforeEach(() => {
  try {
    window.localStorage.clear()
  } catch {
    /* sem armazenamento */
  }
})
afterEach(() => {
  cleanup()
  while (restorers.length > 0) restorers.pop()?.()
})

interface Tok {
  id: string
  campaignId: string
  name: string
  kind: string
  x: number
  y: number
  color: string | null
  icon: string
  npcCardId: string | null
  speed: number | null
  version: number
  createdAt: string
  updatedAt: string
}

function token(id: string, name: string, kind: string, x: number, y: number, speed: number | null = null): Tok {
  return { id, campaignId: CAMPAIGN, name, kind, x, y, color: null, icon: '', npcCardId: null, speed, version: 1, createdAt: NOW, updatedAt: NOW }
}

// ---------------------------------------------------------------- Servidor simulado (estado e regras de teste)

interface MockCell {
  terrain: string
  walkable: boolean
  moveCost: number
  blocksSight: boolean
  cover: string
  elevation: number
  label: string
}
const DEFAULT_CELLS: Record<string, MockCell> = {
  normal: { terrain: 'normal', walkable: true, moveCost: 1, blocksSight: false, cover: 'none', elevation: 0, label: '' },
  difficult: { terrain: 'difficult', walkable: true, moveCost: 2, blocksSight: false, cover: 'none', elevation: 0, label: '' },
  wall: { terrain: 'wall', walkable: false, moveCost: 0, blocksSight: true, cover: 'full', elevation: 0, label: '' },
  tree: { terrain: 'tree', walkable: false, moveCost: 0, blocksSight: false, cover: 'half', elevation: 0, label: '' },
}
const COVER_TEXT: Record<string, string> = { none: 'sem cobertura', half: 'meia cobertura', three_quarters: 'três quartos', full: 'cobertura total' }
const DIRS: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]

interface MockState {
  tokens: Tok[]
  persisted: boolean
  version: number
  preset: string
  cols: number
  rows: number
  title: string
  diagonalRule: string
  overrides: Record<string, Partial<MockCell>>
}

const key = (x: number, y: number) => `${x},${y}`

function presetCell(preset: string, x: number, y: number, cols: number, rows: number): MockCell {
  if (preset === 'masmorra' && (x === 0 || y === 0 || x === cols - 1 || y === rows - 1)) return DEFAULT_CELLS.wall
  if (preset === 'campo' && x === 1 && y === 1) return DEFAULT_CELLS.tree
  return DEFAULT_CELLS.normal
}

function cellAt(state: MockState, x: number, y: number): MockCell {
  return { ...presetCell(state.preset, x, y, state.cols, state.rows), ...state.overrides[key(x, y)] }
}

function gridCells(state: MockState) {
  const out = []
  for (let y = 0; y < state.rows; y += 1) {
    for (let x = 0; x < state.cols; x += 1) {
      out.push({ x, y, cell: cellLabel(x, y), ...cellAt(state, x, y), variant: (x + y) % 3, overridden: state.overrides[key(x, y)] !== undefined })
    }
  }
  return out
}

// Dijkstra simples com a mesma regra de custo do servidor (diagonal conta como passo; custo = terreno de entrada).
function search(state: MockState, sx: number, sy: number, self: string | null) {
  const dist = new Map<string, number>([[key(sx, sy), 0]])
  const prev = new Map<string, string>()
  const open: Array<{ x: number; y: number; d: number }> = [{ x: sx, y: sy, d: 0 }]
  while (open.length > 0) {
    open.sort((a, b) => a.d - b.d)
    const cur = open.shift() as { x: number; y: number; d: number }
    if (cur.d > (dist.get(key(cur.x, cur.y)) ?? Infinity)) continue
    for (const [dx, dy] of DIRS) {
      const nx = cur.x + dx
      const ny = cur.y + dy
      if (nx < 0 || ny < 0 || nx >= state.cols || ny >= state.rows) continue
      const cell = cellAt(state, nx, ny)
      if (!cell.walkable || state.tokens.some((t) => t.id !== self && t.x === nx && t.y === ny)) continue
      const next = cur.d + cell.moveCost
      if (next < (dist.get(key(nx, ny)) ?? Infinity)) {
        dist.set(key(nx, ny), next)
        prev.set(key(nx, ny), key(cur.x, cur.y))
        open.push({ x: nx, y: ny, d: next })
      }
    }
  }
  return { dist, prev }
}

function routeAnswer(state: MockState, from: string, to: string, tokenId: string | null) {
  const f = parseCellLabel(from)
  const t = parseCellLabel(to)
  if (!f || !t) return { error: 'Célula inválida.' }
  const token = tokenId ? (state.tokens.find((x) => x.id === tokenId) ?? null) : null
  const base = {
    from,
    to,
    ok: false,
    code: null as string | null,
    message: null as string | null,
    cost: null as number | null,
    speed: token?.speed ?? null,
    withinSpeed: null as boolean | null,
    steps: null as Array<{ cell: string; cost: number }> | null,
    geometricDistance: Math.max(Math.abs(f.x - t.x), Math.abs(f.y - t.y)),
    straightDistance: Math.abs(f.x - t.x) + Math.abs(f.y - t.y),
    rule: state.diagonalRule,
  }
  const occupant = state.tokens.find((o) => o.id !== tokenId && o.x === t.x && o.y === t.y)
  if (occupant) return { ...base, code: 'destination_occupied', message: `A célula ${to} já está ocupada por ${occupant.name}.` }
  if (!cellAt(state, t.x, t.y).walkable) return { ...base, code: 'destination_blocked', message: `A célula ${to} é bloqueada. Escolha outra.` }
  const { dist, prev } = search(state, f.x, f.y, tokenId)
  const target = key(t.x, t.y)
  if (!dist.has(target)) return { ...base, code: 'no_route', message: `Não há caminho até ${to}: paredes, obstáculos ou outros tokens bloqueiam o caminho.` }
  const cost = dist.get(target) as number
  const steps: Array<{ cell: string; cost: number }> = []
  let k = target
  while (k !== key(f.x, f.y)) {
    const [x, y] = k.split(',').map(Number)
    steps.unshift({ cell: cellLabel(x, y), cost: cellAt(state, x, y).moveCost })
    k = prev.get(k) as string
  }
  const within = token === null || token.speed === null || cost <= token.speed
  return { ...base, ok: true, cost, steps, withinSpeed: within, message: within ? null : `Acima do deslocamento: o caminho custa ${cost} e o token desloca ${token?.speed}.` }
}

function reachAnswer(state: MockState, tokenId: string, budget: number) {
  const token = state.tokens.find((t) => t.id === tokenId)
  if (!token) return { error: 'Token não encontrado nesta campanha.' }
  const { dist } = search(state, token.x, token.y, token.id)
  const cells: Array<{ cell: string; x: number; y: number; cost: number }> = []
  for (const [k, cost] of dist) {
    if (k === key(token.x, token.y) || cost > budget) continue
    const [x, y] = k.split(',').map(Number)
    cells.push({ cell: cellLabel(x, y), x, y, cost })
  }
  return { tokenId, from: cellLabel(token.x, token.y), budget, cells }
}

// Bresenham inclusivo, igual ao backend (linePath).
function line(x0: number, y0: number, x1: number, y1: number): Array<{ x: number; y: number }> {
  const out: Array<{ x: number; y: number }> = []
  let x = x0
  let y = y0
  const dx = Math.abs(x1 - x0)
  const dy = -Math.abs(y1 - y0)
  const sx = x0 < x1 ? 1 : -1
  const sy = y0 < y1 ? 1 : -1
  let err = dx + dy
  for (;;) {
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

function losAnswer(state: MockState, from: string, to: string) {
  const f = parseCellLabel(from)
  const t = parseCellLabel(to)
  if (!f || !t) return { error: 'Célula inválida.' }
  const middle = line(f.x, f.y, t.x, t.y).slice(1, -1)
  const blocker = middle.find((p) => cellAt(state, p.x, p.y).blocksSight)
  const covers = middle.filter((p) => cellAt(state, p.x, p.y).cover !== 'none')
  const strongest = covers.map((p) => cellAt(state, p.x, p.y).cover).find((c) => c === 'full') ?? (covers.length > 0 ? cellAt(state, covers[0].x, covers[0].y).cover : 'none')
  return {
    from,
    to,
    clear: blocker === undefined,
    blockedBy: blocker ? { cell: cellLabel(blocker.x, blocker.y), reason: 'parede bloqueia a visão' } : null,
    cover: strongest,
    coverLabel: COVER_TEXT[strongest],
    coverCells: covers.map((p) => cellLabel(p.x, p.y)),
    geometricDistance: Math.max(Math.abs(f.x - t.x), Math.abs(f.y - t.y)),
    straightDistance: Math.abs(f.x - t.x) + Math.abs(f.y - t.y),
    travelDistance: null,
    summary: blocker ? `Linha de visão bloqueada em ${cellLabel(blocker.x, blocker.y)}.` : 'Linha de visão livre.',
  }
}

function mount(initial: Tok[] = [], extraRoutes: Route[] = [], setup: Partial<MockState> = {}, advanced = true) {
  const state: MockState = {
    tokens: [...initial],
    persisted: initial.length > 0,
    version: initial.length > 0 ? 1 : 0,
    preset: 'campo',
    cols: 16,
    rows: 12,
    title: 'Mapa da campanha',
    diagonalRule: 'uniform',
    overrides: {},
    ...setup,
  }
  let counter = initial.length
  const view = () => ({
    tabletop: { id: 'scenario-main', campaignId: CAMPAIGN, title: state.title, preset: state.preset, cols: state.cols, rows: state.rows, diagonalRule: state.diagonalRule, version: state.version, persisted: state.persisted, description: '', narrativeLocation: '', environment: 'exterior', metersPerCell: 1.5, active: true, archivedAt: null, lastVisitedAt: null },
    tokens: state.tokens,
    cells: gridCells(state),
  })
  const mock = installFetch([
    { method: 'GET', pattern: /\/tabletop$/, respond: () => json(200, view()) },
    { method: 'GET', pattern: /npc-cards$/, respond: () => json(200, { cards: [{ id: 'npc-1', name: 'Lira Valen', color: '#E0B25A', archived: false, portrait: { hasPortrait: false, hasThumb: false, version: null } }] }) },
    {
      method: 'GET',
      pattern: /\/tabletop\/route(\?|$)/,
      respond: (url) => {
        const q = new URL(url, 'http://localhost').searchParams
        return json(200, routeAnswer(state, q.get('from') ?? '', q.get('to') ?? '', q.get('tokenId')))
      },
    },
    {
      method: 'GET',
      pattern: /\/tabletop\/reach(\?|$)/,
      respond: (url) => {
        const q = new URL(url, 'http://localhost').searchParams
        return json(200, reachAnswer(state, q.get('tokenId') ?? '', Number(q.get('budget'))))
      },
    },
    {
      method: 'GET',
      pattern: /\/tabletop\/los(\?|$)/,
      respond: (url) => {
        const q = new URL(url, 'http://localhost').searchParams
        return json(200, losAnswer(state, q.get('from') ?? '', q.get('to') ?? ''))
      },
    },
    {
      method: 'POST',
      pattern: /\/tabletop\/tokens$/,
      respond: (_u, body) => {
        const b = body as { name: string; kind: string; x?: number; y?: number; color?: string | null; icon?: string; npcCardId?: string | null; speed?: number | null }
        const x = b.x ?? 7
        const y = b.y ?? 5
        const occupant = state.tokens.find((t) => t.x === x && t.y === y)
        if (occupant) return json(409, { error: `Essa célula já está ocupada por ${occupant.name}.`, code: 'cell_occupied' })
        counter += 1
        const created = { ...token(`tok-${counter}`, b.name, b.kind, x, y, b.speed ?? null), color: b.color ?? null, icon: b.icon ?? '', npcCardId: b.npcCardId ?? null }
        state.tokens.push(created)
        if (!state.persisted) {
          state.persisted = true
          state.version = 1
        }
        return json(201, { token: created, tabletop: view().tabletop })
      },
    },
    {
      method: 'POST',
      pattern: /\/tabletop\/tokens\/[^/]+\/move$/,
      respond: (url, body) => {
        const b = body as { version: number; cell?: string }
        const target = state.tokens.find((t) => url.includes(`/${t.id}/move`))
        if (!target) return json(404, { error: 'Token não encontrado nesta campanha.' })
        if (target.version !== b.version) return json(409, { error: 'O mapa ou o token foi alterado em outra operação. Recarregue o Tabletop e tente de novo.', code: 'version_conflict' })
        const dest = parseCellLabel(b.cell ?? '')
        if (!dest) return json(400, { error: 'Célula inválida.' })
        const answer = routeAnswer(state, cellLabel(target.x, target.y), b.cell ?? '', target.id)
        if (!('ok' in answer) || !answer.ok || answer.withinSpeed === false) {
          return json(409, { error: 'message' in answer && answer.message ? answer.message : 'Caminho recusado.', code: 'code' in answer ? answer.code : 'out_of_speed', cost: 'cost' in answer ? answer.cost : null })
        }
        target.x = dest.x
        target.y = dest.y
        target.version += 1
        return json(200, { token: target, moved: true, route: { cost: answer.cost, cells: answer.steps } })
      },
    },
    {
      method: 'PATCH',
      pattern: /\/tabletop\/tokens\/[^/]+$/,
      respond: (url, body) => {
        const b = body as { version: number; name?: string; kind?: string; speed?: number | null }
        const target = state.tokens.find((t) => url.endsWith(t.id))
        if (!target) return json(404, { error: 'Token não encontrado nesta campanha.' })
        if (b.name !== undefined) target.name = b.name
        if (b.kind !== undefined) target.kind = b.kind
        if (b.speed !== undefined) target.speed = b.speed
        target.version += 1
        return json(200, { token: target, changed: true })
      },
    },
    {
      method: 'DELETE',
      pattern: /\/tabletop\/tokens\/[^/]+$/,
      respond: (url) => {
        state.tokens = state.tokens.filter((t) => !url.endsWith(t.id))
        return new Response(null, { status: 204 })
      },
    },
    {
      method: 'PUT',
      pattern: /\/tabletop\/map$/,
      respond: (_u, body) => {
        const b = body as { title: string; preset: string; cols: number; rows: number; expectedVersion: number; diagonalRule?: string }
        const outside = state.tokens.filter((t) => t.x >= b.cols || t.y >= b.rows)
        if (outside.length > 0) return json(409, { error: `Estes tokens ficariam fora do mapa menor: ${outside.map((t) => t.name).join(', ')}. Mova-os antes.`, code: 'tokens_outside' })
        Object.assign(state, { title: b.title, preset: b.preset, cols: b.cols, rows: b.rows, diagonalRule: b.diagonalRule ?? state.diagonalRule, persisted: true, version: state.version + 1 })
        return json(200, { tabletop: view().tabletop })
      },
    },
    {
      method: 'PUT',
      pattern: /\/tabletop\/cells$/,
      respond: (_u, body) => {
        const b = body as { expectedVersion: number; cells: Array<{ x: number; y: number; reset?: boolean; terrain?: string; [field: string]: unknown }> }
        if (b.expectedVersion !== state.version) return json(409, { error: 'O mapa ou o token foi alterado em outra operação. Recarregue o Tabletop e tente de novo.', code: 'version_conflict', currentVersion: state.version })
        for (const change of b.cells) {
          const { x, y, reset, ...fields } = change
          const k = key(x, y)
          if (reset === true) {
            delete state.overrides[k]
            continue
          }
          const defaults = typeof fields.terrain === 'string' && DEFAULT_CELLS[fields.terrain] ? DEFAULT_CELLS[fields.terrain] : {}
          state.overrides[k] = { ...state.overrides[k], ...defaults, ...(fields as Partial<MockCell>) }
        }
        state.persisted = true
        state.version += 1
        return json(200, { tabletop: view().tabletop, changed: b.cells.length })
      },
    },
    ...extraRoutes,
  ])
  restorers.push(mock.restore)
  let closed = 0
  render(<TabletopPanel campaignId={CAMPAIGN} campaignName="Campanha de teste" onClose={() => (closed += 1)} advancedDefault={advanced} />)
  return { calls: mock.calls as RecordedCall[], state, closed: () => closed }
}

const cell = (label: string) => document.querySelector(`polygon.tt-cell[data-cell="${label}"]`) as SVGPolygonElement
const tokenGroup = (id: string) => document.querySelector(`[data-token-id="${id}"]`) as SVGGElement
const posts = (calls: RecordedCall[], suffix: string) => calls.filter((c) => c.method === 'POST' && c.url.endsWith(suffix))
const sent = (calls: RecordedCall[], method: string, suffix: string) => calls.filter((c) => c.method === method && c.url.includes(suffix))

async function ready() {
  await screen.findByRole('toolbar', { name: 'Ferramentas do Tabletop' })
}

describe('Tabletop: tela e mapa', () => {
  it('abre com mapa isométrico, grade visível e uma célula por casa, com eixos A… e 1… e objetos do terreno', async () => {
    mount()
    await ready()
    assert.equal(document.querySelectorAll('polygon.tt-cell').length, 16 * 12)
    assert.ok(cell('A1') && cell('P12') && !cell('Q1'))
    // O losango da célula tem 4 vértices (inclinação isométrica 2:1).
    assert.equal(cell('A1').getAttribute('points'), '0,0 32,16 0,32 -32,16')
    const axes = [...document.querySelectorAll('.tt-axis')].map((e) => e.textContent)
    assert.deepEqual(axes.slice(0, 3), ['A', 'B', 'C'])
    assert.ok(axes.includes('P') && axes.includes('12'))
    assert.ok(screen.getByText(/16×12 casas/))
    assert.equal(document.querySelector('.tabletop-map')?.classList.contains('is-grid-off'), false, 'grade ligada por padrão')
    assert.ok(document.querySelectorAll('.tt-tree').length > 0, 'o campo tem árvore vinda do servidor')
  })

  it('Grade liga e desliga; Coordenadas mostra o nome em cada célula; as escolhas ficam guardadas na tela', async () => {
    mount()
    await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Grade' }))
    assert.equal(document.querySelector('.tabletop-map')?.classList.contains('is-grid-off'), true)
    assert.equal(document.querySelectorAll('.tt-cell-label').length, 0)
    fireEvent.click(screen.getByRole('button', { name: 'Coordenadas' }))
    assert.equal(document.querySelectorAll('.tt-cell-label').length, 192)
    assert.equal(document.querySelectorAll('.tt-cell-label')[0].textContent, 'A1')
    const saved = JSON.parse(window.localStorage.getItem('realm-tabletop:tabletop-prefs-v2') ?? '{}')
    assert.deepEqual([saved.showGrid, saved.showCoords], [false, true])
  })

  it('clicar numa casa a seleciona no mapa; o mouse só destaca a casa sob o ponteiro (o painel de célula saiu da tela)', async () => {
    mount()
    await ready()
    fireEvent.mouseMove(cell('C4'))
    assert.equal(document.querySelectorAll('.tt-hover').length, 1, 'a casa sob o mouse fica destacada')
    fireEvent.click(cell('F2'))
    fireEvent.mouseLeave(screen.getByTestId('tabletop-svg'))
    assert.equal(document.querySelectorAll('.tt-selected-cell').length, 1, 'a casa clicada continua selecionada')
  })

  it('"Fechar Tabletop" avisa quem abriu', async () => {
    const { closed } = mount()
    await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Fechar Tabletop' }))
    assert.equal(closed(), 1)
  })
})

describe('Tabletop: tokens', () => {
  it('adiciona um token na célula selecionada; o servidor recebe x,y e o deslocamento, e ele aparece na lista e no mapa', async () => {
    const { calls } = mount()
    await ready()
    fireEvent.click(cell('C4'))
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Kael' } })
    fireEvent.change(screen.getByLabelText('Tipo'), { target: { value: 'player' } })
    fireEvent.change(screen.getByLabelText('Ícone (até 4)'), { target: { value: 'K' } })
    fireEvent.change(screen.getByLabelText('Deslocamento (custo)'), { target: { value: '3' } })
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar token' }))
    await screen.findByRole('button', { name: /Selecionar Kael, Jogador, célula C4/ })
    const body = posts(calls, '/tabletop/tokens')[0].body as Record<string, unknown>
    assert.deepEqual([body.name, body.kind, body.x, body.y, body.icon, body.color, body.speed], ['Kael', 'player', 2, 3, 'K', null, 3])
    assert.equal(document.querySelectorAll('.tt-token').length, 1)
    assert.equal(document.querySelector('.tt-token-name')?.textContent, 'Kael')
    assert.equal(document.querySelector('.tt-token-icon')?.textContent, 'K')
  })

  it('deslocamento vazio é "sem limite" (envia null); deslocamento fora de 0–200 não envia', async () => {
    const { calls } = mount()
    await ready()
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Guarda' } })
    fireEvent.change(screen.getByLabelText('Deslocamento (custo)'), { target: { value: '500' } })
    assert.equal((screen.getByRole('button', { name: 'Adicionar token' }) as HTMLButtonElement).disabled, true)
    fireEvent.change(screen.getByLabelText('Deslocamento (custo)'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar token' }))
    await screen.findByRole('button', { name: /Selecionar Guarda/ })
    assert.equal((posts(calls, '/tabletop/tokens')[0].body as { speed: unknown }).speed, null)
  })

  it('sem célula escolhida o token vai sem posição (o servidor escolhe) e o nome é obrigatório', async () => {
    const { calls } = mount()
    await ready()
    assert.equal((screen.getByRole('button', { name: 'Adicionar token' }) as HTMLButtonElement).disabled, true)
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Guarda' } })
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar token' }))
    await screen.findByRole('button', { name: /Selecionar Guarda/ })
    const body = posts(calls, '/tabletop/tokens')[0].body as Record<string, unknown>
    assert.ok(!('x' in body) && !('y' in body))
  })

  it('vincular a uma ficha de NPC preenche o nome e envia o vínculo', async () => {
    const { calls } = mount()
    await ready()
    await screen.findByRole('option', { name: 'Lira Valen' })
    fireEvent.change(screen.getByLabelText('Ficha de NPC'), { target: { value: 'npc-1' } })
    assert.equal((screen.getByLabelText('Nome') as HTMLInputElement).value, 'Lira Valen')
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar token' }))
    await screen.findByRole('button', { name: /Selecionar Lira Valen/ })
    assert.equal((posts(calls, '/tabletop/tokens')[0].body as { npcCardId: string }).npcCardId, 'npc-1')
  })

  it('edita e remove com confirmação', async () => {
    const { state } = mount([token('t1', 'Kael', 'player', 2, 3)])
    await ready()
    fireEvent.click(await screen.findByRole('button', { name: 'Editar Kael' }))
    const form = screen.getByRole('form', { name: 'Editar token' })
    fireEvent.change(within(form).getByLabelText('Nome'), { target: { value: 'Kael, o Cinzento' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Salvar token' }))
    await screen.findByRole('button', { name: /Selecionar Kael, o Cinzento/ })
    assert.equal(state.tokens[0].name, 'Kael, o Cinzento')
    fireEvent.click(screen.getByRole('button', { name: 'Remover Kael, o Cinzento' }))
    assert.equal(state.tokens.length, 1, 'nada some antes de confirmar')
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar remoção' }))
    await waitFor(() => assert.equal(state.tokens.length, 0))
    await waitFor(() => assert.equal(document.querySelectorAll('.tt-token').length, 0))
  })
})

describe('Tabletop: movimento com prévia do servidor', () => {
  it('ferramenta Mover: um clique na casa livre anda até ela; o servidor valida o caminho e nada pede confirmação', async () => {
    const { calls, state } = mount([token('t1', 'Kael', 'player', 2, 3)])
    await ready()
    fireEvent.click(tokenGroup('t1'))
    fireEvent.click(screen.getByRole('button', { name: 'Mover' }))
    fireEvent.click(cell('F6'))
    await screen.findByText(/Kael foi para F6/)
    assert.match(sent(calls, 'GET', '/tabletop/route')[0].url, /from=C4&to=F6&tokenId=t1/)
    assert.deepEqual(posts(calls, '/move')[0].body, { version: 1, cell: 'F6' })
    assert.deepEqual([state.tokens[0].x, state.tokens[0].y], [5, 5])
    assert.equal(screen.queryByRole('button', { name: 'Mover por este caminho' }), null)
  })

  it('com um token selecionado, clicar numa casa livre anda com ele, e cada clique seguinte anda de novo; sem token, clicar só seleciona a casa', async () => {
    const { calls, state } = mount([token('t1', 'Kael', 'player', 2, 3)])
    await ready()
    fireEvent.click(cell('B2'))
    assert.equal(posts(calls, '/move').length, 0)
    assert.equal(sent(calls, 'GET', '/tabletop/route').length, 0)
    assert.equal(document.querySelectorAll('.tt-selected-cell').length, 1, 'a casa B2 ficou selecionada')
    fireEvent.click(tokenGroup('t1'))
    fireEvent.click(cell('F6'))
    await screen.findByText(/Kael foi para F6/)
    fireEvent.click(cell('G6'))
    await screen.findByText(/Kael foi para G6/)
    assert.deepEqual(posts(calls, '/move').map((c) => (c.body as { cell: string }).cell), ['F6', 'G6'])
    assert.deepEqual([state.tokens[0].x, state.tokens[0].y], [6, 5])
  })

  it('mover para célula ocupada não consulta nem move: a seleção vai para quem está lá', async () => {
    const { calls } = mount([token('t1', 'Kael', 'player', 2, 3), token('t2', 'Guarda', 'enemy', 5, 5)])
    await ready()
    fireEvent.click(tokenGroup('t1'))
    fireEvent.click(screen.getByRole('button', { name: 'Mover' }))
    fireEvent.click(cell('F6'))
    assert.equal(posts(calls, '/move').length, 0)
    assert.equal(tokenGroup('t2').classList.contains('is-selected'), true)
  })

  it('setas do teclado movem uma casa por vez pelos eixos; no limite do mapa avisa e não envia', async () => {
    // Mapa sem árvores: B2 é árvore no desenho do campo e o servidor recusaria o passo.
    const { calls } = mount([token('t1', 'Kael', 'player', 0, 0)], [], { preset: 'vazio' })
    await ready()
    fireEvent.click(tokenGroup('t1'))
    const map = screen.getByRole('application')
    fireEvent.keyDown(map, { key: 'ArrowRight' })
    await screen.findByRole('button', { name: /célula B1/ })
    fireEvent.keyDown(map, { key: 'ArrowDown' })
    await screen.findByRole('button', { name: /célula B2/ })
    assert.deepEqual(posts(calls, '/move').map((c) => (c.body as { cell: string }).cell), ['B1', 'B2'])
    fireEvent.keyDown(map, { key: 'ArrowUp' })
    await screen.findByRole('button', { name: /célula B1/ })
    fireEvent.keyDown(map, { key: 'ArrowUp' })
    await screen.findByText(/fora do mapa/)
    assert.equal(posts(calls, '/move').length, 3)
  })

  it('caminho acima do deslocamento do token: a tela mostra o custo e não deixa mover', async () => {
    const { calls } = mount([token('t1', 'Kael', 'player', 2, 3, 2)])
    await ready()
    fireEvent.click(tokenGroup('t1'))
    fireEvent.click(screen.getByRole('button', { name: 'Mover' }))
    fireEvent.click(cell('F6'))
    assert.match((await screen.findByTestId('route-speed')).textContent ?? '', /Acima do deslocamento: o caminho custa 3 e o token desloca 2/)
    assert.equal((screen.getByRole('button', { name: 'Mover por este caminho' }) as HTMLButtonElement).disabled, true)
    assert.equal(posts(calls, '/move').length, 0)
  })

  it('o clique que anda é recusado pelo servidor se a versão estiver velha (outra aba mexeu); o token não sai do lugar', async () => {
    const { state } = mount([token('t1', 'Kael', 'player', 2, 3)])
    await ready()
    state.tokens[0].version = 5 // alguém mexeu em outra aba
    fireEvent.click(tokenGroup('t1'))
    fireEvent.click(screen.getByRole('button', { name: 'Mover' }))
    fireEvent.click(cell('F6'))
    await screen.findByText(/alterado em outra operação/)
    await screen.findByRole('button', { name: /célula C4/ })
    assert.deepEqual([state.tokens[0].x, state.tokens[0].y], [2, 3])
  })

  it('Mostrar alcance pede ao servidor as casas dentro do custo; o campo "Alcance" ajusta o custo', async () => {
    const { calls } = mount([token('t1', 'Kael', 'player', 5, 5)])
    await ready()
    fireEvent.click(tokenGroup('t1'))
    assert.equal(document.querySelectorAll('.tt-range').length, 0)
    fireEvent.click(screen.getByLabelText('Mostrar alcance'))
    await waitFor(() => assert.ok(document.querySelectorAll('.tt-range').length > 8))
    assert.ok(sent(calls, 'GET', '/tabletop/reach').length > 0)
    fireEvent.change(screen.getByLabelText('Alcance em custo'), { target: { value: '1' } })
    // Custo 1 a partir de F6: as 8 casas vizinhas.
    await waitFor(() => assert.equal(document.querySelectorAll('.tt-range').length, 8))
    assert.match(screen.getByTestId('reach-summary').textContent ?? '', /8 casas dentro do custo 1/)
  })

  it('Centralizar mapa e os botões de zoom mudam a vista; Centralizar no token precisa de seleção', async () => {
    mount([token('t1', 'Kael', 'player', 14, 10)])
    await ready()
    const group = () => document.querySelector('.tabletop-svg > g')?.getAttribute('transform') ?? ''
    const initial = group()
    fireEvent.click(screen.getByRole('button', { name: 'Aumentar zoom' }))
    assert.notEqual(group(), initial)
    assert.equal((screen.getByRole('button', { name: 'Centralizar no token' }) as HTMLButtonElement).disabled, true)
    fireEvent.click(tokenGroup('t1'))
    fireEvent.click(screen.getByRole('button', { name: 'Centralizar no token' }))
    assert.match(group(), /translate\(-?\d/)
    fireEvent.click(screen.getByRole('button', { name: 'Centralizar mapa' }))
    assert.equal(group(), initial)
  })
})

describe('Tabletop: linha de visão e cobertura', () => {
  it('parede entre dois pontos: a visão aparece bloqueada pela casa certa; sem parede, a visão fica livre', async () => {
    const { calls } = mount([], [], { preset: 'vazio', overrides: { '2,2': { terrain: 'wall', walkable: false, blocksSight: true, cover: 'full', moveCost: 0 } } })
    await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Linha de visão' }))
    fireEvent.click(cell('A3'))
    fireEvent.click(cell('F3'))
    assert.match((await screen.findByTestId('los-verdict')).textContent ?? '', /Visão bloqueada em C3: parede bloqueia a visão/)
    assert.equal(document.querySelectorAll('.tt-los-block').length, 1, 'a casa que bloqueia aparece marcada')
    assert.ok(sent(calls, 'GET', '/tabletop/los').some((c) => /from=A3&to=F3/.test(c.url)))
    fireEvent.click(cell('A5'))
    await screen.findByText('Visão livre')
    assert.equal(document.querySelectorAll('.tt-los-block').length, 0)
  })

  it('a linha de visão não move nada e não exige token', async () => {
    const { calls } = mount([token('t1', 'Kael', 'player', 2, 3)])
    await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Linha de visão' }))
    fireEvent.click(cell('A1'))
    fireEvent.click(cell('B2'))
    await screen.findByText('Visão livre')
    assert.equal(posts(calls, '/move').length, 0)
  })
})

describe('Tabletop: editor de terreno', () => {
  it('marca casas, aplica "Parede" num lote (mapa ainda não gravado, versão 0), mostra o bloqueio e restaura o padrão', async () => {
    const { calls } = mount([], [], { preset: 'vazio' })
    await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Terreno' }))
    fireEvent.click(cell('C3'))
    fireEvent.click(cell('D3'))
    assert.equal(screen.getByTestId('edit-list').textContent, 'C3, D3')
    fireEvent.change(screen.getByLabelText('Tipo de terreno'), { target: { value: 'wall' } })
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar às casas marcadas' }))
    await screen.findByText('2 casas atualizadas.')
    const put = sent(calls, 'PUT', '/tabletop/cells')[0]
    assert.deepEqual(put.body, { expectedVersion: 0, cells: [{ x: 2, y: 2, terrain: 'wall' }, { x: 3, y: 2, terrain: 'wall' }] })
    await waitFor(() => assert.ok(cell('C3').classList.contains('is-blocked')))
    assert.equal(document.querySelectorAll('.tt-wall').length, 2, 'paredes desenhadas a partir do servidor')
    // Objetos não capturam clique: o topo de uma parede cobre a casa de trás e o clique tem de cair no chão certo.
    for (const object of document.querySelectorAll('.tt-object')) assert.equal(object.getAttribute('pointer-events'), 'none')

    fireEvent.click(cell('C3'))
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar padrão' }))
    await screen.findByText('Padrão do desenho restaurado nas casas marcadas.')
    assert.deepEqual(sent(calls, 'PUT', '/tabletop/cells')[1].body, { expectedVersion: 1, cells: [{ x: 2, y: 2, reset: true }] })
    await waitFor(() => assert.equal(cell('C3').classList.contains('is-blocked'), false))
  })

  it('propriedades avançadas vão só com os campos mudados; "Manter" não envia nada e sem mudança não grava', async () => {
    const { calls } = mount([], [], { preset: 'vazio' })
    await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Terreno' }))
    fireEvent.click(cell('B2'))
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar às casas marcadas' }))
    await screen.findByText(/Escolha ao menos um campo para alterar/)
    assert.equal(sent(calls, 'PUT', '/tabletop/cells').length, 0)
    fireEvent.change(screen.getByLabelText('Custo para entrar (1 a 9)'), { target: { value: '12' } })
    assert.match(screen.getByText('O custo para entrar vai de 1 a 9.').textContent ?? '', /1 a 9/)
    assert.equal((screen.getByRole('button', { name: 'Aplicar às casas marcadas' }) as HTMLButtonElement).disabled, true)
    fireEvent.change(screen.getByLabelText('Custo para entrar (1 a 9)'), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText('Bloqueia a visão'), { target: { value: 'yes' } })
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar às casas marcadas' }))
    await screen.findByText('Alterações gravadas no servidor.')
    assert.deepEqual(sent(calls, 'PUT', '/tabletop/cells')[0].body, { expectedVersion: 0, cells: [{ x: 1, y: 1, moveCost: 2, blocksSight: true }] })
  })
})

describe('Tabletop: mapa, persistência e erros', () => {
  it('troca o desenho, o tamanho e a regra das diagonais; reduzir deixando token fora mostra o aviso e mantém o mapa', async () => {
    const { state, calls } = mount([token('t1', 'Longe', 'npc', 14, 10)])
    await ready()
    const summary = await screen.findByText('Mapa: desenho, tamanho e diagonais')
    const form = summary.closest('details') as HTMLDetailsElement
    form.open = true
    fireEvent.change(within(form).getByLabelText('Desenho'), { target: { value: 'masmorra' } })
    fireEvent.change(within(form).getByLabelText('Colunas (letras)'), { target: { value: '8' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Aplicar mapa' }))
    await within(form).findByText(/ficariam fora do mapa menor: Longe/)
    assert.deepEqual([state.cols, state.preset], [16, 'campo'])
    fireEvent.change(within(form).getByLabelText('Colunas (letras)'), { target: { value: '20' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Aplicar mapa' }))
    await waitFor(() => assert.equal(document.querySelectorAll('polygon.tt-cell').length, 20 * 12))
    assert.deepEqual(calls.filter((c) => c.method === 'PUT').at(-1)?.body, { title: 'Mapa da campanha', preset: 'masmorra', cols: 20, rows: 12, expectedVersion: 1, diagonalRule: 'uniform' })
    assert.equal(document.querySelectorAll('.tt-wall').length > 0, true, 'masmorra tem paredes vindas do servidor')
  })

  it('migração pendente: mostra "indisponível" e não cria nada', async () => {
    const mock = installFetch([
      { method: 'GET', pattern: /\/tabletop$/, respond: () => json(409, { error: 'O Tabletop ainda não está disponível neste banco (migração 0013 pendente). Nada foi alterado.', code: 'tabletop_migration_pending' }) },
      { method: 'GET', pattern: /npc-cards$/, respond: () => json(200, { cards: [] }) },
    ])
    restorers.push(mock.restore)
    render(<TabletopPanel campaignId={CAMPAIGN} campaignName="X" onClose={() => undefined} advancedDefault />)
    await screen.findByText('Tabletop indisponível neste banco')
    assert.ok(screen.getByText(/migração 0013 pendente/))
    assert.equal(screen.queryByRole('toolbar'), null)
    assert.equal(mock.calls.filter((c) => c.method !== 'GET').length, 0)
  })

  it('falha de rede: mostra o erro com "Tentar novamente"', async () => {
    const mock = installFetch([{ method: 'GET', pattern: /npc-cards$/, respond: () => json(200, { cards: [] }) }])
    restorers.push(mock.restore)
    render(<TabletopPanel campaignId={CAMPAIGN} campaignName="X" onClose={() => undefined} advancedDefault />)
    await screen.findByRole('alert')
    assert.ok(screen.getByRole('button', { name: 'Tentar novamente' }))
  })
})

describe('Cabeçalho: botão Tabletop', () => {
  it('não diz mais "em breve": abre e fecha, e fica desligado sem campanha real', () => {
    let toggles = 0
    const { rerender } = render(<CampaignHeader name="Campanha" meta="" isReal onOpenNotes={() => undefined} tabletopOpen={false} onToggleTabletop={() => (toggles += 1)} />)
    const button = screen.getByRole('button', { name: 'Tabletop' }) as HTMLButtonElement
    assert.equal(button.disabled, false)
    assert.equal(button.getAttribute('aria-pressed'), 'false')
    assert.equal(screen.queryByText(/em breve/i), null)
    fireEvent.click(button)
    assert.equal(toggles, 1)
    rerender(<CampaignHeader name="Campanha" meta="" isReal onOpenNotes={() => undefined} tabletopOpen onToggleTabletop={() => undefined} />)
    assert.equal(screen.getByRole('button', { name: 'Tabletop' }).getAttribute('aria-pressed'), 'true')
    rerender(<CampaignHeader name="Nenhuma" meta="" isReal={false} onOpenNotes={() => undefined} />)
    assert.equal((screen.getByRole('button', { name: 'Tabletop' }) as HTMLButtonElement).disabled, true)
  })
})

describe('Tabletop: assistente de IA', () => {
  const planBody = {
    provider: 'modelo-falso',
    durationMs: 800,
    items: [
      { index: 0, status: 'ok', reason: null, summary: 'Mover "Kael" de C4 para F4 (3 casas)', op: {}, before: { posição: 'C4' }, after: { posição: 'F4', distância: '3 casas (sem diagonal: 3)' } },
      { index: 1, status: 'rejected', reason: 'a célula G4 já está ocupada por Guarda', summary: 'Mover "Kael"', op: null, before: null, after: null },
    ],
    operations: [{ op: 'move_token', tokenId: 't1', x: 5, y: 3 }],
    expected: { tabletop: 1, tokens: { t1: 1 } },
  }

  it('gera a prévia, mostra o que muda e o que foi recusado, e só grava depois da confirmação; depois recarrega o mapa', async () => {
    const { calls, state } = mount([token('t1', 'Kael', 'player', 2, 3)], [
      { method: 'POST', pattern: /assistants\/tabletop\/plan$/, respond: () => json(200, planBody) },
      {
        method: 'POST',
        pattern: /assistants\/tabletop\/apply$/,
        respond: () => {
          state.tokens[0].x = 5
          state.tokens[0].version += 1
          return json(200, { created: 0, moved: 1, updated: 0 })
        },
      },
    ])
    await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Assistente de IA' }))
    const generate = screen.getByRole('button', { name: 'Gerar prévia' }) as HTMLButtonElement
    assert.equal(generate.disabled, true, 'sem instrução não gera')
    fireEvent.change(screen.getByLabelText('Instruções'), { target: { value: 'leve o Kael para F4' } })
    fireEvent.click(generate)
    await screen.findByText(/1 operação válida, 1 recusada/)
    assert.ok(screen.getByText('Mover "Kael" de C4 para F4 (3 casas)'))
    assert.match(screen.getByText(/Motivo: a célula G4 já está ocupada/).textContent ?? '', /Guarda/)
    assert.ok(screen.getByText('posição — antes'))
    assert.ok(screen.getByText('posição — depois'))
    assert.ok(screen.getByText('distância'))
    assert.equal(calls.filter((c) => c.url.endsWith('/apply')).length, 0, 'a prévia não grava')
    assert.deepEqual(calls.find((c) => c.url.endsWith('/plan'))?.body, { instruction: 'leve o Kael para F4', useCampaignContext: false })
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar 1 operação' }))
    assert.equal(calls.filter((c) => c.url.endsWith('/apply')).length, 0, 'ainda falta a segunda confirmação')
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar e aplicar' }))
    await screen.findByText('Plano do assistente aplicado.')
    assert.deepEqual(calls.find((c) => c.url.endsWith('/apply'))?.body, { operations: planBody.operations, expected: planBody.expected, confirm: true })
    await screen.findByRole('button', { name: /Selecionar Kael, Jogador, célula F4/ })
    assert.equal(screen.queryByRole('dialog'), null, 'o diálogo fecha')
  })

  it('a cena da campanha basta como fonte; cancelar não grava nada', async () => {
    const { calls } = mount([], [{ method: 'POST', pattern: /assistants\/tabletop\/plan$/, respond: () => json(200, { ...planBody, items: [], operations: [] }) }])
    await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Assistente de IA' }))
    const generate = screen.getByRole('button', { name: 'Gerar prévia' }) as HTMLButtonElement
    fireEvent.click(screen.getByLabelText(/Usar a cena da campanha/))
    assert.equal(generate.disabled, false)
    fireEvent.click(generate)
    await screen.findByText(/O assistente não propôs nenhuma mudança/)
    assert.deepEqual(calls.find((c) => c.url.endsWith('/plan'))?.body, { instruction: '', useCampaignContext: true })
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancelar' })[0])
    assert.equal(screen.queryByRole('dialog'), null)
    assert.equal(calls.filter((c) => c.url.endsWith('/apply')).length, 0)
  })

  it('plano velho (409): mostra o erro, volta para gerar de novo e não muda o mapa', async () => {
    mount([token('t1', 'Kael', 'player', 2, 3)], [
      { method: 'POST', pattern: /assistants\/tabletop\/plan$/, respond: () => json(200, planBody) },
      { method: 'POST', pattern: /assistants\/tabletop\/apply$/, respond: () => json(409, { error: 'Um token mudou depois da prévia. Gere o plano de novo.', code: 'plan_stale' }) },
    ])
    await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Assistente de IA' }))
    fireEvent.change(screen.getByLabelText('Instruções'), { target: { value: 'x' } })
    fireEvent.click(screen.getByRole('button', { name: 'Gerar prévia' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Aplicar 1 operação' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar e aplicar' }))
    assert.match((await screen.findByRole('alert')).textContent ?? '', /Gere o plano de novo/)
    assert.ok(screen.getByRole('button', { name: 'Gerar prévia' }))
    assert.ok(screen.getByRole('button', { name: /Selecionar Kael, Jogador, célula C4/ }))
  })
})

// Etapa 4: a imagem salva do cenário ativo aparece no mapa também no modo simples (antes só existia no painel avançado).
describe('Tabletop: imagem do cenário no modo simples', () => {
  it('a imagem salva do cenário ativo aparece no mapa sem abrir o modo avançado', async () => {
    const art = {
      url: `/campaigns/${CAMPAIGN}/tabletop/scenarios/scenario-main/art/image?v=3`,
      mimeType: 'image/png',
      pixelWidth: 512,
      pixelHeight: 512,
      byteSize: 1000,
      originX: -100,
      originY: 0,
      scale: 1.5,
      opacity: 0.8,
      visible: true,
      version: 3,
      updatedAt: '2026-11-25T12:00:00.000Z',
    }
    const scenario = {
      id: 'scenario-main',
      name: 'Mapa da campanha',
      description: '',
      narrativeLocation: '',
      environment: 'exterior',
      environmentLabel: 'Exterior',
      preset: 'campo',
      cols: 16,
      rows: 12,
      metersPerCell: 1.5,
      widthMeters: 24,
      heightMeters: 18,
      diagonalRule: 'uniform',
      active: true,
      archived: false,
      archivedAt: null,
      lastVisitedAt: null,
      version: 1,
      createdAt: '2026-11-25T12:00:00.000Z',
      updatedAt: '2026-11-25T12:00:00.000Z',
      tokenCount: 0,
      art,
      visualPrompt: '',
    }
    const list = { activeScenarioId: 'scenario-main', scenarios: [scenario] }
    mount([], [{ method: 'GET', pattern: /\/tabletop\/scenarios(\?|$)/, respond: () => json(200, list) }], {}, false)
    await waitFor(() => assert.ok(document.querySelector('svg image.tt-art'), 'a imagem do cenário deveria estar no mapa'))
    const image = document.querySelector('svg image.tt-art') as SVGImageElement
    assert.equal(image.getAttribute('href'), `/api${art.url}`)
    assert.equal(Number(image.getAttribute('opacity')), 0.8)
  })
})

describe('Tabletop: modo simples (padrão) e modo avançado', () => {
  beforeEach(() => {
    window.localStorage.removeItem('realm-tabletop:modo-avancado-v2')
  })

  it('por padrão mostra o mapa, o zoom discreto, Cenários e Opções; sem barra de ferramentas nem painel técnico', async () => {
    mount([], [], {}, false)
    await screen.findByRole('button', { name: 'Cenários' })
    assert.equal(screen.queryByRole('toolbar', { name: 'Ferramentas do Tabletop' }), null, 'sem barra de ferramentas')
    assert.equal(screen.queryByRole('complementary', { name: 'Painel do Tabletop' }), null, 'sem painel técnico')
    assert.equal(screen.queryByRole('button', { name: 'Mover' }), null, 'mover fica no modo avançado')
    assert.ok(screen.getByRole('group', { name: 'Zoom do mapa' }), 'zoom discreto sobre o mapa')
    assert.ok(screen.getByRole('button', { name: 'Ajustar mapa à janela' }))
  })

  it('Opções liga o modo avançado, que mostra as ferramentas; a escolha fica salva no navegador', async () => {
    mount([], [], {}, false)
    fireEvent.click(await screen.findByRole('button', { name: 'Opções' }))
    const dialog = screen.getByRole('dialog', { name: 'Opções do Tabletop' })
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Modo avançado/ }))
    await screen.findByRole('toolbar', { name: 'Ferramentas do Tabletop' })
    assert.equal(window.localStorage.getItem('realm-tabletop:modo-avancado-v2'), '1')
  })

  it('Cenários abre a biblioteca numa gaveta sobre o mapa, sem ligar o modo avançado', async () => {
    mount([], [], {}, false)
    fireEvent.click(await screen.findByRole('button', { name: 'Cenários' }))
    const drawer = screen.getByRole('dialog', { name: 'Cenários do Tabletop' })
    assert.ok(within(drawer).getByRole('button', { name: 'Fechar cenários' }))
    assert.equal(screen.queryByRole('toolbar', { name: 'Ferramentas do Tabletop' }), null)
    fireEvent.click(within(drawer).getByRole('button', { name: 'Fechar cenários' }))
    assert.equal(screen.queryByRole('dialog', { name: 'Cenários do Tabletop' }), null)
  })
})