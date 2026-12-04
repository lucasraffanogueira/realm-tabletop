// Ciclo narrativo (COMANDO 076): ação do jogador -> contexto -> narrador -> resposta gravada -> próxima rodada.
// Rotas: iniciar turno, consultar, repetir, cancelar, listar; status do narrador; ganchos de teste (só com variável de ambiente).
// Regras: uma rodada pendente por campanha; repetição com o mesmo clientRequestId não duplica nada; nenhuma repetição
// automática; falhas guardam a ação do jogador; o contexto nunca apaga o histórico.
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance } from 'fastify'
import { isValidCampaignId } from './campaignInput.js'
import { getCharacterSheet } from './db/characterSheetRepository.js'
import { campaignExists } from './db/campaignRepository.js'
import { openDatabase } from './db/connection.js'
import { listCharacterDataSections } from './db/characterDataRepository.js'
import { getCampaignSummary } from './db/campaignSummaryRepository.js'
import { listActiveGmGuides } from './db/gmGuideRepository.js'
import { getTabletop, hasTabletopTables } from './db/tabletopRepository.js'
import { narratorScenarioLines } from './db/tabletopScenarios.js'
import { listActiveNpcCards } from './db/npcCardRepository.js'
import { scheduleNpcScene } from './tabletop/npcCardScene.js'
import { countCompletedNarrativeRounds, getNarrativeMessage, hasNarrativeMessagesTable, readNarrativePage } from './db/narrativeRepository.js'
import {
  cancelPendingTurn,
  claimTurn,
  findPendingTurn,
  findTurnByClientRequest,
  findTurnById,
  finishCompleted,
  finishFailed,
  hasNarrativeTurnsTable,
  insertTurnWithAction,
  listTurns,
  storedProviderKind,
  takeOverPendingTurn,
  type FinishResult,
  type InsertTurnResult,
  type NarrativeTurnRecord,
} from './db/narrativeTurnRepository.js'
import type { NarrativeMessageRecord } from './db/schema.js'
import { narrativeTextError, isNarrativeUuid, NARRATIVE_BODY_LIMIT_BYTES } from './narrativeInput.js'
import {
  CONTEXT_HISTORY_LOAD_LIMIT,
  composeNarratorContext,
  type ComposedContext,
  type ContextInput,
  type ContextReport,
} from './narratorContext.js'
import {
  runNarratorTurnStream,
  NARRATOR_FAILURE_MESSAGES,
  NARRATOR_MAX_ATTEMPTS,
  NARRATOR_MAX_RESPONSE_CHARACTERS,
  NARRATOR_TIMEOUT_MS_DEFAULT,
  type NarratorProvider,
  type TextModelAdapter,
} from './narrator/provider.js'
import { SimulatedNarratorProvider, type SimulatedStep } from './narrator/simulatedProvider.js'
import { availabilityErrorCode, classifyStorage, decideAvailability, type NarratorAvailability } from './narrator/availability.js'
import { GeminiNarratorAdapter } from './narrator/geminiAdapter.js'
import { CompatibleNarratorAdapter } from './narrator/compatibleAdapter.js'
import { compatibleService, credentialTargetForAddress } from './narrator/compatibleServices.js'
import { scheduleAutoSummary, scheduleAutoUpdate, type MemoryRuntime } from './memory/memoryCore.js'
import type { UpdateProvider } from './memory/autoUpdate.js'
import { effectiveNomenclature } from './memory/memoryStore.js'
import { findBannedNameHits, renderNomenclatureGuidance } from './memory/nomenclature.js'
import { endsWithClosing } from './narratorClosing.js'
import { MemoryMemoryStore, type MemoryStore } from './memory/memoryStore.js'
import { createTextSummaryProvider } from './memory/summaryPrompt.js'
import type { SummaryProvider } from './memory/autoSummary.js'
import { NOT_AUTHORIZED_CREDENTIALS, storedCredentialSource } from './narrator/credentials.js'
import {
  EMPTY_COMPATIBLE_SETTINGS,
  compatibleKeyRequired,
  compatibleKeyStored,
  credentialTargetFor,
  readNarratorSettings,
  type CompatibleSettings,
  type NarratorSettings,
} from './narrator/narratorSettings.js'
import type { CredentialStore } from './narrator/credentialStore.js'
import { SimulatedLocationText, scheduleLocationDetection, type LocationTextProvider } from './tabletop/locationDetection.js'

export const NARRATIVE_TURN_MIGRATION_PENDING_CODE = 'narrative_turn_migration_pending'
const MSG_DB_UNAVAILABLE = 'Banco de dados indisponível no momento.'
const MSG_TURN_MIGRATION_PENDING = 'O ciclo narrativo ainda não está disponível neste banco (migração 0009 pendente). Nada foi alterado.'
const MSG_CAMPAIGN_NOT_FOUND = 'Campanha não encontrada.'
const MSG_TURN_NOT_FOUND = 'Turno não encontrado nesta campanha.'
const MSG_INVALID_CAMPAIGN_ID = 'Identificador de campanha inválido.'
const MSG_INVALID_TURN_ID = 'Identificador de turno inválido.'
const MSG_INTERNAL = 'Erro interno no ciclo narrativo. Nada foi duplicado.'

