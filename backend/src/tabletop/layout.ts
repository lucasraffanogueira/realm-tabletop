// Análise espacial de uma proposta de cenário (funções PURAS: sem banco e sem HTTP).
// O servidor é a autoridade: esta análise gera AVISOS (nunca bloqueia por densidade) sobre:
// - acessibilidade: áreas que nenhuma entrada alcança, balcão/escada que não podem ser usados, personagem isolado;
// - fidelidade à referência: a posição que a proposta declara ("atrás do balcão") que a casa não cumpre;
// - fidelidade à narração (texto original): elemento citado que o desenho não tem; elemento que o desenho tem e a
//   narração não cita (possível invenção); relação que a narração dá a um personagem e que a proposta não registra
//   ou a casa não cumpre;
// - coordenadas sugeridas (a descrição não determina a casa exata): tratadas como sugestão, não como fato.
// Densidade NÃO é regra: a porcentagem de casas bloqueadas é só informação (uma prisão, uma sala mobiliada e uma
// floresta têm densidades diferentes). Movimento usa 4 vizinhos (conservador: se 4 vizinhos alcançam, a rota existe).
import { BLOCKING_KINDS, type FeatureKind, type PlacementReference, type ProposalFeature, type ProposalPlacement, type RelationKind } from './locationAi.js'

export type NoticeSeverity = 'aviso' | 'info'
export type NoticeCode =
  | 'sem-entrada'
  | 'area-inacessivel'
  | 'rota-bloqueada'
  | 'personagem-isolado'
  | 'elemento-ausente'
  | 'referencia-sem-alvo'
  | 'posicao-incoerente'
  | 'coordenada-sugerida'
  | 'elemento-nao-narrado'
  | 'narrativa-divergente'
export interface LayoutNotice {
  code: NoticeCode
  severity: NoticeSeverity
  message: string
  cells: string[]
}
export interface LayoutAnalysis {
  notices: LayoutNotice[]
  stats: { walkable: number; blocked: number; blockedShare: number; reachable: number; entrances: number }
}
// Texto original da narração (o mesmo que a proposta recebeu) e o nome de cada personagem pelo id.
export interface NarrativeInput {
  narration?: string
  names?: Record<string, string>
}

const key = (x: number, y: number) => `${x},${y}`
const label = (x: number, y: number) => `${String.fromCharCode(65 + x)}${y + 1}`
const cheb = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y))
const euclid = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y)

// Nome do elemento em português, como aparece na mensagem para o usuário.
const TARGET_TEXT: Record<FeatureKind, string> = {
  wall: 'parede',
  obstacle: 'obstáculo',
  tree: 'árvore',
  water: 'água',
  difficult: 'terreno difícil',
  door: 'porta',
  stairs: 'escada',
  bar: 'balcão',
  table: 'mesa',
  window: 'janela',
  decor: 'decoração',
}
const PLURAL: Partial<Record<FeatureKind, string>> = { bar: 'balcões' }

// Elementos masculinos (o artigo e a contração saem certos: "do balcão", "ao balcão"). Os demais são femininos.
const MASCULINE: ReadonlySet<FeatureKind> = new Set<FeatureKind>(['bar', 'obstacle', 'difficult'])

// Elementos estruturados: os que a descrição cita com clareza (porta, escada, balcão, mesa, janela).
const STRUCTURED: readonly FeatureKind[] = ['door', 'stairs', 'bar', 'table', 'window']

// "o balcão", "a escada" (com artigo certo).
function withArticle(kind: FeatureKind): string {
  return `${MASCULINE.has(kind) ? 'o' : 'a'} ${TARGET_TEXT[kind]}`
}

