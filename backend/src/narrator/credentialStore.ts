// Armazenamento da chave do narrador (COMANDO 077, decisão G.6).
//
// Mecanismo: Gerenciador de Credenciais do Windows (API nativa CredRead/CredWrite/CredDelete), acessado por PowerShell 5.1
// com P/Invoke. Garantias reais deste módulo:
// - A chave NUNCA aparece na linha de comando: o script vai em -EncodedCommand (sem segredo) e a chave entra pela entrada
//   padrão do processo (stdin). Nenhum argumento carrega o valor.
// - A chave NUNCA é gravada em arquivo, SQLite, config.json, localStorage, log ou checkpoint por este módulo.
// - A leitura só acontece quando um chamador pede explicitamente (ação do usuário). Verificar presença não transfere o valor.
// - O valor é devolvido somente ao chamador, em memória, pelo stdout do processo. Não é formatado nem registrado aqui.
// - A proteção em repouso é a do próprio Windows (credencial do usuário no Gerenciador). Este código não criptografa nada.
// - Limitação honesta: strings JavaScript e a memória do PowerShell não podem ser apagadas de forma garantida.
import { spawn } from 'node:child_process'

// Alvo da chave criada pelo aplicativo. Nome próprio, separado da credencial histórica.
export const APP_CREDENTIAL_TARGET = 'RealmTabletop/Gemini-BYOK'
// Credencial histórica, usada somente quando o usuário pede explicitamente (ver G.6). Nunca é criada, alterada ou removida aqui.
export const HISTORICAL_CREDENTIAL_TARGET = 'RealmTabletop/GeminiAPI'
export const CREDENTIAL_STORE_LABEL = 'Gerenciador de Credenciais do Windows'

const TARGET_PATTERN = /^RealmTabletop\/[A-Za-z0-9._-]{1,80}$/
const MAX_SECRET_BYTES = 2048 // limite prático; o Windows aceita blobs maiores, mas uma chave de API é bem menor.
const PROCESS_TIMEOUT_MS = 20_000

export type CredentialStoreErrorCode = 'unsupported' | 'unavailable' | 'invalid_target' | 'invalid_secret' | 'write_failed' | 'delete_failed' | 'read_failed' | 'timeout'

export class CredentialStoreError extends Error {
  readonly code: CredentialStoreErrorCode
  constructor(code: CredentialStoreErrorCode, message: string) {
    super(message)
    this.code = code
    this.name = 'CredentialStoreError'
  }
}

export interface CredentialStore {
  readonly kind: 'windows' | 'memory'
  // Presença sem transferir o valor.
  presence(target: string): Promise<'present' | 'absent'>
  // Valor da chave, somente para o chamador que pediu. Nunca registrado nem devolvido ao frontend.
  read(target: string): Promise<string | null>
  write(target: string, secret: string): Promise<void>
  remove(target: string): Promise<void>
}

export function assertCredentialTarget(target: string): void {
  if (!TARGET_PATTERN.test(target)) throw new CredentialStoreError('invalid_target', 'Alvo de credencial inválido.')
}

