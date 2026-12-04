// Arquivos de imagem da Fase 5 (token, Snapshot e imagem de cenário gerada). O SQLite guarda só metadados e o caminho
// relativo; os bytes ficam em %APPDATA%\RealmTabletop, numa pasta por campanha. Mesmas regras das imagens já existentes:
// formato reconhecido pelos bytes (PNG, JPEG ou WebP), limite de tamanho e de dimensões, gravação atômica.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { detectImageKind, readImageDimensions } from '../portraitRoutes.js'
import { IMAGE_MAX_BYTES, IMAGE_MAX_PIXELS, IMAGE_MAX_SIDE } from './geminiImage.js'

export const STORED_IMAGE_EXTS = ['png', 'jpg', 'webp'] as const

export interface ValidImage {
  ext: 'png' | 'jpg' | 'webp'
  mime: 'image/png' | 'image/jpeg' | 'image/webp'
  width: number
  height: number
  sha256: string
  byteSize: number
}

// Mesmas mensagens e limites da imagem de cenário já existente.
export function validateImageBytes(bytes: Buffer, sha256: (b: Buffer) => string): { ok: true; image: ValidImage } | { ok: false; status: number; error: string } {
  if (bytes.length === 0) return { ok: false, status: 400, error: 'Imagem vazia.' }
  if (bytes.length > IMAGE_MAX_BYTES) return { ok: false, status: 413, error: 'A imagem passa de 25 MB. Escolha uma imagem menor.' }
  const kind = detectImageKind(bytes)
  if (kind === null) return { ok: false, status: 415, error: 'O arquivo não é uma imagem PNG, JPEG ou WebP válida (o conteúdo é conferido, não o nome). SVG, GIF e outros formatos não são aceitos.' }
  const dims = readImageDimensions(bytes, kind)
  if (dims === null || dims.width < 1 || dims.height < 1) return { ok: false, status: 415, error: 'Não consegui ler as dimensões desta imagem. Envie outro arquivo PNG, JPEG ou WebP.' }
  if (dims.width > IMAGE_MAX_SIDE || dims.height > IMAGE_MAX_SIDE || dims.width * dims.height > IMAGE_MAX_PIXELS) {
    return { ok: false, status: 413, error: 'A imagem tem dimensões grandes demais (máximo de 12.000 px por lado e 40 megapixels).' }
  }
  return {
    ok: true,
    image: { ext: kind.ext, mime: kind.mime as ValidImage['mime'], width: dims.width, height: dims.height, sha256: sha256(bytes), byteSize: bytes.length },
  }
}

// Grava de forma atômica em <root>/<dir>/<base>.<ext> e remove as variantes de outro formato com o mesmo nome-base.
export function writeImageFile(root: string, dir: string, baseName: string, ext: ValidImage['ext'], bytes: Buffer): string {
  const folder = join(root, dir)
  mkdirSync(folder, { recursive: true })
  const relativePath = `${dir}/${baseName}.${ext}`
  const target = join(root, relativePath)
  const temp = `${target}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(temp, bytes, { flag: 'wx' })
  renameSync(temp, target)
  for (const other of STORED_IMAGE_EXTS) if (other !== ext) rmSync(join(folder, `${baseName}.${other}`), { force: true })
  return relativePath
}

export function removeStoredImage(root: string, relativePath: string | null): void {
  if (relativePath === null) return
  rmSync(join(root, relativePath), { force: true })
}

// Lê o arquivo e confere o formato pelos bytes. Ausente ou com formato divergente = null (a rota responde 404).
export function readStoredImage(root: string, relativePath: string, expectedMime: string): { bytes: Buffer; mime: string } | null {
  const file = join(root, relativePath)
  if (!existsSync(file)) return null
  const bytes = readFileSync(file)
  const kind = detectImageKind(bytes)
  if (kind === null || kind.mime !== expectedMime) return null
  return { bytes, mime: kind.mime }
}

export function storedImageHeaders(mime: string): Record<string, string> {
  return {
    'Content-Type': mime,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=0, must-revalidate',
    'Content-Security-Policy': "default-src 'none'",
  }
}
