import { statSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultConfigPath, readDataRootConfig } from './dataRootConfig.js'
import type { ReadText } from './fileReading.js'
import { ACTIVATION_FILE_NAME, readStorageActivation } from './storageActivation.js'
import { inspectSqliteFile } from './sqliteFile.js'

// Nome do arquivo do banco, igual em qualquer pasta de dados.
export const DATABASE_FILE_NAME = 'realm-tabletop.sqlite'

// Caminho legado, usado somente quando NÃO existe nenhuma configuração de armazenamento:
// backend\data\realm-tabletop.sqlite, dentro do projeto no C:.
export function resolveMainDatabasePath(): string {
  return fileURLToPath(new URL('../../data/realm-tabletop.sqlite', import.meta.url))
}

// Valor legado já resolvido. Não é o banco ativo quando há configuração externa: use resolveMainDatabaseLocation().
export const MAIN_DATABASE_PATH = resolveMainDatabasePath()

export interface ResolveLocationOptions {
  // Variáveis de ambiente usadas para encontrar %APPDATA%. Nos testes, passe um objeto próprio.
  env?: Readonly<Record<string, string | undefined>>
  // Caminho do config.json. Nos testes, aponte para um arquivo temporário.
  configPath?: string
  // Caminho do marcador. Padrão: storage-activation.json na mesma pasta do config.json.
  activationPath?: string
  // Leitura injetável para simular erros de acesso nos testes.
  readText?: ReadText
}

export type MainDatabaseLocation =
  | { ok: true; source: 'default'; databasePath: string }
  | { ok: true; source: 'config'; dataRoot: string; databasePath: string; expectedIdentityId: string }
  | { ok: false; message: string }

function refuse(message: string): { ok: false; message: string } {
  return { ok: false, message }
}

// Resolvedor único do banco principal, usado pelo servidor e pelo db:migrate.
// Regras (sem fallback silencioso):
// - Nenhum dos dois arquivos (ENOENT): caminho legado no C:, como antes.
// - Só um dos dois, arquivo inválido, erro de acesso ou valores divergentes: RECUSA.
// - Os dois válidos e compatíveis: <dataRoot>\database\realm-tabletop.sqlite, que precisa existir e parecer SQLite.
// Nunca cria banco vazio. A identidade do banco é conferida depois, na inicialização e no db:migrate (ver startup.ts).
export function resolveMainDatabaseLocation(options: ResolveLocationOptions = {}): MainDatabaseLocation {
  const env = options.env ?? process.env
  let configPath = options.configPath
  if (configPath === undefined) {
    const appData = env.APPDATA
    if (!appData) {
      return refuse('A variável APPDATA não está definida, então a configuração de armazenamento não pode ser localizada. Nenhum banco foi aberto.')
    }
    configPath = defaultConfigPath(appData)
  }
  const activationPath = options.activationPath ?? join(dirname(configPath), ACTIVATION_FILE_NAME)

  const config = readDataRootConfig(configPath, options.readText)
  const activation = readStorageActivation(activationPath, options.readText)

  if (config.status === 'absent' && activation.status === 'ausente') {
    return { ok: true, source: 'default', databasePath: resolveMainDatabasePath() }
  }
  if (config.status === 'invalid') {
    return refuse(`Configuração inválida (${configPath}): ${config.reason}. Nenhum banco foi aberto e não há retorno ao C:.`)
  }
  if (activation.status === 'invalido') {
    return refuse(`Marcador de ativação inválido (${activationPath}): ${activation.reason}. Nenhum banco foi aberto e não há retorno ao C:.`)
  }
  if (config.status === 'absent') {
    return refuse(`storage-activation.json existe, mas config.json não (${configPath}). Não há retorno ao C:; nenhum banco foi aberto.`)
  }
  if (activation.status === 'ausente') {
    return refuse(`config.json existe, mas storage-activation.json não (${activationPath}). Nenhum banco foi aberto.`)
  }

  if (!sameFolder(config.dataRoot, activation.dataRoot)) {
    return refuse('O dataRoot do config.json e o do marcador de ativação divergem. Nenhum banco foi aberto.')
  }
  if (config.expectedIdentityId !== activation.databaseIdentity) {
    return refuse('A databaseIdentity do config.json e a do marcador de ativação divergem. Nenhum banco foi aberto.')
  }

  if (!isExistingDirectory(config.dataRoot)) {
    return refuse(`A pasta de dados configurada não existe ou não pode ser acessada: ${config.dataRoot}. Nenhum banco foi aberto e nenhuma pasta foi criada.`)
  }

  const databasePath = join(config.dataRoot, 'database', DATABASE_FILE_NAME)
  const check = inspectSqliteFile(databasePath)
  if (!check.ok) {
    return refuse(`Banco configurado não pode ser usado (${databasePath}): ${check.reason}. Nenhum banco foi aberto e nenhum arquivo foi criado.`)
  }
  return {
    ok: true,
    source: 'config',
    dataRoot: config.dataRoot,
    databasePath,
    expectedIdentityId: config.expectedIdentityId,
  }
}

// Compara duas pastas ignorando diferenças de barra final e, no Windows, de maiúsculas e minúsculas.
function sameFolder(a: string, b: string): boolean {
  return folderKey(a) === folderKey(b)
}

function folderKey(path: string): string {
  const cleaned = normalize(path).replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? cleaned.toLowerCase() : cleaned
}

function isExistingDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}