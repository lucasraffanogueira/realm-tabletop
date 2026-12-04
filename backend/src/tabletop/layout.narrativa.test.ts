// Consistência com a narração (texto original): elemento citado e ausente, elemento inventado (que o desenho tem e a
// descrição não cita) e relação que a descrição dá a um personagem que a proposta não registra ou a casa não cumpre.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { FeatureKind, PlacementReference, ProposalFeature, ProposalPlacement } from './locationAi.js'
import { analyzeLayout, narrativeFindings, type LayoutNotice } from './layout.js'

const f = (kind: FeatureKind, x: number, y: number, label = ''): ProposalFeature => ({ kind, x, y, label })
const p = (characterId: string, x: number, y: number, reference: PlacementReference | null = null): ProposalPlacement => ({ characterId, x, y, mode: 'move', reference })
const ref = (relation: PlacementReference['relation'], target: FeatureKind, confidence: 'confirmed' | 'suggested' = 'confirmed'): PlacementReference => ({ relation, target, confidence, text: 'texto' })
const codes = (notices: LayoutNotice[], severity: 'aviso' | 'info' = 'aviso') => notices.filter((n) => n.severity === severity).map((n) => n.code)
const NAMES = { lia: 'Lia', brenn: 'Brenn' }

// Estalagem pequena: porta ao sul (F10 em 10x10 é a casa (5,9)); balcão (2..4, 9), à esquerda da porta; escada no nordeste.
const inn: ProposalFeature[] = [f('door', 5, 9), f('bar', 2, 9), f('bar', 3, 9), f('bar', 4, 9), f('stairs', 8, 1)]

// Mesmo texto da rodada real, sem a cena cortada.
const NARRATION =
  'A Estalagem da Gralha Dourada fica num salão retangular. A porta de entrada está no meio da parede sul. Logo depois da porta, à esquerda, fica o balcão de carvalho, que corre ao longo da parede oeste. No canto nordeste do salão, uma escada de madeira sobe para o andar de cima. Lia entra pela porta, caminha até o balcão e se posiciona atrás dele. Brenn fica perto da porta, do lado de dentro, de olho na rua.'

describe('narrativeFindings: o que o texto diz', () => {
  it('reconhece elementos estruturais sem acento e sem caixa alta', () => {
    const { narratedKinds } = narrativeFindings('A ESCADA fica ao fundo; o Balcão corre na parede e há uma Janela.', NAMES)
    assert.ok(narratedKinds.has('stairs'))
    assert.ok(narratedKinds.has('bar'))
    assert.ok(narratedKinds.has('window'))
    assert.ok(!narratedKinds.has('door'))
  })

  it('cada relação vai para o personagem certo, na mesma frase (sem vírgula)', () => {
    const { facts } = narrativeFindings('Brenn fica perto da porta e Lia atrás do balcão.', NAMES)
    assert.ok(facts.some((x) => x.characterId === 'brenn' && x.relation === 'near' && x.target === 'door'))
    assert.ok(facts.some((x) => x.characterId === 'lia' && x.relation === 'behind' && x.target === 'bar'))
    assert.ok(!facts.some((x) => x.characterId === 'brenn' && x.relation === 'behind'))
  })

  it('com vírgula entre as orações, a atribuição não muda', () => {
    const { facts } = narrativeFindings('Brenn fica perto da porta, e Lia atrás do balcão.', NAMES)
    assert.ok(facts.some((x) => x.characterId === 'brenn' && x.relation === 'near' && x.target === 'door'))
    assert.ok(facts.some((x) => x.characterId === 'lia' && x.relation === 'behind' && x.target === 'bar'))
    assert.ok(!facts.some((x) => x.characterId === 'brenn' && x.relation === 'behind'))
  })

  it('pronome: "atrás dele" refere ao balcão citado antes na mesma frase', () => {
    const { facts } = narrativeFindings('Lia caminha até o balcão e se posiciona atrás dele.', NAMES)
    assert.ok(facts.some((x) => x.characterId === 'lia' && x.relation === 'behind' && x.target === 'bar'))
  })

  it('nome que não aparece no texto não gera relação (na dúvida, não afirma)', () => {
    const { facts } = narrativeFindings('Atrás do balcão há um vulto.', NAMES)
    assert.equal(facts.length, 0)
  })
})

