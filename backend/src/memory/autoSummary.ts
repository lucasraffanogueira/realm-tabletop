// Auto-Summary (COMANDO 079), fundado no PROTOCOLO UNIVERSAL DE MEMÓRIA V1.
// - Dispara a cada 15 mensagens ENVIADAS PELO JOGADOR (role = player) que foram salvas. Narrações, regenerações,
//   retries e aberturas de tela não contam.
// - Cada consolidação cobre exatamente o bloco de 15 mensagens do jogador (e as respostas entre elas), por DELTA sobre o
//   resumo anterior. A versão anterior é preservada pelo histórico de revisões do Campaign Summary.
// - O cursor (até qual checkpoint já foi consolidado) vem do diário e é confirmado pela marca no próprio resumo.
//   Assim, reiniciar a aplicação ou perder o diário não gera um resumo duplicado.
// - Concorrência: disparos simultâneos da mesma campanha compartilham a MESMA execução. A gravação exige a versão
//   esperada: se o usuário editou o resumo no meio, nada é sobrescrito e a consolidação fica para repetir.
// - Limite de 160 mil caracteres EXCLUSIVO do Campaign Summary (saída automática). Não é limite do contexto da IA.
// - Preferências só personalizam o estilo. Vazias = protocolo padrão. Desligar exige escolha explícita.
import type { DatabaseSync } from 'node:sqlite'
import { campaignExists } from '../db/campaignRepository.js'
import { getCampaignSummary, saveCampaignSummary } from '../db/campaignSummaryRepository.js'
import { OFFICIAL_ROLL_LABEL } from '../dice/diceStore.js'
import { effectiveAutoSummary, type JournalEntry, type MemoryStore } from './memoryStore.js'

export const AUTO_SUMMARY_INTERVAL = 15
export const SUMMARY_CAPACITY_CHARACTERS = 160_000
export const SUMMARY_PROTOCOL_VERSION = 'V1'
// Limite de consolidações encadeadas por disparo (protege o custo quando muitas mensagens chegam de uma vez).
export const MAX_CONSOLIDATIONS_PER_TRIGGER = 5
const MARKER_PATTERN = /^<!--\s*auto-summary:\s*processado-ate=(\d+)[^>]*-->\s*\n?/

export interface WindowMessage {
  sequence: number
  role: 'player' | 'gm'
  kind: string
  content: string
}

export interface ConsolidationInput {
  campaignId: string
  campaignName: string
  // Resumo atual sem a marca de controle (ou null se ainda não existe).
  previousSummary: string | null
  // Mensagens do intervalo consolidado, em ordem cronológica.
  window: WindowMessage[]
  fromPlayerMessage: number
  toPlayerMessage: number
  // Personalização de estilo informada pelo usuário (ou null). Nunca substitui as regras do protocolo.
  stylePreference: string | null
}

export interface ConsolidationDelta {
  added: string[]
  changed: string[]
  resolved: string[]
  discarded: string[]
}

export interface ConsolidationAudit {
  ambiguities: string[]
  contradictions: string[]
  possibleLosses: string[]
}

export interface ConsolidationArchiveItem {
  title: string
  text: string
}

export type ConsolidationOutcome =
  | { ok: true; summary: string; delta: ConsolidationDelta; audit: ConsolidationAudit; archive: ConsolidationArchiveItem[] }
  | { ok: false; code: string; message: string }

// Quem executa a consolidação (modelo ou teste). Não sabe nada de banco nem de cursor.
export interface SummaryProvider {
  readonly label: string
  consolidate(input: ConsolidationInput): Promise<ConsolidationOutcome>
}

export type AutoSummaryResult =
  | { status: 'not_due'; playerMessages: number; processedThrough: number; checkpoint: number }
  | { status: 'disabled' }
  | { status: 'no_provider' }
  | { status: 'no_campaign' }
  | { status: 'failed'; code: string; message: string; processedThrough: number }
  | { status: 'capacity_exceeded'; characters: number; limit: number; processedThrough: number }
  | { status: 'conflict'; currentVersion: number; processedThrough: number }
  | { status: 'updated'; version: number; processedThrough: number }

function codePoints(text: string): number {
  return Array.from(text).length
}

// Contagem e cursor: só ações reais de chat do jogador. Rolagens (kind = 'roll'), oficiais ou não, não disparam o gatilho.
// Resultados oficiais continuam na janela (ver consolidateOnce); rolagens livres nunca chegam ao histórico narrativo.
function playerMessageCount(db: DatabaseSync, campaignId: string): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM narrative_messages WHERE campaignId = ? AND role = 'player' AND kind <> 'roll'").get(campaignId) as { n: number }).n
}