export interface NarratorRuntime {
  // null quando não há provedor selecionado (ou a configuração é inválida): o narrador automático fica indisponível.
  provider: NarratorProvider | null
  // Verdadeiro quando REALM_NARRATOR_PROVIDER tem valor não reconhecido. Nenhum provedor é criado nesse caso.
  invalidConfiguration: boolean
  // Ambiente usado para classificar o armazenamento (APPDATA e configuração real). Em produção, é o process.env.
  environment: Readonly<Record<string, string | undefined>>
  // Preferências da interface (COMANDO 077). Presente só no modo de ajustes: o arquivo é relido a cada operação e
  // nenhuma credencial é lida ao reler. null nos modos fixos (simulador por ambiente e testes com provedor injetado).
  settings: SettingsBinding | null
  // Valor antigo de REALM_NARRATOR_PROVIDER pedindo Gemini: vira aviso e nunca habilita nada.
  legacyEnvIgnored: boolean
  // Última leitura do arquivo de preferências (null = ausente ou inválido).
  settingsValue: NarratorSettings | null
  timeoutMs: number
  // Estado público da integração real (sem a chave). null quando o provedor atual não é um adaptador.
  integrationStatus: () => { configured: boolean; reason: string } | null
  // Ganchos de teste (REALM_NARRATOR_TEST_HOOKS=1). Desligados por padrão.
  testHooks: boolean
  // Turnos em execução neste processo: turnId -> lease e controle de cancelamento.
  running: Map<string, { leaseId: string; controller: AbortController }>
  // Memória (COMANDO 079): diário, preferências e o provedor da consolidação do resumo.
  memory: MemoryRuntime
  // Adaptador do modelo para as tarefas automáticas (saída maior que a da narração). null sem modelo real configurado.
  summaryAdapter: TextModelAdapter | null
  // Sugestões de local (migração 0016): provedor de texto (o mesmo da narração) ou o simulador de teste. null = indisponível.
  locationText: () => LocationTextProvider | null
  // Simulador de local: só com REALM_NARRATOR_TEST_HOOKS=1. Roteiro via /narrator/test/location-script.
  simulatedLocation: SimulatedLocationText | null
}

// Saída máxima pedida para a consolidação do resumo (um resumo de até 160 mil caracteres precisa de mais que a narração).
export const SUMMARY_MAX_OUTPUT_TOKENS = 16384

// Onde ficam as preferências e a credencial (COMANDO 077). Injetável: os testes usam armazenamento em memória.
export interface SettingsBinding {
  settingsPath: string
  store: CredentialStore
  storeSupported: boolean
  testTimeoutMs?: number
  // Só o provedor de imagem SIMULADO (teste temporário) define esta chave fictícia. Nunca vem de configuração do usuário.
  simulatedApiKey?: string
}

export function createNarratorRuntime(options: {
  provider: NarratorProvider | null
  invalidConfiguration?: boolean
  environment?: Readonly<Record<string, string | undefined>>
  settings?: SettingsBinding | null
  legacyEnvIgnored?: boolean
  timeoutMs?: number
  integrationStatus?: () => { configured: boolean; reason: string } | null
  testHooks?: boolean
  // Memória: armazenamento do diário e preferências (padrão: em memória) e, se quiser, um provedor de consolidação fixo.
  memoryStore?: MemoryStore
  memory?: MemoryRuntime
  // Sugestões de local: simulador de teste (fixo) ou provedor de texto injetado. Sem nenhum e sem preferências: indisponível.
  simulatedLocation?: SimulatedLocationText
  locationText?: () => LocationTextProvider | null
}): NarratorRuntime {
  const runtime: NarratorRuntime = {
    provider: options.provider,
    invalidConfiguration: options.invalidConfiguration ?? false,
    environment: options.environment ?? process.env,
    settings: options.settings ?? null,
    legacyEnvIgnored: options.legacyEnvIgnored ?? false,
    settingsValue: null,
    timeoutMs: options.timeoutMs ?? NARRATOR_TIMEOUT_MS_DEFAULT,
    integrationStatus: options.integrationStatus ?? (() => null),
    testHooks: options.testHooks ?? false,
    running: new Map(),
    memory: options.memory ?? { store: options.memoryStore ?? new MemoryMemoryStore(), summaryProvider: () => null, updateProvider: () => null },
    summaryAdapter: null,
    locationText: () => null,
    simulatedLocation: options.simulatedLocation ?? null,
  }
  if (options.memory === undefined) {
    runtime.memory = {
      store: options.memoryStore ?? new MemoryMemoryStore(),
      summaryProvider: () => summaryProviderFrom(runtime),
      updateProvider: () => updateProviderFrom(runtime),
    }
  }
  if (options.simulatedLocation) {
    const simulated = options.simulatedLocation
    runtime.locationText = () => simulated
  } else if (options.locationText) {
    runtime.locationText = options.locationText
  } else if (options.settings) {
    runtime.locationText = () => locationTextFrom(runtime)
  }
  return runtime
}

// Provedor de texto para as sugestões de local: o mesmo modelo e a mesma credencial da narração, em outro papel.
// Sem modelo real configurado: null (a detecção fica desligada e a narração segue normal).
function locationTextFrom(runtime: NarratorRuntime): LocationTextProvider | null {
  refreshGeminiFromSettings(runtime)
  const adapter = runtime.summaryAdapter
  if (adapter === null || !adapter.status().configured) return null
  return {
    label: adapter.label,
    generate: async (systemText, userText) => {
      const outcome = await adapter.generateTurn({
        campaignId: 'tabletop-local',
        turnId: 'tabletop-local',
        roundNumber: 0,
        systemText,
        userText,
        actionText: '',
        previousNarration: null,
        signal: AbortSignal.timeout(180_000),
      })
      return outcome.ok ? { ok: true, text: outcome.text } : { ok: false, code: outcome.code, message: outcome.message }
    },
  }
}

// Provedor da consolidação: o mesmo modelo e a mesma credencial da narração, em outro papel. Sem modelo real: null.
function summaryProviderFrom(runtime: NarratorRuntime): SummaryProvider | null {
  refreshGeminiFromSettings(runtime)
  const adapter = runtime.summaryAdapter
  if (adapter === null || !adapter.status().configured) return null
  return createTextSummaryProvider(adapter.label, async (systemText, userText) => {
    const outcome = await adapter.generateTurn({
      campaignId: 'memoria',
      turnId: 'memoria',
      roundNumber: 0,
      systemText,
      userText,
      actionText: '',
      previousNarration: null,
      signal: AbortSignal.timeout(180_000),
    })
    return outcome.ok ? { ok: true, text: outcome.text } : { ok: false, code: outcome.code, message: outcome.message }
  })
}

