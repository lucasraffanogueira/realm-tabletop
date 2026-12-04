import { resolveMainDatabaseLocation, type ResolveLocationOptions } from './db/databasePath.js'

export interface ServerConfig {
  host: string
  port: number
  databasePath: string
  databaseSource: 'default' | 'config'
  // UUID esperado do banco (somente na configuração explícita). null no modo legado.
  expectedIdentityId: string | null
}

export type ServerConfigResult = { ok: true; config: ServerConfig } | { ok: false; message: string }

// Endereço fixo: o servidor local só aceita conexões vindas desta própria máquina.
const HOST = '127.0.0.1'
const DEFAULT_PORT = 3001

// Configuração de execução do servidor. Não abre o banco: a verificação de identidade fica em startup.ts.
export function getServerConfig(options: ResolveLocationOptions = {}): ServerConfigResult {
  const location = resolveMainDatabaseLocation(options)
  if (!location.ok) return { ok: false, message: location.message }
  const env = options.env ?? process.env
  return {
    ok: true,
    config: {
      host: HOST,
      port: Number(env.PORT ?? DEFAULT_PORT),
      databasePath: location.databasePath,
      databaseSource: location.source,
      expectedIdentityId: location.source === 'config' ? location.expectedIdentityId : null,
    },
  }
}