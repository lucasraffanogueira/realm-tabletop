// Leitura de arquivos locais (.txt e .md) para importação de GM Guides. Nada é executado: o texto é só lido.
// Regras: extensão aceita; até 4 MiB por arquivo; UTF-8 válido (inválido é recusado, sem substituir caracteres);
// BOM UTF-8 removido e informado; conteúdo binário recusado; texto acima de 1.000.000 caracteres é recusado, nunca cortado.
import { GM_GUIDE_CONTENT_LIMIT, GM_GUIDE_FILE_BYTES_LIMIT, GM_GUIDE_TITLE_LIMIT } from '../api/gmGuidesApi.ts'

export type ImportFormat = 'txt' | 'md'

export type ReadGuideFileResult =
  | { ok: true; fileName: string; format: ImportFormat; content: string; bomRemoved: boolean; suggestedTitle: string; characters: number }
  | { ok: false; fileName: string; error: string }

// Controles que não aparecem em texto (NUL e controles C0, exceto tabulação, LF, CR e FF).
// oxlint-disable-next-line no-control-regex -- detectar controles binários é a finalidade deste padrão.
const BINARY_CONTROL = /[\u0000-\u0008\u000B\u000E-\u001F\u007F]/

export function formatOf(fileName: string): ImportFormat | null {
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.txt')) return 'txt'
  if (lower.endsWith('.md')) return 'md'
  return null
}

// Título sugerido pelo nome do arquivo, sem a extensão. O usuário pode editar depois.
export function suggestedTitleOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  // oxlint-disable-next-line no-control-regex -- remover controles do nome do arquivo é a finalidade deste padrão.
  const base = (dot > 0 ? fileName.slice(0, dot) : fileName).replace(/[\u0000-\u001F\u007F]/g, '').trim()
  const limited = Array.from(base).slice(0, GM_GUIDE_TITLE_LIMIT).join('')
  return limited.length > 0 ? limited : 'Guia importado'
}

async function readBytes(file: Blob): Promise<Uint8Array> {
  if (typeof (file as Blob & { arrayBuffer?: unknown }).arrayBuffer === 'function') {
    return new Uint8Array(await file.arrayBuffer())
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(file)
  })
}

export async function readGuideFile(file: File): Promise<ReadGuideFileResult> {
  const fileName = file.name
  const format = formatOf(fileName)
  if (!format) return { ok: false, fileName, error: 'Formato não aceito. Use arquivos .txt ou .md.' }
  if (file.size > GM_GUIDE_FILE_BYTES_LIMIT) {
    return { ok: false, fileName, error: 'O arquivo tem mais de 4 MiB. Nada foi importado: o arquivo não é cortado.' }
  }
  let bytes: Uint8Array
  try {
    bytes = await readBytes(file)
  } catch {
    return { ok: false, fileName, error: 'Não foi possível ler o arquivo. Nada foi importado.' }
  }
  if (bytes.length === 0) return { ok: false, fileName, error: 'O arquivo está vazio. Nada foi importado.' }
  const bomRemoved = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
  let content: string
  try {
    // fatal: bytes inválidos em UTF-8 são recusados, sem trocar caracteres por substitutos.
    content = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return { ok: false, fileName, error: 'O arquivo não está em UTF-8 válido. Salve-o novamente com codificação UTF-8. Nada foi importado.' }
  }
  // Com ignoreBOM falso (padrão), o decodificador já retira o BOM; bomRemoved apenas informa isso.
  if (BINARY_CONTROL.test(content)) {
    return { ok: false, fileName, error: 'O arquivo parece binário (contém bytes de controle). Use um arquivo de texto. Nada foi importado.' }
  }
  const characters = Array.from(content).length
  if (characters === 0) return { ok: false, fileName, error: 'O arquivo está vazio. Nada foi importado.' }
  if (characters > GM_GUIDE_CONTENT_LIMIT) {
    return {
      ok: false,
      fileName,
      error: `O texto tem ${characters.toLocaleString('pt-BR')} caracteres; o limite é ${GM_GUIDE_CONTENT_LIMIT.toLocaleString('pt-BR')}. Nada foi importado: o arquivo não é cortado.`,
    }
  }
  return { ok: true, fileName, format, content, bomRemoved, suggestedTitle: suggestedTitleOf(fileName), characters }
}