// Instruções do narrador + orientação de nomenclatura da campanha (quando houver regras ativas).
function nomenclatureSystemText(runtime: NarratorRuntime, campaignId: string, systemText: string): string {
  const guidance = renderNomenclatureGuidance(effectiveNomenclature(runtime.memory.store.readPreferences(), campaignId))
  return guidance.length === 0 ? systemText : `${systemText}\n\n${guidance}`
}

// Extrator do Auto-Update (COMANDO 079): mesmo adaptador da consolidação; sem chave, retorna null.
function updateProviderFrom(runtime: NarratorRuntime): UpdateProvider | null {
  refreshGeminiFromSettings(runtime)
  const adapter = runtime.summaryAdapter
  if (adapter === null || !adapter.status().configured) return null
  return {
    label: adapter.label,
    extract: async (systemText, userText) => {
      const outcome = await adapter.generateTurn({
        campaignId: 'auto-update',
        turnId: 'auto-update',
        roundNumber: 0,
        systemText,
        userText,
        actionText: '',
        previousNarration: null,
        signal: AbortSignal.timeout(180_000),
      })
      return outcome.ok ? { ok: true, text: outcome.text } : { ok: false, code: outcome.code, message: outcome.message }
    },
  }
}

type Outcome = { status: number; body: Record<string, unknown> }
const fail = (status: number, error: string, code?: string, extra: Record<string, unknown> = {}): Outcome => ({
  status,
  body: code ? { error, code, ...extra } : { error, ...extra },
})

// Adaptadores do serviço no formato OpenAI (narração com streaming; tarefas automáticas sem). Não acessa a credencial.
function useCompatible(runtime: NarratorRuntime, binding: SettingsBinding, compatible: CompatibleSettings): void {
  const service = compatibleService(compatible.service)
  const credentials =
    compatible.baseUrl !== null && compatibleKeyStored(compatible)
      ? storedCredentialSource(binding.store, credentialTargetForAddress(compatible.baseUrl), true)
      : compatibleKeyRequired(compatible)
        ? NOT_AUTHORIZED_CREDENTIALS
        : null
  const options = {
    baseUrl: compatible.baseUrl,
    model: compatible.model,
    credentials,
    serviceLabel: service?.label ?? 'Serviço no formato OpenAI',
    maxTokensField: service?.maxTokensField,
    streamUsage: service?.streamUsage,
  }
  const adapter = new CompatibleNarratorAdapter({ ...options, streaming: true })
  runtime.provider = adapter
  runtime.summaryAdapter = new CompatibleNarratorAdapter(options)
  runtime.integrationStatus = () => adapter.status()
}

// Relê as preferências da interface e ajusta o provedor real. Não acessa a credencial: só cria a referência.
// Arquivo ausente = sem provedor (não configurado). Arquivo inválido = configuração inválida, sem fallback.
export function refreshGeminiFromSettings(runtime: NarratorRuntime): void {
  if (runtime.settings === null) return
  const read = readNarratorSettings(runtime.settings.settingsPath)
  if (read.status !== 'ok') {
    runtime.settingsValue = null
    runtime.provider = null
    runtime.summaryAdapter = null
    runtime.invalidConfiguration = read.status === 'invalid'
    runtime.integrationStatus = () => null
    return
  }
  const settings = read.settings
  runtime.settingsValue = settings
  runtime.invalidConfiguration = false
  if (settings.provider === 'compatible') {
    useCompatible(runtime, runtime.settings, settings.compatible ?? EMPTY_COMPATIBLE_SETTINGS)
    return
  }
  if (settings.provider !== 'gemini') {
    runtime.provider = null
    runtime.summaryAdapter = null
    runtime.integrationStatus = () => null
    return
  }
  const target = credentialTargetFor(settings.credentialSource)
  const credentials = target === null ? NOT_AUTHORIZED_CREDENTIALS : storedCredentialSource(runtime.settings.store, target, settings.credentialStored)
  // Narração: streaming real (validado com chamada real em ambiente isolado, 22/11/2026) e nível de raciocínio escolhido
  // pelo usuário ('default' = nada enviado). Resumo e Auto-Update seguem sem streaming e sem raciocínio configurado.
  const adapter = new GeminiNarratorAdapter({
    credentials,
    model: settings.model,
    fetchImpl: undefined,
    streamingValidated: true,
    thinkingLevel: settings.thinkingLevel === 'default' ? null : settings.thinkingLevel,
  })
  runtime.provider = adapter
  runtime.summaryAdapter = new GeminiNarratorAdapter({ credentials, model: settings.model, maxOutputTokens: SUMMARY_MAX_OUTPUT_TOKENS })
  runtime.integrationStatus = () => adapter.status()
}

// Motivo específico da Gemini, derivado só das preferências (sem ler a credencial).
export function geminiReasonFor(runtime: NarratorRuntime): 'gemini_disabled' | 'gemini_model_missing' | 'gemini_key_missing' | null {
  const settings = runtime.settingsValue
  if (settings === null || settings.provider !== 'gemini') return null
  if (!settings.geminiEnabled) return 'gemini_disabled'
  if (settings.model === null) return 'gemini_model_missing'
  if (!settings.credentialStored) return 'gemini_key_missing'
  return null
}

export function compatibleReasonFor(runtime: NarratorRuntime): 'compatible_disabled' | 'compatible_incomplete' | 'compatible_key_missing' | null {
  const settings = runtime.settingsValue
  if (settings === null || settings.provider !== 'compatible') return null
  const compatible = settings.compatible ?? EMPTY_COMPATIBLE_SETTINGS
  if (compatible.baseUrl === null || compatible.model === null) return 'compatible_incomplete'
  if (compatibleKeyRequired(compatible) && !compatibleKeyStored(compatible)) return 'compatible_key_missing'
  if (!compatible.enabled) return 'compatible_disabled'
  return null
}

