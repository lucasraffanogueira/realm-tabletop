// Retratos das NPC Cards. Arquivos gerenciados pela aplicação em %APPDATA%\RealmTabletop\portraits:
//   npc-<campanha>-<ficha>.<png|jpg|webp>         imagem original (até 40 MB)
//   npc-<campanha>-<ficha>.thumb.<png|jpg|webp>   miniatura para a grade (até 1 MB, gerada no navegador)
// Segurança: corpo binário bruto; o formato é reconhecido pelos bytes (o tipo declarado e a extensão do arquivo do usuário
// não são confiados); executável renomeado como .png é recusado; SVG/HTML/GIF recusados; dimensões lidas do cabeçalho.
// O nome em disco vem só dos IDs (nenhum caminho do usuário). Resposta com nosniff, CSP restritiva. Somente acesso local.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { isValidCampaignId } from './campaignInput.js'
import { campaignExists } from './db/campaignRepository.js'
import { openDatabase } from './db/connection.js'
import { localOnly } from './narratorSettingsRoutes.js'
import { detectImageKind, readImageDimensions, portraitsDir } from './portraitRoutes.js'

export const NPC_PORTRAIT_MAX_BYTES = 40 * 1024 * 1024
export const NPC_THUMB_MAX_BYTES = 1024 * 1024
const NPC_THUMB_MAX_SIDE = 1024
const MAX_SIDE = 12_000
const MAX_PIXELS = 40_000_000
const EXTS = ['png', 'jpg', 'webp'] as const
type Size = 'full' | 'thumb'

const fileName = (campaignId: string, cardId: string, size: Size, ext: string) => `npc-${campaignId}-${cardId}${size === 'thumb' ? '.thumb' : ''}.${ext}`

function find(dir: string, campaignId: string, cardId: string, size: Size): { path: string; ext: string } | null {
  for (const ext of EXTS) {
    const path = join(dir, fileName(campaignId, cardId, size, ext))
    if (existsSync(path)) return { path, ext }
  }
  return null
}

export interface NpcPortraitInfo {
  hasPortrait: boolean
  hasThumb: boolean
  // Muda a cada troca da imagem (para o navegador não mostrar a antiga).
  version: number | null
}

export function npcPortraitInfo(appData: string | undefined, campaignId: string, cardId: string): NpcPortraitInfo {
  if (!appData) return { hasPortrait: false, hasThumb: false, version: null }
  const dir = portraitsDir(appData)
  const full = find(dir, campaignId, cardId, 'full')
  const thumb = find(dir, campaignId, cardId, 'thumb')
  const stamp = (full ?? thumb) ? Math.floor(statSync((full ?? thumb)!.path).mtimeMs) : null
  return { hasPortrait: full !== null, hasThumb: thumb !== null, version: stamp }
}

// Remove imagem e miniatura de uma ficha (usado ao excluir a ficha).
export function removeNpcPortraitFiles(appData: string | undefined, campaignId: string, cardId: string): void {
  if (!appData) return
  const dir = portraitsDir(appData)
  for (const size of ['full', 'thumb'] as const) for (const ext of EXTS) rmSync(join(dir, fileName(campaignId, cardId, size, ext)), { force: true })
}

// Remove todos os retratos de NPC de uma campanha (usado ao excluir a campanha).
export function removeCampaignNpcPortraits(portraitsFolder: string, campaignId: string): string[] {
  if (!existsSync(portraitsFolder)) return []
  const removed: string[] = []
  const prefix = `npc-${campaignId.toLowerCase()}-`
  for (const name of readdirSync(portraitsFolder)) {
    if (name.startsWith(prefix)) {
      rmSync(join(portraitsFolder, name), { force: true })
      removed.push(join(portraitsFolder, name))
    }
  }
  return removed
}

