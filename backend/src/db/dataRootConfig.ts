import { isAbsolute, join, normalize } from 'node:path'
import { normalizeIdentityId } from './databaseIdentity.js'
import { readTextFileSafely, type ReadText } from './fileReading.js'

// Leitura SOMENTE LEITURA da configuração persistente de diretório de dados.
// Este código nunca cria config.json nem pastas. Quem chama informa o caminho (em testes, sempre um caminho temporário).
// Configuração explícita: config.json com dataRoot E databaseIdentity (UUID do banco esperado).
export const CONFIG_FOLDER_NAME = 'RealmTabletop'
export const CONFIG_FILE_NAME = 'config.json'

export type DataRootConfigResult =
  | { status: 'absent'; configPath: string }
  | { status: 'valid'; configPath: string; dataRoot: string; expectedIdentityId: string }
  | { status: 'invalid'; configPath: string; reason: string }

export type DataRootValueResult = { ok: true; dataRoot: string } | { ok: false; reason: string }
export type IdentityValueResult = { ok: true; identityId: string } | { ok: false; reason: string }

// Caminho padrão do config.json: <APPDATA>\RealmTabletop\config.json.
export function defaultConfigPath(appDataDir: string): string {
  return join(appDataDir, CONFIG_FOLDER_NAME, CONFIG_FILE_NAME)
}

// Valida o texto do campo dataRoot. Não toca no disco.
export function validateDataRootValue(value: unknown): DataRootValueResult {
  if (typeof value !== 'string') return fail('o campo dataRoot deve ser um texto')
  if (value.trim().length === 0) return fail('o campo dataRoot está vazio')
  if (value !== value.trim()) return fail('o campo dataRoot tem espaços no início ou no fim')
  if (/[\u0000-\u001f]/.test(value)) return fail('o campo dataRoot contém caracteres de controle')
  if (process.platform === 'win32') {
    if (!/^[A-Za-z]:[\\/]/.test(value)) {
      return fail('dataRoot deve ser um caminho absoluto com letra de unidade, como D:\\RealmTabletop')
    }
    if (/[<>"|?*:]/.test(value.slice(2))) {
      return fail('o campo dataRoot contém caracteres que o Windows não aceita em nomes de pasta')
    }
  } else if (!isAbsolute(value)) {
    return fail('dataRoot deve ser um caminho absoluto')
  }
  return { ok: true, dataRoot: normalize(value) }
}

// Valida o UUID esperado do banco. Aceita maiúsculas e devolve a forma minúscula. Não toca no disco.
export function validateIdentityValue(value: unknown): IdentityValueResult {
  if (typeof value !== 'string') return fail('databaseIdentity deve ser um texto com o UUID do banco')
  const normalized = normalizeIdentityId(value)
  if (normalized === null) return fail('databaseIdentity não está no formato UUID')
  return { ok: true, identityId: normalized }
}

function fail(reason: string): { ok: false; reason: string } {
  return { ok: false, reason }
}

// Lê o config.json.
// - Arquivo ausente (ENOENT): 'absent'. Quem chama decide o padrão.
// - Erro de acesso (EACCES/EPERM) ou qualquer outro problema: 'invalid' com o motivo. Nunca há fallback silencioso aqui.
export function readDataRootConfig(configPath: string, readText?: ReadText): DataRootConfigResult {
  const invalid = (reason: string): DataRootConfigResult => ({ status: 'invalid', configPath, reason })

  const read = readTextFileSafely(configPath, readText)
  if (read.status === 'ausente') return { status: 'absent', configPath }
  if (read.status === 'erro') return invalid(read.reason)

  let text = read.text
  // Alguns editores gravam um BOM no início do arquivo. Ele não faz parte do JSON.
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)

  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return invalid('config.json não é um JSON válido')
  }

  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return invalid('config.json deve conter um objeto JSON')
  }
  const record = data as Record<string, unknown>

  if (!('dataRoot' in record)) return invalid('campo dataRoot ausente em config.json')
  const root = validateDataRootValue(record.dataRoot)
  if (!root.ok) return invalid(root.reason)

  if (!('databaseIdentity' in record)) {
    return invalid('campo databaseIdentity ausente em config.json (obrigatório na configuração explícita)')
  }
  const identity = validateIdentityValue(record.databaseIdentity)
  if (!identity.ok) return invalid(identity.reason)

  return { status: 'valid', configPath, dataRoot: root.dataRoot, expectedIdentityId: identity.identityId }
}