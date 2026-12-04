import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { campaignExists } from './campaignRepository.js'
import type { NarrativeKind, NarrativeMessageRecord, NarrativeMessageRevisionRecord, NarrativeRole } from './schema.js'

// Repositório do histórico narrativo (tabelas narrative_messages e narrative_message_revisions, migração 0005).
//
// Regras:
// - Cada mensagem original é gravada uma vez e nunca alterada (o banco bloqueia UPDATE).
// - Edição: nova revisão com editNumber sequencial. O texto original permanece. Gravação exige expectedEditCount.
// - Sequência por campanha: 1, 2, 3... sem lacunas, atribuída dentro de BEGIN IMMEDIATE.
// - Rodada completa: uma mensagem do jogador com uma resposta ativa do narrador. Regenerações substituem a resposta
//   sem criar nova rodada. Edições não alteram a contagem.
// - Nenhuma síntese é executada aqui: a contagem apenas prepara a futura síntese automática.

// Intervalo pretendido, em rodadas completas, para a síntese automática futura. Configurável e desligável depois.
export const NARRATIVE_SUMMARY_ROUND_INTERVAL = 15

type Row = Record<string, unknown>

const MESSAGE_COLUMNS = 'id, campaignId, sequence, role, kind, authorName, content, replyToId, regeneratesId, createdAt'
const REVISION_COLUMNS = 'id, messageId, campaignId, editNumber, content, createdAt'

export interface NewNarrativeMessage {
  role: NarrativeRole
  kind: NarrativeKind
  authorName: string | null
  content: string
  replyToId: string | null
  regeneratesId: string | null
}

export type CreateNarrativeMessageResult =
  | { status: 'created'; message: NarrativeMessageRecord }
  | { status: 'campaign_not_found' }
  | { status: 'reply_target_not_found' }
  | { status: 'reply_target_not_player' }
  | { status: 'active_reply_exists'; activeMessageId: string }
  | { status: 'regeneration_target_not_found' }
  | { status: 'regeneration_superseded'; currentActiveId: string | null }

export interface NarrativeMessagePage {
  // Mensagens em ordem crescente de sequência.
  messages: NarrativeMessageRecord[]
  // Existem mensagens mais recentes que esta página? nextAfterSequence é o cursor para a página seguinte (mais recente).
  hasMore: boolean
  nextAfterSequence: number | null
  // Existem mensagens mais antigas que esta página? nextBeforeSequence é o cursor para a página anterior (mais antiga).
  hasMoreBefore: boolean
  nextBeforeSequence: number | null
  // Maior sequência da campanha (0 quando não há mensagens).
  latestSequence: number
}

// Posição da leitura: a partir de um cursor para a frente, antes de um cursor, ou as mensagens mais recentes.
export type NarrativePageMode =
  | { kind: 'after'; afterSequence: number }
  | { kind: 'before'; beforeSequence: number }
  | { kind: 'latest' }

export interface NarrativeMessageDetail {
  message: NarrativeMessageRecord
  editCount: number
  currentContent: string
  revisions: NarrativeMessageRevisionRecord[]
}

export type AppendNarrativeEditResult =
  | { status: 'not_found' }
  | { status: 'edit_count_conflict'; currentEditCount: number }
  | { status: 'unchanged'; editCount: number; currentContent: string }
  | { status: 'edited'; revision: NarrativeMessageRevisionRecord; editCount: number }

function toMessage(row: Row): NarrativeMessageRecord {
  return {
    id: String(row.id),
    campaignId: String(row.campaignId),
    sequence: Number(row.sequence),
    role: String(row.role) as NarrativeRole,
    kind: String(row.kind) as NarrativeKind,
    authorName: row.authorName === null ? null : String(row.authorName),
    content: String(row.content),
    replyToId: row.replyToId === null ? null : String(row.replyToId),
    regeneratesId: row.regeneratesId === null ? null : String(row.regeneratesId),
    createdAt: String(row.createdAt),
  }
}

function toRevision(row: Row): NarrativeMessageRevisionRecord {
  return {
    id: String(row.id),
    messageId: String(row.messageId),
    campaignId: String(row.campaignId),
    editNumber: Number(row.editNumber),
    content: String(row.content),
    createdAt: String(row.createdAt),
  }
}

// Executa o trabalho em transação imediata. Qualquer exceção desfaz tudo (inclusive a sequência reservada).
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

// Verifica se o banco já tem o histórico narrativo (migração 0005). Não altera nada.
export function hasNarrativeMessagesTable(db: DatabaseSync): boolean {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'narrative_messages'")
    .get() as unknown as { n: number }
  return Number(row.n) > 0
}

// Resposta ativa do narrador para uma mensagem do jogador: a que ainda não foi substituída por uma regeneração.
export function findActiveReplyId(db: DatabaseSync, playerMessageId: string): string | null {
  const row = db
    .prepare(
      `SELECT g.id AS id FROM narrative_messages g
       WHERE g.replyToId = ? AND g.role = 'gm'
         AND NOT EXISTS (SELECT 1 FROM narrative_messages r WHERE r.regeneratesId = g.id)
       LIMIT 1`,
    )
    .get(playerMessageId) as unknown as { id: string } | undefined
  return row ? String(row.id) : null
}

