// Repositório dos turnos narrativos (COMANDO 076, migração 0009). Cada gravação roda em BEGIN IMMEDIATE.
// Regras: um turno pendente por campanha; a conclusão só vale para o lease (identificador da tentativa) que está em curso;
// turno concluído é definitivo; a ação do jogador e o turno nascem juntos na mesma transação.
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { campaignExists } from './campaignRepository.js'
import { createNarrativeMessageInTransaction, findActiveReplyId } from './narrativeRepository.js'
import type { NarrativeMessageRecord } from './schema.js'

export type TurnStatus = 'pending' | 'completed' | 'failed'
// A coluna providerKind (migração 0009) só aceita estes dois valores e serve para separar o simulador da integração real:
// 'gemini' = integração real, qualquer que seja o serviço. Qual serviço respondeu fica em providerLabel.
export type ProviderKind = 'simulated' | 'gemini'

export function storedProviderKind(kind: 'simulated' | 'gemini' | 'compatible'): ProviderKind {
  return kind === 'simulated' ? 'simulated' : 'gemini'
}

export interface NarrativeTurnRecord {
  id: string
  campaignId: string
  clientRequestId: string
  playerMessageId: string
  responseMessageId: string | null
  status: TurnStatus
  errorCode: string | null
  retryable: boolean
  attempts: number
  leaseId: string | null
  providerKind: ProviderKind
  providerLabel: string
  contextSummary: Record<string, unknown>
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

type Row = Record<string, unknown>
const COLUMNS =
  'id, campaignId, clientRequestId, playerMessageId, responseMessageId, status, errorCode, retryable, attempts, leaseId, providerKind, providerLabel, contextSummary, createdAt, updatedAt, completedAt'

function toTurn(row: Row): NarrativeTurnRecord {
  return {
    id: String(row.id),
    campaignId: String(row.campaignId),
    clientRequestId: String(row.clientRequestId),
    playerMessageId: String(row.playerMessageId),
    responseMessageId: row.responseMessageId === null ? null : String(row.responseMessageId),
    status: String(row.status) as TurnStatus,
    errorCode: row.errorCode === null ? null : String(row.errorCode),
    retryable: Number(row.retryable) === 1,
    attempts: Number(row.attempts),
    leaseId: row.leaseId === null ? null : String(row.leaseId),
    providerKind: String(row.providerKind) as ProviderKind,
    providerLabel: String(row.providerLabel),
    contextSummary: JSON.parse(String(row.contextSummary)) as Record<string, unknown>,
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
    completedAt: row.completedAt === null ? null : String(row.completedAt),
  }
}

function inTransaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE;')
  try {
    const result = work()
    db.exec('COMMIT;')
    return result
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
}

export function hasNarrativeTurnsTable(db: DatabaseSync): boolean {
  const row = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'narrative_turns'").get() as unknown as { n: number }
  return Number(row.n) > 0
}

export function findTurnById(db: DatabaseSync, campaignId: string, turnId: string): NarrativeTurnRecord | null {
  const row = db.prepare(`SELECT ${COLUMNS} FROM narrative_turns WHERE id = ? AND campaignId = ?`).get(turnId, campaignId) as unknown as Row | undefined
  return row ? toTurn(row) : null
}

export function findTurnByClientRequest(db: DatabaseSync, campaignId: string, clientRequestId: string): NarrativeTurnRecord | null {
  const row = db
    .prepare(`SELECT ${COLUMNS} FROM narrative_turns WHERE campaignId = ? AND clientRequestId = ?`)
    .get(campaignId, clientRequestId) as unknown as Row | undefined
  return row ? toTurn(row) : null
}

export function findPendingTurn(db: DatabaseSync, campaignId: string): NarrativeTurnRecord | null {
  const row = db
    .prepare(`SELECT ${COLUMNS} FROM narrative_turns WHERE campaignId = ? AND status = 'pending' LIMIT 1`)
    .get(campaignId) as unknown as Row | undefined
  return row ? toTurn(row) : null
}

export function listTurns(db: DatabaseSync, campaignId: string, limit: number): NarrativeTurnRecord[] {
  const rows = db
    .prepare(`SELECT ${COLUMNS} FROM narrative_turns WHERE campaignId = ? ORDER BY createdAt DESC, id DESC LIMIT ?`)
    .all(campaignId, limit) as unknown as Row[]
  return rows.map(toTurn)
}

export type InsertTurnResult =
  | { status: 'created'; turn: NarrativeTurnRecord; playerMessage: NarrativeMessageRecord }
  | { status: 'campaign_not_found' }
  | { status: 'client_request_exists'; turn: NarrativeTurnRecord }
  | { status: 'turn_in_progress'; activeTurnId: string }

// Grava a ação do jogador e o turno pendente na mesma transação. Repetição com o mesmo clientRequestId não grava nada.
export function insertTurnWithAction(
  db: DatabaseSync,
  campaignId: string,
  input: { clientRequestId: string; content: string; providerKind: ProviderKind; providerLabel: string; contextSummary: Record<string, unknown>; leaseId: string },
): InsertTurnResult {
  return inTransaction(db, (): InsertTurnResult => {
    if (!campaignExists(db, campaignId)) return { status: 'campaign_not_found' }
    const existing = findTurnByClientRequest(db, campaignId, input.clientRequestId)
    if (existing) return { status: 'client_request_exists', turn: existing }
    const pending = findPendingTurn(db, campaignId)
    if (pending) return { status: 'turn_in_progress', activeTurnId: pending.id }

    const created = createNarrativeMessageInTransaction(db, campaignId, {
      role: 'player',
      kind: 'action',
      authorName: null,
      content: input.content,
      replyToId: null,
      regeneratesId: null,
    })
    if (created.status !== 'created') throw new Error('Falha ao registrar a ação do jogador')

    const id = randomUUID()
    const now = new Date().toISOString()
    db.prepare(
      `INSERT INTO narrative_turns (${COLUMNS}) VALUES (?, ?, ?, ?, NULL, 'pending', NULL, 0, 1, ?, ?, ?, ?, ?, ?, NULL)`,
    ).run(id, campaignId, input.clientRequestId, created.message.id, input.leaseId, input.providerKind, input.providerLabel, JSON.stringify(input.contextSummary), now, now)
    const turn = findTurnById(db, campaignId, id)
    if (!turn) throw new Error('Turno inserido não foi encontrado')
    return { status: 'created', turn, playerMessage: created.message }
  })
}

export type ClaimResult =
  | { status: 'claimed'; turn: NarrativeTurnRecord }
  | { status: 'not_found' }
  | { status: 'completed'; turn: NarrativeTurnRecord }
  | { status: 'not_retryable'; turn: NarrativeTurnRecord }
  | { status: 'exhausted'; turn: NarrativeTurnRecord }
  | { status: 'in_progress'; turn: NarrativeTurnRecord }

// Assume uma nova tentativa de um turno que não está concluído. Só o campo de tentativa e o lease mudam; a ação não é regravada.
export function claimTurn(db: DatabaseSync, campaignId: string, turnId: string, leaseId: string, maxAttempts: number): ClaimResult {
  return inTransaction(db, (): ClaimResult => {
    const turn = findTurnById(db, campaignId, turnId)
    if (!turn) return { status: 'not_found' }
    if (turn.status === 'completed') return { status: 'completed', turn }
    if (turn.status === 'pending') return { status: 'in_progress', turn }
    if (!turn.retryable) return { status: 'not_retryable', turn }
    if (turn.attempts >= maxAttempts) return { status: 'exhausted', turn }
    const now = new Date().toISOString()
    db.prepare(
      `UPDATE narrative_turns SET status = 'pending', leaseId = ?, attempts = attempts + 1, errorCode = NULL, retryable = 0, updatedAt = ?
       WHERE id = ? AND campaignId = ? AND status = 'failed'`,
    ).run(leaseId, now, turnId, campaignId)
    const claimed = findTurnById(db, campaignId, turnId)
    if (!claimed) throw new Error('Turno não encontrado após a reivindicação')
    return { status: 'claimed', turn: claimed }
  })
}

// Assume um turno pendente que ficou sem execução em curso (ex.: o processo foi reiniciado). Ação explícita do jogador.
export function takeOverPendingTurn(db: DatabaseSync, campaignId: string, turnId: string, leaseId: string, maxAttempts: number): ClaimResult {
  return inTransaction(db, (): ClaimResult => {
    const turn = findTurnById(db, campaignId, turnId)
    if (!turn) return { status: 'not_found' }
    if (turn.status !== 'pending') return { status: 'in_progress', turn }
    if (turn.attempts >= maxAttempts) return { status: 'exhausted', turn }
    const now = new Date().toISOString()
    db.prepare(`UPDATE narrative_turns SET leaseId = ?, attempts = attempts + 1, updatedAt = ? WHERE id = ? AND campaignId = ? AND status = 'pending'`).run(
      leaseId,
      now,
      turnId,
      campaignId,
    )
    const claimed = findTurnById(db, campaignId, turnId)
    if (!claimed) throw new Error('Turno não encontrado após a reivindicação')
    return { status: 'claimed', turn: claimed }
  })
}

export type FinishResult =
  | { status: 'completed'; turn: NarrativeTurnRecord; responseMessage: NarrativeMessageRecord }
  | { status: 'failed'; turn: NarrativeTurnRecord }
  | { status: 'lease_lost'; turn: NarrativeTurnRecord | null }

// Grava a resposta do narrador e conclui o turno, só se o lease ainda é o da tentativa em curso.
export function finishCompleted(
  db: DatabaseSync,
  campaignId: string,
  turnId: string,
  leaseId: string,
  text: string,
  authorName: string,
  diagnostics: Record<string, unknown> | null = null,
): FinishResult {
  return inTransaction(db, (): FinishResult => {
    const turn = findTurnById(db, campaignId, turnId)
    if (!turn || turn.status !== 'pending' || turn.leaseId !== leaseId) return { status: 'lease_lost', turn }
    if (findActiveReplyId(db, turn.playerMessageId) !== null) {
      return finishFailedInTransaction(db, turn, 'reply_conflict', false, diagnostics)
    }
    const created = createNarrativeMessageInTransaction(db, campaignId, {
      role: 'gm',
      kind: 'narration',
      authorName,
      content: text,
      replyToId: turn.playerMessageId,
      regeneratesId: null,
    })
    if (created.status !== 'created') return finishFailedInTransaction(db, turn, 'reply_conflict', false, diagnostics)
    const now = new Date().toISOString()
    db.prepare(
      `UPDATE narrative_turns SET status = 'completed', responseMessageId = ?, leaseId = NULL, errorCode = NULL, retryable = 0, updatedAt = ?, completedAt = ?,
         contextSummary = json_patch(contextSummary, ?)
       WHERE id = ? AND campaignId = ? AND status = 'pending' AND leaseId = ?`,
    ).run(created.message.id, now, now, diagnosticsPatch(diagnostics), turnId, campaignId, leaseId)
    const completed = findTurnById(db, campaignId, turnId)
    if (!completed) throw new Error('Turno não encontrado após a conclusão')
    return { status: 'completed', turn: completed, responseMessage: created.message }
  })
}

// Diagnóstico da última tentativa (COMANDO 078): medidas e códigos, nunca texto. Mesclado ao resumo de contexto existente.
function diagnosticsPatch(diagnostics: Record<string, unknown> | null): string {
  return JSON.stringify(diagnostics === null ? {} : { lastAttempt: diagnostics })
}

function finishFailedInTransaction(db: DatabaseSync, turn: NarrativeTurnRecord, code: string, retryable: boolean, diagnostics: Record<string, unknown> | null = null): FinishResult {
  const now = new Date().toISOString()
  db.prepare(
    `UPDATE narrative_turns SET status = 'failed', errorCode = ?, retryable = ?, leaseId = NULL, updatedAt = ?,
       contextSummary = json_patch(contextSummary, ?)
     WHERE id = ? AND campaignId = ? AND status = 'pending'`,
  ).run(code, retryable ? 1 : 0, now, diagnosticsPatch(diagnostics), turn.id, turn.campaignId)
  const failed = findTurnById(db, turn.campaignId, turn.id)
  return failed ? { status: 'failed', turn: failed } : { status: 'lease_lost', turn: null }
}

// Registra a falha de uma tentativa, só se o lease ainda é o dela. A ação do jogador permanece.
export function finishFailed(db: DatabaseSync, campaignId: string, turnId: string, leaseId: string, code: string, retryable: boolean, diagnostics: Record<string, unknown> | null = null): FinishResult {
  return inTransaction(db, (): FinishResult => {
    const turn = findTurnById(db, campaignId, turnId)
    if (!turn || turn.status !== 'pending' || turn.leaseId !== leaseId) return { status: 'lease_lost', turn }
    return finishFailedInTransaction(db, turn, code, retryable, diagnostics)
  })
}

// Cancela um turno pendente que não tem execução em curso neste processo (pedido explícito do jogador).
export function cancelPendingTurn(db: DatabaseSync, campaignId: string, turnId: string): FinishResult | { status: 'not_pending'; turn: NarrativeTurnRecord | null } {
  return inTransaction(db, () => {
    const turn = findTurnById(db, campaignId, turnId)
    if (!turn || turn.status !== 'pending') return { status: 'not_pending' as const, turn }
    return finishFailedInTransaction(db, turn, 'cancelled', true)
  })
}
