// Análise espacial (função pura): estalagem com porta, balcão e escada; referências espaciais verdadeiras e falsas;
// áreas e elementos inacessíveis; corredor, sala mobiliada, prisão e floresta. Densidade NÃO gera aviso por si só.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { FeatureKind, PlacementReference, ProposalFeature, ProposalPlacement } from './locationAi.js'
import { analyzeLayout, describeRelation, type LayoutNotice } from './layout.js'

const f = (kind: FeatureKind, x: number, y: number, label = ''): ProposalFeature => ({ kind, x, y, label })
const p = (characterId: string, x: number, y: number, reference: PlacementReference | null = null): ProposalPlacement => ({ characterId, x, y, mode: 'move', reference })
const ref = (relation: PlacementReference['relation'], target: FeatureKind, confidence: 'confirmed' | 'suggested' = 'confirmed'): PlacementReference => ({ relation, target, confidence, text: 'texto' })

// Paredes da borda de um cômodo, com porta no meio da parede sul.
function room(cols: number, rows: number, doorX: number): ProposalFeature[] {
  const out: ProposalFeature[] = []
  for (let x = 0; x < cols; x += 1) {
    if (x !== doorX) {
      out.push(f('wall', x, 0))
      out.push(f('wall', x, rows - 1))
    } else {
      out.push(f('door', x, rows - 1))
    }
  }
  for (let y = 1; y < rows - 1; y += 1) {
    out.push(f('wall', 0, y))
    out.push(f('wall', cols - 1, y))
  }
  return out
}

const codes = (notices: LayoutNotice[], severity: 'aviso' | 'info' = 'aviso') => notices.filter((n) => n.severity === severity).map((n) => n.code)

describe('Estalagem: porta, balcão e escada', () => {
  // 10 x 8. Porta no sul (x=4, y=7). Balcão em L à esquerda (1,2),(2,2),(2,3). Escada no canto nordeste (8,1).
  // Janela na parede norte (5,0). Tapete (decoração, transitável) no centro. Mesas físicas em duas fileiras, com corredores.
  const features = [
    ...room(10, 8, 4),
    f('window', 5, 0, 'Janela'),
    f('bar', 1, 2, 'Balcão'),
    f('bar', 2, 2, 'Balcão'),
    f('bar', 2, 3, 'Balcão'),
    f('stairs', 8, 1, 'Escada'),
    f('decor', 4, 4, 'Tapete'),
    f('table', 5, 5, 'Mesa'),
    f('table', 7, 5, 'Mesa'),
  ]

  it('a porta alcança o balcão e a escada: nenhum aviso de rota', () => {
    const a = analyzeLayout({ cols: 10, rows: 8, features, placements: [], narrativeElements: ['door', 'bar', 'stairs', 'window'] })
    assert.deepEqual(codes(a.notices), [], 'sem avisos: a rota existe e os elementos narrados estão presentes')
  })

  it('Lia atrás do balcão (acima dele, mais longe da porta) é coerente: sem aviso', () => {
    const a = analyzeLayout({ cols: 10, rows: 8, features, placements: [p('lia', 2, 1, ref('behind', 'bar'))], narrativeElements: [] })
    assert.deepEqual(codes(a.notices), [])
  })

  it('a mensagem fala em português: "atrás do balcão", não o nome interno do elemento', () => {
    const a = analyzeLayout({ cols: 10, rows: 8, features, placements: [p('lia', 4, 7, ref('behind', 'bar'))], narrativeElements: [] })
    const notice = a.notices.find((n) => n.code === 'posicao-incoerente')
    assert.ok(notice?.message.includes('atrás do balcão'), notice?.message ?? 'sem aviso de posição')
    assert.ok(!notice?.message.includes('bar'))
  })

  it('artigos certos por gênero: do/da, ao/à', () => {
    const ref = (relation: PlacementReference['relation'], target: FeatureKind): PlacementReference => ({ relation, target, confidence: 'confirmed', text: '' })
    assert.equal(describeRelation(ref('behind', 'bar')), 'atrás do balcão')
    assert.equal(describeRelation(ref('near', 'stairs')), 'perto da escada')
    assert.equal(describeRelation(ref('at', 'bar')), 'junto ao balcão')
    assert.equal(describeRelation(ref('at', 'door')), 'junto à porta')
    assert.equal(describeRelation(ref('left_of_entrance', 'door')), 'à esquerda da entrada')
  })

  it('o personagem descrito atrás do balcão NÃO pode aparecer na porta: aviso de posição incoerente', () => {
    const a = analyzeLayout({ cols: 10, rows: 8, features, placements: [p('lia', 4, 7, ref('behind', 'bar'))], narrativeElements: [] })
    assert.ok(codes(a.notices).includes('posicao-incoerente'))
  })

  it('Brenn "à esquerda da entrada" fica à esquerda da porta; à direita, o aviso aparece', () => {
    const esquerda = analyzeLayout({ cols: 10, rows: 8, features, placements: [p('brenn', 2, 6, ref('left_of_entrance', 'door'))], narrativeElements: [] })
    assert.deepEqual(codes(esquerda.notices), [])
    const direita = analyzeLayout({ cols: 10, rows: 8, features, placements: [p('brenn', 7, 6, ref('left_of_entrance', 'door'))], narrativeElements: [] })
    assert.ok(codes(direita.notices).includes('posicao-incoerente'))
  })

  it('"perto da escada": dentro de 2 casas, sem aviso; longe, aviso', () => {
    const perto = analyzeLayout({ cols: 10, rows: 8, features, placements: [p('x', 7, 2, ref('near', 'stairs'))], narrativeElements: [] })
    assert.deepEqual(codes(perto.notices), [])
    const longe = analyzeLayout({ cols: 10, rows: 8, features, placements: [p('x', 1, 6, ref('near', 'stairs'))], narrativeElements: [] })
    assert.ok(codes(longe.notices).includes('posicao-incoerente'))
  })

  it('posição sem referência (ou sugerida) vira sugestão informativa, não fato', () => {
    const a = analyzeLayout({ cols: 10, rows: 8, features, placements: [p('x', 6, 6), p('y', 7, 2, ref('near', 'stairs', 'suggested'))], narrativeElements: [] })
    assert.equal(codes(a.notices, 'info').filter((c) => c === 'coordenada-sugerida').length, 2)
    assert.deepEqual(codes(a.notices), [], 'sugestões não são avisos de erro')
  })

  it('a densidade é informação, não aviso: a estalagem tem casas bloqueadas e nenhuma rota fechada', () => {
    const a = analyzeLayout({ cols: 10, rows: 8, features, placements: [], narrativeElements: [] })
    assert.ok(a.stats.blockedShare > 0)
    assert.deepEqual(codes(a.notices), [])
  })
})

