// Planta do cenário proposto (etapa 3): nomes acessíveis com a casa, setas com o foco, arrastar um token ou objeto e
// soltar fora de lugar sem gravar nada. Nenhum teste aqui chama o servidor: a planta só devolve a posição escolhida.
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { LocationPlanPreview, type PlanToken } from '../../src/components/LocationPlanPreview'
import type { ProposalFeature } from '../../src/api/locationSuggestionsApi'

afterEach(() => {
  cleanup()
})

const CELL = 26
const PAD = 6
const COLS = 12
const ROWS = 10
// Medida do SVG na tela igual à do viewBox: uma unidade do SVG vale um pixel da tela.
const VIEW_W = COLS * CELL + PAD * 2
const VIEW_H = ROWS * CELL + PAD * 2

// Centro da casa (x, y) na tela, com a tela do SVG igual ao viewBox.
const centerOf = (x: number, y: number) => ({ clientX: PAD + x * CELL + CELL / 2, clientY: PAD + y * CELL + CELL / 2 })

const features: ProposalFeature[] = [
  { kind: 'wall', x: 2, y: 2, label: '' },
  { kind: 'door', x: 0, y: 3, label: 'Entrada da taverna' },
]

const tokens: PlanToken[] = [
  { id: 'lia', name: 'Lia', kind: 'player', x: 3, y: 2, chosen: false },
  { id: 'brenn', name: 'Brenn', kind: 'npc', x: 5, y: 5, chosen: true },
]

function renderPlan(overrides: { onMoveFeature?: (index: number, cell: { x: number; y: number }) => void; onMoveToken?: (id: string, cell: { x: number; y: number }) => void; disabled?: boolean } = {}) {
  const moved: Array<{ kind: string; ref: string | number; x: number; y: number }> = []
  const view = render(
    <LocationPlanPreview
      cols={COLS}
      rows={ROWS}
      features={features}
      tokens={tokens}
      disabled={overrides.disabled}
      onMoveFeature={(index, cell) => {
        moved.push({ kind: 'feature', ref: index, ...cell })
        overrides.onMoveFeature?.(index, cell)
      }}
      onMoveToken={(id, cell) => {
        moved.push({ kind: 'token', ref: id, ...cell })
        overrides.onMoveToken?.(id, cell)
      }}
    />,
  )
  return { ...view, moved }
}

// Faz a tela do SVG coincidir com o viewBox, para que clientX/clientY virem casas corretamente.
// A planta só lê a medida do próprio SVG; o jsdom não tem classe SVGSVGElement, então a medida é trocada no protótipo comum.
function stubSvgRect() {
  const original = Element.prototype.getBoundingClientRect
  Element.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: VIEW_W, height: VIEW_H, right: VIEW_W, bottom: VIEW_H, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
  return () => {
    Element.prototype.getBoundingClientRect = original
  }
}