export function registerNpcPortraitRoutes(app: FastifyInstance, databasePath: string, appData: string | undefined): void {
  // Corpo binário bruto (application/octet-stream). Limite um pouco acima de 40 MB para a recusa sair do endpoint, com mensagem clara.
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: NPC_PORTRAIT_MAX_BYTES + 1024 * 1024 }, (_request, body, done) => done(null, body))

  const cardExists = (campaignId: string, cardId: string): boolean => {
    if (!existsSync(databasePath)) return false
    const db = openDatabase(databasePath)
    try {
      if (!campaignExists(db, campaignId)) return false
      const row = db.prepare('SELECT 1 AS ok FROM npc_cards WHERE id = ? AND campaignId = ?').get(cardId, campaignId)
      return row !== undefined
    } catch {
      return false
    } finally {
      db.close()
    }
  }
  const sizeOf = (value: unknown): Size | null => (value === undefined || value === 'full' ? 'full' : value === 'thumb' ? 'thumb' : null)

  app.get<{ Params: { campaignId: string; cardId: string }; Querystring: { size?: string } }>('/campaigns/:campaignId/npc-cards/:cardId/portrait', { preHandler: localOnly }, async (request, reply) => {
    const { campaignId, cardId } = request.params
    const size = sizeOf(request.query.size)
    if (!isValidCampaignId(campaignId) || !isValidCampaignId(cardId) || size === null) return reply.code(400).send({ error: 'Retrato inválido.' })
    if (!appData) return reply.code(404).send({ error: 'Nenhum retrato.' })
    const found = find(portraitsDir(appData), campaignId.toLowerCase(), cardId.toLowerCase(), size)
    if (found === null) return reply.code(404).send({ error: 'Nenhum retrato.' })
    const bytes = readFileSync(found.path)
    const kind = detectImageKind(bytes)
    // Arquivo trocado manualmente por outro formato não é servido.
    if (kind === null || kind.ext !== found.ext) return reply.code(404).send({ error: 'Nenhum retrato válido.' })
    return reply
      .header('Content-Type', kind.mime)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, max-age=0, must-revalidate')
      .header('Content-Security-Policy', "default-src 'none'")
      .send(bytes)
  })

  app.put<{ Params: { campaignId: string; cardId: string }; Querystring: { size?: string } }>(
    '/campaigns/:campaignId/npc-cards/:cardId/portrait',
    { preHandler: localOnly, bodyLimit: NPC_PORTRAIT_MAX_BYTES + 1024 * 1024 },
    async (request, reply) => {
      const { campaignId, cardId } = request.params
      const size = sizeOf(request.query.size)
      if (!isValidCampaignId(campaignId) || !isValidCampaignId(cardId) || size === null) return reply.code(400).send({ error: 'Retrato inválido.' })
      if (!appData) return reply.code(503).send({ error: 'A pasta de configuração local não está disponível.' })
      const body = request.body
      if (!Buffer.isBuffer(body)) return reply.code(415).send({ error: 'Envie a imagem como arquivo binário (application/octet-stream).' })
      if (body.length === 0) return reply.code(400).send({ error: 'Imagem vazia.' })
      const limit = size === 'thumb' ? NPC_THUMB_MAX_BYTES : NPC_PORTRAIT_MAX_BYTES
      if (body.length > limit) return reply.code(413).send({ error: size === 'thumb' ? 'A miniatura passa de 1 MB.' : 'A imagem passa de 40 MB. Escolha uma imagem menor.' })
      const kind = detectImageKind(body)
      if (kind === null) return reply.code(415).send({ error: 'O arquivo não é uma imagem PNG, JPEG ou WebP válida (o conteúdo é conferido, não o nome). SVG e outros formatos não são aceitos.' })
      const dims = readImageDimensions(body, kind)
      if (dims === null || dims.width < 1 || dims.height < 1) return reply.code(415).send({ error: 'Não consegui ler as dimensões desta imagem. Envie outro arquivo PNG, JPEG ou WebP.' })
      const tooBig = size === 'thumb' ? dims.width > NPC_THUMB_MAX_SIDE || dims.height > NPC_THUMB_MAX_SIDE : dims.width > MAX_SIDE || dims.height > MAX_SIDE || dims.width * dims.height > MAX_PIXELS
      if (tooBig) return reply.code(413).send({ error: size === 'thumb' ? 'Miniatura grande demais.' : 'A imagem tem dimensões grandes demais (máximo de 12.000 px por lado e 40 megapixels).' })
      const cid = campaignId.toLowerCase()
      const nid = cardId.toLowerCase()
      if (!cardExists(cid, nid)) return reply.code(404).send({ error: 'Ficha de NPC não encontrada nesta campanha.' })
      const dir = portraitsDir(appData)
      mkdirSync(dir, { recursive: true })
      const target = join(dir, fileName(cid, nid, size, kind.ext))
      const temp = `${target}.tmp-${process.pid}`
      writeFileSync(temp, body)
      // A imagem nova substitui a anterior, em qualquer formato: só uma versão por tamanho.
      for (const ext of EXTS) if (ext !== kind.ext) rmSync(join(dir, fileName(cid, nid, size, ext)), { force: true })
      renameSync(temp, target)
      // Trocar a imagem original invalida a miniatura antiga: o navegador envia a nova em seguida.
      if (size === 'full') for (const ext of EXTS) rmSync(join(dir, fileName(cid, nid, 'thumb', ext)), { force: true })
      return { size, contentType: kind.mime, bytes: body.length, width: dims.width, height: dims.height }
    },
  )

  app.delete<{ Params: { campaignId: string; cardId: string } }>('/campaigns/:campaignId/npc-cards/:cardId/portrait', { preHandler: localOnly }, async (request, reply) => {
    const { campaignId, cardId } = request.params
    if (!isValidCampaignId(campaignId) || !isValidCampaignId(cardId)) return reply.code(400).send({ error: 'Retrato inválido.' })
    const before = npcPortraitInfo(appData, campaignId.toLowerCase(), cardId.toLowerCase())
    removeNpcPortraitFiles(appData, campaignId.toLowerCase(), cardId.toLowerCase())
    return { removed: before.hasPortrait || before.hasThumb }
  })
}