// Frase da relação espacial com o artigo certo: "atrás do balcão", "perto da escada", "junto à porta".
export function describeRelation(ref: Pick<PlacementReference, 'relation' | 'target'>): string {
  if (ref.relation === 'left_of_entrance') return 'à esquerda da entrada'
  if (ref.relation === 'right_of_entrance') return 'à direita da entrada'
  const name = TARGET_TEXT[ref.target]
  const masc = MASCULINE.has(ref.target)
  if (ref.relation === 'at') return `junto ${masc ? 'ao' : 'à'} ${name}`
  const preposition = ref.relation === 'behind' ? 'atrás' : 'perto'
  return `${preposition} ${masc ? 'do' : 'da'} ${name}`
}

// ---------------------------------------------------------------- Consistência com a narração
// Vocabulário sem acento e sem caixa. Serve para CONSISTÊNCIA: não tenta entender a história inteira, só reconhece
// os elementos estruturais e as relações espaciais mais comuns em português. Na dúvida, não afirma nada.
const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const WORD_KIND: Record<string, FeatureKind> = {
  balcao: 'bar',
  balcoes: 'bar',
  porta: 'door',
  entrada: 'door',
  escada: 'stairs',
  janela: 'window',
  mesa: 'table',
  tapete: 'decor',
  vaso: 'decor',
  decoracao: 'decor',
  parede: 'wall',
}
const WITH_TARGET: Array<{ re: RegExp; relation: RelationKind }> = [
  { re: /atras d[oa]\s+([a-z]+)/g, relation: 'behind' },
  { re: /perto d[oa]\s+([a-z]+)/g, relation: 'near' },
]
const PRONOUN: Array<{ re: RegExp; relation: RelationKind }> = [
  { re: /atras d(?:ele|ela)\b/g, relation: 'behind' },
  { re: /perto d(?:ele|ela)\b/g, relation: 'near' },
]
const ENTRANCE: Array<{ re: RegExp; relation: RelationKind }> = [
  { re: /a esquerda d[ao] entrada/g, relation: 'left_of_entrance' },
  { re: /a direita d[ao] entrada/g, relation: 'right_of_entrance' },
]

// Último elemento citado antes de uma posição ("atrás dele": o balcão citado antes na mesma frase).
function lastTargetBefore(sentence: string, index: number): FeatureKind | null {
  let best: { at: number; kind: FeatureKind } | null = null
  for (const [word, kind] of Object.entries(WORD_KIND)) {
    const at = sentence.lastIndexOf(word, index)
    if (at >= 0 && (best === null || at > best.at)) best = { at, kind }
  }
  return best?.kind ?? null
}

export interface NarrativeFact {
  characterId: string
  relation: RelationKind
  target: FeatureKind
}

// Lê a narração: quais elementos estruturais ela cita e quais relações espaciais dá a personagens conhecidos.
// Cada relação vai para o personagem citado MAIS PERTO antes dela, dentro da mesma frase (sem vírgula: "Brenn fica
// perto da porta, e Lia atrás do balcão" é tratado por frase e pelo nome mais próximo).
export function narrativeFindings(narration: string, names: Record<string, string>): { narratedKinds: Set<FeatureKind>; facts: NarrativeFact[] } {
  const text = fold(narration)
  const narratedKinds = new Set<FeatureKind>()
  for (const [word, kind] of Object.entries(WORD_KIND)) {
    if (new RegExp(`\\b${word}s?\\b`).test(text)) narratedKinds.add(kind)
  }
  const people = Object.entries(names)
    .map(([id, name]) => ({ id, name: fold(name).trim() }))
    .filter((p) => p.name.length > 0)
  const facts: NarrativeFact[] = []
  const add = (sentence: string, at: number, relation: RelationKind, target: FeatureKind) => {
    if (target === 'wall') return
    let chosenId: string | null = null
    let chosenDistance = Infinity
    for (const person of people) {
      for (const m of sentence.matchAll(new RegExp(`\\b${escapeRegex(person.name)}\\b`, 'g'))) {
        const position = m.index ?? 0
        // Nome antes da relação: o mais próximo. Se não houver nenhum antes, o primeiro depois.
        const distance = position <= at ? at - position : 100_000 + (position - at)
        if (distance < chosenDistance) {
          chosenDistance = distance
          chosenId = person.id
        }
      }
    }
    if (chosenId === null) return
    const id = chosenId
    if (!facts.some((f) => f.characterId === id && f.relation === relation && f.target === target)) facts.push({ characterId: id, relation, target })
  }
  for (const sentence of text.split(/[.;!?\n]+/)) {
    for (const { re, relation } of WITH_TARGET) {
      for (const m of sentence.matchAll(re)) {
        const kind = WORD_KIND[m[1] ?? '']
        if (kind) add(sentence, m.index ?? 0, relation, kind)
      }
    }
    for (const { re, relation } of PRONOUN) {
      for (const m of sentence.matchAll(re)) {
        const kind = lastTargetBefore(sentence, m.index ?? 0)
        if (kind) add(sentence, m.index ?? 0, relation, kind)
      }
    }
    for (const { re, relation } of ENTRANCE) {
      for (const m of sentence.matchAll(re)) add(sentence, m.index ?? 0, relation, 'door')
    }
  }
  return { narratedKinds, facts }
}

