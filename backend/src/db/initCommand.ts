import { existsSync } from 'node:fs'
import { openDatabase } from './connection.js'
import type { MainDatabaseLocation } from './databasePath.js'
import { migrations, runMigrations } from './migrations.js'

export type InitCommandResult =
  | { status: 'refused'; message: string }
  | { status: 'done'; databasePath: string; applied: string[] }

// Cria o banco de uma instalação NOVA. Só age quando não há configuração de armazenamento e o arquivo não existe:
// nunca toca em um banco existente nem cria um segundo banco ao lado de uma pasta de dados configurada.
export function initNewDatabase(location: MainDatabaseLocation): InitCommandResult {
  if (!location.ok) return { status: 'refused', message: location.message }
  if (location.source !== 'default') {
    return { status: 'refused', message: `Já existe uma pasta de dados configurada (${location.databasePath}). Nada foi criado.` }
  }
  if (existsSync(location.databasePath)) {
    return { status: 'refused', message: `O banco já existe (${location.databasePath}). Para atualizar, use npm run db:migrate.` }
  }
  const db = openDatabase(location.databasePath)
  try {
    return { status: 'done', databasePath: location.databasePath, applied: runMigrations(db, migrations) }
  } finally {
    db.close()
  }
}