// Número de sequência da N-ésima mensagem de chat do jogador (1 = primeira). null se não existe.
function playerSequenceAt(db: DatabaseSync, campaignId: string, ordinal: number): number | null {
  if (ordinal <= 0) return 0
  const row = db
    .prepare("SELECT sequence FROM narrative_messages WHERE campaignId = ? AND role = 'player' AND kind <> 'roll' ORDER BY sequence LIMIT 1 OFFSET ?")
    .get(campaignId, ordinal - 1) as { sequence: number } | undefined
  return row ? row.sequence : null
}

function markerProcessedThrough(content: string | null): number | null {
  if (content === null) return null
  const match = MARKER_PATTERN.exec(content)
  return match ? Number(match[1]) : null
}

function stripMarker(content: string): string {
  return content.replace(MARKER_PATTERN, '')
}

// Cursor: o maior checkpoint confirmado pelo diário ou pela marca do resumo. Sem nenhum dos dois, nada foi consolidado
// ainda: o cursor é zero e a primeira consolidação cobre as primeiras 15 mensagens do jogador (inclusive quando já existe
// um resumo escrito à mão, que é então revisado por delta).
export function consolidatedThrough(journal: JournalEntry[], summaryContent: string | null): number {
  const fromJournal = journal
    .filter((entry) => entry.type === 'consolidation' && typeof entry.processedThrough === 'number')
    .reduce<number | null>((max, entry) => (max === null || (entry.processedThrough as number) > max ? (entry.processedThrough as number) : max), null)
  const fromMarker = markerProcessedThrough(summaryContent)
  return Math.max(fromJournal ?? 0, fromMarker ?? 0)
}

// Uma consolidação: consolida o próximo bloco de 15 mensagens do jogador, se houver. Não repete em loop (isso é do disparo).
export async function consolidateOnce(
  db: DatabaseSync,
  deps: { store: MemoryStore; provider: SummaryProvider | null; now?: () => string },
  campaignId: string,
): Promise<AutoSummaryResult> {
  if (!campaignExists(db, campaignId)) return { status: 'no_campaign' }
  const preference = effectiveAutoSummary(deps.store.readPreferences(), campaignId)
  if (!preference.enabled) return { status: 'disabled' }
  const playerMessages = playerMessageCount(db, campaignId)
  const existing = getCampaignSummary(db, campaignId)
  const journal = deps.store.readJournal(campaignId)
  const processedThrough = consolidatedThrough(journal, existing?.content ?? null)
  const checkpoint = Math.floor(playerMessages / AUTO_SUMMARY_INTERVAL) * AUTO_SUMMARY_INTERVAL
  if (checkpoint <= processedThrough) return { status: 'not_due', playerMessages, processedThrough, checkpoint }
  if (deps.provider === null) return { status: 'no_provider' }

  const target = processedThrough + AUTO_SUMMARY_INTERVAL
  const fromSequence = playerSequenceAt(db, campaignId, processedThrough)
  const toSequence = playerSequenceAt(db, campaignId, target)
  if (fromSequence === null || toSequence === null) return { status: 'not_due', playerMessages, processedThrough, checkpoint }
  // Janela cronológica: ações, narrações e resultados OFICIAIS de dados. Rolagens livres (não oficiais) nunca entram.
  const messages = db
    .prepare(
      "SELECT sequence, role, kind, content FROM narrative_messages WHERE campaignId = ? AND sequence > ? AND sequence <= ? AND (kind <> 'roll' OR instr(content, ?) = 1) ORDER BY sequence",
    )
    .all(campaignId, fromSequence, toSequence, OFFICIAL_ROLL_LABEL) as unknown as Array<{ sequence: number; role: 'player' | 'gm'; kind: string; content: string }>

  const now = deps.now ?? (() => new Date().toISOString())
  const stylePreference = preference.stylePreference.trim().length > 0 ? preference.stylePreference.trim() : null
  let outcome: ConsolidationOutcome
  try {
    outcome = await deps.provider.consolidate({
      campaignId,
      campaignName: campaignNameOf(db, campaignId),
      previousSummary: existing === null ? null : stripMarker(existing.content),
      window: messages.map((m) => ({ sequence: m.sequence, role: m.role, kind: m.kind, content: m.content })),
      fromPlayerMessage: processedThrough,
      toPlayerMessage: target,
      stylePreference,
    })
  } catch {
    outcome = { ok: false, code: 'provider_error', message: 'A consolidação não foi concluída. O resumo anterior foi mantido.' }
  }
  if (!outcome.ok) {
    deps.store.appendJournal(campaignId, { type: 'failed', at: now(), code: outcome.code, processedThrough, attempted: target, provider: deps.provider.label })
    return { status: 'failed', code: outcome.code, message: outcome.message, processedThrough }
  }

  const content = `<!-- auto-summary: processado-ate=${target} protocolo=${SUMMARY_PROTOCOL_VERSION} -->\n${outcome.summary.trim()}`
  const characters = codePoints(content)
  if (characters > SUMMARY_CAPACITY_CHARACTERS) {
    // Não corta o final às cegas: mantém a versão anterior e registra o motivo para recomposição.
    deps.store.appendJournal(campaignId, { type: 'capacity_exceeded', at: now(), characters, limit: SUMMARY_CAPACITY_CHARACTERS, processedThrough, attempted: target })
    return { status: 'capacity_exceeded', characters, limit: SUMMARY_CAPACITY_CHARACTERS, processedThrough }
  }

  const saved = saveCampaignSummary(db, {
    campaignId,
    content,
    expectedVersion: existing === null ? 0 : existing.version,
    origin: 'automatic',
  })
  if (saved.status === 'version_conflict') {
    deps.store.appendJournal(campaignId, { type: 'conflict', at: now(), currentVersion: saved.currentVersion, processedThrough, attempted: target })
    return { status: 'conflict', currentVersion: saved.currentVersion, processedThrough }
  }
  if (saved.status !== 'created' && saved.status !== 'updated' && saved.status !== 'unchanged') {
    deps.store.appendJournal(campaignId, { type: 'failed', at: now(), code: 'save_failed', processedThrough, attempted: target, provider: deps.provider.label })
    return { status: 'failed', code: 'save_failed', message: 'Não foi possível gravar o resumo. O anterior foi mantido.', processedThrough }
  }
  deps.store.appendJournal(campaignId, {
    type: 'consolidation',
    at: now(),
    processedThrough: target,
    fromPlayerMessage: processedThrough,
    toPlayerMessage: target,
    windowSequences: messages.length > 0 ? [messages[0].sequence, messages[messages.length - 1].sequence] : null,
    version: saved.summary.version,
    characters,
    provider: deps.provider.label,
    delta: outcome.delta,
    audit: outcome.audit,
    archive: outcome.archive,
  })
  return { status: 'updated', version: saved.summary.version, processedThrough: target }
}

