// Montagem de prompts de imagem (Fase 5). Funções PURAS: não tocam no banco nem na rede.
//
// Regras:
// - O prompt-mestre da campanha entra INTEIRO, palavra por palavra. Nada é cortado. Se passar do limite, a montagem
//   recusa com motivo claro (checkPromptLength), e nunca trunca em silêncio.
// - Cada tipo de imagem tem o seu enquadramento fixo: mapa tático (vista isométrica), token (retrato de peça) e
//   Snapshot (ilustração narrativa, nunca um mapa). O enquadramento fixo fica antes do prompt do usuário.
// - Nenhum prompt pede texto na imagem: legendas e números seriam lidos como geometria por engano.
import { IMAGE_PROMPT_LIMIT } from './geminiImage.js'

export const MASTER_PROMPT_SUGGESTIONS = {
  map: 'Vista isométrica 2:1 em perspectiva inclinada, de cima e levemente de lado. Estilo de pintura digital com contornos suaves. Cores terrosas e quentes, com sombras definidas. Arquitetura coerente com o local. Detalhe médio, sem ruído visual.',
  token: 'Peça de tabuleiro em estilo de pintura digital, com contorno escuro e nítido. Enquadramento de busto ou corpo inteiro, centrado, com proporções realistas. Fundo transparente ou cor sólida neutra, sem cenário.',
  snapshot: 'Ilustração narrativa em composição cinematográfica, com iluminação dramática e um ponto focal claro. Mostre a cena, não um mapa nem um diagrama. Estilo de pintura digital com paleta coerente com a campanha.',
} as const

export type ImageKindForPrompt = 'map' | 'token' | 'snapshot'

export function checkPromptLength(prompt: string): { ok: true } | { ok: false; reason: string } {
  if (prompt.length > IMAGE_PROMPT_LIMIT) return { ok: false, reason: `O prompt passa de ${IMAGE_PROMPT_LIMIT} caracteres. Encurte o texto editável; o prompt-mestre não é cortado.` }
  return { ok: true }
}

// Junta seções não vazias, cada uma com título. Nunca corta o texto.
export function composePrompt(sections: Array<{ title: string; text: string | null | undefined }>): string {
  return sections
    .map((section) => ({ title: section.title, text: (section.text ?? '').trim() }))
    .filter((section) => section.text.length > 0)
    .map((section) => `${section.title}:\n${section.text}`)
    .join('\n\n')
}

const NO_TEXT_RULE = 'Não escreva letras, números, legendas nem marcas d\'água na imagem.'

export interface ScenarioPromptInput {
  master: string
  title: string
  description: string
  narrativeLocation: string
  environment: 'interior' | 'exterior' | 'regional'
  cols: number
  rows: number
  metersPerCell: number
  scenarioPrompt: string
}

const ENVIRONMENT_NAME: Record<ScenarioPromptInput['environment'], string> = {
  interior: 'interior',
  exterior: 'exterior',
  regional: 'regional (vista ampla)',
}

// Prompt do MAPA de um cenário. A imagem é só referência visual de fundo: quem manda na geometria é o mapa salvo.
export function buildScenarioPrompt(input: ScenarioPromptInput): string {
  const dimensions = `${input.cols} x ${input.rows} casas; cada casa representa ${input.metersPerCell} m`
  return composePrompt([
    {
      title: 'Enquadramento',
      text: `Ilustração de mapa tático de RPG. ${NO_TEXT_RULE} A imagem é apenas referência visual de fundo: não crie, não remova e não desloque paredes, obstáculos ou terrenos. A geometria tática é a do mapa salvo.`,
    },
    { title: 'Prompt-mestre de mapas da campanha', text: input.master },
    {
      title: 'Local',
      text: `${input.title}${input.narrativeLocation ? `. Local narrativo: ${input.narrativeLocation}` : ''}. Ambiente: ${ENVIRONMENT_NAME[input.environment]}. Dimensões: ${dimensions}.`,
    },
    { title: 'Descrição narrativa', text: input.description },
    { title: 'Detalhes do cenário', text: input.scenarioPrompt },
  ])
}

export interface TokenPromptInput {
  master: string
  name: string
  kind: 'player' | 'npc' | 'enemy' | 'marker'
  species: string
  appearance: string
  clothing: string
  equipment: string
  traits: string[]
  campaignStyle: string
  extra: string
}

const KIND_NAME: Record<TokenPromptInput['kind'], string> = {
  player: 'personagem jogador',
  npc: 'personagem não jogador',
  enemy: 'inimigo',
  marker: 'marcador',
}

// Composição fixa do token: um boneco inteiro, em pé, com os pés na parte de baixo da imagem. A base e o chão são
// desenhados pelo mapa, então a imagem não traz base nem chão. Vale mesmo quando o prompt-mestre pede busto ou retrato.
const TOKEN_COMPOSITION =
  'Corpo inteiro, em pé, visto de três quartos, com a silhueta inteira e os pés na parte de baixo da imagem. Se o prompt-mestre pedir busto ou retrato, vale o corpo inteiro em pé. Sem base, pedestal, chão, sombra projetada, moldura ou cenário. Fundo transparente ou cor chapada uniforme (verde-vivo #00FF00).'

// Prompt de token: usa a aparência já estabelecida na ficha ou na NPC e só o que foi confirmado pela narração.
export function buildTokenPrompt(input: TokenPromptInput): string {
  return composePrompt([
    { title: 'Enquadramento', text: `Imagem de token de ${KIND_NAME[input.kind]} para mapa tático. ${NO_TEXT_RULE} ${TOKEN_COMPOSITION}` },
    { title: 'Prompt-mestre de tokens da campanha', text: input.master },
    { title: 'Personagem', text: input.name },
    { title: 'Espécie', text: input.species },
    { title: 'Aparência estabelecida', text: input.appearance },
    { title: 'Roupas', text: input.clothing },
    { title: 'Equipamento relevante', text: input.equipment },
    { title: 'Traços confirmados pela narração', text: input.traits.join('; ') },
    { title: 'Estilo visual da campanha', text: input.campaignStyle },
    { title: 'Detalhes adicionais', text: input.extra },
  ])
}

export interface SnapshotPromptInput {
  master: string
  sceneText: string
  location: string
  characters: Array<{ name: string; appearance: string }>
  campaignStyle: string
  extra: string
}

// Prompt de Snapshot: ilustração NARRATIVA da rodada. Não é mapa tático e não exige que toda rodada tenha imagem.
export function buildSnapshotPrompt(input: SnapshotPromptInput): string {
  const people = input.characters
    .map((character) => (character.appearance ? `${character.name} (${character.appearance})` : character.name))
    .join('; ')
  return composePrompt([
    { title: 'Enquadramento', text: `Ilustração narrativa de uma cena de RPG. Não é um mapa tático nem um diagrama. ${NO_TEXT_RULE}` },
    { title: 'Prompt-mestre de snapshots da campanha', text: input.master },
    { title: 'Local', text: input.location },
    { title: 'Cena', text: input.sceneText },
    { title: 'Personagens presentes e aparências já estabelecidas', text: people },
    { title: 'Estilo visual da campanha', text: input.campaignStyle },
    { title: 'Detalhes adicionais', text: input.extra },
  ])
}
