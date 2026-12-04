import { resolveMainDatabaseLocation } from './databasePath.js'
import { migrateMainDatabase, type MigrateCommandResult } from './migrateCommand.js'

// Comando: npm run db:migrate
// Usa o mesmo resolvedor do servidor. Recusa se a configuração for inválida, se o banco não existir,
// se estiver vazio, se não tiver a assinatura SQLite ou se a identidade configurada não conferir (antes de qualquer escrita).
const location = resolveMainDatabaseLocation()
const result: MigrateCommandResult = location.ok
  ? migrateMainDatabase({
      databasePath: location.databasePath,
      expectedIdentityId: location.source === 'config' ? location.expectedIdentityId : null,
    })
  : { status: 'refused', message: location.message }

if (result.status === 'refused') {
  console.error(result.message)
  process.exitCode = 1
} else if (result.applied.length === 0) {
  console.log('Banco já está atualizado. Nenhuma migração pendente.')
} else {
  console.log(`Migrações aplicadas: ${result.applied.join(', ')}`)
}