describe('Problemas de acessibilidade e de fidelidade', () => {
  it('balcão encerrado por paredes: aviso de rota bloqueada', () => {
    const features = [...room(8, 8, 3), f('bar', 4, 4), f('wall', 3, 4), f('wall', 5, 4), f('wall', 4, 3), f('wall', 4, 5)]
    const a = analyzeLayout({ cols: 8, rows: 8, features, placements: [], narrativeElements: [] })
    assert.ok(codes(a.notices).includes('rota-bloqueada'))
  })

  it('escada dentro de um bolsão murado: aviso de rota bloqueada para a escada', () => {
    const features = [...room(8, 8, 3), f('stairs', 6, 2), f('wall', 5, 2), f('wall', 7, 2), f('wall', 6, 1), f('wall', 6, 3)]
    const a = analyzeLayout({ cols: 8, rows: 8, features, placements: [], narrativeElements: [] })
    assert.ok(a.notices.some((n) => n.code === 'rota-bloqueada' && n.message.includes('escada')))
  })

  it('área transitável isolada por paredes: aviso de área inacessível', () => {
    const features = [...room(8, 8, 3), f('wall', 5, 1), f('wall', 5, 2), f('wall', 5, 3), f('wall', 5, 4), f('wall', 5, 5), f('wall', 5, 6), f('wall', 6, 6), f('wall', 7, 6)]
    const a = analyzeLayout({ cols: 8, rows: 8, features, placements: [], narrativeElements: [] })
    assert.ok(codes(a.notices).includes('area-inacessivel'))
  })

  it('sem porta: aviso de sem entrada', () => {
    const a = analyzeLayout({ cols: 6, rows: 6, features: [f('wall', 2, 2)], placements: [], narrativeElements: [] })
    assert.ok(codes(a.notices).includes('sem-entrada'))
  })

  it('a narrativa menciona uma escada que o desenho não tem: aviso de elemento ausente', () => {
    const a = analyzeLayout({ cols: 8, rows: 8, features: room(8, 8, 3), placements: [], narrativeElements: ['stairs'] })
    assert.ok(codes(a.notices).includes('elemento-ausente'))
  })

  it('referência a um elemento inexistente: aviso de referência sem alvo', () => {
    const a = analyzeLayout({ cols: 8, rows: 8, features: room(8, 8, 3), placements: [p('x', 2, 2, ref('near', 'window'))], narrativeElements: [] })
    assert.ok(codes(a.notices).includes('referencia-sem-alvo'))
  })

  it('personagem colocado numa área isolada: aviso de personagem isolado', () => {
    const features = [...room(8, 8, 3), f('wall', 5, 1), f('wall', 5, 2), f('wall', 5, 3), f('wall', 5, 4), f('wall', 5, 5), f('wall', 5, 6), f('wall', 6, 6), f('wall', 7, 6)]
    const a = analyzeLayout({ cols: 8, rows: 8, features, placements: [p('x', 6, 2)], narrativeElements: [] })
    assert.ok(codes(a.notices).includes('personagem-isolado'))
  })
})

