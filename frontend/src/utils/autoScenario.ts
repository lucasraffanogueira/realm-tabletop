// "Quer gerar este mapa? Sim": cria o cenário de uma vez, sem revisão. O usuário disse sim, então:
//   1) a IA monta a planta pela narração (rascunho, chamada de texto);
//   2) o cenário é criado com o protagonista e todos que a IA posicionou (NPCs da ficha e genéricos);
//   3) a imagem do mapa é gerada com o prompt de mapa da campanha (chamada paga, autorizada pelo "sim").
// Depois, quem ficou sem imagem de token é listado para a pergunta "gerar os tokens de todos ou eu subo".
import { draftScenarioArt, draftTokenImage, generateScenarioArt, generateTokenImage } from '../api/imageAiApi'
import { approveLocationOffer, draftLocationOffer, type CreatedScenario, type LocationOffer, type ScenarioProposal } from '../api/locationSuggestionsApi'
import { fetchCharacters } from '../api/tabletopScenariosApi'

export interface MissingToken {
  id: string
  name: string
}

export type AutoScenarioResult =
  | { ok: true; scenario: CreatedScenario; placed: string[]; missingTokens: MissingToken[]; imageError: string | null }
  | { ok: false; message: string }

// Casa livre mais perto do centro do desenho: sem elemento do desenho e sem outro personagem.
export function nearestFreeCell(proposal: Pick<ScenarioProposal, 'cols' | 'rows' | 'features'>, used: ReadonlySet<string>): { x: number; y: number } {
  const taken = new Set([...used, ...proposal.features.map((f) => `${f.x},${f.y}`)])
  const cx = (proposal.cols - 1) / 2
  const cy = (proposal.rows - 1) / 2
  let best: { x: number; y: number } | null = null
  let bestDistance = Infinity
  for (let y = 0; y < proposal.rows; y += 1) {
    for (let x = 0; x < proposal.cols; x += 1) {
      if (taken.has(`${x},${y}`)) continue
      const distance = (x - cx) ** 2 + (y - cy) ** 2
      if (distance < bestDistance) {
        best = { x, y }
        bestDistance = distance
      }
    }
  }
  return best ?? { x: 0, y: 0 }
}

// Protagonista: o personagem do tipo jogador; sem ele, o que tem o nome da campanha (campanhas costumam levar o nome do herói,
// e um protagonista cadastrado como NPC continua sendo reconhecido).
export function protagonistOf<T extends { id: string; name: string; kind: string }>(characters: readonly T[], campaignName = ''): T | undefined {
  const byKind = characters.find((c) => c.kind === 'player')
  if (byKind) return byKind
  const name = campaignName.trim().toLowerCase()
  return name === '' ? undefined : characters.find((c) => c.name.trim().toLowerCase() === name)
}

// Todos que a proposta posicionou entram; o protagonista entra também, mesmo que a proposta não o tenha posicionado.
export function placementsWithProtagonist(proposal: ScenarioProposal, characters: ReadonlyArray<{ id: string; name: string; kind: string }>, campaignName = ''): ScenarioProposal['placements'] {
  const placements = [...proposal.placements]
  const protagonist = protagonistOf(characters, campaignName)
  if (protagonist && !placements.some((p) => p.characterId === protagonist.id)) {
    const cell = nearestFreeCell(proposal, new Set(placements.map((p) => `${p.x},${p.y}`)))
    placements.push({ characterId: protagonist.id, x: cell.x, y: cell.y, mode: 'move', reference: null })
  }
  return placements
}

export async function createScenarioAutomatically(campaignId: string, offer: LocationOffer, asNew: boolean, step: (text: string) => void, campaignName = ''): Promise<AutoScenarioResult> {
  step('Montando a planta pela narração...')
  const draft = await draftLocationOffer(campaignId, offer.id, asNew)
  if (!draft.ok) return { ok: false, message: draft.message }
  const { proposal, characters } = draft.value
  const placements = placementsWithProtagonist(proposal, characters, campaignName)
  const payload: ScenarioProposal = { ...proposal, features: proposal.features.map((f) => ({ ...f, label: f.label.trim() })), placements }

  step('Criando o cenário e colocando os personagens...')
  let approved = await approveLocationOffer(campaignId, offer.id, { proposal: payload, activate: true, confirmSimilar: false })
  // Nome parecido com um cenário existente: o usuário já disse que quer este mapa, então confirma.
  if (!approved.ok && approved.code === 'similar_name') approved = await approveLocationOffer(campaignId, offer.id, { proposal: payload, activate: true, confirmSimilar: true })
  if (!approved.ok) return { ok: false, message: approved.errors[0] ?? approved.message }
  const scenario = approved.value.scenario

  step('Gerando a imagem do mapa com o seu prompt de mapa...')
  let imageError: string | null = null
  const art = await draftScenarioArt(campaignId, scenario.id)
  if (art.ok) {
    const generated = await generateScenarioArt(campaignId, scenario.id, art.value.prompt)
    if (!generated.ok) imageError = generated.message
  } else imageError = art.message

  const missingTokens = await charactersWithoutToken(campaignId, scenario.id)
  const placedIds = new Set(placements.map((p) => p.characterId))
  const placed = characters.filter((c) => placedIds.has(c.id)).map((c) => c.name)
  return { ok: true, scenario, placed, missingTokens, imageError }
}

// Personagens presentes no cenário que ainda não têm imagem de token.
export async function charactersWithoutToken(campaignId: string, scenarioId: string): Promise<MissingToken[]> {
  const list = await fetchCharacters(campaignId)
  if (!list.ok) return []
  return list.value.characters.filter((c) => c.presentIn.includes(scenarioId) && !c.image).map((c) => ({ id: c.id, name: c.name }))
}

// "Pode criar": gera o token de cada um com o prompt de token da campanha (aparência da ficha da NPC ou da narração).
// Uma chamada paga por personagem, todas autorizadas pelo clique. Uma falha não impede as outras.
export async function generateTokensFor(campaignId: string, targets: readonly MissingToken[], step: (text: string) => void): Promise<{ done: string[]; failed: Array<{ name: string; message: string }> }> {
  const done: string[] = []
  const failed: Array<{ name: string; message: string }> = []
  for (const [index, target] of targets.entries()) {
    step(`Gerando token ${index + 1} de ${targets.length}: ${target.name}...`)
    const draft = await draftTokenImage(campaignId, target.id)
    if (!draft.ok) {
      failed.push({ name: target.name, message: draft.message })
      continue
    }
    const generated = await generateTokenImage(campaignId, target.id, draft.value.prompt)
    if (generated.ok) done.push(target.name)
    else failed.push({ name: target.name, message: generated.message })
  }
  return { done, failed }
}