describe('planta do cenário proposto', () => {
  it('nomeia cada token e cada objeto com a casa, e marca o que é só sugestão', () => {
    renderPlan()
    assert.ok(screen.getByRole('group', { name: 'Planta do cenário proposto' }))
    const lia = screen.getByRole('button', { name: /^Lia, D3\./ })
    assert.match(lia.getAttribute('aria-label') ?? '', /Posição sugerida pela narrativa: ainda não se move/)
    const brenn = screen.getByRole('button', { name: /^Brenn, F6\./ })
    assert.match(brenn.getAttribute('aria-label') ?? '', /Entra neste cenário ao criar/)
    assert.ok(screen.getByRole('button', { name: /^Entrada da taverna, A4\./ }), 'o objeto usa o rótulo digitado')
    assert.ok(screen.getByRole('button', { name: /^Parede, C3\./ }), 'sem rótulo, usa o nome do tipo')
  })

  it('a legenda lista só os tipos presentes e explica o tracejado', () => {
    renderPlan()
    const legend = screen.getByRole('list', { name: 'Legenda da planta' })
    assert.ok(legend.textContent?.includes('Parede'))
    assert.ok(legend.textContent?.includes('Porta'))
    assert.ok(legend.textContent?.includes('tracejado'))
    assert.equal(legend.textContent?.includes('Escada'), false, 'tipo ausente não aparece')
  })

  it('setas movem o token uma casa com o foco (a partir da posição atual do token)', () => {
    const { moved } = renderPlan()
    const lia = screen.getByRole('button', { name: /^Lia, / })
    fireEvent.keyDown(lia, { key: 'ArrowRight' })
    assert.deepEqual(moved, [{ kind: 'token', ref: 'lia', x: 4, y: 2 }])
  })

  it('seta para baixo move o token para a casa de baixo', () => {
    const { moved } = renderPlan({})
    const brenn = screen.getByRole('button', { name: /^Brenn, / })
    // Brenn está em (5, 5): a casa de baixo é (5, 6), dentro da planta de 12 x 10.
    fireEvent.keyDown(brenn, { key: 'ArrowDown' })
    assert.deepEqual(moved, [{ kind: 'token', ref: 'brenn', x: 5, y: 6 }])
  })

  it('uma tecla que não sai da casa, ou fora das setas, não grava nada', () => {
    const { moved } = renderPlan()
    const door = screen.getByRole('button', { name: /^Entrada da taverna, / })
    fireEvent.keyDown(door, { key: 'ArrowLeft' })
    fireEvent.keyDown(door, { key: 'a' })
    assert.deepEqual(moved, [], 'a porta está na borda esquerda e a letra não é seta')
  })

  it('arrastar um token para outra casa grava a casa de destino, uma única vez', () => {
    const restore = stubSvgRect()
    try {
      const { moved, container } = renderPlan()
      const svg = screen.getByTestId('plan-svg')
      const lia = screen.getByRole('button', { name: /^Lia, / })
      fireEvent.pointerDown(lia, { button: 0, ...centerOf(3, 2) })
      fireEvent.pointerMove(svg, centerOf(4, 2))
      fireEvent.pointerMove(svg, centerOf(6, 4))
      fireEvent.pointerUp(svg, centerOf(6, 4))
      assert.deepEqual(moved, [{ kind: 'token', ref: 'lia', x: 6, y: 4 }])
      assert.equal(container.querySelectorAll('.plan-token').length, 2)
    } finally {
      restore()
    }
  })

  it('soltar no mesmo lugar não grava nada (um token sugerido não vira escolhido)', () => {
    const restore = stubSvgRect()
    try {
      const { moved } = renderPlan()
      const svg = screen.getByTestId('plan-svg')
      const lia = screen.getByRole('button', { name: /^Lia, / })
      fireEvent.pointerDown(lia, { button: 0, ...centerOf(3, 2) })
      fireEvent.pointerMove(svg, centerOf(4, 2))
      fireEvent.pointerMove(svg, centerOf(3, 2))
      fireEvent.pointerUp(svg, centerOf(3, 2))
      assert.deepEqual(moved, [])
    } finally {
      restore()
    }
  })

  it('arrastar um objeto grava a casa de destino pelo índice do objeto', () => {
    const restore = stubSvgRect()
    try {
      const { moved } = renderPlan()
      const svg = screen.getByTestId('plan-svg')
      const door = screen.getByRole('button', { name: /^Entrada da taverna, / })
      fireEvent.pointerDown(door, { button: 0, ...centerOf(0, 3) })
      fireEvent.pointerMove(svg, centerOf(1, 3))
      fireEvent.pointerUp(svg, centerOf(1, 3))
      assert.deepEqual(moved, [{ kind: 'feature', ref: 1, x: 1, y: 3 }])
    } finally {
      restore()
    }
  })

  it('com a planta desabilitada, nada se move nem com seta nem com arrasto', () => {
    const restore = stubSvgRect()
    try {
      const { moved } = renderPlan({ disabled: true })
      const svg = screen.getByTestId('plan-svg')
      const lia = screen.getByRole('button', { name: /^Lia, / })
      assert.equal(lia.getAttribute('tabindex'), '-1')
      fireEvent.keyDown(lia, { key: 'ArrowRight' })
      fireEvent.pointerDown(lia, { button: 0, ...centerOf(3, 2) })
      fireEvent.pointerMove(svg, centerOf(6, 4))
      fireEvent.pointerUp(svg, centerOf(6, 4))
      assert.deepEqual(moved, [])
    } finally {
      restore()
    }
  })
})