// Script do PowerShell. Só recebe o modo e o alvo validado; o segredo, quando existe, chega pela entrada padrão.
// Saídas: "read" -> valor no stdout; "status" -> "present" ou "absent"; "write"/"delete" -> sem saída.
// Códigos de saída: 0 ok; 2 não encontrado (somente em read); 4 segredo inválido; 5 gravação recusada; 6 remoção recusada; 7 leitura recusada.
export function buildCredentialScript(mode: 'read' | 'status' | 'write' | 'delete', target: string): string {
  assertCredentialTarget(target)
  return `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
[Console]::InputEncoding = [Text.Encoding]::UTF8
$mode = '${mode}'
$target = '${target}'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
public struct RtCredential {
  public int Flags;
  public int Type;
  public string TargetName;
  public string Comment;
  public long LastWritten;
  public int CredentialBlobSize;
  public IntPtr CredentialBlob;
  public int Persist;
  public int AttributeCount;
  public IntPtr Attributes;
  public string TargetAlias;
  public string UserName;
}
public static class RtCredNative {
  [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool CredRead(string target, int type, int flags, out IntPtr credential);
  [DllImport("advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool CredWrite(ref RtCredential credential, int flags);
  [DllImport("advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool CredDelete(string target, int type, int flags);
  [DllImport("advapi32.dll", SetLastError = true)]
  public static extern void CredFree(IntPtr credential);
}
"@
$CRED_TYPE_GENERIC = 1
$ERROR_NOT_FOUND = 1168
if ($mode -eq 'write') {
  $secret = [Console]::In.ReadToEnd()
  $bytes = [Text.Encoding]::UTF8.GetBytes($secret)
  $secret = $null
  if ($bytes.Length -eq 0 -or $bytes.Length -gt ${MAX_SECRET_BYTES}) { [Console]::Error.Write('invalid_secret'); exit 4 }
  $blob = [Runtime.InteropServices.Marshal]::AllocHGlobal($bytes.Length)
  try {
    [Runtime.InteropServices.Marshal]::Copy($bytes, 0, $blob, $bytes.Length)
    $c = New-Object RtCredential
    $c.Type = $CRED_TYPE_GENERIC
    $c.TargetName = $target
    $c.Comment = 'Realm Tabletop: chave do narrador (BYOK)'
    $c.UserName = 'RealmTabletop'
    $c.CredentialBlobSize = $bytes.Length
    $c.CredentialBlob = $blob
    $c.Persist = 2
    if (-not [RtCredNative]::CredWrite([ref]$c, 0)) { [Console]::Error.Write('write_failed'); exit 5 }
    exit 0
  } finally {
    [Runtime.InteropServices.Marshal]::FreeHGlobal($blob)
    [Array]::Clear($bytes, 0, $bytes.Length)
  }
}
if ($mode -eq 'delete') {
  if ([RtCredNative]::CredDelete($target, $CRED_TYPE_GENERIC, 0)) { exit 0 }
  if ([Runtime.InteropServices.Marshal]::GetLastWin32Error() -eq $ERROR_NOT_FOUND) { exit 0 }
  [Console]::Error.Write('delete_failed'); exit 6
}
$ptr = [IntPtr]::Zero
$ok = [RtCredNative]::CredRead($target, $CRED_TYPE_GENERIC, 0, [ref]$ptr)
if (-not $ok) {
  $err = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
  if ($err -eq $ERROR_NOT_FOUND) {
    if ($mode -eq 'status') { [Console]::Out.Write('absent'); exit 0 }
    exit 2
  }
  [Console]::Error.Write('read_failed'); exit 7
}
try {
  if ($mode -eq 'status') { [Console]::Out.Write('present'); exit 0 }
  $c = [Runtime.InteropServices.Marshal]::PtrToStructure($ptr, [type]'RtCredential')
  $bytes = New-Object byte[] $c.CredentialBlobSize
  if ($bytes.Length -gt 0) { [Runtime.InteropServices.Marshal]::Copy($c.CredentialBlob, $bytes, 0, $bytes.Length) }
  # Gravações feitas por outras ferramentas podem usar UTF-16LE; o padrão deste aplicativo é UTF-8.
  if ($bytes.Length -ge 2 -and $bytes.Length % 2 -eq 0 -and $bytes[1] -eq 0 -and $bytes[0] -ne 0) {
    $value = [Text.Encoding]::Unicode.GetString($bytes)
  } else {
    $value = [Text.Encoding]::UTF8.GetString($bytes)
  }
  [Array]::Clear($bytes, 0, $bytes.Length)
  [Console]::Out.Write($value)
  exit 0
} finally {
  [RtCredNative]::CredFree($ptr)
}
`
}

