// PhotoPlayer (COMANDO 078): retrato local do protagonista e do narrador, por campanha.
// Onde fica: %APPDATA%\RealmTabletop\portraits\<campaignId>-<slot>.<png|jpg|webp>. Não usa o banco: nenhuma migração.
// Segurança:
// - Somente PNG, JPEG ou WebP, reconhecidos pelos bytes iniciais (o tipo declarado não é confiado). SVG e HTML recusados.
// - Até 2 MiB depois de decodificado. O nome do arquivo é sempre derivado do id da campanha e do slot (sem caminho do
//   usuário), então não há leitura nem gravação de caminhos arbitrários.
// - Resposta com nosniff, sem cache e CSP restritiva. Acesso somente local (mesma regra das configurações do narrador).
// - Nenhum envio para nuvem e nenhum serviço de imagem é chamado.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { isValidCampaignId } from './campaignInput.js'
import { campaignExists } from './db/campaignRepository.js'
import { openDatabase } from './db/connection.js'
import { localOnly } from './narratorSettingsRoutes.js'

// COMANDO 079: até 20 MB por imagem (antes 2 MB).
export const PORTRAIT_MAX_BYTES = 20 * 1024 * 1024
// Dimensões máximas aceitas (proteção contra imagem que expande demais na memória): 12.000 px por lado e 40 megapixels.
// Base64 aumenta ~4/3, mais o JSON.
// Corpo JSON com a imagem em base64 (~4/3). Um pouco acima do máximo para que a recusa por tamanho saia do endpoint,
// com mensagem clara, e não do limite genérico do Fastify.
const PORTRAIT_BODY_LIMIT = 40 * 1024 * 1024
export const PORTRAIT_SLOTS = ['player', 'narrator'] as const
export type PortraitSlot = (typeof PORTRAIT_SLOTS)[number]

type ImageKind = { ext: 'png' | 'jpg' | 'webp'; mime: string }
const KINDS: ImageKind[] = [
  { ext: 'png', mime: 'image/png' },
  { ext: 'jpg', mime: 'image/jpeg' },
  { ext: 'webp', mime: 'image/webp' },
]

// Reconhece o formato pelos bytes iniciais. Qualquer outra coisa (SVG, HTML, GIF, executável) é recusada.
export function detectImageKind(bytes: Uint8Array): ImageKind | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return KINDS[0]
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return KINDS[1]
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return KINDS[2]
  return null
}

export function portraitsDir(appData: string): string {
  return join(appData, 'RealmTabletop', 'portraits')
}

function fileFor(dir: string, campaignId: string, slot: PortraitSlot, kind: ImageKind): string {
  return join(dir, `${campaignId}-${slot}.${kind.ext}`)
}

function findExisting(dir: string, campaignId: string, slot: PortraitSlot): { path: string; kind: ImageKind } | null {
  for (const kind of KINDS) {
    const path = fileFor(dir, campaignId, slot, kind)
    if (existsSync(path)) return { path, kind }
  }
  return null
}

function isSlot(value: string): value is PortraitSlot {
  return (PORTRAIT_SLOTS as readonly string[]).includes(value)
}