// Disponibilidade do narrador para uma operação (COMANDO 076-S e 077). Classifica o armazenamento sem abrir o banco.
// Não lê a credencial: a chave só é lida quando uma requisição real já foi decidida.
export function narratorAvailabilityFor(runtime: NarratorRuntime, databasePath: string): NarratorAvailability {
  refreshGeminiFromSettings(runtime)
  const provider = runtime.provider
  const integration = runtime.integrationStatus()
  return decideAvailability({
    provider: provider === null ? null : provider.kind,
    invalidConfiguration: runtime.invalidConfiguration,
    storage: classifyStorage(databasePath, runtime.environment),
    integrationConfigured: integration !== null && integration.configured,
    geminiReason: geminiReasonFor(runtime),
    compatibleReason: compatibleReasonFor(runtime),
  })
}

type Gate = { ok: true; provider: NarratorProvider } | { ok: false; outcome: Outcome }

// Recusa antes de criar mensagens ou turnos, de abrir o banco para escrita e de chamar qualquer provedor.
function narratorGate(runtime: NarratorRuntime, databasePath: string): Gate {
  const availability = narratorAvailabilityFor(runtime, databasePath)
  const provider = runtime.provider
  if (!availability.available || provider === null) {
    return { ok: false, outcome: fail(409, availability.message, availabilityErrorCode(availability.code), { reason: availability.code }) }
  }
  return { ok: true, provider }
}

type Opened = { ok: true; db: DatabaseSync } | { ok: false; outcome: Outcome }

function openTurnDatabase(databasePath: string): Opened {
  if (!existsSync(databasePath)) return { ok: false, outcome: fail(503, MSG_DB_UNAVAILABLE) }
  const db = openDatabase(databasePath)
  if (!hasNarrativeMessagesTable(db) || !hasNarrativeTurnsTable(db)) {
    db.close()
    return { ok: false, outcome: fail(503, MSG_TURN_MIGRATION_PENDING, NARRATIVE_TURN_MIGRATION_PENDING_CODE) }
  }
  return { ok: true, db }
}

// running: a rodada pendente tem execução viva neste processo (COMANDO 078). Pendente sem execução = interrompida.
function turnView(turn: NarrativeTurnRecord, running = false) {
  const lastAttempt = turn.contextSummary.lastAttempt
  return {
    id: turn.id,
    clientRequestId: turn.clientRequestId,
    status: turn.status,
    errorCode: turn.errorCode,
    errorMessage: turn.errorCode !== null && turn.errorCode in NARRATOR_FAILURE_MESSAGES ? NARRATOR_FAILURE_MESSAGES[turn.errorCode as keyof typeof NARRATOR_FAILURE_MESSAGES] : null,
    retryable: turn.retryable,
    attempts: turn.attempts,
    maxAttempts: NARRATOR_MAX_ATTEMPTS,
    providerKind: turn.providerKind,
    providerLabel: turn.providerLabel,
    playerMessageId: turn.playerMessageId,
    responseMessageId: turn.responseMessageId,
    createdAt: turn.createdAt,
    updatedAt: turn.updatedAt,
    completedAt: turn.completedAt,
    running: turn.status === 'pending' && running,
    // Medidas da última tentativa (tempos, motivo de término, tokens informados pelo provedor). Sem texto.
    diagnostics: typeof lastAttempt === 'object' && lastAttempt !== null ? lastAttempt : null,
  }
}

// Resumo do contexto sem conteúdo: nomes, contagens e avisos. Nunca o texto enviado ao narrador.
function contextView(report: ContextReport) {
  return {
    usedCharacters: report.usedCharacters,
    historyTotal: report.historyTotal,
    historyIncluded: report.historyIncluded,
    historyOmitted: report.historyOmitted,
    npcsIncluded: report.npcsIncluded,
    dataIncluded: report.dataIncluded,
    dataOmitted: report.dataOmitted,
    summaryIncluded: report.summaryIncluded,
    guidesIncluded: report.guidesIncluded,
    notices: report.notices,
    sources: report.sources,
  }
}

function loadContextInput(
  db: DatabaseSync,
  campaignId: string,
  action: { id: string; content: string },
  history: NarrativeMessageRecord[],
): ContextInput {
  const row = db.prepare('SELECT name FROM campaigns WHERE id = ?').get(campaignId) as unknown as { name: string } | undefined
  return {
    campaignId,
    campaignName: row ? String(row.name) : '',
    action,
    history,
    guides: listActiveGmGuides(db, campaignId),
    sheet: getCharacterSheet(db, campaignId),
    dataSections: listCharacterDataSections(db, campaignId),
    npcs: listActiveNpcCards(db, campaignId),
    summary: getCampaignSummary(db, campaignId),
    tabletop: loadTabletopForContext(db, campaignId),
    scenario: loadScenarioForContext(db, campaignId),
  }
}

// Cenário ativo para o narrador (nome, local, escala, outros cenários). Sem a migração 0014 ou sem cenário: null.
function loadScenarioForContext(db: DatabaseSync, campaignId: string): string[] | null {
  try {
    if (!hasTabletopTables(db)) return null
    return narratorScenarioLines(db, campaignId)
  } catch {
    return null
  }
}

// Posições do Tabletop para o narrador. Sem tabelas da 0014 ou sem tokens: null (nada de posições é enviado).
function loadTabletopForContext(db: DatabaseSync, campaignId: string): ContextInput['tabletop'] {
  try {
    if (!hasTabletopTables(db)) return null
    const { tabletop, tokens, cells } = getTabletop(db, campaignId)
    if (tokens.length === 0) return null
    return {
      map: { title: tabletop.title, preset: tabletop.preset, cols: tabletop.cols, rows: tabletop.rows },
      tokens: tokens.map((t) => ({ id: t.id, name: t.name, kind: t.kind, x: t.x, y: t.y })),
      cells,
      rule: tabletop.diagonalRule,
    }
  } catch {
    return null
  }
}

