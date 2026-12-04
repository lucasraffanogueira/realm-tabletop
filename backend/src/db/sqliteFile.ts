import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs'

// Todo arquivo SQLite 3 começa com esta assinatura de 16 bytes.
const SQLITE_SIGNATURE = 'SQLite format 3\u0000'

export type SqliteFileCheck = { ok: true } | { ok: false; reason: string }

// Verificação PRELIMINAR antes de qualquer migração. Só lê o arquivo: nunca o altera nem o cria.
// A assinatura NÃO comprova que este é o banco correto do Realm Tabletop. A identidade do banco ainda não é verificada (etapa futura).
export function inspectSqliteFile(path: string): SqliteFileCheck {
  try {
    if (!existsSync(path)) return { ok: false, reason: 'arquivo não encontrado' }
    const stats = statSync(path)
    if (!stats.isFile()) return { ok: false, reason: 'o caminho não é um arquivo' }
    if (stats.size === 0) return { ok: false, reason: 'o arquivo está vazio (0 bytes)' }
    if (readSignature(path) !== SQLITE_SIGNATURE) {
      return { ok: false, reason: 'o arquivo não tem a assinatura de um banco SQLite' }
    }
    return { ok: true }
  } catch {
    return { ok: false, reason: 'não foi possível ler o arquivo' }
  }
}

// Lê somente os primeiros 16 bytes, em modo leitura.
function readSignature(path: string): string {
  const length = SQLITE_SIGNATURE.length
  const fd = openSync(path, 'r')
  try {
    const buffer = Buffer.alloc(length)
    const bytesRead = readSync(fd, buffer, 0, length, 0)
    return buffer.subarray(0, bytesRead).toString('latin1')
  } finally {
    closeSync(fd)
  }
}