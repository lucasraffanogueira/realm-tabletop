import { resolveMainDatabaseLocation } from './databasePath.js'
import { initNewDatabase } from './initCommand.js'

// Comando: npm run db:init (primeira instalação). Cria o banco local em backend/data.
const result = initNewDatabase(resolveMainDatabaseLocation())
if (result.status === 'refused') {
  console.error(result.message)
  process.exitCode = 1
} else {
  console.log(`Banco criado em ${result.databasePath} (${result.applied.length} migrações aplicadas).`)
}