// Montagem do contexto de uma ação já registrada: histórico anterior à ação, em ordem cronológica.
function composeForAction(db: DatabaseSync, campaignId: string, playerMessage: NarrativeMessageRecord): ComposedContext {
  const history = readNarrativePage(db, campaignId, { kind: 'before', beforeSequence: playerMessage.sequence }, CONTEXT_HISTORY_LOAD_LIMIT).messages
  return composeNarratorContext(loadContextInput(db, campaignId, { id: playerMessage.id, content: playerMessage.content }, history))
}

function messageOf(db: DatabaseSync, campaignId: string, messageId: string): NarrativeMessageRecord | null {
  return getNarrativeMessage(db, campaignId, messageId)?.message ?? null
}

// Corpo de resposta de um turno já existente (leitura, sem executar nada).
function bodyOfExisting(db: DatabaseSync, campaignId: string, turn: NarrativeTurnRecord): Record<string, unknown> {
  const playerMessage = messageOf(db, campaignId, turn.playerMessageId)
  const responseMessage = turn.responseMessageId ? messageOf(db, campaignId, turn.responseMessageId) : null
  return { turn: turnView(turn), playerMessage, responseMessage, context: null, notices: [] }
}

function bodyOfFinish(result: FinishResult, playerMessage: NarrativeMessageRecord, report: ContextReport | null): Outcome {
  const notices = report?.notices ?? []
  const context = report ? contextView(report) : null
  if (result.status === 'completed') {
    return {
      status: 201,
      body: { turn: turnView(result.turn), playerMessage, responseMessage: result.responseMessage, context, notices },
    }
  }
  if (result.status === 'failed') {
    return { status: 201, body: { turn: turnView(result.turn), playerMessage, responseMessage: null, context, notices } }
  }
  return {
    status: 200,
    body: { turn: result.turn ? turnView(result.turn) : null, playerMessage, responseMessage: null, context, notices, cancelled: true },
  }
}

// Executa a tentativa de um turno já reivindicado (pendente, com lease). A chamada ao provedor fica FORA de transações.
async function executeTurn(
  runtime: NarratorRuntime,
  provider: NarratorProvider,
  databasePath: string,
  campaignId: string,
  turn: NarrativeTurnRecord,
  playerMessage: NarrativeMessageRecord,
  leaseId: string,
  onFragment?: (text: string) => void,
): Promise<Outcome> {
  const controller = new AbortController()
  runtime.running.set(turn.id, { leaseId, controller })
  // Medidas por camada (COMANDO 078): montagem do contexto, chamada ao provedor e gravação. Sem texto, sem chave.
  const startedAt = performance.now()
  try {
    let composed: ComposedContext | null = null
    let roundNumber = 1
    const opened = openTurnDatabase(databasePath)
    if (!opened.ok) return opened.outcome
    try {
      roundNumber = countCompletedNarrativeRounds(opened.db, campaignId) + 1
      composed = composeForAction(opened.db, campaignId, playerMessage)
    } finally {
      opened.db.close()
    }

    const contextMs = Math.round(performance.now() - startedAt)
    const providerStartedAt = performance.now()
    // COMANDO 079: tempo até o primeiro fragmento (ou até o texto inteiro, quando o provedor não faz streaming).
    let firstFragmentMs: number | null = null
    const outcome = await runNarratorTurnStream(
      provider,
      {
        campaignId,
        turnId: turn.id,
        roundNumber,
        // COMANDO 079: preferências de nomenclatura entram como orientação do jogador, após as instruções do narrador.
        systemText: nomenclatureSystemText(runtime, campaignId, composed.systemText),
        userText: composed.userText,
        actionText: playerMessage.content,
        previousNarration: composed.previousNarration,
      },
      { timeoutMs: runtime.timeoutMs, maxResponseCharacters: NARRATOR_MAX_RESPONSE_CHARACTERS, externalSignal: controller.signal },
      (fragment) => {
        if (firstFragmentMs === null) firstFragmentMs = Math.round(performance.now() - providerStartedAt)
        onFragment?.(fragment)
      },
    )

    const providerMs = Math.round(performance.now() - providerStartedAt)
    const diagnostics: Record<string, unknown> = {
      ...(outcome.diagnostics ?? {}),
      outcome: outcome.ok ? 'completed' : outcome.code,
      contextMs,
      providerMs,
      firstFragmentMs,
      streamed: provider.generateTurnStream !== undefined,
      contextCharacters: composed.report.usedCharacters,
      responseCharacters: outcome.ok ? Array.from(outcome.text).length : 0,
      // Só a contagem de nomes banidos citados (advertência). Nunca o texto da narração nem os nomes.
      bannedNameHits: outcome.ok ? findBannedNameHits(outcome.text, effectiveNomenclature(runtime.memory.store.readPreferences(), campaignId).bannedNames).length : 0,
      // Encerramento exigido pelos guias ativos (guia 06: "**O que você faz?**" na última linha). Diagnóstico, não filtro:
      // a resposta é gravada como veio, mesmo sem o encerramento.
      closing: { required: composed.report.closingRequired, present: outcome.ok ? endsWithClosing(outcome.text) : null },
      model: outcome.ok ? outcome.model : null,
      at: new Date().toISOString(),
    }
    const finish = withFinish(databasePath, (db) =>
      outcome.ok
        ? finishCompleted(db, campaignId, turn.id, leaseId, outcome.text, provider.label, diagnostics)
        : finishFailed(db, campaignId, turn.id, leaseId, outcome.code, outcome.retryable, diagnostics),
    )
    // COMANDO 079: Auto-Update depois da narração gravada. Roda em segundo plano; a resposta ao jogador não espera.
    if (finish.status === 'completed' && finish.responseMessage) {
      // Fichas de NPC: a IA de texto liga as que entram na cena e desliga as que saem. Em segundo plano (npcCardScene.ts).
      scheduleNpcScene(runtime, databasePath, campaignId, playerMessage.content, finish.responseMessage.content)
      scheduleAutoUpdate(
        databasePath,
        campaignId,
        { turnId: turn.id, playerMessageId: playerMessage.id, gmMessageId: finish.responseMessage.id, actionText: playerMessage.content, narration: finish.responseMessage.content },
        runtime.memory,
      )
      // Sugestões de local: só depois da narração gravada, em segundo plano. Desligadas por campanha (padrão: desligadas).
      scheduleLocationDetection(runtime, databasePath, campaignId, turn.id, finish.responseMessage.content)
    }
    return bodyOfFinish(finish, playerMessage, composed.report)
  } finally {
    if (runtime.running.get(turn.id)?.leaseId === leaseId) runtime.running.delete(turn.id)
  }
}

