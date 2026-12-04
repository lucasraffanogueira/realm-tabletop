import { randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, linkSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs'
import { validateDataRootValue, validateIdentityValue } from './dataRootConfig.js'
import { readTextFileSafely, type ReadText } from './fileReading.js'

// Marcador de ativação do armazenamento externo: %APPDATA%\RealmTabletop\storage-activation.json.
// Ele impede que o aplicativo volte silenciosamente ao SQLite legado do C: quando config.json desaparece.
// O marcador NÃO substitui backup e NÃO comprova sozinho a identidade do banco (a identidade é conferida no SQLite).
export const ACTIVATION_FILE_NAME = 'storage-activation.json'
export const ACTIVATION_SCHEMA_VERSION = 1
export const ACTIVATION_MODE = 'external'

export type ActivationResult =
  | { status: 'ausente'; path: string }
  | { status: 'valido'; path: string; dataRoot: string; databaseIdentity: string }
  | { status: 'invalido'; path: string; reason: string }

function invalid(path: string, reason: string): ActivationResult {
  return { status: 'invalido', path, reason }
}

// Lê o marcador. ENOENT = ausente. Qualquer outro problema = inválido (nunca tratado como ausente).
export function readStorageActivation(path: string, readText?: ReadText): ActivationResult {
  const read = readTextFileSafely(path, readText)
  if (read.status === 'ausente') return { status: 'ausente', path }
  if (read.status === 'erro') return invalid(path, read.reason)

  let data: unknown
  try {
    data = JSON.parse(stripBom(read.text))
  } catch {
    return invalid(path, 'storage-activation.json não é um JSON válido')
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return invalid(path, 'storage-activation.json deve conter um objeto JSON')
  }
  const record = data as Record<string, unknown>
  if (record.schemaVersion !== ACTIVATION_SCHEMA_VERSION) {
    return invalid(path, `schemaVersion inválida ou não suportada (esperado ${ACTIVATION_SCHEMA_VERSION})`)
  }
  if (record.mode !== ACTIVATION_MODE) {
    return invalid(path, `mode inválido (esperado "${ACTIVATION_MODE}")`)
  }
  const root = validateDataRootValue(record.dataRoot)
  if (!root.ok) return invalid(path, `dataRoot do marcador: ${root.reason}`)
  const identity = validateIdentityValue(record.databaseIdentity)
  if (!identity.ok) return invalid(path, `databaseIdentity do marcador: ${identity.reason}`)
  return { status: 'valido', path, dataRoot: root.dataRoot, databaseIdentity: identity.identityId }
}

// Texto do marcador no formato planejado. Não contém segredos.
export function buildActivationText(dataRoot: string, databaseIdentity: string): string {
  return (
    JSON.stringify({ schemaVersion: ACTIVATION_SCHEMA_VERSION, mode: ACTIVATION_MODE, dataRoot, databaseIdentity }, null, 2) + '\n'
  )
}

// Grava um arquivo NOVO com segurança. Nunca sobrescreve:
// escreve em temporário exclusivo, faz fsync, promove por hard link (falha se o destino já existir),
// remove o temporário e relê o destino para conferir o conteúdo.
export function writeNewFileSafely(path: string, content: string): void {
  const temp = `${path}.tmp-${randomUUID()}`
  const fd = openSync(temp, 'wx')
  try {
    writeSync(fd, content)
    fsyncSync(fd)
  } catch (error) {
    closeSync(fd)
    safeUnlink(temp)
    throw error
  }
  closeSync(fd)
  try {
    linkSync(temp, path)
  } catch (error) {
    safeUnlink(temp)
    throw error
  }
  unlinkSync(temp)
  if (readFileSync(path, 'utf8') !== content) {
    throw new Error('o conteúdo gravado não confere com o esperado')
  }
}

function safeUnlink(path: string): void {
  try {
    unlinkSync(path)
  } catch {
    // Já removido: nada a fazer.
  }
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}