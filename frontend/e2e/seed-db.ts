// Semeia o banco TEMPORÁRIO do E2E: cria o arquivo, aplica as migrações (inclui a 0005) e grava config.json
// e storage-activation.json dentro de um APPDATA temporário. Recusa qualquer caminho que não esteja em uma pasta Temp,
// para nunca tocar em D:\RealmTabletop nem no %APPDATA% real do usuário.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openDatabase } from '../../backend/src/db/connection.ts'
import { migrations, runMigrations } from '../../backend/src/db/migrations.ts'
import { buildActivationText } from '../../backend/src/db/storageActivation.ts'

const [dataRoot, appData, maxVersionArg] = process.argv.slice(2)
if (!dataRoot || !appData) throw new Error('uso: seed-db.ts <dataRoot> <appData>')
if (!/\\Temp\\/i.test(dataRoot) || !/\\Temp\\/i.test(appData)) {
  throw new Error('recusado: o E2E só grava em pastas temporárias (…\\Temp\\…)')
}

const databaseDir = join(dataRoot, 'database')
mkdirSync(databaseDir, { recursive: true })
const databasePath = join(databaseDir, 'realm-tabletop.sqlite')
const db = openDatabase(databasePath)
// Terceiro argumento opcional: aplica só até essa versão (simula banco ainda na 0005). Sem ele, aplica tudo.
const maxVersion = maxVersionArg ? Number(maxVersionArg) : Number.POSITIVE_INFINITY
runMigrations(db, migrations.filter((m) => m.version <= maxVersion))
const row = db.prepare('SELECT identityId FROM database_identity').get() as { identityId: string }
db.close()

const configDir = join(appData, 'RealmTabletop')
mkdirSync(configDir, { recursive: true })
writeFileSync(join(configDir, 'config.json'), JSON.stringify({ dataRoot, databaseIdentity: row.identityId }, null, 2))
writeFileSync(join(configDir, 'storage-activation.json'), buildActivationText(dataRoot, row.identityId))
console.log(`banco temporário semeado com migrações aplicadas: ${databasePath}`)