// Abre o banco só para a gravação de conclusão ou falha, e fecha em seguida.
function withFinish(databasePath: string, work: (db: DatabaseSync) => FinishResult): FinishResult {
  const opened = openDatabase(databasePath)
  try {
    return work(opened)
  } finally {
    opened.close()
  }
}

export interface TurnInput {
  clientRequestId: string
  content: string
}

export function parseTurnInput(body: unknown): { ok: true; value: TurnInput } | { ok: false; error: string } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return { ok: false, error: 'Envie um objeto JSON com "clientRequestId" e "content".' }
  const record = body as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (key !== 'clientRequestId' && key !== 'content') return { ok: false, error: 'A requisição contém um campo não permitido.' }
  }
  if (typeof record.clientRequestId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(record.clientRequestId)) {
    return { ok: false, error: 'O identificador da requisição deve ter de 8 a 64 caracteres (letras, números, traço ou sublinhado).' }
  }
  if (typeof record.content !== 'string') return { ok: false, error: 'O campo "content" deve ser texto.' }
  const textError = narrativeTextError(record.content)
  if (textError !== null) return { ok: false, error: textError }
  return { ok: true, value: { clientRequestId: record.clientRequestId, content: record.content } }
}

// Ganchos opcionais do envio com streaming (COMANDO 079). Não mudam a decisão de gravar nem a idempotência.
export interface StartTurnHooks {
  // Chamado quando a ação foi gravada e o turno está pendente (antes da chamada ao narrador).
  onAccepted?: (turn: ReturnType<typeof turnView>) => void
  // Fragmentos de texto do narrador, à medida que chegam.
  onFragment?: (text: string) => void
}

export async function startTurn(runtime: NarratorRuntime, databasePath: string, campaignId: string, input: TurnInput, hooks: StartTurnHooks = {}): Promise<Outcome> {
  // 0) Disponibilidade do narrador: recusa antes de qualquer leitura para escrita, criação de mensagem ou de turno.
  const gate = narratorGate(runtime, databasePath)
  if (!gate.ok) return gate.outcome
  const provider = gate.provider
  // 1) Leituras e verificação de orçamento. Nada é gravado aqui.
  let precheckReport: ContextReport | null = null
  const opened = openTurnDatabase(databasePath)
  if (!opened.ok) return opened.outcome
  try {
    if (!campaignExists(opened.db, campaignId)) return fail(404, MSG_CAMPAIGN_NOT_FOUND)
    const existing = findTurnByClientRequest(opened.db, campaignId, input.clientRequestId)
    if (existing) return { status: 200, body: bodyOfExisting(opened.db, campaignId, existing) }
    const pending = findPendingTurn(opened.db, campaignId)
    if (pending) return fail(409, 'Já existe uma rodada em andamento nesta campanha.', 'turn_in_progress', { activeTurnId: pending.id })
    const history = readNarrativePage(opened.db, campaignId, { kind: 'latest' }, CONTEXT_HISTORY_LOAD_LIMIT).messages
    precheckReport = composeNarratorContext(loadContextInput(opened.db, campaignId, { id: 'nova-acao', content: input.content }, history)).report
  } finally {
    opened.db.close()
  }

  // 2) Gravação atômica: ação do jogador + turno pendente.
  const leaseId = randomUUID()
  const writer = openTurnDatabase(databasePath)
  if (!writer.ok) return writer.outcome
  let inserted: InsertTurnResult
  try {
    inserted = insertTurnWithAction(writer.db, campaignId, {
      clientRequestId: input.clientRequestId,
      content: input.content,
      providerKind: storedProviderKind(provider.kind),
      providerLabel: provider.label,
      contextSummary: precheckReport ? contextView(precheckReport) : {},
      leaseId,
    })
  } finally {
    writer.db.close()
  }
  if (inserted.status === 'campaign_not_found') return fail(404, MSG_CAMPAIGN_NOT_FOUND)
  if (inserted.status === 'turn_in_progress') return fail(409, 'Já existe uma rodada em andamento nesta campanha.', 'turn_in_progress', { activeTurnId: inserted.activeTurnId })
  if (inserted.status === 'client_request_exists') {
    const reader = openTurnDatabase(databasePath)
    if (!reader.ok) return reader.outcome
    try {
      return { status: 200, body: bodyOfExisting(reader.db, campaignId, inserted.turn) }
    } finally {
      reader.db.close()
    }
  }
  // Mensagem do jogador salva: a consolidação do resumo é checada em segundo plano (COMANDO 079).
  scheduleAutoSummary(databasePath, campaignId, runtime.memory)
  hooks.onAccepted?.(turnView(inserted.turn))
  return executeTurn(runtime, provider, databasePath, campaignId, inserted.turn, inserted.playerMessage, leaseId, hooks.onFragment)
}

