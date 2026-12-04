// Contrato de montagem das NPC Cards para o futuro narrador (Gemini). NÃO chama nenhuma API e não lê credenciais.
// Regras determinísticas: só fichas ativas (habilitadas e não arquivadas); ordem = sortOrder crescente (desempate por id);
// cada ficha leva id, nome, ordem e a COR (#RRGGBB), para que o narrador identifique a cor de cada NPC; nenhum texto é cortado.
import type { NpcCard, NpcTextField } from './db/npcCardRepository.js'
import { NPC_TEXT_FIELDS } from './db/npcCardRepository.js'

export interface ContextNpcCard {
  id: string
  name: string
  color: string
  sortOrder: number
  characters: number
  tags: string[]
  fields: Record<NpcTextField, string>
}

export interface ActiveNpcContext {
  campaignId: string
  cards: ContextNpcCard[]
  totalCharacters: number
}

export class NpcCampaignMismatchError extends Error {
  constructor() {
    super('Ficha de outra campanha misturada ao contexto.')
    this.name = 'NpcCampaignMismatchError'
  }
}

const FIELD_LABELS: Record<NpcTextField, string> = {
  description: 'Descrição',
  role: 'Papel na história',
  appearance: 'Aparência',
  personality: 'Personalidade',
  relations: 'Relações',
  notes: 'Notas livres',
}

function countCharacters(text: string): number {
  return Array.from(text).length
}

export function buildActiveNpcContext(campaignId: string, cards: NpcCard[]): ActiveNpcContext {
  for (const card of cards) {
    if (card.campaignId !== campaignId) throw new NpcCampaignMismatchError()
  }
  const active = cards
    .filter((card) => card.enabled && !card.archived)
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((card) => {
      const fields = {} as Record<NpcTextField, string>
      for (const field of NPC_TEXT_FIELDS) fields[field] = card[field]
      const characters = [card.name, ...NPC_TEXT_FIELDS.map((field) => card[field]), ...card.tags].reduce((sum, text) => sum + countCharacters(text), 0)
      return { id: card.id, name: card.name, color: card.color, sortOrder: card.sortOrder, characters, tags: card.tags, fields }
    })
  return {
    campaignId,
    cards: active,
    totalCharacters: active.reduce((sum, card) => sum + card.characters, 0),
  }
}

// Texto com delimitadores por id. O nome é serializado (JSON), para não quebrar o delimitador. Campos vazios não aparecem.
export function renderNpcContextText(context: ActiveNpcContext): string {
  if (context.cards.length === 0) return ''
  const header =
    `Fichas de NPC ativas (${context.cards.length}), em ordem de prioridade. ` +
    'A cor de cada NPC (campo cor) é a identificação visual dele na narração.'
  const blocks = context.cards.map((card) => {
    const lines = [`[NPC_CARD id=${card.id} ordem=${card.sortOrder} nome=${JSON.stringify(card.name)} cor=${card.color}]`]
    for (const field of NPC_TEXT_FIELDS) {
      const value = card.fields[field]
      if (value.length > 0) lines.push(`${FIELD_LABELS[field]}: ${value}`)
    }
    if (card.tags.length > 0) lines.push(`Etiquetas: ${card.tags.join(', ')}`)
    lines.push(`[/NPC_CARD id=${card.id}]`)
    return lines.join('\n')
  })
  return [header, ...blocks].join('\n\n')
}
