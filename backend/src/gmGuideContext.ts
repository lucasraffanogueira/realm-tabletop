// Contrato de montagem do contexto dos GM Guides para o futuro narrador (Gemini). NÃO chama nenhuma API.
// Regras determinísticas: só guias ativos (habilitados e não arquivados); ordem = sortOrder crescente (desempate por id);
// cada guia é identificado por id e título; nenhum texto é comprimido, resumido ou cortado.
// Se o conjunto passar do orçamento informado, withinBudget é false e a decisão fica para a etapa de integração,
// que deverá tratar o excesso explicitamente (nunca silenciosamente).
import type { GmGuide } from './db/gmGuideRepository.js'

export interface ContextGuide {
  id: string
  title: string
  sortOrder: number
  origin: GmGuide['origin']
  characters: number
  content: string
}

export interface ActiveGuideContext {
  campaignId: string
  guides: ContextGuide[]
  totalCharacters: number
  budgetCharacters: number | null
  // null quando não há orçamento informado; true/false quando há.
  withinBudget: boolean | null
}

export class GuideCampaignMismatchError extends Error {
  constructor() {
    super('Guia de outra campanha misturado ao contexto.')
    this.name = 'GuideCampaignMismatchError'
  }
}

function countCharacters(text: string): number {
  return Array.from(text).length
}

// Monta o contexto a partir dos guias de UMA campanha. Recusa guias de outra campanha (isolamento).
export function buildActiveGuideContext(campaignId: string, guides: GmGuide[], budgetCharacters: number | null = null): ActiveGuideContext {
  for (const guide of guides) {
    if (guide.campaignId !== campaignId) throw new GuideCampaignMismatchError()
  }
  const active = guides
    .filter((guide) => guide.enabled && !guide.archived)
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((guide) => ({
      id: guide.id,
      title: guide.title,
      sortOrder: guide.sortOrder,
      origin: guide.origin,
      characters: countCharacters(guide.content),
      content: guide.content,
    }))
  const totalCharacters = active.reduce((sum, guide) => sum + guide.characters, 0)
  return {
    campaignId,
    guides: active,
    totalCharacters,
    budgetCharacters,
    withinBudget: budgetCharacters === null ? null : totalCharacters <= budgetCharacters,
  }
}

// Texto com delimitadores por id. O título é serializado (JSON), para não quebrar o delimitador.
// O conteúdo entra exatamente como foi gravado.
export function renderGuideContextText(context: ActiveGuideContext): string {
  if (context.guides.length === 0) return ''
  const header = `Guias do mestre ativos (${context.guides.length}), em ordem de prioridade (o primeiro tem maior prioridade).`
  const blocks = context.guides.map(
    (guide) =>
      `[GM_GUIDE id=${guide.id} ordem=${guide.sortOrder} titulo=${JSON.stringify(guide.title)}]\n${guide.content}\n[/GM_GUIDE id=${guide.id}]`,
  )
  return [header, ...blocks].join('\n\n')
}
