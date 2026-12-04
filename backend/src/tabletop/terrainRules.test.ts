// Regras do Tabletop (Fase 3), funções puras: terreno, movimento real (paredes, obstáculos, custo, diagonal, ocupação,
// deslocamento) e linha de visão (paredes, obstáculos, árvores, elevação, cobertura, simetria).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildGrid, cellKey, defaultsFor, gridMap, presetCell, type GridCell, type CellProps, isValidMoveCost } from './terrain.js'
import { explore, validateMove, type DiagonalRule, type MovementContext } from './movement.js'
import { linePath, sight } from './sight.js'
import { variantOf } from './terrain.js'

// Monta um mapa a partir de um desenho em texto: "." normal, "#" parede, "T" árvore, "O" obstáculo, "d" difícil,
// "w" água, "^" elevado (altura 2). Células fora do desenho não existem.
function mapFrom(rows: string[]): Map<string, GridCell> {
  const overrides = new Map<string, CellProps>()
  const kinds: Record<string, CellProps> = {
    '.': defaultsFor('normal'),
    '#': defaultsFor('wall'),
    T: defaultsFor('tree'),
    O: defaultsFor('obstacle'),
    d: defaultsFor('difficult'),
    w: defaultsFor('water'),
    '^': { ...defaultsFor('normal'), elevation: 2 },
  }
  rows.forEach((line, y) => {
    Array.from(line).forEach((ch, x) => overrides.set(cellKey(x, y), kinds[ch]))
  })
  return gridMap(buildGrid(rows[0].length, rows.length, 'vazio', overrides))
}

const ctx = (cells: Map<string, GridCell>, rule: DiagonalRule = 'uniform', occupied: string[] = []): MovementContext => ({
  cols: Math.max(...[...cells.values()].map((c) => c.x)) + 1,
  rows: Math.max(...[...cells.values()].map((c) => c.y)) + 1,
  cells,
  rule,
  occupied: new Set(occupied),
})

describe('variação visual do chão', () => {
  it('fica sempre em 0, 1 ou 2 (nunca negativa) em mapas grandes, para o desenho escolher uma das três cores', () => {
    const seen = new Set<number>()
    for (let y = 0; y < 40; y += 1) {
      for (let x = 0; x < 40; x += 1) {
        const v = variantOf(x, y)
        assert.ok(Number.isInteger(v) && v >= 0 && v <= 2, `${x},${y} -> ${v}`)
        seen.add(v)
      }
    }
    assert.deepEqual([...seen].sort(), [0, 1, 2], 'as três variações aparecem')
  })
})

describe('terreno: fonte única e padrões', () => {
  it('cada tipo tem regra coerente: parede e obstáculo não entram; árvore não entra mas não bloqueia visão; água custa mais', () => {
    assert.equal(defaultsFor('wall').walkable, false)
    assert.equal(defaultsFor('wall').blocksSight, true)
    assert.equal(defaultsFor('obstacle').walkable, false)
    assert.equal(defaultsFor('obstacle').blocksSight, false)
    assert.equal(defaultsFor('tree').walkable, false)
    assert.equal(defaultsFor('tree').cover, 'half')
    assert.equal(defaultsFor('difficult').moveCost, 2)
    assert.equal(defaultsFor('water').moveCost, 2)
    assert.equal(defaultsFor('normal').moveCost, 1)
  })

  it('masmorra tem paredes na borda e pilares; campo mistura água, árvores, obstáculos e terreno difícil', () => {
    const dungeon = buildGrid(16, 12, 'masmorra', new Map())
    assert.equal(dungeon.find((c) => c.x === 0 && c.y === 5)?.terrain, 'wall')
    assert.ok(dungeon.some((c) => c.terrain === 'obstacle'), 'há pilares')
    const field = buildGrid(16, 12, 'campo', new Map())
    const types = new Set(field.map((c) => c.terrain))
    for (const t of ['normal', 'water', 'tree', 'obstacle', 'difficult']) assert.ok(types.has(t as never), `campo tem ${t}`)
    // O centro e a trilha são sempre livres (o jogo começa ali).
    for (let y = 4; y <= 6; y += 1) for (let x = 7; x <= 9; x += 1) assert.equal(presetCell('campo', x, y, 16, 12).walkable, true)
  })

  it('o desenho é determinístico: mesmo preset e célula, mesma regra e mesma variação visual', () => {
    assert.deepEqual(buildGrid(16, 12, 'campo', new Map()), buildGrid(16, 12, 'campo', new Map()))
  })

  it('edição salva prevalece sobre o padrão do preset e aparece marcada como editada', () => {
    const overrides = new Map<string, CellProps>([[cellKey(0, 0), defaultsFor('wall')]])
    const grid = buildGrid(4, 4, 'vazio', overrides)
    assert.equal(grid[0].terrain, 'wall')
    assert.equal(grid[0].overridden, true)
    assert.equal(grid[1].overridden, false)
  })

  it('custo de movimento precisa ser inteiro de 1 a 9', () => {
    for (const ok of [1, 5, 9]) assert.equal(isValidMoveCost(ok), true)
    for (const bad of [0, 10, 1.5, -1, '2', null]) assert.equal(isValidMoveCost(bad), false, String(bad))
  })
})

