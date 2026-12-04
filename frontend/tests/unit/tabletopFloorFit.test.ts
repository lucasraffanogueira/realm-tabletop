// Marcação dos cantos do piso: vértices do piso (mesma projeção do desenho) e ajuste por mínimos quadrados.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { fitArtToFloor, floorCorners, type FloorCornerKey, type MapPoint } from '../../src/utils/tabletopScenarios.ts'

const marks = (left: MapPoint, top: MapPoint, right: MapPoint, bottom: MapPoint): Record<FloorCornerKey, MapPoint> => ({ left, top, right, bottom })

describe('vértices do piso', () => {
  it('um mapa 11 x 9 tem o losango assimétrico do desenho: topo (0, 0), direita (352, 176), base (64, 320), esquerda (−288, 144)', () => {
    assert.deepEqual(floorCorners(11, 9), { top: { x: 0, y: 0 }, right: { x: 352, y: 176 }, bottom: { x: 64, y: 320 }, left: { x: -288, y: 144 } })
  })

  it('a caixa do piso confere com a caixa medida no navegador: x de −rows × 32 a cols × 32, y de 0 a (cols + rows) × 16', () => {
    const c = floorCorners(11, 9)
    const xs = [c.top.x, c.right.x, c.bottom.x, c.left.x]
    const ys = [c.top.y, c.right.y, c.bottom.y, c.left.y]
    assert.deepEqual([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)], [-288, 352, 0, 320])
  })
})

describe('ajuste por mínimos quadrados a partir dos cantos marcados', () => {
  it('calibração exata: cantos de uma imagem de 1280 px feita para escala 0,5 e origem (−288, 0) dão essa escala, sem erro', () => {
    const result = fitArtToFloor(marks({ x: 0, y: 288 }, { x: 576, y: 0 }, { x: 1280, y: 352 }, { x: 704, y: 640 }), 11, 9)
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.ok(Math.abs(result.scale - 0.5) < 1e-9, `escala ${result.scale}`)
    assert.ok(Math.abs(result.originX + 288) < 1e-6, `origem X ${result.originX}`)
    assert.ok(Math.abs(result.originY) < 1e-6, `origem Y ${result.originY}`)
    assert.ok(result.sumSquares < 1e-12, `erro ${result.sumSquares}`)
  })

  it('cantos aproximados de uma imagem gerada (rodada 7, 1200 px): escala ~0,81 e origem perto de (−513; −235)', () => {
    const result = fitArtToFloor(marks({ x: 330, y: 480 }, { x: 605, y: 300 }, { x: 1100, y: 470 }, { x: 660, y: 700 }), 11, 9)
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.ok(Math.abs(result.scale - 0.8095) < 0.002, `escala ${result.scale}`)
    assert.ok(Math.abs(result.originX + 513.4) < 1, `origem X ${result.originX}`)
    assert.ok(Math.abs(result.originY + 234.6) < 1, `origem Y ${result.originY}`)
    assert.equal(result.residuals.length, 4)
    assert.deepEqual(result.residuals.map((r) => r.corner), ['left', 'top', 'right', 'bottom'])
  })

  it('o mesmo ponto em dois cantos é recusado, com a mensagem para marcar em lugares diferentes', () => {
    const result = fitArtToFloor(marks({ x: 5, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 5 }), 11, 9)
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.match(result.reason, /mesmo ponto/)
  })

  it('canto ausente é recusado com o nome do canto', () => {
    const partial = { left: { x: 1, y: 1 }, top: { x: 2, y: 2 }, right: { x: 3, y: 3 } } as Record<FloorCornerKey, MapPoint>
    const result = fitArtToFloor(partial, 11, 9)
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.match(result.reason, /Falta o canto de baixo/)
  })

  it('cantos em ordem trocada (espelhados) dão escala negativa e são recusados', () => {
    const result = fitArtToFloor(marks({ x: 1280, y: 352 }, { x: 576, y: 0 }, { x: 0, y: 288 }, { x: 704, y: 640 }), 11, 9)
    assert.equal(result.ok, false)
  })
})