export async function retryTurn(runtime: NarratorRuntime, databasePath: string, campaignId: string, turnId: string): Promise<Outcome> {
  // Disponibilidade antes de reivindicar a rodada: se o narrador não está disponível, o turno não muda de estado.
  const gate = narratorGate(runtime, databasePath)
  if (!gate.ok) return gate.outcome
  const leaseId = randomUUID()
  const opened = openTurnDatabase(databasePath)
  if (!opened.ok) return opened.outcome
  let claimedTurn: NarrativeTurnRecord | null = null
  let playerMessage: NarrativeMessageRecord | null = null
  try {
    if (!campaignExists(opened.db, campaignId)) return fail(404, MSG_CAMPAIGN_NOT_FOUND)
    const turn = findTurnById(opened.db, campaignId, turnId)
    if (!turn) return fail(404, MSG_TURN_NOT_FOUND)
    if (turn.status === 'completed') return { status: 200, body: bodyOfExisting(opened.db, campaignId, turn) }
    if (runtime.running.has(turnId)) return fail(409, 'Esta rodada já está em andamento.', 'turn_in_progress')
    if (turn.status === 'failed' && !turn.retryable) return fail(409, 'Esta falha não pode ser repetida. Envie uma nova ação.', 'turn_not_retryable', { errorCode: turn.errorCode })
    if (turn.attempts >= NARRATOR_MAX_ATTEMPTS) return fail(409, 'O limite de tentativas desta rodada foi atingido. Envie uma nova ação.', 'turn_attempts_exhausted')
    const claim = turn.status === 'failed' ? claimTurn(opened.db, campaignId, turnId, leaseId, NARRATOR_MAX_ATTEMPTS) : takeOverPendingTurn(opened.db, campaignId, turnId, leaseId, NARRATOR_MAX_ATTEMPTS)
    if (claim.status === 'not_found') return fail(404, MSG_TURN_NOT_FOUND)
    if (claim.status === 'completed') return { status: 200, body: bodyOfExisting(opened.db, campaignId, claim.turn) }
    if (claim.status === 'in_progress') return fail(409, 'Esta rodada já está em andamento.', 'turn_in_progress')
    if (claim.status === 'not_retryable') return fail(409, 'Esta falha não pode ser repetida. Envie uma nova ação.', 'turn_not_retryable')
    if (claim.status === 'exhausted') return fail(409, 'O limite de tentativas desta rodada foi atingido. Envie uma nova ação.', 'turn_attempts_exhausted')
    claimedTurn = claim.turn
    playerMessage = messageOf(opened.db, campaignId, turn.playerMessageId)
  } finally {
    opened.db.close()
  }
  if (playerMessage === null || claimedTurn === null) return fail(500, MSG_INTERNAL)
  return executeTurn(runtime, gate.provider, databasePath, campaignId, claimedTurn, playerMessage, leaseId)
}

export function cancelTurnRequest(runtime: NarratorRuntime, databasePath: string, campaignId: string, turnId: string): Outcome {
  const inFlight = runtime.running.get(turnId)
  if (inFlight) {
    inFlight.controller.abort()
    return { status: 200, body: { turnId, cancelRequested: true, inFlight: true } }
  }
  const opened = openTurnDatabase(databasePath)
  if (!opened.ok) return opened.outcome
  try {
    if (!campaignExists(opened.db, campaignId)) return fail(404, MSG_CAMPAIGN_NOT_FOUND)
    const result = cancelPendingTurn(opened.db, campaignId, turnId)
    if (result.status === 'failed') return { status: 200, body: { turn: turnView(result.turn), cancelRequested: true, inFlight: false } }
    if (result.status === 'lease_lost') return fail(409, 'A rodada não está mais em andamento.', 'turn_not_running')
    return fail(409, 'Só é possível cancelar uma rodada em andamento.', 'turn_not_running')
  } finally {
    opened.db.close()
  }
}