function campaignNameOf(db: DatabaseSync, campaignId: string): string {
  const row = db.prepare('SELECT name FROM campaigns WHERE id = ?').get(campaignId) as { name: string } | undefined
  return row ? String(row.name) : ''
}

// Disparos simultâneos da mesma campanha compartilham a mesma execução (sem consolidação duplicada).
const inFlight = new Map<string, Promise<AutoSummaryResult[]>>()

export function runAutoSummaryForCampaign(
  campaignId: string,
  open: () => DatabaseSync,
  deps: { store: MemoryStore; provider: SummaryProvider | null; now?: () => string },
): Promise<AutoSummaryResult[]> {
  const id = campaignId.toLowerCase()
  const running = inFlight.get(id)
  if (running) return running
  const work = (async () => {
    const results: AutoSummaryResult[] = []
    let db: DatabaseSync | null = null
    try {
      db = open()
      for (let step = 0; step < MAX_CONSOLIDATIONS_PER_TRIGGER; step += 1) {
        const result = await consolidateOnce(db, deps, id)
        results.push(result)
        // Só continua enquanto há um bloco novo consolidado com sucesso.
        if (result.status !== 'updated') break
      }
    } finally {
      db?.close()
      inFlight.delete(id)
    }
    return results
  })()
  inFlight.set(id, work)
  return work
}

// Estado público para a interface (sem texto de conteúdo).
export function autoSummaryStatus(db: DatabaseSync, campaignId: string, store: MemoryStore) {
  const playerMessages = playerMessageCount(db, campaignId)
  const existing = getCampaignSummary(db, campaignId)
  const journal = store.readJournal(campaignId)
  const processedThrough = consolidatedThrough(journal, existing?.content ?? null)
  const checkpoint = Math.floor(playerMessages / AUTO_SUMMARY_INTERVAL) * AUTO_SUMMARY_INTERVAL
  const preference = effectiveAutoSummary(store.readPreferences(), campaignId)
  const lastEntry = journal.length > 0 ? journal[journal.length - 1] : null
  return {
    interval: AUTO_SUMMARY_INTERVAL,
    playerMessages,
    processedThrough,
    nextCheckpoint: processedThrough + AUTO_SUMMARY_INTERVAL,
    pending: checkpoint > processedThrough,
    enabled: preference.enabled,
    summaryVersion: existing?.version ?? 0,
    capacityCharacters: SUMMARY_CAPACITY_CHARACTERS,
    lastEntry: lastEntry === null ? null : { type: lastEntry.type, at: lastEntry.at },
  }
}