describe('movimento real', () => {
  it('parede bloqueia o caminho direto; o caminho alternativo contorna por fora e custa mais', () => {
    const map = mapFrom(['.....', '..#..', '..#..', '..#..', '.....'])
    const verdict = validateMove(ctx(map, 'none'), { x: 0, y: 2 }, { x: 4, y: 2 }, null)
    assert.equal(verdict.ok, true)
    assert.ok(verdict.steps?.every((s) => map.get(cellKey(s.x, s.y))?.walkable), 'nenhum passo atravessa parede')
    assert.ok((verdict.cost ?? 0) > 4, 'o desvio custa mais que a linha reta')
    // Com paredes fechando a passagem toda, não há caminho.
    const sealed = mapFrom(['..#..', '..#..', '..#..', '..#..', '..#..'])
    const blocked = validateMove(ctx(sealed, 'uniform'), { x: 0, y: 2 }, { x: 4, y: 2 }, null)
    assert.equal(blocked.ok, false)
    assert.equal(blocked.code, 'no_route')
    assert.match(blocked.message ?? '', /Não há caminho/)
  })

  it('obstáculo e árvore também bloqueiam o movimento (não só a visão)', () => {
    const map = mapFrom(['.....', '..O..', '.....'])
    const explored = explore(ctx(map, 'none'), { x: 0, y: 1 })
    assert.equal(explored.costTo(2, 1), null, 'a própria célula do obstáculo não é alcançável')
    assert.equal(explored.costTo(4, 1), 6, 'contorna o obstáculo (sem diagonal)')
    const trees = mapFrom(['T'.repeat(5), '.....'])
    const verdict = validateMove(ctx(trees, 'none'), { x: 0, y: 1 }, { x: 0, y: 0 }, null)
    assert.equal(verdict.code, 'destination_blocked')
  })

  it('terreno difícil aumenta o custo: 2 por casa', () => {
    const map = mapFrom(['.d..'])
    const cost = explore(ctx(map, 'none'), { x: 0, y: 0 }).costTo(2, 0)
    assert.equal(cost, 3, 'difícil (2) + normal (1)')
  })

  it('movimento diagonal: "none" não permite; "uniform" conta 1 por diagonal; "alternating" alterna 1 e 2', () => {
    const map = mapFrom(['...', '...', '...'])
    assert.equal(explore(ctx(map, 'none'), { x: 0, y: 0 }).costTo(2, 2), 4, 'só ortogonal: 2+2')
    assert.equal(explore(ctx(map, 'uniform'), { x: 0, y: 0 }).costTo(2, 2), 2, 'duas diagonais de 1')
    assert.equal(explore(ctx(map, 'alternating'), { x: 0, y: 0 }).costTo(2, 2), 3, 'diagonal de 1, depois diagonal de 2')
    assert.equal(explore(ctx(map, 'alternating'), { x: 0, y: 0 }).costTo(1, 1), 1, 'primeira diagonal custa 1')
  })

  it('células ocupadas não podem ser o destino nem ser atravessadas', () => {
    const map = mapFrom(['...'])
    const destination = validateMove(ctx(map, 'uniform', ['1,0']), { x: 0, y: 0 }, { x: 1, y: 0 }, null)
    assert.equal(destination.code, 'destination_occupied')
    const passing = validateMove(ctx(map, 'uniform', ['1,0']), { x: 0, y: 0 }, { x: 2, y: 0 }, null)
    assert.equal(passing.code, 'no_route', 'não atravessa o outro token')
  })

  it('destino fora do mapa e o mesmo cell são recusados com código próprio', () => {
    const map = mapFrom(['...'])
    assert.equal(validateMove(ctx(map), { x: 0, y: 0 }, { x: 3, y: 0 }, null).code, 'out_of_bounds')
    assert.equal(validateMove(ctx(map), { x: 0, y: 0 }, { x: -1, y: 0 }, null).code, 'out_of_bounds')
    assert.equal(validateMove(ctx(map), { x: 0, y: 0 }, { x: 0, y: 0 }, null).code, 'same_cell')
  })

  it('deslocamento limitado: custo acima do deslocamento é recusado e mostra o caminho e o custo', () => {
    const map = mapFrom(['.....'])
    const verdict = validateMove(ctx(map), { x: 0, y: 0 }, { x: 4, y: 0 }, 3)
    assert.equal(verdict.code, 'out_of_speed')
    assert.equal(verdict.cost, 4)
    assert.equal(verdict.steps?.length, 4)
    assert.equal(validateMove(ctx(map), { x: 0, y: 0 }, { x: 3, y: 0 }, 3).ok, true)
  })

  it('o alcance percorrível respeita paredes: células atrás de um muro não entram', () => {
    const map = mapFrom(['..#..', '..#..', '..#..'])
    const reach = explore(ctx(map, 'uniform'), { x: 0, y: 1 }).reachable(10)
    assert.equal(reach.some((c) => c.x >= 3), false, 'lado de lá do muro não é alcançado')
    assert.equal(reach.some((c) => c.x === 1), true)
  })
})

