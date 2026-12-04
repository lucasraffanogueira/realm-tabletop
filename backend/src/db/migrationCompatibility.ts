import { DatabaseSync } from 'node:sqlite'
import type { Migration } from './migrations.js'

// Compatibilidade entre o código em execução e o banco (COMANDO 070).
// A tabela schema_migrations precisa ser um prefixo contínuo das migrações que ESTE código conhece, com os mesmos nomes.
// Qualquer outra situação recusa a operação ANTES de qualquer alteração. Não há downgrade, reaplicação nem retorno automático.

export interface AppliedMigrationRow {
  version: number
  name: string
}

export type MigrationCompatibility =
  | { status: 'ok'; pending: Migration[] }
  | { status: 'versao_desconhecida'; unknownVersions: number[]; highestKnown: number; message: string }
  | { status: 'nome_divergente'; version: number; expectedName: string; foundName: string; message: string }
  | { status: 'sequencia_invalida'; appliedVersions: number[]; message: string }

export type ReadOnlyCompatibility = MigrationCompatibility | { status: 'erro_leitura'; message: string }

export type CompatibilityRefusal = Exclude<MigrationCompatibility, { status: 'ok' }> | { status: 'erro_leitura'; message: string }

const NADA_ALTERADO = 'Nenhuma migração foi aplicada e nenhum dado foi alterado.'
const SEM_RETORNO = 'Não há retorno de versão automático: use uma versão do aplicativo compatível com este banco.'

// Avalia a sequência registrada contra a lista de migrações conhecidas. Função pura: não toca no banco.
export function evaluateMigrationSequence(applied: AppliedMigrationRow[], known: Migration[]): MigrationCompatibility {
  const sortedKnown = [...known].sort((a, b) => a.version - b.version)
  const knownByVersion = new Map(sortedKnown.map((migration) => [migration.version, migration]))
  const highestKnown = sortedKnown.length > 0 ? sortedKnown[sortedKnown.length - 1].version : 0

  const unknownVersions = applied
    .map((row) => row.version)
    .filter((version) => !knownByVersion.has(version))
    .sort((a, b) => a - b)
  if (unknownVersions.length > 0) {
    return {
      status: 'versao_desconhecida',
      unknownVersions,
      highestKnown,
      message: `O banco registra migrações que este código não conhece (versões ${unknownVersions.join(', ')}). Este código conhece até a versão ${highestKnown}. ${NADA_ALTERADO} ${SEM_RETORNO}`,
    }
  }

  for (const row of applied) {
    const expected = knownByVersion.get(row.version)
    if (expected !== undefined && expected.name !== row.name) {
      return {
        status: 'nome_divergente',
        version: row.version,
        expectedName: expected.name,
        foundName: row.name,
        message: `A migração ${row.version} registrada no banco se chama "${row.name}", mas este código a conhece como "${expected.name}". ${NADA_ALTERADO}`,
      }
    }
  }

  const appliedVersions = applied.map((row) => row.version).sort((a, b) => a - b)
  const expectedPrefix = sortedKnown.slice(0, appliedVersions.length).map((migration) => migration.version)
  const contiguous = appliedVersions.every((version, index) => version === expectedPrefix[index])
  if (!contiguous) {
    return {
      status: 'sequencia_invalida',
      appliedVersions,
      message: `As migrações registradas no banco (${appliedVersions.join(', ')}) não formam uma sequência contínua a partir da versão 1. ${NADA_ALTERADO}`,
    }
  }

  const appliedSet = new Set(appliedVersions)
  return { status: 'ok', pending: sortedKnown.filter((migration) => !appliedSet.has(migration.version)) }
}

// Exceção lançada por runMigrations quando a sequência não é compatível. Nada foi alterado quando ela é lançada.
export class MigrationCompatibilityError extends Error {
  readonly compatibility: CompatibilityRefusal

  constructor(compatibility: CompatibilityRefusal) {
    super(compatibility.message)
    this.name = 'MigrationCompatibilityError'
    this.compatibility = compatibility
  }
}

// Lê as migrações registradas. Sem a tabela, nada foi aplicado ainda.
export function readAppliedMigrations(db: DatabaseSync): AppliedMigrationRow[] {
  const table = db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get()
  if (table === undefined) return []
  return db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all() as unknown as AppliedMigrationRow[]
}

// Verificação SOMENTE LEITURA (inicialização do servidor e pré-verificação do db:migrate). Nunca grava.
export function checkMigrationCompatibilityReadOnly(databasePath: string, known: Migration[]): ReadOnlyCompatibility {
  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(databasePath, { readOnly: true })
    // Espera por bloqueio de outra conexão (outra migração em andamento) em vez de falhar de imediato.
    db.exec('PRAGMA busy_timeout = 5000;')
    db.exec('PRAGMA query_only = ON;')
    return evaluateMigrationSequence(readAppliedMigrations(db), known)
  } catch {
    return {
      status: 'erro_leitura',
      message: `Não foi possível verificar as migrações do banco somente para leitura (${databasePath}). ${NADA_ALTERADO}`,
    }
  } finally {
    if (db !== null) {
      try {
        db.close()
      } catch {
        // Já fechado: nada a fazer.
      }
    }
  }
}