describe('Ambientes diferentes têm regras diferentes (sem porcentagem fixa)', () => {
  it('corredor estreito de ponta a ponta: sem aviso e personagens alcançáveis', () => {
    const features: ProposalFeature[] = []
    for (let x = 0; x < 12; x += 1) {
      features.push(f('wall', x, 0), f('wall', x, 2))
    }
    features.push(f('door', 0, 1), f('door', 11, 1))
    const a = analyzeLayout({ cols: 12, rows: 3, features, placements: [p('x', 6, 1)], narrativeElements: ['door'] })
    assert.deepEqual(codes(a.notices), [])
  })

  it('sala mobiliada densa, com corredores preservados: sem aviso mesmo com muitas casas bloqueadas', () => {
    const features = room(12, 10, 5)
    // Mesas em colunas alternadas (x=2,4,6,8,10) e de y=2 a y=7: ainda sobram corredores em x=1,3,5,7,9,11.
    for (const x of [2, 4, 6, 8, 10]) for (let y = 2; y <= 7; y += 1) features.push(f('table', x, y))
    const a = analyzeLayout({ cols: 12, rows: 10, features, placements: [p('x', 3, 5)], narrativeElements: ['door'] })
    assert.ok(a.stats.blockedShare > 0.3, 'densidade alta')
    assert.deepEqual(codes(a.notices), [], 'a densidade sozinha não é erro: os corredores existem')
  })

  it('prisão com celas: cada cela tem porta e nenhum aviso', () => {
    const features: ProposalFeature[] = []
    for (let x = 0; x < 10; x += 1) {
      features.push(f('wall', x, 0), f('wall', x, 6))
    }
    for (let y = 1; y < 6; y += 1) {
      features.push(f('wall', 0, y), f('wall', 9, y), f('wall', 3, y), f('wall', 6, y))
    }
    features.push(f('door', 0, 3), f('door', 3, 2), f('door', 6, 4), f('door', 9, 3))
    const a = analyzeLayout({ cols: 10, rows: 7, features, placements: [], narrativeElements: ['door'] })
    assert.deepEqual(codes(a.notices), [])
  })

  it('floresta externa com árvores isoladas em reticulado (25% de árvores, todas conectadas): sem aviso', () => {
    const features: ProposalFeature[] = []
    // Árvore em toda casa de coluna ímpar e linha ímpar: as demais casas formam uma rede contínua.
    for (let y = 1; y < 10; y += 2) for (let x = 1; x < 14; x += 2) features.push(f('tree', x, y))
    features.push(f('door', 0, 4))
    const a = analyzeLayout({ cols: 14, rows: 10, features, placements: [p('x', 2, 4)], narrativeElements: [], diagonalRule: 'none' })
    assert.deepEqual(codes(a.notices), [])
    assert.ok(a.stats.blockedShare > 0.2)
  })


  it('casa com água (transitável, custo maior) não bloqueia a rota', () => {
    const features = [...room(8, 6, 3), f('water', 4, 3), f('water', 4, 2)]
    const a = analyzeLayout({ cols: 8, rows: 6, features, placements: [], narrativeElements: [] })
    assert.deepEqual(codes(a.notices), [])
  })
})