describe('linha de visão e cobertura', () => {
  it('parede entre duas células bloqueia a visão e aponta a célula que bloqueia', () => {
    const map = mapFrom(['.....', '..#..', '.....'])
    const result = sight(map, { x: 0, y: 1 }, { x: 4, y: 1 })
    assert.equal(result.clear, false)
    assert.equal(result.blockedBy?.x, 2)
    assert.match(result.blockedBy?.reason ?? '', /parede bloqueia a visão/)
  })

  it('obstáculo não bloqueia a visão, mas dá cobertura de três quartos', () => {
    const map = mapFrom(['.....', '..O..', '.....'])
    const result = sight(map, { x: 0, y: 1 }, { x: 4, y: 1 })
    assert.equal(result.clear, true)
    assert.equal(result.cover, 'three_quarters')
    assert.deepEqual(result.coverCells, [{ x: 2, y: 1 }])
  })

  it('árvore não bloqueia visão e dá meia cobertura', () => {
    const map = mapFrom(['.....', '..T..', '.....'])
    const result = sight(map, { x: 0, y: 1 }, { x: 4, y: 1 })
    assert.equal(result.clear, true)
    assert.equal(result.cover, 'half')
  })

  it('terreno mais alto que as duas pontas bloqueia a visão; terreno da mesma altura não', () => {
    const high = mapFrom(['.....', '..^..', '.....'])
    assert.equal(sight(high, { x: 0, y: 1 }, { x: 4, y: 1 }).clear, false)
    const flat = mapFrom(['.....', '.....', '.....'])
    assert.equal(sight(flat, { x: 0, y: 1 }, { x: 4, y: 1 }).clear, true)
  })

  it('visão é simétrica: se A não vê B pelo caminho de Bresenham de ida, a volta também é verificada', () => {
    // Desenho em que a ida passa por cima da parede e a volta passa por ela.
    const map = mapFrom(['...', '#..', '...'])
    const ab = sight(map, { x: 0, y: 0 }, { x: 2, y: 1 })
    const ba = sight(map, { x: 2, y: 1 }, { x: 0, y: 0 })
    assert.equal(ab.clear, ba.clear, 'o resultado é o mesmo nos dois sentidos')
  })

  it('distância curta não garante visão: vizinhos sempre veem, mas duas casas atrás de uma parede não', () => {
    const map = mapFrom(['.#.'])
    assert.equal(sight(map, { x: 0, y: 0 }, { x: 1, y: 0 }).clear, true, 'vizinhos')
    assert.equal(sight(map, { x: 0, y: 0 }, { x: 2, y: 0 }).clear, false, 'a 2 casas, com parede no meio')
  })

  it('linha de Bresenham inclui as pontas e é determinística', () => {
    const line = linePath(0, 0, 3, 1)
    assert.deepEqual(line[0], { x: 0, y: 0 })
    assert.deepEqual(line.at(-1), { x: 3, y: 1 })
    assert.deepEqual(linePath(0, 0, 3, 1), line)
  })

  it('mesmo ponto: visão livre sem cobertura', () => {
    const map = mapFrom(['.'])
    assert.deepEqual(sight(map, { x: 0, y: 0 }, { x: 0, y: 0 }), { clear: true, blockedBy: null, cover: 'none', coverCells: [] })
  })
})
