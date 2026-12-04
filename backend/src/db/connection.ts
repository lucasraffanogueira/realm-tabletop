import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { assertWriteAllowed } from './writeGuard.js'

// O caminho legado do banco principal vem do resolvedor central (databasePath.ts). Reexportado aqui por compatibilidade com os testes.
export { MAIN_DATABASE_PATH, resolveMainDatabasePath } from './databasePath.js'

// Abre (ou cria) um banco SQLite para ESCRITA, com as configurações de segurança do projeto.
// Em contexto de teste, recusa caminhos fora de pastas de teste descartáveis (ver writeGuard.ts). Fora de testes, não altera nada.
export function openDatabase(filePath: string): DatabaseSync {
  assertWriteAllowed(filePath)
  mkdirSync(dirname(filePath), { recursive: true })
  const db = new DatabaseSync(filePath)
  // Primeiro a espera por bloqueio: sem ela, outra conexão aberta ao mesmo tempo faz o PRAGMA journal_mode falhar de imediato (COMANDO 071).
  db.exec('PRAGMA busy_timeout = 5000;')
  db.exec('PRAGMA foreign_keys = ON;')
  db.exec('PRAGMA journal_mode = WAL;')
  return db
}