export function analyzeLayout(input: { cols: number; rows: number; features: readonly ProposalFeature[]; placements: readonly ProposalPlacement[]; narrativeElements: readonly FeatureKind[]; diagonalRule?: 'none' | 'uniform' | 'alternating' } & NarrativeInput): LayoutAnalysis {
  const { cols, rows, features, placements, narrativeElements } = input
  const diagonalRule = input.diagonalRule ?? 'uniform'
  const narration = (input.narration ?? '').trim()
  const notices: LayoutNotice[] = []
  const kindAt = new Map<string, FeatureKind>()
  for (const f of features) kindAt.set(key(f.x, f.y), f.kind)
  const isWalkable = (x: number, y: number) => x >= 0 && y >= 0 && x < cols && y < rows && !BLOCKING_KINDS.has(kindAt.get(key(x, y)) ?? ('normal' as FeatureKind))
  const cellsOf = (kind: FeatureKind) => features.filter((f) => f.kind === kind).map((f) => ({ x: f.x, y: f.y }))
  const doors = cellsOf('door')
  const stats = { walkable: 0, blocked: 0, blockedShare: 0, reachable: 0, entrances: doors.length }
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < cols; x += 1) {
      if (isWalkable(x, y)) stats.walkable += 1
      else stats.blocked += 1
    }
  }
  stats.blockedShare = Math.round((stats.blocked / Math.max(1, cols * rows)) * 100) / 100

  // Alcance a partir de todas as entradas. Vizinhos: 4 sempre; diagonais só se a regra do cenário permitir, e nunca
  // "cortando esquina" (a diagonal exige que as duas casas ortogonais vizinhas estejam livres).
  const orthogonal = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const
  const diagonal = diagonalRule === 'none' ? [] : ([[1, 1], [1, -1], [-1, 1], [-1, -1]] as const)
  const reach = new Set<string>()
  const queue: Array<{ x: number; y: number }> = []
  for (const d of doors) {
    if (isWalkable(d.x, d.y) && !reach.has(key(d.x, d.y))) {
      reach.add(key(d.x, d.y))
      queue.push(d)
    }
  }
  while (queue.length > 0) {
    const cur = queue.shift() as { x: number; y: number }
    const steps: Array<{ nx: number; ny: number }> = orthogonal.map(([dx, dy]) => ({ nx: cur.x + dx, ny: cur.y + dy }))
    for (const [dx, dy] of diagonal) {
      if (isWalkable(cur.x + dx, cur.y) && isWalkable(cur.x, cur.y + dy)) steps.push({ nx: cur.x + dx, ny: cur.y + dy })
    }
    for (const { nx, ny } of steps) {
      if (!isWalkable(nx, ny) || reach.has(key(nx, ny))) continue
      reach.add(key(nx, ny))
      queue.push({ x: nx, y: ny })
    }
  }
  stats.reachable = reach.size

  if (doors.length === 0) {
    notices.push({ code: 'sem-entrada', severity: 'aviso', message: 'O desenho não tem porta ou entrada: não há como chegar ao local nem sair dele.', cells: [] })
  } else {
    const pockets: string[] = []
    for (let y = 0; y < rows; y += 1) for (let x = 0; x < cols; x += 1) if (isWalkable(x, y) && !reach.has(key(x, y))) pockets.push(label(x, y))
    if (pockets.length > 0) {
      notices.push({ code: 'area-inacessivel', severity: 'aviso', message: `${pockets.length} casa(s) transitável(is) não podem ser alcançadas a partir de nenhuma entrada (ficam isoladas por paredes ou obstáculos).`, cells: pockets.slice(0, 12) })
    }
  }

  // Balcão e escada precisam ser alcançáveis (balcão: por uma casa vizinha; escada: a própria casa).
  for (const kind of ['bar', 'stairs'] as const) {
    for (const cell of cellsOf(kind)) {
      const reachable = kind === 'stairs' ? reach.has(key(cell.x, cell.y)) : [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => reach.has(key(cell.x + dx, cell.y + dy)))
      if (!reachable && doors.length > 0) {
        const name = kind === 'bar' ? 'o balcão' : 'a escada'
        notices.push({ code: 'rota-bloqueada', severity: 'aviso', message: `Não é possível chegar a ${name} (${label(cell.x, cell.y)}) a partir da entrada.`, cells: [label(cell.x, cell.y)] })
      }
    }
  }

  // Personagens: a casa precisa ser alcançável a partir da entrada.
  for (const p of placements) {
    if (doors.length > 0 && !reach.has(key(p.x, p.y))) {
      notices.push({ code: 'personagem-isolado', severity: 'aviso', message: `A casa ${label(p.x, p.y)} está isolada: o personagem não consegue chegar à entrada.`, cells: [label(p.x, p.y)] })
    }
  }

  // Relação espacial de uma casa com um alvo (o alvo já existe no desenho). Entrada: lado e faixa da porta mais próxima.
  const holds = (p: { x: number; y: number }, relation: RelationKind, target: FeatureKind): boolean => {
    if (relation === 'left_of_entrance' || relation === 'right_of_entrance') {
      if (doors.length === 0) return false
      const entrance = doors.reduce((best, d) => (cheb(p, d) < cheb(p, best) ? d : best), doors[0] as { x: number; y: number })
      const side = relation === 'left_of_entrance' ? p.x < entrance.x : p.x > entrance.x
      return side && Math.abs(p.y - entrance.y) <= 3
    }
    // Vale se SOME casa do alvo satisfaz a relação: "atrás do balcão" é atrás de qualquer casa do balcão, não só da
    // extremidade mais próxima (um balcão de três casas tem um "meio", e a pessoa atrás do meio também está atrás dele).
    const targets = cellsOf(target)
    if (targets.length === 0) return false
    if (relation === 'near') return targets.some((t) => cheb(p, t) <= 2)
    if (relation === 'at') return targets.some((t) => cheb(p, t) <= 1)
    // "atrás do alvo": perto de uma casa dele e mais longe da entrada (a porta mais próxima dessa casa) do que ela.
    if (doors.length === 0) return false
    return targets.some((t) => {
      if (cheb(p, t) > 2) return false
      const entrance = doors.reduce((best, d) => (euclid(d, t) < euclid(best, t) ? d : best), doors[0] as { x: number; y: number })
      return euclid(p, entrance) > euclid(t, entrance)
    })
  }

  // Elementos: o que a proposta declara, mais as estruturas que a DESCRIÇÃO cita, precisam existir no desenho.
  const narrative = narration.length > 0 ? narrativeFindings(narration, input.names ?? {}) : null
  const expected = new Set<FeatureKind>(narrativeElements)
  if (narrative) for (const kind of STRUCTURED) if (narrative.narratedKinds.has(kind)) expected.add(kind)
  for (const kind of expected) {
    if (kind === 'door' && doors.length === 0) continue // já coberto por "sem-entrada"
    if (cellsOf(kind).length === 0) {
      notices.push({ code: 'elemento-ausente', severity: 'aviso', message: `A descrição menciona ${withArticle(kind)}, mas o desenho não tem.`, cells: [] })
    }
  }

  // Elementos estruturais que o desenho tem e a descrição não cita: possível invenção do modelo.
  if (narrative) {
    for (const kind of STRUCTURED) {
      const cells = cellsOf(kind)
      if (cells.length > 0 && !narrative.narratedKinds.has(kind)) {
        const noun = cells.length === 1 ? TARGET_TEXT[kind] : (PLURAL[kind] ?? `${TARGET_TEXT[kind]}s`)
        notices.push({ code: 'elemento-nao-narrado', severity: kind === 'door' ? 'info' : 'aviso', message: `O desenho tem ${cells.length} ${noun} que a descrição não menciona.`, cells: cells.slice(0, 12).map((c) => label(c.x, c.y)) })
      }
    }
  }

  // Fidelidade à referência da própria proposta: cada posição declarada precisa ser verdadeira no desenho.
  for (const p of placements) {
    const ref: PlacementReference | null = p.reference ?? null
    if (ref === null || ref.confidence === 'suggested') {
      notices.push({ code: 'coordenada-sugerida', severity: 'info', message: `A casa ${label(p.x, p.y)} é uma sugestão: a descrição não determina a posição exata.`, cells: [label(p.x, p.y)] })
    }
    if (ref === null) continue
    if (cellsOf(ref.target).length === 0) {
      notices.push({ code: 'referencia-sem-alvo', severity: 'aviso', message: `A descrição coloca um personagem ${describeRelation(ref)}, mas o desenho não tem esse elemento.`, cells: [label(p.x, p.y)] })
      continue
    }
    if (!holds(p, ref.relation, ref.target)) {
      notices.push({ code: 'posicao-incoerente', severity: 'aviso', message: `A descrição coloca o personagem ${describeRelation(ref)}, mas a casa ${label(p.x, p.y)} não cumpre isso.`, cells: [label(p.x, p.y)] })
    }
  }

  // Fidelidade à NARRAÇÃO: a relação que o texto original dá a um personagem precisa valer na casa dele. Se a proposta
  // já registra a mesma relação, a verificação acima cobre; senão, o aviso diz o que a narração diz e o que a proposta fez.
  if (narrative) {
    for (const fact of narrative.facts) {
      const p = placements.find((pl) => pl.characterId === fact.characterId)
      if (!p || cellsOf(fact.target).length === 0) continue
      const modelRef: PlacementReference | null = p.reference ?? null
      if (modelRef !== null && modelRef.relation === fact.relation && modelRef.target === fact.target) continue
      const name = input.names?.[fact.characterId] ?? 'um personagem'
      const claim = describeRelation({ relation: fact.relation, target: fact.target })
      const cell = label(p.x, p.y)
      const registered = modelRef === null ? 'não registra essa posição' : `registra ${describeRelation(modelRef)}`
      if (!holds(p, fact.relation, fact.target)) {
        notices.push({ code: 'narrativa-divergente', severity: 'aviso', message: `A descrição coloca ${name} ${claim}, mas a casa ${cell} não cumpre isso${modelRef === null ? '' : `; a proposta ${registered}`}.`, cells: [cell] })
      } else {
        notices.push({ code: 'narrativa-divergente', severity: modelRef === null ? 'info' : 'aviso', message: `A descrição coloca ${name} ${claim}, mas a proposta ${registered}.`, cells: [cell] })
      }
    }
  }

  return { notices, stats }
}