export function registerPortraitRoutes(app: FastifyInstance, databasePath: string, appData: string | undefined): void {
  const dirOrNull = (): string | null => (appData ? portraitsDir(appData) : null)

  const campaignOk = (campaignId: string): boolean => {
    if (!existsSync(databasePath)) return false
    const db = openDatabase(databasePath)
    try {
      return campaignExists(db, campaignId)
    } finally {
      db.close()
    }
  }

  app.get<{ Params: { campaignId: string; slot: string } }>('/campaigns/:campaignId/portraits/:slot', { preHandler: localOnly }, async (request, reply) => {
    const { campaignId, slot } = request.params
    if (!isValidCampaignId(campaignId) || !isSlot(slot)) return reply.code(400).send({ error: 'Retrato inválido.' })
    const dir = dirOrNull()
    if (dir === null) return reply.code(404).send({ error: 'Nenhum retrato.' })
    const found = findExisting(dir, campaignId.toLowerCase(), slot)
    if (found === null) return reply.code(404).send({ error: 'Nenhum retrato.' })
    const bytes = readFileSync(found.path)
    // Confere de novo os bytes: um arquivo trocado manualmente por outro formato não é servido.
    const kind = detectImageKind(bytes)
    if (kind === null || kind.mime !== found.kind.mime) return reply.code(404).send({ error: 'Nenhum retrato válido.' })
    return reply
      .header('Content-Type', kind.mime)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'no-store')
      .header('Content-Security-Policy', "default-src 'none'")
      .send(bytes)
  })

  app.put<{ Params: { campaignId: string; slot: string } }>(
    '/campaigns/:campaignId/portraits/:slot',
    { preHandler: localOnly, bodyLimit: PORTRAIT_BODY_LIMIT },
    async (request, reply) => {
      const { campaignId, slot } = request.params
      if (!isValidCampaignId(campaignId) || !isSlot(slot)) return reply.code(400).send({ error: 'Retrato inválido.' })
      const dir = dirOrNull()
      if (dir === null) return reply.code(503).send({ error: 'A pasta de configuração local não está disponível.' })
      const body = request.body as Record<string, unknown> | null
      if (typeof body !== 'object' || body === null || Array.isArray(body) || Object.keys(body).some((key) => key !== 'dataBase64')) {
        return reply.code(400).send({ error: 'Envie somente o campo "dataBase64".' })
      }
      if (typeof body.dataBase64 !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(body.dataBase64)) return reply.code(400).send({ error: 'Imagem em formato inválido.' })
      const bytes = Buffer.from(body.dataBase64, 'base64')
      if (bytes.length === 0) return reply.code(400).send({ error: 'Imagem vazia.' })
      if (bytes.length > PORTRAIT_MAX_BYTES) return reply.code(413).send({ error: 'A imagem passa de 20 MB. Escolha uma imagem menor.' })
      const kind = detectImageKind(bytes)
      if (kind === null) return reply.code(415).send({ error: 'Use uma imagem PNG, JPEG ou WebP. SVG e outros formatos não são aceitos.' })
      const size = readImageDimensions(bytes, kind)
      if (size === null) return reply.code(415).send({ error: 'Não consegui ler as dimensões desta imagem. Envie outro arquivo PNG, JPEG ou WebP.' })
      if (size.width > MAX_SIDE || size.height > MAX_SIDE || size.width * size.height > MAX_PIXELS) {
        return reply.code(413).send({ error: 'A imagem tem dimensões grandes demais (máximo de 12.000 px por lado e 40 megapixels).' })
      }
      const id = campaignId.toLowerCase()
      if (!campaignOk(id)) return reply.code(404).send({ error: 'Campanha não encontrada.' })
      mkdirSync(dir, { recursive: true })
      const target = fileFor(dir, id, slot, kind)
      const temp = `${target}.tmp-${process.pid}`
      writeFileSync(temp, bytes)
      // Remove a versão anterior em outro formato antes de trocar, para que só uma exista.
      for (const other of KINDS) {
        if (other.ext !== kind.ext) rmSync(fileFor(dir, id, slot, other), { force: true })
      }
      renameSync(temp, target)
      return { slot, contentType: kind.mime, bytes: bytes.length }
    },
  )

  app.delete<{ Params: { campaignId: string; slot: string } }>('/campaigns/:campaignId/portraits/:slot', { preHandler: localOnly }, async (request, reply) => {
    const { campaignId, slot } = request.params
    if (!isValidCampaignId(campaignId) || !isSlot(slot)) return reply.code(400).send({ error: 'Retrato inválido.' })
    const dir = dirOrNull()
    if (dir === null) return { removed: false }
    let removed = false
    for (const kind of KINDS) {
      const path = fileFor(dir, campaignId.toLowerCase(), slot, kind)
      if (existsSync(path)) {
        rmSync(path, { force: true })
        removed = true
      }
    }
    return { removed }
  })
}

const MAX_SIDE = 12_000
const MAX_PIXELS = 40_000_000

// Lê largura e altura pelo cabeçalho de cada formato, sem decodificar a imagem. Retorna null se o cabeçalho não bate.
export function readImageDimensions(bytes: Uint8Array, kind: ImageKind): { width: number; height: number } | null {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (kind.ext === 'png') {
    if (view.length < 24 || view.toString('ascii', 12, 16) !== 'IHDR') return null
    return { width: view.readUInt32BE(16), height: view.readUInt32BE(20) }
  }
  if (kind.ext === 'jpg') {
    let offset = 2
    while (offset + 9 < view.length) {
      if (view[offset] !== 0xff) return null
      const marker = view[offset + 1]
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2
        continue
      }
      const length = view.readUInt16BE(offset + 2)
      // SOF0..SOF15, exceto DHT (C4), JPG (C8) e DAC (CC): são os marcadores que trazem a dimensão do quadro.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: view.readUInt16BE(offset + 5), width: view.readUInt16BE(offset + 7) }
      }
      offset += 2 + length
    }
    return null
  }
  // WebP (RIFF): VP8X traz o tamanho do canvas em 24 bits; VP8 e VP8L trazem o quadro.
  const chunk = view.toString('ascii', 12, 16)
  if (chunk === 'VP8X') return { width: view.readUIntLE(24, 3) + 1, height: view.readUIntLE(27, 3) + 1 }
  if (chunk === 'VP8 ') return { width: view.readUInt16LE(26) & 0x3fff, height: view.readUInt16LE(28) & 0x3fff }
  if (chunk === 'VP8L') {
    const b = view.readUInt32LE(21)
    return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 }
  }
  return null
}