import { existsSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'
import { defaultConfigPath, readDataRootConfig } from './dataRootConfig.js'
import { resolveMainDatabasePath } from './databasePath.js'
import { ACTIVATION_FILE_NAME, readStorageActivation } from './storageActivation.js'

// Proteção de ESCRITA para testes.
// - Ativa somente dentro do test runner do Node (NODE_TEST_CONTEXT). Em produção não interfere em nada.
// - Dentro dos testes, escrita só é aceita em pasta criada por createTestSandbox(), marcada com arquivo próprio,
//   e somente se o destino, depois de resolvido para o caminho real, estiver dentro dela e fora das áreas protegidas.
// - Áreas protegidas: a pasta do banco legado no C: e as pastas de dados de configurações REAIS válidas
//   (config.json e storage-activation.json em %APPDATA%\RealmTabletop).
// - Se a configuração real existir e não puder ser lida, a escrita é recusada (falha segura).
export const SANDBOX_MARKER_NAME = 'REALM-TABLETOP-TEST-SANDBOX.txt'

const IS_WINDOWS = process.platform === 'win32'

export interface WriteVerdict {
  ok: boolean
  reason: string
}

export interface ProtectionInfo {
  status: 'ok' | 'configuracao_invalida'
  roots: string[]
  note: string
}

export interface SandboxInfo {
  canonical: string
  markerPresent: boolean
}

export type CanonicalResult = { ok: true; canonical: string } | { ok: false; reason: string }

const sandboxes = new Map<string, string>()
let cachedProtection: ProtectionInfo | null = null

export function isTestContext(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.NODE_TEST_CONTEXT !== undefined
}

// Cria uma pasta temporária exclusiva de um teste, dentro da pasta temporária do sistema, com arquivo de marcação próprio.
export function createTestSandbox(prefix: string): string {
  const folder = mkdtempSync(join(tmpdir(), prefix))
  writeFileSync(
    join(folder, SANDBOX_MARKER_NAME),
    'Pasta temporária de teste do Realm Tabletop. Pode ser removida ao fim do teste.\n',
    'utf8',
  )
  const real = realpathSync.native(folder)
  sandboxes.set(keyOf(real), real)
  return folder
}

function keyOf(path: string): string {
  return IS_WINDOWS ? path.toLowerCase() : path
}

export function isInsideFolder(childKey: string, parentKey: string): boolean {
  const parent = parentKey.endsWith(sep) ? parentKey : parentKey + sep
  return childKey === parentKey || childKey.startsWith(parent)
}

// Resolve um caminho para a forma real, sem gravar nada.
// Resolve links simbólicos, junctions e nomes curtos (8.3) do ancestral que existe; recusa caminhos ambíguos.
export function canonicalizePath(input: string): CanonicalResult {
  if (typeof input !== 'string' || input.length === 0) return bad('caminho vazio')
  if (input.includes('\u0000')) return bad('caminho contém caractere nulo')
  if (IS_WINDOWS && /^[\\/]{2}[?.][\\/]/.test(input)) {
    return bad('caminho de dispositivo ou caminho estendido (\\\\?\\ ou \\\\.\\) não é aceito')
  }
  if (!isAbsolute(input)) return bad('caminho não é absoluto')
  if (input.split(/[\\/]+/).some((segment) => segment === '..')) return bad('caminho contém ".."')

  const tail: string[] = []
  let existing = input
  while (!existsSync(existing)) {
    const parent = dirname(existing)
    if (parent === existing) return bad('nenhum ancestral do caminho existe')
    tail.unshift(basename(existing))
    existing = parent
  }

  let real: string
  try {
    real = realpathSync.native(existing)
  } catch {
    return bad('não foi possível resolver o caminho real')
  }

  // No Windows, espaços e pontos no fim de um nome são ignorados pelo sistema: a comparação faz o mesmo.
  const cleaned = tail.map((segment) => (IS_WINDOWS ? segment.replace(/[. ]+$/, '') : segment))
  if (cleaned.some((segment) => segment.length === 0)) return bad('segmento inválido no caminho')
  return { ok: true, canonical: cleaned.length === 0 ? real : join(real, ...cleaned) }
}

function bad(reason: string): { ok: false; reason: string } {
  return { ok: false, reason }
}

// Calcula as áreas protegidas a partir de um ambiente informado (em produção, process.env).
export function computeProtection(env: Readonly<Record<string, string | undefined>> = process.env): ProtectionInfo {
  const roots: string[] = []
  const legacy = canonicalizePath(dirname(resolveMainDatabasePath()))
  if (!legacy.ok) {
    return { status: 'configuracao_invalida', roots, note: `pasta do banco legado não pôde ser resolvida: ${legacy.reason}` }
  }
  roots.push(legacy.canonical)

  const appData = env.APPDATA
  if (!appData) return { status: 'configuracao_invalida', roots, note: 'APPDATA não definido' }

  const configPath = defaultConfigPath(appData)
  const config = readDataRootConfig(configPath)
  const activation = readStorageActivation(join(dirname(configPath), ACTIVATION_FILE_NAME))
  if (config.status === 'invalid') {
    return { status: 'configuracao_invalida', roots, note: `config.json real inválido: ${config.reason}` }
  }
  if (activation.status === 'invalido') {
    return { status: 'configuracao_invalida', roots, note: `marcador real inválido: ${activation.reason}` }
  }

  const dataRoots: string[] = []
  if (config.status === 'valid') dataRoots.push(config.dataRoot)
  if (activation.status === 'valido') dataRoots.push(activation.dataRoot)
  if (dataRoots.length === 0) return { status: 'ok', roots, note: 'sem configuração real' }

  for (const dataRoot of dataRoots) {
    const canonical = canonicalizePath(dataRoot)
    if (!canonical.ok) {
      return { status: 'configuracao_invalida', roots, note: `pasta de dados configurada não pôde ser resolvida: ${canonical.reason}` }
    }
    roots.push(canonical.canonical)
  }
  return { status: 'ok', roots, note: 'configuração real válida: pasta de dados protegida' }
}

// Decisão pura: recebe o destino já resolvido, as pastas de teste e as áreas protegidas.
// Áreas protegidas têm precedência: nem uma pasta de teste pode conter um destino protegido.
export function decideWriteTarget(
  targetCanonical: string,
  sandboxList: SandboxInfo[],
  protection: ProtectionInfo,
): WriteVerdict {
  if (protection.status !== 'ok') {
    return { ok: false, reason: `áreas protegidas não puderam ser determinadas (${protection.note})` }
  }
  const target = keyOf(targetCanonical)
  for (const root of protection.roots) {
    if (isInsideFolder(target, keyOf(root))) {
      return { ok: false, reason: 'destino está dentro de área protegida (banco legado ou pasta de dados configurada)' }
    }
  }
  for (const sandbox of sandboxList) {
    if (sandbox.markerPresent && isInsideFolder(target, keyOf(sandbox.canonical))) {
      return { ok: true, reason: 'destino dentro de pasta de teste descartável' }
    }
  }
  return { ok: false, reason: 'destino fora de pasta de teste descartável' }
}

// Verificação com o estado real do processo de teste.
export function checkWriteTarget(path: string): WriteVerdict {
  const target = canonicalizePath(path)
  if (!target.ok) return { ok: false, reason: `caminho recusado: ${target.reason}` }
  const list: SandboxInfo[] = [...sandboxes.values()].map((canonical) => ({
    canonical,
    markerPresent: existsSync(join(canonical, SANDBOX_MARKER_NAME)),
  }))
  if (cachedProtection === null) cachedProtection = computeProtection(process.env)
  return decideWriteTarget(target.canonical, list, cachedProtection)
}

// Chamada por openDatabase antes de qualquer criação de pasta ou abertura para escrita.
export function assertWriteAllowed(path: string): void {
  if (!isTestContext()) return
  const verdict = checkWriteTarget(path)
  if (!verdict.ok) throw new Error(`Escrita bloqueada no contexto de teste (${verdict.reason}): ${path}`)
}