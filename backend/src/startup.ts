import type { ResolveLocationOptions } from './db/databasePath.js'
import { checkDatabaseIdentityReadOnly } from './db/identityCheck.js'
import { checkMigrationCompatibilityReadOnly } from './db/migrationCompatibility.js'
import { migrations } from './db/migrations.js'
import { getServerConfig, type ServerConfig } from './serverConfig.js'

export type StartupResult =
  | { ok: true; config: ServerConfig; identity: { mode: 'configured' | 'legacy'; identityId: string } }
  | { ok: false; message: string }

// Checagens feitas ANTES de o servidor aceitar requisições:
// 1. resolve o caminho do banco (configuração explícita ou legado);
// 2. confere que o arquivo existe e parece SQLite;
// 3. abre somente para leitura e confere a identidade (UUID configurado; no legado, identidade válida presente);
// 4. confere, somente leitura, que a sequência de migrações do banco é compatível com este código (COMANDO 070).
//    Um banco com versões desconhecidas ou com sequência inválida recusa a inicialização. Migrações pendentes não bloqueiam:
//    o servidor não migra sozinho.
// Qualquer falha recusa a inicialização. Nada é criado e nunca há retorno silencioso ao C:.
export function prepareStartup(options: ResolveLocationOptions = {}): StartupResult {
  const settings = getServerConfig(options)
  if (!settings.ok) return { ok: false, message: settings.message }

  const check = checkDatabaseIdentityReadOnly({
    databasePath: settings.config.databasePath,
    expectedIdentityId: settings.config.expectedIdentityId,
  })
  if (!check.ok) return { ok: false, message: check.message }

  const compatibility = checkMigrationCompatibilityReadOnly(settings.config.databasePath, migrations)
  if (compatibility.status !== 'ok') return { ok: false, message: compatibility.message }

  return { ok: true, config: settings.config, identity: { mode: check.mode, identityId: check.identityId } }
}