export function registerNarrativeTurnRoutes(app: FastifyInstance, databasePath: string, runtime: NarratorRuntime): void {
  // Envio com streaming (COMANDO 079): a mesma regra do POST comum, com eventos SSE: "turn" (ação gravada), "fragment"
  // (texto recebido, na ordem de chegada) e "done" (desfecho final, com o mesmo corpo do POST). Se a conexão cair, o
  // servidor conclui a rodada e grava o resultado; repetir com o mesmo clientRequestId não faz nova chamada.
  app.post<{ Params: { campaignId: string } }>('/campaigns/:campaignId/narrative/turns/stream', { bodyLimit: NARRATIVE_BODY_LIMIT_BYTES }, async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    const parsed = parseTurnInput(request.body)
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error })
    reply.hijack()
    const raw = reply.raw
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    const send = (event: string, data: unknown) => {
      if (!raw.destroyed) raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    }
    try {
      const outcome = await startTurn(runtime, databasePath, campaignId.toLowerCase(), parsed.value, {
        onAccepted: (turn) => send('turn', { turn }),
        onFragment: (text) => send('fragment', { text }),
      })
      send('done', { status: outcome.status, body: outcome.body })
    } catch (error) {
      request.log.error({ err: error }, 'Falha no ciclo narrativo (stream)')
      send('done', { status: 500, body: { error: MSG_INTERNAL } })
    } finally {
      raw.end()
    }
  })

  // Estado público do narrador: qual provedor está ativo e se a integração real está configurada. Nunca a chave.
  app.get('/narrator/status', async () => {
    const availability = narratorAvailabilityFor(runtime, databasePath)
    const provider = runtime.provider
    return {
      // provider: o que foi selecionado. availability: se o narrador pode narrar agora. A interface usa availability.
      provider: {
        kind: provider === null ? null : provider.kind,
        label: provider === null ? null : provider.label,
        simulated: provider !== null && provider.kind === 'simulated',
      },
      availability,
      legacyEnvIgnored: runtime.legacyEnvIgnored,
      integration: runtime.integrationStatus(),
      maxAttempts: NARRATOR_MAX_ATTEMPTS,
      timeoutMs: runtime.timeoutMs,
      testHooks: runtime.testHooks,
    }
  })

  // Diagnóstico do contexto (COMANDO 078): monta o contexto que seria enviado para uma próxima ação, SEM chamar o
  // provedor, sem gravar nada e sem devolver texto. Mostra cada fonte (guia, ficha, Character Data, NPC, resumo,
  // histórico), se entrou ou ficou de fora e por quê, tamanho, estimativa de tokens, hash curto e posição.
  app.get<{ Params: { campaignId: string } }>('/campaigns/:campaignId/narrator/context-report', async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    const opened = openTurnDatabase(databasePath)
    if (!opened.ok) return reply.code(opened.outcome.status).send(opened.outcome.body)
    try {
      const id = campaignId.toLowerCase()
      if (!campaignExists(opened.db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      const history = readNarrativePage(opened.db, id, { kind: 'latest' }, CONTEXT_HISTORY_LOAD_LIMIT).messages
      const probe = { id: 'diagnostico', content: '(diagnóstico de contexto: nenhuma ação real)' }
      const composed = composeNarratorContext(loadContextInput(opened.db, id, probe, history))
      return { context: contextView(composed.report), systemCharacters: Array.from(composed.systemText).length, userCharacters: Array.from(composed.userText).length }
    } finally {
      opened.db.close()
    }
  })

  app.post<{ Params: { campaignId: string } }>(
    '/campaigns/:campaignId/narrative/turns',
    { bodyLimit: NARRATIVE_BODY_LIMIT_BYTES },
    async (request, reply) => {
      const { campaignId } = request.params
      if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
      const parsed = parseTurnInput(request.body)
      if (!parsed.ok) return reply.code(400).send({ error: parsed.error })
      try {
        const outcome = await startTurn(runtime, databasePath, campaignId.toLowerCase(), parsed.value)
        return reply.code(outcome.status).send(outcome.body)
      } catch (error) {
        request.log.error({ err: error }, 'Falha no ciclo narrativo')
        return reply.code(500).send({ error: MSG_INTERNAL })
      }
    },
  )

  app.post<{ Params: { campaignId: string; turnId: string } }>('/campaigns/:campaignId/narrative/turns/:turnId/retry', async (request, reply) => {
    const { campaignId, turnId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    if (!isNarrativeUuid(turnId)) return reply.code(400).send({ error: MSG_INVALID_TURN_ID })
    try {
      const outcome = await retryTurn(runtime, databasePath, campaignId.toLowerCase(), turnId.toLowerCase())
      return reply.code(outcome.status).send(outcome.body)
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao repetir a rodada')
      return reply.code(500).send({ error: MSG_INTERNAL })
    }
  })

  app.post<{ Params: { campaignId: string; turnId: string } }>('/campaigns/:campaignId/narrative/turns/:turnId/cancel', async (request, reply) => {
    const { campaignId, turnId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    if (!isNarrativeUuid(turnId)) return reply.code(400).send({ error: MSG_INVALID_TURN_ID })
    const outcome = cancelTurnRequest(runtime, databasePath, campaignId.toLowerCase(), turnId.toLowerCase())
    return reply.code(outcome.status).send(outcome.body)
  })

  app.get<{ Params: { campaignId: string; turnId: string } }>('/campaigns/:campaignId/narrative/turns/:turnId', async (request, reply) => {
    const { campaignId, turnId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    if (!isNarrativeUuid(turnId)) return reply.code(400).send({ error: MSG_INVALID_TURN_ID })
    const opened = openTurnDatabase(databasePath)
    if (!opened.ok) return reply.code(opened.outcome.status).send(opened.outcome.body)
    try {
      const id = campaignId.toLowerCase()
      if (!campaignExists(opened.db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      const turn = findTurnById(opened.db, id, turnId.toLowerCase())
      if (!turn) return reply.code(404).send({ error: MSG_TURN_NOT_FOUND })
      return { ...bodyOfExisting(opened.db, id, turn), contextSummary: turn.contextSummary }
    } finally {
      opened.db.close()
    }
  })

  app.get<{ Params: { campaignId: string }; Querystring: { limit?: string } }>('/campaigns/:campaignId/narrative/turns', async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: MSG_INVALID_CAMPAIGN_ID })
    const limit = Math.min(100, Math.max(1, Number(request.query.limit ?? '20') || 20))
    const opened = openTurnDatabase(databasePath)
    if (!opened.ok) return reply.code(opened.outcome.status).send(opened.outcome.body)
    try {
      const id = campaignId.toLowerCase()
      if (!campaignExists(opened.db, id)) return reply.code(404).send({ error: MSG_CAMPAIGN_NOT_FOUND })
      return { turns: listTurns(opened.db, id, limit).map((turn) => turnView(turn, runtime.running.has(turn.id))), pending: findPendingTurn(opened.db, id) !== null }
    } finally {
      opened.db.close()
    }
  })

  // Ganchos de teste: só com REALM_NARRATOR_TEST_HOOKS=1 e somente para o narrador simulado.
  if (runtime.testHooks) {
    app.get<{ Querystring: { campaignId?: string } }>('/narrator/test/last-request', async (_request, reply) => {
      if (!(runtime.provider instanceof SimulatedNarratorProvider)) return reply.code(404).send({ error: 'Gancho de teste indisponível para este provedor.' })
      const last = runtime.provider.lastRequest()
      return last ? { request: last } : reply.code(404).send({ error: 'Nenhuma chamada registrada.' })
    })
    app.post<{ Body: { steps?: SimulatedStep[] } }>('/narrator/test/script', async (request, reply) => {
      if (!(runtime.provider instanceof SimulatedNarratorProvider)) return reply.code(404).send({ error: 'Gancho de teste indisponível para este provedor.' })
      const steps = Array.isArray(request.body?.steps) ? request.body.steps : []
      const allowed: SimulatedStep[] = ['ok', 'error', 'empty', 'timeout', 'slow', 'invalid', 'html']
      if (!steps.every((step) => allowed.includes(step))) return reply.code(400).send({ error: 'Passo de roteiro inválido.' })
      runtime.provider.queue(...steps)
      return { queued: steps.length }
    })
  }
}
