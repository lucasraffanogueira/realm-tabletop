import { DatabaseSync } from 'node:sqlite'
import { readDatabaseIdentity, verifyDatabaseIdentity } from './databaseIdentity.js'
import { inspectSqliteFile } from './sqliteFile.js'

export type IdentityCheckFailure =
  | 'arquivo_invalido'
  | 'nao_abriu'
  | 'sem_identidade'
  | 'identidade_inconsistente'
  | 'identidade_divergente'
  | 'identidade_esperada_invalida'

export type IdentityCheck =
  | { ok: true; mode: 'configured' | 'legacy'; identityId: string }
  | { ok: false; reason: IdentityCheckFailure; message: string }

export interface IdentityTarget {
  databasePath: string
  // UUID da configuração explícita. null = modo legado (sem config.json): exige apenas uma identidade válida presente.
  expectedIdentityId: string | null
}

// Verificação de identidade SOMENTE LEITURA: o banco é aberto com readOnly e query_only, e nada é gravado.
// Observação: em bancos WAL, o SQLite pode criar ou atualizar os arquivos auxiliares -wal e -shm durante a leitura.
// Esses arquivos não são removidos manualmente.
export function checkDatabaseIdentityReadOnly(target: IdentityTarget): IdentityCheck {
  const fail = (reason: IdentityCheckFailure, message: string): IdentityCheck => ({
    ok: false,
    reason,
    message: `${message} Nenhum dado foi alterado.`,
  })

  const file = inspectSqliteFile(target.databasePath)
  if (!file.ok) {
    return fail('arquivo_invalido', `O banco não pode ser verificado (${target.databasePath}): ${file.reason}.`)
  }

  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(target.databasePath, { readOnly: true })
    // Espera por bloqueio de outra conexão (migração ou gravação em andamento) em vez de recusar de imediato.
    db.exec('PRAGMA busy_timeout = 5000;')
    db.exec('PRAGMA query_only = ON;')

    if (target.expectedIdentityId !== null) {
      const verification = verifyDatabaseIdentity(db, target.expectedIdentityId)
      if (verification.ok) return { ok: true, mode: 'configured', identityId: verification.identityId }
      if (verification.reason === 'invalid_expected') {
        return fail('identidade_esperada_invalida', 'A identidade configurada não está no formato UUID.')
      }
      if (verification.reason === 'missing') {
        return fail('sem_identidade', 'O banco não tem identidade registrada (tabela ausente ou sem registro).')
      }
      if (verification.reason === 'inconsistent') {
        return fail('identidade_inconsistente', 'O banco tem mais de um registro de identidade.')
      }
      return fail('identidade_divergente', 'A identidade do banco não corresponde à identidade configurada.')
    }

    const lookup = readDatabaseIdentity(db)
    if (lookup.status === 'ok') return { ok: true, mode: 'legacy', identityId: lookup.identity.identityId }
    if (lookup.status === 'ausente') {
      return fail('sem_identidade', 'O banco não tem identidade registrada (tabela ausente ou sem registro).')
    }
    return fail('identidade_inconsistente', 'O banco tem mais de um registro de identidade.')
  } catch {
    return fail('nao_abriu', 'Não foi possível abrir o banco somente para leitura para verificar a identidade.')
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