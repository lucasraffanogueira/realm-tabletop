import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { DatabaseIdentityRecord } from './schema.js'

// Identidade permanente de cada banco Realm Tabletop: um UUID criado uma única vez pela migração 0004.
// Este módulo cria, lê e compara a identidade. Ainda NÃO é chamado pela inicialização do servidor
// nem pela configuração do Windows: isso será feito em outra etapa.
export const DATABASE_IDENTITY_TABLE = 'database_identity'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export interface DatabaseIdentity {
  identityId: string
  createdAt: string
}

// 'ok': há exatamente uma identidade.
// 'ausente': a tabela não existe (banco anterior à 0004) ou não tem registro.
// 'inconsistente': há mais de um registro. As restrições do banco impedem isso; o caso existe apenas como defesa.
export type DatabaseIdentityLookup =
  | { status: 'ok'; identity: DatabaseIdentity }
  | { status: 'ausente' }
  | { status: 'inconsistente' }

export type IdentityVerification =
  | { ok: true; identityId: string }
  | { ok: false; reason: 'missing' | 'inconsistent' | 'mismatch' | 'invalid_expected'; message: string }

// UUID gerado pelo recurso nativo do Node.js (crypto.randomUUID), em minúsculas.
export function generateDatabaseIdentityId(): string {
  return randomUUID()
}

// Devolve o UUID em minúsculas se o texto tiver o formato padrão; caso contrário, null.
export function normalizeIdentityId(value: string): string | null {
  const lower = value.toLowerCase()
  return UUID_PATTERN.test(lower) ? lower : null
}

// Cria a identidade do banco. Chamada pela migração 0004, dentro da mesma transação que cria a tabela.
export function createDatabaseIdentity(db: DatabaseSync): string {
  const identityId = generateDatabaseIdentityId()
  db.prepare(`INSERT INTO ${DATABASE_IDENTITY_TABLE} (singleton, identityId, createdAt) VALUES (1, ?, ?)`).run(
    identityId,
    new Date().toISOString(),
  )
  return identityId
}

// Consulta a identidade. Não altera o banco.
export function readDatabaseIdentity(db: DatabaseSync): DatabaseIdentityLookup {
  const table = db
    .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(DATABASE_IDENTITY_TABLE) as { n: number }
  if (table.n === 0) return { status: 'ausente' }

  const rows = db
    .prepare(`SELECT identityId, createdAt FROM ${DATABASE_IDENTITY_TABLE} LIMIT 2`)
    .all() as Pick<DatabaseIdentityRecord, 'identityId' | 'createdAt'>[]
  if (rows.length === 0) return { status: 'ausente' }
  if (rows.length > 1) return { status: 'inconsistente' }
  return { status: 'ok', identity: { identityId: rows[0].identityId, createdAt: rows[0].createdAt } }
}

// Compara a identidade do banco com a esperada. Recusa identidade ausente, inconsistente ou diferente.
// Não altera o banco e não lê configuração: quem chama informa o UUID esperado.
export function verifyDatabaseIdentity(db: DatabaseSync, expectedIdentityId: string): IdentityVerification {
  const expected = normalizeIdentityId(expectedIdentityId)
  if (expected === null) {
    return { ok: false, reason: 'invalid_expected', message: 'A identidade esperada não está no formato UUID. Nada foi alterado.' }
  }
  const lookup = readDatabaseIdentity(db)
  if (lookup.status === 'ausente') {
    return {
      ok: false,
      reason: 'missing',
      message: 'O banco não tem identidade registrada (ausente ou anterior à migração 0004). Nada foi alterado.',
    }
  }
  if (lookup.status === 'inconsistente') {
    return { ok: false, reason: 'inconsistent', message: 'O banco tem mais de um registro de identidade. Nada foi alterado.' }
  }
  if (lookup.identity.identityId !== expected) {
    return {
      ok: false,
      reason: 'mismatch',
      message: 'A identidade do banco não corresponde à identidade esperada. Nada foi alterado.',
    }
  }
  return { ok: true, identityId: lookup.identity.identityId }
}