describe('análise: consistência com a narração', () => {
  it('a narração cita uma escada e o desenho não tem: elemento ausente', () => {
    const withoutStairs = inn.filter((x) => x.kind !== 'stairs')
    const a = analyzeLayout({ cols: 10, rows: 10, features: withoutStairs, placements: [], narrativeElements: [], narration: NARRATION, names: NAMES })
    const notice = a.notices.find((n) => n.code === 'elemento-ausente')
    assert.ok(notice, 'deveria avisar que a escada falta')
    assert.ok(notice.message.includes('a escada'), notice.message)
  })

  it('o desenho tem janela e mesa que a narração não cita: aviso de possível invenção', () => {
    const features = [...inn, f('window', 7, 3), f('table', 6, 6)]
    const a = analyzeLayout({ cols: 10, rows: 10, features, placements: [], narrativeElements: [], narration: NARRATION, names: NAMES })
    const notes = a.notices.filter((n) => n.code === 'elemento-nao-narrado')
    assert.equal(notes.length, 2, JSON.stringify(notes))
    assert.ok(notes.every((n) => n.severity === 'aviso'))
    assert.ok(notes.some((n) => n.message.includes('janela')))
    assert.ok(notes.some((n) => n.message.includes('mesa')))
  })

  it('porta que a narração não menciona é só informação (pode ser a entrada descrita de outro jeito)', () => {
    const a = analyzeLayout({ cols: 10, rows: 10, features: inn, placements: [], narrativeElements: [], narration: 'Um balcão corre na parede e uma escada sobe ao fundo.', names: NAMES })
    assert.deepEqual(codes(a.notices).filter((c) => c === 'elemento-nao-narrado'), [])
    assert.deepEqual(codes(a.notices, 'info').filter((c) => c === 'elemento-nao-narrado'), ['elemento-nao-narrado'])
  })

  it('Lia descrita ATRÁS do balcão, mas a proposta a registra perto da porta e a casa não cumpre: divergência', () => {
    const placements = [p('lia', 5, 8, ref('near', 'door', 'suggested')), p('brenn', 6, 8, ref('near', 'door'))]
    const a = analyzeLayout({ cols: 10, rows: 10, features: inn, placements, narrativeElements: [], narration: NARRATION, names: NAMES })
    const notes = a.notices.filter((n) => n.code === 'narrativa-divergente')
    assert.equal(notes.length, 1, JSON.stringify(notes))
    const [note] = notes
    assert.ok(note?.message.includes('Lia'), note?.message)
    assert.ok(note?.message.includes('atrás do balcão'), note?.message)
    assert.ok(note?.message.includes('F9'), note?.message)
    assert.ok(note?.message.includes('perto da porta'), note?.message)
    assert.equal(note?.severity, 'aviso')
  })

  it('Lia de fato atrás do balcão e registrada assim: nenhuma divergência', () => {
    const a = analyzeLayout({ cols: 10, rows: 10, features: inn, placements: [p('lia', 3, 7, ref('behind', 'bar')), p('brenn', 6, 8, ref('near', 'door'))], narrativeElements: [], narration: NARRATION, names: NAMES })
    assert.deepEqual(codes(a.notices).filter((c) => c === 'narrativa-divergente' || c === 'posicao-incoerente'), [])
  })

  it('a casa confere com a narração, mas a proposta não registra a referência: informação, não aviso', () => {
    const a = analyzeLayout({ cols: 10, rows: 10, features: inn, placements: [p('lia', 3, 7, null)], narrativeElements: [], narration: NARRATION, names: NAMES })
    assert.deepEqual(codes(a.notices).filter((c) => c === 'narrativa-divergente'), [])
    assert.deepEqual(codes(a.notices, 'info').filter((c) => c === 'narrativa-divergente'), ['narrativa-divergente'])
  })

  it('sem narração, a análise não faz checagem narrativa (compatibilidade)', () => {
    const features = [...inn, f('window', 7, 3)]
    const a = analyzeLayout({ cols: 10, rows: 10, features, placements: [p('lia', 5, 8, ref('near', 'door', 'suggested'))], narrativeElements: [] })
    assert.deepEqual(codes(a.notices).filter((c) => c === 'elemento-nao-narrado' || c === 'narrativa-divergente'), [])
  })
})