// Registra uma mensagem original. A sequência é a próxima da campanha, sem lacunas.
export function createNarrativeMessage(
  db: DatabaseSync,
  campaignId: string,
  input: NewNarrativeMessage,
): CreateNarrativeMessageResult {
  return inTransaction(db, () => createNarrativeMessageInTransaction(db, campaignId, input))
}

// Mesma regra de createNarrativeMessage, sem abrir transação própria. Usada pelo ciclo narrativo, que grava a ação e o
// turno na mesma transação. Quem chama precisa estar dentro de BEGIN IMMEDIATE.
export function createNarrativeMessageInTransaction(
  db: DatabaseSync,
  campaignId: string,
  input: NewNarrativeMessage,
): CreateNarrativeMessageResult {
  return ((): CreateNarrativeMessageResult => {
    if (!campaignExists(db, campaignId)) return { status: 'campaign_not_found' }

    if (input.replyToId !== null) {
      const target = db
        .prepare('SELECT role FROM narrative_messages WHERE id = ? AND campaignId = ?')
        .get(input.replyToId, campaignId) as unknown as { role: string } | undefined
      if (!target) return { status: 'reply_target_not_found' }
      if (String(target.role) !== 'player') return { status: 'reply_target_not_player' }

      const active = findActiveReplyId(db, input.replyToId)
      if (input.regeneratesId === null) {
        if (active !== null) return { status: 'active_reply_exists', activeMessageId: active }
      } else {
        const original = db
          .prepare(
            `SELECT id FROM narrative_messages
             WHERE id = ? AND campaignId = ? AND role = 'gm' AND replyToId = ?`,
          )
          .get(input.regeneratesId, campaignId, input.replyToId) as unknown as { id: string } | undefined
        if (!original) return { status: 'regeneration_target_not_found' }
        if (active !== input.regeneratesId) return { status: 'regeneration_superseded', currentActiveId: active }
      }
    }

    const next = db
      .prepare('SELECT COALESCE(MAX(sequence), 0) + 1 AS next FROM narrative_messages WHERE campaignId = ?')
      .get(campaignId) as unknown as { next: number }
    const id = randomUUID()
    const now = new Date().toISOString()
    db.prepare(
      `INSERT INTO narrative_messages (${MESSAGE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      campaignId,
      Number(next.next),
      input.role,
      input.kind,
      input.authorName,
      input.content,
      input.replyToId,
      input.regeneratesId,
      now,
    )
    const row = db.prepare(`SELECT ${MESSAGE_COLUMNS} FROM narrative_messages WHERE id = ?`).get(id) as unknown as Row
    return { status: 'created', message: toMessage(row) }
  })()
}

function existsNarrativeRow(db: DatabaseSync, sql: string, ...params: (string | number)[]): boolean {
  return db.prepare(sql).get(...params) !== undefined
}

// Lê uma página do histórico. Pede exatamente `limit` mensagens e calcula, por consultas indexadas, se há
// mensagens além das bordas. Página vazia não tem cursores. Nenhuma mensagem é descartada.
export function readNarrativePage(
  db: DatabaseSync,
  campaignId: string,
  mode: NarrativePageMode,
  limit: number,
): NarrativeMessagePage {
  let rows: Row[]
  if (mode.kind === 'after') {
    rows = db
      .prepare(
        `SELECT ${MESSAGE_COLUMNS} FROM narrative_messages
         WHERE campaignId = ? AND sequence > ? ORDER BY sequence ASC LIMIT ?`,
      )
      .all(campaignId, mode.afterSequence, limit) as unknown as Row[]
  } else if (mode.kind === 'before') {
    rows = (
      db
        .prepare(
          `SELECT ${MESSAGE_COLUMNS} FROM narrative_messages
           WHERE campaignId = ? AND sequence < ? ORDER BY sequence DESC LIMIT ?`,
        )
        .all(campaignId, mode.beforeSequence, limit) as unknown as Row[]
    ).reverse()
  } else {
    rows = (
      db
        .prepare(`SELECT ${MESSAGE_COLUMNS} FROM narrative_messages WHERE campaignId = ? ORDER BY sequence DESC LIMIT ?`)
        .all(campaignId, limit) as unknown as Row[]
    ).reverse()
  }
  const messages = rows.map(toMessage)
  const first = messages[0]
  const last = messages[messages.length - 1]
  const latest = db
    .prepare('SELECT COALESCE(MAX(sequence), 0) AS m FROM narrative_messages WHERE campaignId = ?')
    .get(campaignId) as unknown as { m: number }
  const latestSequence = Number(latest.m)
  if (!first || !last) {
    return { messages, hasMore: false, nextAfterSequence: null, hasMoreBefore: false, nextBeforeSequence: null, latestSequence }
  }
  const hasMore = existsNarrativeRow(
    db,
    'SELECT 1 FROM narrative_messages WHERE campaignId = ? AND sequence > ? LIMIT 1',
    campaignId,
    last.sequence,
  )
  const hasMoreBefore = existsNarrativeRow(
    db,
    'SELECT 1 FROM narrative_messages WHERE campaignId = ? AND sequence < ? LIMIT 1',
    campaignId,
    first.sequence,
  )
  return {
    messages,
    hasMore,
    nextAfterSequence: hasMore ? last.sequence : null,
    hasMoreBefore,
    nextBeforeSequence: hasMoreBefore ? first.sequence : null,
    latestSequence,
  }
}

// Compatibilidade: página a partir de um cursor para a frente (contrato original do 068).
export function listNarrativeMessages(
  db: DatabaseSync,
  campaignId: string,
  afterSequence: number,
  limit: number,
): NarrativeMessagePage {
  return readNarrativePage(db, campaignId, { kind: 'after', afterSequence }, limit)
}
// Mensagem com as revisões e o texto atual (a última revisão, ou o original quando não há edições).
export function getNarrativeMessage(
  db: DatabaseSync,
  campaignId: string,
  messageId: string,
): NarrativeMessageDetail | null {
  const row = db
    .prepare(`SELECT ${MESSAGE_COLUMNS} FROM narrative_messages WHERE id = ? AND campaignId = ?`)
    .get(messageId, campaignId) as unknown as Row | undefined
  if (!row) return null
  const message = toMessage(row)
  const revisions = (
    db
      .prepare(
        `SELECT ${REVISION_COLUMNS} FROM narrative_message_revisions
         WHERE messageId = ? AND campaignId = ? ORDER BY editNumber ASC`,
      )
      .all(messageId, campaignId) as unknown as Row[]
  ).map(toRevision)
  const last = revisions[revisions.length - 1]
  return {
    message,
    editCount: revisions.length,
    currentContent: last ? last.content : message.content,
    revisions,
  }
}

// Acrescenta uma revisão. O texto original não é tocado. Texto igual ao atual não cria revisão.
export function appendNarrativeEdit(
  db: DatabaseSync,
  campaignId: string,
  messageId: string,
  input: { content: string; expectedEditCount: number },
): AppendNarrativeEditResult {
  return inTransaction(db, (): AppendNarrativeEditResult => {
    const detail = getNarrativeMessage(db, campaignId, messageId)
    if (!detail) return { status: 'not_found' }
    if (detail.editCount !== input.expectedEditCount) {
      return { status: 'edit_count_conflict', currentEditCount: detail.editCount }
    }
    if (detail.currentContent === input.content) {
      return { status: 'unchanged', editCount: detail.editCount, currentContent: detail.currentContent }
    }
    const editNumber = detail.editCount + 1
    const id = randomUUID()
    const now = new Date().toISOString()
    db.prepare(
      `INSERT INTO narrative_message_revisions (${REVISION_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(id, messageId, campaignId, editNumber, input.content, now)
    const row = db
      .prepare(`SELECT ${REVISION_COLUMNS} FROM narrative_message_revisions WHERE id = ?`)
      .get(id) as unknown as Row
    return { status: 'edited', revision: toRevision(row), editCount: editNumber }
  })
}

// Texto da mensagem depois da edição N (0 = original). Permite reconstruir estados anteriores sem apagar nada.
export function getNarrativeTextAtEdit(
  db: DatabaseSync,
  campaignId: string,
  messageId: string,
  editNumber: number,
): string | null {
  const message = db
    .prepare('SELECT content FROM narrative_messages WHERE id = ? AND campaignId = ?')
    .get(messageId, campaignId) as unknown as { content: string } | undefined
  if (!message) return null
  if (editNumber === 0) return String(message.content)
  const revision = db
    .prepare(
      `SELECT content FROM narrative_message_revisions
       WHERE messageId = ? AND campaignId = ? AND editNumber = ?`,
    )
    .get(messageId, campaignId, editNumber) as unknown as { content: string } | undefined
  return revision ? String(revision.content) : null
}

// Rodadas completas: mensagens do jogador com resposta ativa do narrador. Não conta mensagens isoladas
// nem respostas substituídas; edições e regenerações não aumentam a contagem.
export function countCompletedNarrativeRounds(db: DatabaseSync, campaignId: string): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM narrative_messages p
       WHERE p.campaignId = ? AND p.role = 'player'
         AND EXISTS (
           SELECT 1 FROM narrative_messages g
           WHERE g.replyToId = p.id AND g.campaignId = p.campaignId AND g.role = 'gm'
             AND NOT EXISTS (SELECT 1 FROM narrative_messages r WHERE r.regeneratesId = g.id)
         )`,
    )
    .get(campaignId) as unknown as { n: number }
  return Number(row.n)
}
