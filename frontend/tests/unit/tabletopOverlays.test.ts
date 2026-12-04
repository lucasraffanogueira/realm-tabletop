// Traduções das respostas do servidor para o mapa (rota, alcance, linha de visão), aparência do terreno e predefinições.
// Nada aqui decide regra: os testes só confirmam que a tradução preserva o que o servidor disse.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { LosInfo, ReachInfo, RouteInfo } from '../../src/api/tabletopApi.ts'
import { cellKey, labelToCell, losOverlay, reachMap, routeOverlay } from '../../src/utils/tabletopOverlays.ts'
import { COVER_OUTLINE, ELEVATION_PX, TERRAIN_STYLE, floorColor, objectHeight, shade } from '../../src/utils/tabletopStyle.ts'
import { PRESET_IDS, isPresetId } from '../../src/utils/tabletopPresets.ts'

function route(partial: Partial<RouteInfo>): RouteInfo {
  return {
    from: 'A1',
    to: 'C1',
    ok: true,
    code: null,
    message: null,
    cost: 2,
    speed: null,
    withinSpeed: null,
    steps: [
      { cell: 'B1', cost: 1 },
      { cell: 'C1', cost: 1 },
    ],
    geometricDistance: 2,
    straightDistance: 2,
    rule: 'uniform',
    ...partial,
  }
}

function los(partial: Partial<LosInfo>): LosInfo {
  return {
    from: 'A3',
    to: 'F3',
    clear: true,
    blockedBy: null,
    cover: 'none',
    coverLabel: 'sem cobertura',
    coverCells: [],
    geometricDistance: 5,
    straightDistance: 5,
    travelDistance: 5,
    summary: 'Linha de visão livre.',
    ...partial,
  }
}

describe('traduções do servidor para o mapa', () => {
  it('rótulo da casa vira coordenada; texto inválido vira null; a chave de casa é "x,y"', () => {
    assert.deepEqual(labelToCell('C4'), { x: 2, y: 3 })
    assert.equal(labelToCell('zz'), null)
    assert.equal(cellKey({ x: 2, y: 3 }), '2,3')
  })

  it('alcance: cada casa devolvida pelo servidor vira uma entrada com o custo dela', () => {
    const info: ReachInfo = { tokenId: 't1', from: 'A1', budget: 2, cells: [{ cell: 'B1', x: 1, y: 0, cost: 1 }, { cell: 'C1', x: 2, y: 0, cost: 2 }] }
    const map = reachMap(info)
    assert.equal(map.size, 2)
    assert.equal(map.get('1,0'), 1)
    assert.equal(map.get('2,0'), 2)
    assert.equal(map.has('0,0'), false, 'a casa de origem não entra')
  })

  it('rota válida: passos em ordem com custo, origem preservada e valid=true', () => {
    const overlay = routeOverlay(route({ withinSpeed: true, speed: 3 }), { x: 0, y: 0 })
    assert.ok(overlay)
    assert.deepEqual(overlay.origin, { x: 0, y: 0 })
    assert.deepEqual(overlay.steps, [
      { x: 1, y: 0, cost: 1 },
      { x: 2, y: 0, cost: 1 },
    ])
    assert.equal(overlay.valid, true)
  })

  it('rota acima do deslocamento ou recusada não é válida; sem caminho não há desenho', () => {
    assert.equal(routeOverlay(route({ withinSpeed: false, speed: 1 }), { x: 0, y: 0 })?.valid, false)
    assert.equal(routeOverlay(route({ ok: false, code: 'no_route', steps: null }), { x: 0, y: 0 }), null)
    assert.equal(routeOverlay(route({ steps: [{ cell: '??', cost: 1 }] }), { x: 0, y: 0 }), null, 'casa que não existe não é desenhada')
  })

  it('linha de visão bloqueada: a casa que bloqueia e as de cobertura são marcadas; visão livre não tem bloqueio', () => {
    const blocked = losOverlay(los({ clear: false, blockedBy: { cell: 'C3', reason: 'parede bloqueia a visão' }, coverCells: ['B2', 'D3'] }), { x: 0, y: 2 }, { x: 5, y: 2 })
    assert.deepEqual(blocked.blocked, { x: 2, y: 2 })
    assert.deepEqual(blocked.coverCells, [{ x: 1, y: 1 }, { x: 3, y: 2 }])
    assert.equal(blocked.clear, false)
    const clear = losOverlay(los({}), { x: 0, y: 2 }, { x: 5, y: 2 })
    assert.equal(clear.blocked, null)
    assert.equal(clear.clear, true)
  })
})

describe('aparência do terreno (só desenho)', () => {
  it('a cor do chão alterna entre as três variações vindas do servidor; objetos ganham altura e elevação', () => {
    assert.equal(floorColor({ terrain: 'normal', variant: 0 }), TERRAIN_STYLE.normal.floor[0])
    assert.equal(floorColor({ terrain: 'normal', variant: 4 }), TERRAIN_STYLE.normal.floor[1])
    // Variação negativa (já vista no servidor antes da correção) nunca vira cor indefinida.
    assert.equal(floorColor({ terrain: 'wall', variant: -2 }), TERRAIN_STYLE.wall.floor[1])
    assert.equal(floorColor({ terrain: 'wall', variant: -1 }), TERRAIN_STYLE.wall.floor[2])
    assert.equal(objectHeight({ terrain: 'wall', elevation: 0 }), TERRAIN_STYLE.wall.height)
    assert.equal(objectHeight({ terrain: 'wall', elevation: 2 }), TERRAIN_STYLE.wall.height + 2 * ELEVATION_PX)
    assert.equal(objectHeight({ terrain: 'normal', elevation: 0 }), 0, 'chão plano não tem altura')
  })

  it('a cobertura sem nível não tem contorno; o escurecimento de cor fica dentro de 0–255', () => {
    assert.equal(COVER_OUTLINE.none, 'transparent')
    assert.equal(shade('#ffffff', 0.5), 'rgb(128, 128, 128)')
    assert.equal(shade('#ffffff', 2), 'rgb(255, 255, 255)')
  })
})

describe('predefinições do mapa (só rótulos)', () => {
  it('os três desenhos conhecidos são aceitos e qualquer outro nome é recusado', () => {
    assert.deepEqual([...PRESET_IDS], ['campo', 'masmorra', 'vazio'])
    assert.equal(isPresetId('campo'), true)
    assert.equal(isPresetId('floresta'), false)
  })
})
