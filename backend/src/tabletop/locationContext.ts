// Contexto arquitetônico (etapa 4): reúne as fontes que a PRÓPRIA campanha já tem sobre o lugar detectado, para a proposta de
// planta. Só lê o banco e copia texto existente, com limite de tamanho. Não inventa nada aqui. Cada fonte recebe um id (S1, S2,
// ...); o modelo só pode dizer que algo é "confirmado" citando um desses ids.
import type { DatabaseSync } from 'node:sqlite'
import { getCampaignSummary } from '../db/campaignSummaryRepository.js'
import { listScenarios, type ScenarioView } from '../db/tabletopScenarios.js'
import { locationTokens, type ContextSource } from './locationAi.js'

// Limites de caracteres. Passar deles corta a fonte (e a ordem de prioridade decide o que fica fora do total).
export const CONTEXT_LIMITS = {
  narrative: 2400,
  memory: 2000,
  scenario: 700,
  note: 900,
  noteCount: 4,
  scenarioCount: 3,
  character: 600,
  characterCount: 4,
  total: 9000,
} as const

export interface LocationTarget {
  name: string
  narrativeLocation: string
  // Cenário já cadastrado para este local (oferta de retorno). Null para um local novo.
  scenarioId: string | null
}

// Palavras de um texto, para decidir se uma fonte fala do lugar. Só as primeiras letras: texto longo não pesa na conta.
function wordsOf(text: string): Set<string> {
  return new Set(locationTokens(text.slice(0, 20000)))
}

function overlaps(wanted: ReadonlySet<string>, text: string): boolean {
  for (const word of wordsOf(text)) if (wanted.has(word)) return true
  return false
}

// Corta do fim para o começo: a parte mais recente da narrativa é a que importa.
function tail(text: string, max: number): string {
  const clean = text.trim()
  return clean.length <= max ? clean : `…${clean.slice(clean.length - max + 1)}`
}

function clip(text: string, max: number): string {
  const clean = text.trim()
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`
}

function describeScenario(scenario: ScenarioView): string {
  const where = scenario.narrativeLocation ? ` (${scenario.narrativeLocation})` : ''
  return `${scenario.name}${where}. ${scenario.description}`.replace(/\s+/g, ' ').trim()
}

export function gatherLocationContext(db: DatabaseSync, campaignId: string, target: LocationTarget): ContextSource[] {
  const wanted = new Set([...locationTokens(target.name), ...locationTokens(target.narrativeLocation)])
  const candidates: Array<Omit<ContextSource, 'id'>> = []

  // 1. Narrativa recente: os últimos trechos de narração e de ação, em ordem cronológica.
  const messages = db
    .prepare(`SELECT content FROM narrative_messages WHERE campaignId = ? AND kind IN ('narration', 'dialogue', 'action') ORDER BY sequence DESC LIMIT 12`)
    .all(campaignId) as unknown as Array<{ content: string }>
  const narrative = messages
    .map((m) => m.content)
    .reverse()
    .join('\n')
  if (narrative.trim() !== '') candidates.push({ kind: 'narrativa', label: 'Narrativa recente', text: tail(narrative, CONTEXT_LIMITS.narrative) })

  // 2. Memória da campanha (Campaign Summary), inteira até o limite.
  const summary = getCampaignSummary(db, campaignId)
  if (summary !== null && summary.content.trim() !== '') candidates.push({ kind: 'memoria', label: 'Memória da campanha', text: clip(summary.content, CONTEXT_LIMITS.memory) })

  // 3. Descrição anterior deste local (retorno) e cenários relacionados (palavras do nome em comum).
  const listing = listScenarios(db, campaignId, { includeArchived: true })
  if (target.scenarioId !== null) {
    const own = listing.scenarios.find((s) => s.id === target.scenarioId)
    if (own && describeScenario(own) !== '') candidates.push({ kind: 'cenario', label: `Descrição anterior: ${own.name}`, text: clip(describeScenario(own), CONTEXT_LIMITS.scenario) })
  }
  const related = listing.scenarios
    .filter((s) => s.id !== target.scenarioId && overlaps(wanted, `${s.name} ${s.narrativeLocation}`))
    .slice(0, CONTEXT_LIMITS.scenarioCount)
  for (const scenario of related) {
    if (describeScenario(scenario) !== '') candidates.push({ kind: 'cenario', label: `Cenário relacionado: ${scenario.name}`, text: clip(describeScenario(scenario), CONTEXT_LIMITS.scenario) })
  }

  // 4. Notas do mestre e informações do mundo (guias ativos) que citam o lugar.
  const guides = db
    .prepare('SELECT title, description, content FROM gm_guides WHERE campaignId = ? AND archivedAt IS NULL AND enabled = 1 ORDER BY sortOrder ASC')
    .all(campaignId) as unknown as Array<{ title: string; description: string; content: string }>
  const relevantGuides = guides.filter((g) => overlaps(wanted, `${g.title} ${g.description} ${g.content}`)).slice(0, CONTEXT_LIMITS.noteCount)
  for (const guide of relevantGuides) {
    const text = [guide.description, guide.content].filter((part) => part.trim() !== '').join(' ')
    candidates.push({ kind: 'nota', label: `Nota do mestre: ${guide.title}`, text: clip(text, CONTEXT_LIMITS.note) })
  }

  // 5. Fichas de NPC ligadas a personagens que aparecem na narrativa recente ou estão no cenário ativo agora.
  const npcs = db
    .prepare(
      `SELECT c.id AS characterId, c.name AS name, n.role AS role, n.appearance AS appearance, n.notes AS notes
         FROM tabletop_characters c JOIN npc_cards n ON n.id = c.npcCardId
        WHERE c.campaignId = ? AND c.kind = 'npc'
        ORDER BY c.createdAt ASC`,
    )
    .all(campaignId) as unknown as Array<{ characterId: string; name: string; role: string; appearance: string; notes: string }>
  const activeId = listing.activeScenarioId
  const present = new Set<string>()
  if (activeId !== null) {
    const rows = db.prepare('SELECT characterId FROM tabletop_tokens WHERE scenarioId = ?').all(activeId) as unknown as Array<{ characterId: string | null }>
    for (const row of rows) if (row.characterId !== null) present.add(row.characterId)
  }
  const narrativeLower = narrative.toLowerCase()
  const relevantNpcs = npcs
    .filter((npc) => present.has(npc.characterId) || narrativeLower.includes(npc.name.toLowerCase()))
    .slice(0, CONTEXT_LIMITS.characterCount)
  for (const npc of relevantNpcs) {
    const parts = [npc.role && `Papel: ${npc.role}`, npc.appearance && `Aparência: ${npc.appearance}`, npc.notes && `Notas: ${npc.notes}`].filter(Boolean)
    if (parts.length > 0) candidates.push({ kind: 'personagem', label: `Ficha do NPC: ${npc.name}`, text: clip(parts.join('. '), CONTEXT_LIMITS.character) })
  }

  // Numeração e limite total: as fontes entram na ordem de prioridade acima até o total.
  const sources: ContextSource[] = []
  let total = 0
  for (const candidate of candidates) {
    if (total + candidate.text.length > CONTEXT_LIMITS.total) break
    total += candidate.text.length
    sources.push({ id: `S${sources.length + 1}`, ...candidate })
  }
  return sources
}
