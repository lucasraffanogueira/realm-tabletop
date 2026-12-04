// Geometria isométrica do Tabletop: projeção 2:1, rótulos de célula, hit-test, distância em linha, alcance e ordem de desenho.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  TILE_H,
  TILE_W,
  cellAtPoint,
  cellCenter,
  cellLabel,
  cellOrigin,
  cellsInRange,
  columnLetters,
  diamondPoints,
  distanceOrthogonal,
  distanceWithDiagonals,
  drawOrder,
  inBounds,
  mapBounds,
  parseCellLabel,
} from '../../src/utils/tabletopGeometry.ts'

describe('rótulos de célula (iguais aos do backend)', () => {
  it('A1 é o canto de cima; colunas passam de Z para AA', () => {
    assert.equal(cellLabel(0, 0), 'A1')
    assert.equal(cellLabel(2, 3), 'C4')
    assert.equal(columnLetters(25), 'Z')
    assert.equal(columnLetters(26), 'AA')
    assert.equal(cellLabel(39, 39), 'AN40')
  })

  it('ida e volta para todas as células de um mapa de 40×40; texto inválido vira null', () => {
    for (let y = 0; y < 40; y += 1) for (let x = 0; x < 40; x += 1) assert.deepEqual(parseCellLabel(cellLabel(x, y)), { x, y })
    for (const bad of ['', 'A0', '4C', 'C', 'AAA1', 'C-4']) assert.equal(parseCellLabel(bad), null, bad)
    assert.deepEqual(parseCellLabel('  c4 '), { x: 2, y: 3 })
  })
})

describe('projeção isométrica 2:1', () => {
  it('o losango tem largura 64 e altura 32; x cresce para baixo-direita e y para baixo-esquerda', () => {
    assert.deepEqual(cellOrigin(0, 0), { px: 0, py: 0 })
    assert.deepEqual(cellOrigin(1, 0), { px: TILE_W / 2, py: TILE_H / 2 })
    assert.deepEqual(cellOrigin(0, 1), { px: -TILE_W / 2, py: TILE_H / 2 })
    assert.equal(diamondPoints(0, 0), '0,0 32,16 0,32 -32,16')
    assert.equal(diamondPoints(0, 0, 10), '0,-10 32,6 0,22 -32,6', 'lift sobe a figura')
  })

  it('células vizinhas compartilham vértices (a grade não tem frestas)', () => {
    const a = cellOrigin(3, 4)
    const right = cellOrigin(4, 4) // x+1: desce à direita
    assert.deepEqual({ px: a.px + TILE_W / 2, py: a.py + TILE_H / 2 }, right)
  })

  it('o centro de cada célula devolve a própria célula (hit-test), em mapas de vários tamanhos', () => {
    for (const [cols, rows] of [[4, 4], [16, 12], [40, 40], [7, 31]]) {
      for (let y = 0; y < rows; y += 1) {
        for (let x = 0; x < cols; x += 1) {
          const { cx, cy } = cellCenter(x, y)
          assert.deepEqual(cellAtPoint(cx, cy, cols, rows), { x, y }, `${cols}x${rows} ${x},${y}`)
        }
      }
    }
  })

  it('pontos fora do mapa dão null; pontos perto do vértice ficam dentro da célula certa', () => {
    assert.equal(cellAtPoint(0, -5, 16, 12), null)
    assert.equal(cellAtPoint(5000, 5000, 16, 12), null)
    const { cx, cy } = cellCenter(5, 2)
    assert.deepEqual(cellAtPoint(cx + 20, cy, 16, 12), { x: 5, y: 2 }, 'perto da ponta direita')
    assert.deepEqual(cellAtPoint(cx - 20, cy, 16, 12), { x: 5, y: 2 }, 'perto da ponta esquerda')
  })

  it('o retângulo do mapa contém todos os vértices de todas as células', () => {
    const { minX, minY, width, height } = mapBounds(16, 12)
    for (let y = 0; y < 12; y += 1) {
      for (let x = 0; x < 16; x += 1) {
        for (const point of diamondPoints(x, y).split(' ')) {
          const [px, py] = point.split(',').map(Number)
          assert.ok(px >= minX && px <= minX + width && py >= minY && py <= minY + height, `${x},${y}`)
        }
      }
    }
  })
})

describe('distância em linha, alcance e ordem de desenho', () => {
  it('com diagonais conta o maior eixo; sem diagonais soma os eixos (são distâncias geométricas, não o caminho)', () => {
    assert.equal(distanceWithDiagonals(0, 0, 3, 4), 4)
    assert.equal(distanceOrthogonal(0, 0, 3, 4), 7)
    assert.equal(distanceWithDiagonals(2, 2, 2, 2), 0)
  })

  it('o alcance é um quadrado ao redor do token, cortado pelas bordas, sem a própria célula', () => {
    assert.equal(cellsInRange(5, 5, 2, 16, 12).length, 24)
    assert.equal(cellsInRange(0, 0, 2, 16, 12).length, 8, 'canto: 3x3 menos a própria')
    assert.ok(!cellsInRange(5, 5, 2, 16, 12).some((c) => c.x === 5 && c.y === 5))
    assert.equal(cellsInRange(5, 5, 0, 16, 12).length, 0)
    for (const c of cellsInRange(3, 3, 4, 16, 12)) assert.ok(distanceWithDiagonals(3, 3, c.x, c.y) <= 4)
  })

  it('desenha de trás para frente: menor x+y primeiro; limites do mapa', () => {
    const order = drawOrder([{ x: 3, y: 3 }, { x: 0, y: 0 }, { x: 2, y: 0 }, { x: 0, y: 2 }])
    assert.deepEqual(order.map((c) => `${c.x},${c.y}`), ['0,0', '2,0', '0,2', '3,3'])
    assert.equal(inBounds(15, 11, 16, 12), true)
    assert.equal(inBounds(16, 0, 16, 12), false)
  })
})
