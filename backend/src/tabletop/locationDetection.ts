// Execução da detecção de local e do rascunho de proposta (texto, Gemini). Fora de transações: a chamada ao modelo
// nunca segura o banco. Sem provedor (Gemini sem chave, desligada ou sem Tabletop) nada acontece e a narração segue normal.
// Não há chamada de imagem aqui. Nada é criado sem aprovação; esta etapa só detecta e rascunha.
import { existsSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { openDatabase } from '../db/connection.js'
import { campaignExists } from '../db/campaignRepository.js'
import { activeScenarioId, getTabletopState, transaction } from '../db/tabletopRepository.js'
import {
  type CandidateScenario,
  type DetectionApply,
  applyDetection,
  hasLocationTables,
  offerById,
  openOffers,
  pendingTokensOf,
  placeableCharactersOf,
  placePresentInScenario,
  saveDraft,
  trackerOf,
  type OfferRecord,
} from '../db/locationSuggestions.js'
import { buildPresencePrompt, readPresence } from './scenePresence.js'
import { getCampaignVisual, listScenarios, type ScenarioView } from '../db/tabletopScenarios.js'
import { buildDetectionPrompt, buildProposalPrompt, extractJsonObject, parseDetection, readProposal, type ArchitectureReading, type ScenarioProposal } from './locationAi.js'
import { gatherLocationContext } from './locationContext.js'
import { analyzeLayout, type LayoutAnalysis } from './layout.js'

// Provedor de texto (o mesmo modelo e a mesma credencial da narração, em outro papel). null quando indisponível.
export interface LocationTextProvider {
  label: string
  generate(system: string, user: string): Promise<{ ok: true; text: string } | { ok: false; code: string; message: string }>
}

export interface LocationRuntime {
  locationText: () => LocationTextProvider | null
}

// Limites de entrada para o modelo: a narração inteira pode ser longa; o trecho enviado é o final (o que acabou de acontecer).
export const DETECTION_NARRATION_MAX = 6000
export const PROPOSAL_EXCERPT_MAX = 2000

export type DetectionRun =
  | { status: 'disabled' }
  | { status: 'no_provider' }
  | { status: 'failed'; code: string }
  | { status: 'no_change' }
  | { status: 'applied'; result: DetectionApply }

function withDatabase<T>(databasePath: string, work: (db: DatabaseSync) => T): T | null {
  if (!existsSync(databasePath)) return null
  const db = openDatabase(databasePath)
  try {
    return work(db)
  } finally {
    db.close()
  }
}

function candidatesOf(db: DatabaseSync, campaignId: string): { active: ScenarioView | null; candidates: CandidateScenario[]; views: ScenarioView[] } {
  const views = listScenarios(db, campaignId).scenarios
  const activeId = activeScenarioId(db, campaignId)
  const active = activeId === null ? null : (views.find((v) => v.id === activeId) ?? null)
  return {
    active,
    views,
    candidates: views.map((v) => ({ id: v.id, name: v.name, narrativeLocation: v.narrativeLocation })),
  }
}

// Detecção após uma rodada concluída. Só roda se a campanha ligou as sugestões. Erros nunca chegam à narração.
export async function runDetection(runtime: LocationRuntime, databasePath: string, campaignId: string, turnId: string | null, narration: string, now = new Date().toISOString()): Promise<DetectionRun> {
  const provider = runtime.locationText()
  if (provider === null) return { status: 'no_provider' }
  const prepared = withDatabase(databasePath, (db) => {
    if (!hasLocationTables(db) || !campaignExists(db, campaignId) || !trackerOf(db, campaignId).enabled) return null
    const row = db.prepare('SELECT name FROM campaigns WHERE id = ?').get(campaignId) as unknown as { name: string } | undefined
    const { active, candidates, views } = candidatesOf(db, campaignId)
    return { campaignName: row ? String(row.name) : '', active, candidates, views }
  })
  if (prepared === null) return { status: 'disabled' }
  const prompt = buildDetectionPrompt({
    campaignName: prepared.campaignName,
    activeName: prepared.active?.name ?? null,
    activeLocation: prepared.active?.narrativeLocation ?? '',
    candidates: prepared.views.map((v) => ({ id: v.id, name: v.name, narrativeLocation: v.narrativeLocation, environment: v.environment })),
    narration: narration.slice(-DETECTION_NARRATION_MAX),
  })
  const outcome = await provider.generate(prompt.system, prompt.user)
  if (!outcome.ok) return { status: 'failed', code: outcome.code }
  const parsed = parseDetection(outcome.text, new Set(prepared.candidates.map((c) => c.id)))
  if (parsed === null) return { status: 'failed', code: 'invalid_response' }
  if (!parsed.locationChanged) {
    // Mesmo local: confere quem entrou na cena e coloca no mapa (NPC da ficha, guarda, lobos). Falha aqui não afeta nada.
    await runPresence(provider, databasePath, campaignId, narration.slice(-PROPOSAL_EXCERPT_MAX), now).catch(() => undefined)
    return { status: 'no_change' }
  }
  const result = withDatabase(databasePath, (db) =>
    applyDetection(
      db,
      campaignId,
      {
        turnId,
        name: parsed.locationName,
        narrativeLocation: parsed.narrativeLocation,
        environment: parsed.environment,
        reason: parsed.reason,
        excerpt: narration.slice(-PROPOSAL_EXCERPT_MAX),
        matchScenarioId: parsed.matchScenarioId,
      },
      prepared.candidates,
      prepared.active?.id ?? null,
      now,
    ),
  )
  if (result === null) return { status: 'disabled' }
  return { status: 'applied', result }
}

// Presença na cena atual (mesmo local): uma consulta de texto lista quem a narração pôs aqui e onde. Quem não está no mapa
// entra no cenário ativo; figurantes viram personagens. Devolve os nomes de quem entrou (vazio quando ninguém).
export async function runPresence(provider: LocationTextProvider, databasePath: string, campaignId: string, narration: string, now: string): Promise<string[]> {
  const prepared = withDatabase(databasePath, (db) => {
    const scenarioId = activeScenarioId(db, campaignId)
    if (scenarioId === null) return null
    const state = getTabletopState(db, campaignId)
    const onMap = new Set(state.tokens.map((t) => t.characterId))
    const characters = placeableCharactersOf(db, campaignId)
      .filter((c) => !onMap.has(c.id))
      .map((c) => ({ id: c.id, name: c.name, kind: c.kind }))
    return { scenarioId, state, characters }
  })
  if (prepared === null) return []
  const prompt = buildPresencePrompt({
    scenarioName: prepared.state.tabletop.title,
    cols: prepared.state.tabletop.cols,
    rows: prepared.state.tabletop.rows,
    blocked: prepared.state.cells.filter((c) => !c.walkable).map((c) => ({ x: c.x, y: c.y })),
    onMap: prepared.state.tokens.map((t) => ({ name: t.name, x: t.x, y: t.y })),
    characters: prepared.characters,
    narration,
  })
  const outcome = await provider.generate(prompt.system, prompt.user)
  if (!outcome.ok) return []
  const reading = readPresence(outcome.text, new Set(prepared.characters.map((c) => c.id)))
  if (reading === null || reading.entries.length === 0) return []
  return withDatabase(databasePath, (db) => transaction(db, () => placePresentInScenario(db, campaignId, prepared.scenarioId, reading.entries, reading.newCharacters, now))) ?? []
}

// Dispara a detecção em segundo plano. A rodada já foi gravada e a resposta ao jogador não espera por isto.
export function scheduleLocationDetection(runtime: LocationRuntime, databasePath: string, campaignId: string, turnId: string | null, narration: string): void {
  void runDetection(runtime, databasePath, campaignId, turnId, narration).catch(() => {
    // Falha de detecção é silenciosa para a narração: a próxima rodada tenta de novo, se o local mudar.
  })
}

export type DraftRun =
  | { status: 'no_provider' }
  | { status: 'not_found' }
  | { status: 'closed' }
  | { status: 'failed'; code: string }
  | {
      status: 'drafted'
      offer: OfferRecord
      proposal: ScenarioProposal
      notices: string[]
      layout: LayoutAnalysis
      characters: Array<{ id: string; name: string; kind: string; presentIn: Array<{ id: string; name: string }> }>
      architecture: ArchitectureReading
      sources: Array<{ id: string; kind: string; label: string }>
    }

// Gera o rascunho de cenário (Gemini) para revisão. Não cria cenário, geometria nem presença.
export async function draftOffer(runtime: LocationRuntime, databasePath: string, campaignId: string, offerId: string, asNew: boolean, now = new Date().toISOString()): Promise<DraftRun> {
  const provider = runtime.locationText()
  if (provider === null) return { status: 'no_provider' }
  const prepared = withDatabase(databasePath, (db) => {
    if (!hasLocationTables(db) || !campaignExists(db, campaignId)) return null
    const offer = offerById(db, campaignId, offerId)
    if (!offer) return { missing: true as const }
    if (offer.status !== 'pending' && offer.status !== 'drafted') return { closed: true as const }
    const row = db.prepare('SELECT name FROM campaigns WHERE id = ?').get(campaignId) as unknown as { name: string } | undefined
    // Nomes de TODOS os cenários (inclusive arquivados), para a proposta não repetir um nome existente.
    const existingNames = listScenarios(db, campaignId, { includeArchived: true }).scenarios.map((v) => v.name)
    // Em quais cenários cada personagem já está: o usuário decide mover ou manter sabendo disso.
    const scenarioNames = new Map(listScenarios(db, campaignId, { includeArchived: true }).scenarios.map((s) => [s.id, s.name]))
    // Personagens do Tabletop e fichas de NPC sem personagem: a narração pode colocar uma NPC na cena mesmo sem token.
    const characters = placeableCharactersOf(db, campaignId).map((c) => ({
      id: c.id,
      name: c.name,
      kind: c.kind,
      presentIn: c.presentIn.map((id) => ({ id, name: scenarioNames.get(id) ?? 'cenário' })),
    }))
    const mapPrompt = getCampaignVisual(db, campaignId).mapPrompt
    // Contexto arquitetônico: fontes da própria campanha sobre este lugar (memória, notas, descrições, narrativa, NPCs).
    const sources = gatherLocationContext(db, campaignId, { name: offer.name, narrativeLocation: offer.narrativeLocation, scenarioId: offer.scenarioId })
    return { offer, campaignName: row ? String(row.name) : '', existingNames, characters, mapPrompt, sources }
  })
  if (prepared === null) return { status: 'not_found' }
  if ('missing' in prepared) return { status: 'not_found' }
  if ('closed' in prepared) return { status: 'closed' }
  const prompt = buildProposalPrompt({
    campaignName: prepared.campaignName,
    detectedName: prepared.offer.name,
    detectedLocation: prepared.offer.narrativeLocation,
    environment: prepared.offer.environment,
    excerpt: prepared.offer.excerpt,
    existingNames: prepared.existingNames,
    characters: prepared.characters,
    mapPrompt: prepared.mapPrompt,
    sources: prepared.sources,
  })
  const outcome = await provider.generate(prompt.system, prompt.user)
  if (!outcome.ok) return { status: 'failed', code: outcome.code }
  const raw = extractJsonObject(outcome.text)
  if (raw === null) return { status: 'failed', code: 'invalid_response' }
  const reading = readProposal(
    raw,
    { characterIds: new Set(prepared.characters.map((c) => c.id)), existingNames: prepared.existingNames, sourceIds: new Set(prepared.sources.map((s) => s.id)) },
    false,
  )
  // Figurantes que a IA criou para a cena (guarda, lobos) aparecem junto com os personagens da campanha.
  const characters = [...prepared.characters, ...reading.proposal.newCharacters.map((n) => ({ id: n.id, name: n.name, kind: n.kind, presentIn: [] as Array<{ id: string; name: string }> }))]
  // A análise confere a proposta contra o texto original (excerto) e os nomes reais dos personagens.
  const layout = analyzeLayout({ ...reading.proposal, narration: prepared.offer.excerpt, names: Object.fromEntries(characters.map((c) => [c.id, c.name])) })
  const draft = { mode: asNew ? 'new' : prepared.offer.kind, proposal: reading.proposal, notices: reading.notices, layout, providerLabel: provider.label, createdAt: now }
  const saved = withDatabase(databasePath, (db) => saveDraft(db, campaignId, offerId, draft, now))
  if (saved === null || saved.status === 'not_found') return { status: 'not_found' }
  if (saved.status === 'closed') return { status: 'closed' }
  return {
    status: 'drafted',
    offer: saved.offer,
    proposal: reading.proposal,
    notices: reading.notices,
    layout,
    characters,
    architecture: reading.architecture,
    sources: prepared.sources.map((s) => ({ id: s.id, kind: s.kind, label: s.label })),
  }
}

// Estado público da detecção para a interface: se há provedor, se a campanha ligou e as propostas abertas.
export function locationStatus(
  databasePath: string,
  runtime: LocationRuntime,
  campaignId: string,
): { available: boolean; enabled: boolean; offers: OfferRecord[]; pendingTokens: Array<{ id: string; name: string }> } {
  const available = runtime.locationText() !== null
  const data = withDatabase(databasePath, (db) => ({ enabled: trackerOf(db, campaignId).enabled, offers: openOffers(db, campaignId), pendingTokens: pendingTokensOf(db, campaignId) }))
  return { available, enabled: data?.enabled ?? false, offers: data?.offers ?? [], pendingTokens: data?.pendingTokens ?? [] }
}

// ---------------------------------------------------------------- Simulador (só com REALM_NARRATOR_TEST_HOOKS=1)

// Respostas roteirizadas para testes e E2E. Nenhuma chamada externa. A primeira linha do prompt diz qual papel responde.
export class SimulatedLocationText implements LocationTextProvider {
  readonly label = 'Simulador de local (teste)'
  private detections: unknown[] = []
  private proposals: unknown[] = []
  calls: string[] = []

  script(input: { detections?: unknown[]; proposals?: unknown[] }): void {
    if (Array.isArray(input.detections)) this.detections.push(...input.detections)
    if (Array.isArray(input.proposals)) this.proposals.push(...input.proposals)
  }

  // Esvazia o roteiro e o registro de chamadas. Um roteiro não consumido não pode vazar para o próximo teste.
  clear(): void {
    this.detections = []
    this.proposals = []
    this.calls = []
  }

  async generate(system: string, user: string): Promise<{ ok: true; text: string } | { ok: false; code: string; message: string }> {
    void user
    if (system.startsWith('[DETECÇÃO DE LOCAL]')) {
      this.calls.push('detection')
      const next = this.detections.shift() ?? { locationChanged: false, locationName: '', narrativeLocation: '', matchScenarioId: null, environment: 'interior', reason: 'roteiro vazio' }
      return { ok: true, text: JSON.stringify(next) }
    }
    this.calls.push('proposal')
    const next = this.proposals.shift()
    if (next === undefined) return { ok: false, code: 'sem_roteiro', message: 'O simulador não tem uma proposta roteirizada.' }
    return { ok: true, text: JSON.stringify(next) }
  }
}