// Executa o script com o modo e o alvo. Injetável nos testes: nunca é chamado com credencial real fora de uma ação do usuário.
export type ScriptRunner = (script: string, stdin: string | null) => Promise<{ code: number; stdout: string; stderr: string }>

// Runner real: powershell.exe com -EncodedCommand. O segredo (se houver) entra só pelo stdin do processo.
export const runPowerShellScript: ScriptRunner = (script, stdin) =>
  new Promise((resolve, reject) => {
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    )
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      reject(new CredentialStoreError('timeout', 'O Gerenciador de Credenciais não respondeu a tempo.'))
    }, PROCESS_TIMEOUT_MS)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      if (stdout.length < 16_384) stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      if (stderr.length < 512) stderr += chunk.slice(0, 512 - stderr.length)
    })
    child.on('error', () => {
      clearTimeout(timer)
      reject(new CredentialStoreError('unavailable', 'Não foi possível acessar o Gerenciador de Credenciais do Windows.'))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code: code ?? -1, stdout, stderr: stderr.trim() })
    })
    child.stdin.on('error', () => undefined)
    child.stdin.end(stdin ?? '')
  })

export class WindowsCredentialStore implements CredentialStore {
  readonly kind = 'windows' as const
  private readonly run: ScriptRunner

  constructor(run: ScriptRunner = runPowerShellScript) {
    this.run = run
  }

  private ensureSupported(): void {
    if (process.platform !== 'win32') throw new CredentialStoreError('unsupported', 'O Gerenciador de Credenciais do Windows só existe no Windows.')
  }

  async presence(target: string): Promise<'present' | 'absent'> {
    this.ensureSupported()
    const result = await this.run(buildCredentialScript('status', target), null)
    if (result.code === 0 && result.stdout === 'present') return 'present'
    if (result.code === 0 && result.stdout === 'absent') return 'absent'
    throw new CredentialStoreError('read_failed', 'Não foi possível consultar o Gerenciador de Credenciais.')
  }

  async read(target: string): Promise<string | null> {
    this.ensureSupported()
    const result = await this.run(buildCredentialScript('read', target), null)
    if (result.code === 2) return null
    if (result.code !== 0) throw new CredentialStoreError('read_failed', 'Não foi possível ler a credencial no Gerenciador de Credenciais.')
    return result.stdout.length > 0 ? result.stdout : null
  }

  async write(target: string, secret: string): Promise<void> {
    this.ensureSupported()
    if (secret.length === 0 || Buffer.byteLength(secret, 'utf8') > MAX_SECRET_BYTES) {
      throw new CredentialStoreError('invalid_secret', 'O valor da chave tem tamanho inválido.')
    }
    const result = await this.run(buildCredentialScript('write', target), secret)
    if (result.code !== 0) throw new CredentialStoreError('write_failed', 'Não foi possível salvar a chave no Gerenciador de Credenciais.')
  }

  async remove(target: string): Promise<void> {
    this.ensureSupported()
    const result = await this.run(buildCredentialScript('delete', target), null)
    if (result.code !== 0) throw new CredentialStoreError('delete_failed', 'Não foi possível remover a credencial do Gerenciador de Credenciais.')
  }
}

// Armazenamento em memória, somente para testes automatizados. Conta as leituras para provar que não houve acesso.
export class MemoryCredentialStore implements CredentialStore {
  readonly kind = 'memory' as const
  readonly values = new Map<string, string>()
  readCount = 0
  presenceCount = 0

  async presence(target: string): Promise<'present' | 'absent'> {
    this.presenceCount += 1
    return this.values.has(target) ? 'present' : 'absent'
  }

  async read(target: string): Promise<string | null> {
    this.readCount += 1
    return this.values.get(target) ?? null
  }

  async write(target: string, secret: string): Promise<void> {
    if (secret.length === 0) throw new CredentialStoreError('invalid_secret', 'O valor da chave tem tamanho inválido.')
    this.values.set(target, secret)
  }

  async remove(target: string): Promise<void> {
    this.values.delete(target)
  }
}
