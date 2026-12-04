import { openDatabase } from './connection.js'
import { checkDatabaseIdentityReadOnly } from './identityCheck.js'
import { checkMigrationCompatibilityReadOnly, MigrationCompatibilityError } from './migrationCompatibility.js'
import { migrations, runMigrations } from './migrations.js'
import { inspectSqliteFile } from './sqliteFile.js'

export type MigrateCommandResult =
  | { status: 'refused'; message: string }
  | { status: 'done'; applied: string[] }

export interface MigrationTarget {
  databasePath: string
  // UUID da configuração explícita. null = modo legado (sem config.json).
  expectedIdentityId: string | null
}

// Aplica migrações pendentes somente em um banco que JÁ EXISTE e passa na verificação preliminar do arquivo SQLite.
// Recusa, sem criar nada no disco, quando o arquivo não existe, não é arquivo, está vazio ou não tem a assinatura SQLite.
// Antes de abrir o banco para escrita, confere somente leitura se a sequência de migrações é compatível com este código.
export function migrateExistingDatabase(databasePath: string): MigrateCommandResult {
  const check = inspectSqliteFile(databasePath)
  if (!check.ok) {
    return {
      status: 'refused',
      message: `Migração recusada (${databasePath}): ${check.reason}.\nNenhuma migração foi executada e nenhum arquivo foi criado.`,
    }
  }

  const compatibility = checkCompatibilityWithRetry(databasePath)
  if (compatibility.status !== 'ok') {
    return { status: 'refused', message: `Migração recusada antes de qualquer escrita. ${compatibility.message}` }
  }

  const db = openDatabase(databasePath)
  try {
    return { status: 'done', applied: runMigrations(db) }
  } catch (error) {
    if (error instanceof MigrationCompatibilityError) {
      return { status: 'refused', message: `Migração recusada pela verificação de compatibilidade. ${error.message}` }
    }
    throw error
  } finally {
    db.close()
  }
}

// Espera síncrona curta, usada só entre tentativas da pré-verificação.
function sleepMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

// Pré-verificação somente leitura com novas tentativas: outra migração pode estar com o banco bloqueado naquele instante.
// A decisão definitiva continua dentro da transação de escrita (runMigrations).
function checkCompatibilityWithRetry(databasePath: string) {
  let result = checkMigrationCompatibilityReadOnly(databasePath, migrations)
  for (let attempt = 1; attempt <= 4 && result.status === 'erro_leitura'; attempt += 1) {
    sleepMs(250 * attempt)
    result = checkMigrationCompatibilityReadOnly(databasePath, migrations)
  }
  return result
}

// Ponto de entrada do db:migrate para um destino já resolvido.
// - Configuração explícita: a identidade é verificada ANTES de qualquer escrita. Divergência ou ausência recusa sem gravar.
// - Sem configuração (legado): aplica as migrações pendentes. A 0004 cria a identidade quando ainda não existe.
//   Depois da migração, a identidade é verificada e a falha é reportada.
export function migrateMainDatabase(target: MigrationTarget): MigrateCommandResult {
  if (target.expectedIdentityId !== null) {
    const before = checkDatabaseIdentityReadOnly(target)
    if (!before.ok) {
      return { status: 'refused', message: `Migração recusada antes de qualquer escrita. ${before.message}` }
    }
  }

  const result = migrateExistingDatabase(target.databasePath)
  if (result.status === 'refused') return result

  const after = checkDatabaseIdentityReadOnly(target)
  if (!after.ok) {
    return {
      status: 'refused',
      message: `As migrações foram executadas, mas a verificação de identidade falhou. ${after.message}`,
    }
  }
  return result
}