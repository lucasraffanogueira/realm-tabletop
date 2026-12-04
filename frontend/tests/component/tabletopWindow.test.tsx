// Janela flutuante do Tabletop: controles (minimizar, restaurar, maximizar, fechar), memória no navegador e limites de tamanho.
import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { TabletopWindow, TABLETOP_WINDOW_KEY, WINDOW_MIN_H, WINDOW_MIN_W, defaultRect, fitRect, readWindowState, resizeRect } from '../../src/components/TabletopWindow'

beforeEach(() => {
  window.localStorage.removeItem(TABLETOP_WINDOW_KEY)
})
afterEach(() => {
  cleanup()
})

function renderWindow(onClose = () => undefined) {
  return render(
    <div style={{ position: 'relative', width: 1000, height: 700 }}>
      <TabletopWindow title="Tabletop · Campanha de teste" onClose={onClose}>
        <p>conteúdo do mapa</p>
      </TabletopWindow>
    </div>,
  )
}

const bodyOf = () => screen.getByText('conteúdo do mapa').closest('.tt-window-body') as HTMLElement

describe('janela do Tabletop: controles', () => {
  it('minimizar esconde o conteúdo e restaurar o mostra de novo; o botão muda de nome', () => {
    renderWindow()
    assert.equal(bodyOf().hasAttribute('hidden'), false)
    fireEvent.click(screen.getByRole('button', { name: 'Minimizar Tabletop' }))
    assert.equal(bodyOf().hasAttribute('hidden'), true, 'minimizada: conteúdo escondido')
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar Tabletop' }))
    assert.equal(bodyOf().hasAttribute('hidden'), false, 'restaurada: conteúdo visível')
  })

  it('maximizar ocupa a área toda e o botão volta ao tamanho anterior', () => {
    renderWindow()
    fireEvent.click(screen.getByRole('button', { name: 'Maximizar Tabletop' }))
    const frame = screen.getByRole('region', { name: 'Janela: Tabletop · Campanha de teste' })
    assert.ok(frame.classList.contains('is-maximized'), 'marcada como maximizada')
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar tamanho do Tabletop' }))
    assert.ok(frame.classList.contains('is-normal'), 'volta ao tamanho normal')
  })

  it('fechar avisa quem abriu a janela', () => {
    let closed = 0
    renderWindow(() => {
      closed += 1
    })
    fireEvent.click(screen.getByRole('button', { name: 'Fechar Tabletop' }))
    assert.equal(closed, 1)
  })
})

describe('janela do Tabletop: memória no navegador', () => {
  it('guarda o modo ao minimizar e o reabre assim na próxima vez', () => {
    const first = renderWindow()
    fireEvent.click(screen.getByRole('button', { name: 'Minimizar Tabletop' }))
    const saved = readWindowState()
    assert.equal(saved?.mode, 'minimized', 'o modo minimizado foi salvo')
    first.unmount()
    renderWindow()
    assert.equal(bodyOf().hasAttribute('hidden'), true, 'reaberta minimizada')
  })

  it('um valor salvo inválido é ignorado (usa o padrão)', () => {
    window.localStorage.setItem(TABLETOP_WINDOW_KEY, '{"rect":{"x":"a"},"mode":"xyz"}')
    assert.equal(readWindowState(), null)
    window.localStorage.setItem(TABLETOP_WINDOW_KEY, 'não é json')
    assert.equal(readWindowState(), null)
  })
})

describe('janela do Tabletop: geometria', () => {
  it('encaixar mantém a janela dentro da área e respeita o tamanho mínimo quando a área permite', () => {
    const r = fitRect({ x: 900, y: 690, w: 2000, h: 50 }, 1000, 700)
    assert.ok(r.x >= 0 && r.x + r.w <= 1000, 'horizontal dentro da área')
    assert.ok(r.y >= 0 && r.y <= 700, 'vertical dentro da área')
    assert.ok(r.w <= 1000 && r.h >= WINDOW_MIN_H, 'não passa da área e não fica menor que o mínimo')
  })

  it('redimensionar pelo canto respeita o tamanho mínimo', () => {
    const r = resizeRect({ x: 100, y: 50, w: 500, h: 400 }, 'se', -1000, -1000, 1000, 800)
    assert.deepEqual(r, { x: 100, y: 50, w: WINDOW_MIN_W, h: WINDOW_MIN_H })
  })

  it('redimensionar pela esquerda não sai da área', () => {
    const r = resizeRect({ x: 10, y: 10, w: 300, h: 300 }, 'nw', -100, -100, 1000, 800)
    assert.equal(r.x, 0)
    assert.equal(r.w, 310)
  })

  it('o padrão é uma janela compacta no canto direito, com margem', () => {
    assert.deepEqual(defaultRect(1000, 700), { x: 348, y: 12, w: 640, h: 560 })
  })
})
