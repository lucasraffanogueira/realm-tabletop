// Rotas de geração e de imagens da Fase 5: imagem de cenário, imagem de token e Snapshots narrativos.
// Regras comuns a todas:
// - Montar o rascunho do prompt é local e NÃO chama a API. Só POST /generate chama, e exige confirm: true.
// - A chamada à API acontece FORA da transação do banco: primeiro valida, depois gera, depois grava. Se a geração
//   falhar, nada muda no banco nem no arquivo anterior. Se a gravação falhar, o arquivo novo é descartado.
// - Nunca há repetição automática: uma confirmação, uma chamada.
// - Imagem de token e Snapshot nunca alteram retratos, presenças, coordenadas, geometria tática ou alinhamento.
// - Tudo é isolado por campanha: o id da campanha vem da URL e todas as consultas o filtram.
import { randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { isValidCampaignId } from '../campaignInput.js'
import { campaignExists } from '../db/campaignRepository.js'
import { openDatabase } from '../db/connection.js'
import { hasTabletopTables } from '../db/tabletopRepository.js'
import { getCampaignVisual, saveArt, scenarioById, sha256Of } from '../db/tabletopScenarios.js'
import { backImageRow, clearBackImage, saveBackImage, characterImageRow, clearCharacterImage, hasCharacterImageColumns, saveCharacterImage, tokenPromptFacts, type CharacterImageRow } from '../db/tokenImages.js'
import { completedRound, deleteSnapshot, hasSnapshotTable, insertSnapshot, listSnapshots, sceneFacts, snapshotById, type SnapshotRow } from '../db/narrativeSnapshots.js'
import { localOnly } from '../narratorSettingsRoutes.js'
import { generateWithImageSettings, type ImageAiOptions } from './imageRoutes.js'
import { collectReferenceImages } from './referenceImages.js'
import { IMAGE_PROMPT_LIMIT, type ImageCode } from './geminiImage.js'
import { buildScenarioPrompt, buildSnapshotPrompt, buildTokenPrompt, checkPromptLength } from './imagePrompts.js'
import { readStoredImage, removeStoredImage, storedImageHeaders, validateImageBytes, writeImageFile } from './imageStorage.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MSG_DB = 'Banco de dados indisponível no momento.'
const MSG_NO_CAMPAIGN = 'Campanha não encontrada.'
const MSG_PENDING = 'Esta função depende da migração 0015, ainda não aplicada ao banco. Nada foi alterado.'
const GENERATE_BODY_LIMIT = 128 * 1024

type Requirement = 'scenario' | 'tokens' | 'snapshots'
interface Failure {
  failure: 'invalid_campaign' | 'no_database' | 'no_campaign' | 'migration_pending' | 'internal'
}
type Missing = { status: 'missing' }

function isFailure(value: unknown): value is Failure {
  return typeof value === 'object' && value !== null && 'failure' in value
}

// Abre o banco, valida campanha e a migração exigida, executa o trabalho e fecha. O trabalho pode ser assíncrono,
// mas o banco só fica aberto no trecho síncrono: a chamada à API nunca acontece dentro dele.
async function withDb<T>(
  request: FastifyRequest,
  databasePath: string,
  campaignId: string,
  requirement: Requirement,
  work: (db: DatabaseSync, id: string) => T,
): Promise<T | Failure> {
  if (!isValidCampaignId(campaignId)) return { failure: 'invalid_campaign' }
  if (!existsSync(databasePath)) return { failure: 'no_database' }
  let db: DatabaseSync | null = null
  try {
    db = openDatabase(databasePath)
    const id = campaignId.toLowerCase()
    if (!campaignExists(db, id)) return { failure: 'no_campaign' }
    const ready =
      requirement === 'snapshots'
        ? hasSnapshotTable(db)
        : requirement === 'tokens'
          ? hasTabletopTables(db) && hasCharacterImageColumns(db)
          : hasTabletopTables(db)
    if (!ready) return { failure: 'migration_pending' }
    return work(db, id)
  } catch (error) {
    request.log.error({ err: error }, 'Falha nas rotas de imagem')
    return { failure: 'internal' }
  } finally {
    db?.close()
  }
}

function failureReply(reply: FastifyReply, failure: Failure): FastifyReply {
  switch (failure.failure) {
    case 'invalid_campaign':
      return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
    case 'no_database':
      return reply.code(503).send({ error: MSG_DB })
    case 'no_campaign':
      return reply.code(404).send({ error: MSG_NO_CAMPAIGN })
    case 'migration_pending':
      return reply.code(409).send({ error: MSG_PENDING, code: 'image_migration_pending' })
    default:
      return reply.code(500).send({ error: 'Não foi possível concluir. Nada foi alterado.' })
  }
}

function uuidOr(reply: FastifyReply, value: string, message: string): string | null {
  if (!UUID.test(value)) {
    void reply.code(400).send({ error: message })
    return null
  }
  return value.toLowerCase()
}

function objectOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function promptOf(value: unknown): { ok: true; text: string } | { ok: false; error: string; code: string } {
  if (typeof value !== 'string' || value.trim().length === 0) return { ok: false, error: 'Envie o prompt revisado no campo "prompt".', code: 'invalid_prompt' }
  const check = checkPromptLength(value)
  if (!check.ok) return { ok: false, error: check.reason, code: 'prompt_too_long' }
  return { ok: true, text: value }
}

function draftView(prompt: string) {
  return { prompt, promptLength: prompt.length, limit: IMAGE_PROMPT_LIMIT, withinLimit: prompt.length <= IMAGE_PROMPT_LIMIT }
}

function randomSuffix(): string {
  return randomBytes(6).toString('hex')
}

// Status HTTP para uma falha de geração. Nunca inclui o corpo do provedor.
function statusForGenerationCode(code: ImageCode): number {
  if (code === 'rate_limited') return 429
  if (code === 'timeout') return 504
  if (code === 'unavailable') return 503
  if (code === 'billing_required') return 402
  return 502
}

function tokenImageView(campaignId: string, row: CharacterImageRow) {
  if (row.relativePath === null) return null
  return {
    url: `/campaigns/${campaignId}/tabletop/characters/${row.id}/image?v=${row.version}`,
    mimeType: row.mimeType,
    byteSize: row.byteSize,
    pixelWidth: row.pixelWidth,
    pixelHeight: row.pixelHeight,
    source: row.source,
    provider: row.provider,
    model: row.model,
    version: row.version,
    updatedAt: row.updatedAt,
  }
}

function snapshotView(campaignId: string, row: SnapshotRow) {
  return {
    id: row.id,
    turnId: row.turnId,
    prompt: row.prompt,
    provider: row.provider,
    model: row.model,
    mimeType: row.mimeType,
    byteSize: row.byteSize,
    pixelWidth: row.pixelWidth,
    pixelHeight: row.pixelHeight,
    createdAt: row.createdAt,
    imageUrl: `/campaigns/${campaignId}/snapshots/${row.id}/image`,
  }
}

export function registerGenerationRoutes(app: FastifyInstance, databasePath: string, appData: string | undefined, options: ImageAiOptions): void {
  const root = appData ? join(appData, 'RealmTabletop') : null
  const tabletop = '/campaigns/:campaignId/tabletop'
  const campaigns = '/campaigns/:campaignId'
  const noRoot = (reply: FastifyReply) => reply.code(503).send({ error: 'A pasta de configuração local não está disponível.' })

  // ------------------------------------------------------------ Imagem do cenário (mapa)

  app.get<{ Params: { campaignId: string; scenarioId: string } }>(`${tabletop}/scenarios/:scenarioId/art/draft`, { preHandler: localOnly }, async (request, reply) => {
    const sid = uuidOr(reply, request.params.scenarioId, 'Identificador de cenário inválido.')
    if (sid === null) return reply
    const out = await withDb(request, databasePath, request.params.campaignId, 'scenario', (db, id): Missing | { status: 'ok'; body: unknown } => {
      const scenario = scenarioById(db, id, sid)
      if (scenario === null) return { status: 'missing' }
      const master = getCampaignVisual(db, id).mapPrompt
      const prompt = buildScenarioPrompt({
        master,
        title: scenario.name,
        description: scenario.description,
        narrativeLocation: scenario.narrativeLocation,
        environment: scenario.environment,
        cols: scenario.cols,
        rows: scenario.rows,
        metersPerCell: scenario.metersPerCell,
        scenarioPrompt: scenario.visualPrompt,
      })
      return { status: 'ok', body: { ...draftView(prompt), masterPrompt: master, hasImage: scenario.art !== null } }
    })
    if (isFailure(out)) return failureReply(reply, out)
    if (out.status === 'missing') return reply.code(404).send({ error: 'Cenário não encontrado nesta campanha.' })
    return out.body
  })

  // Gera a imagem do cenário. Substitui a arte anterior sem mexer na geometria, nas células, nas presenças nem no alinhamento.
  app.post<{ Params: { campaignId: string; scenarioId: string }; Body: Record<string, unknown> }>(
    `${tabletop}/scenarios/:scenarioId/art/generate`,
    { preHandler: localOnly, bodyLimit: GENERATE_BODY_LIMIT },
    async (request, reply) => {
      const body = objectOf(request.body)
      if (body.confirm !== true) return reply.code(400).send({ error: 'Confirme a geração. Ela faz uma chamada paga ao provedor.', code: 'confirmation_required' })
      const sid = uuidOr(reply, request.params.scenarioId, 'Identificador de cenário inválido.')
      if (sid === null) return reply
      const prompt = promptOf(body.prompt)
      if (!prompt.ok) return reply.code(400).send({ error: prompt.error, code: prompt.code })
      if (root === null) return noRoot(reply)
      const pre = await withDb(request, databasePath, request.params.campaignId, 'scenario', (db, id) => (scenarioById(db, id, sid) ? { status: 'ok' as const, id } : { status: 'missing' as const }))
      if (isFailure(pre)) return failureReply(reply, pre)
      if (pre.status === 'missing') return reply.code(404).send({ error: 'Cenário não encontrado nesta campanha.' })
      const campaignLower = pre.id

      const generated = await generateWithImageSettings({ ...options, prompt: prompt.text })
      if (generated.status === 'not_ready') return reply.code(generated.httpStatus).send({ error: generated.message, code: generated.code })
      if (generated.status === 'failed') return reply.code(statusForGenerationCode(generated.code)).send({ error: generated.message, code: generated.code })

      const valid = validateImageBytes(generated.image.bytes, sha256Of)
      if (!valid.ok) return reply.code(502).send({ error: 'O provedor devolveu uma imagem inválida. Nada foi salvo.', code: 'invalid_image' })
      const relativePath = writeImageFile(root, `scenario-art/${campaignLower}`, `${sid}-${randomSuffix()}`, valid.image.ext, generated.image.bytes)
      const now = new Date().toISOString()
      const saved = await withDb(request, databasePath, campaignLower, 'scenario', (db, id) => {
        // A imagem gerada volta ao alinhamento padrão (escala pela largura do mapa); opacidade e visibilidade são mantidas.
        const result = saveArt(db, id, sid, { relativePath, mimeType: valid.image.mime, byteSize: valid.image.byteSize, sha256: valid.image.sha256, pixelWidth: valid.image.width, pixelHeight: valid.image.height }, now, { recalculateAlignment: true })
        if (result.status === 'not_found') return { status: 'missing' as const }
        db.prepare(
          `INSERT INTO tabletop_scenario_visual (scenarioId, prompt, imageProvider, imageModel, updatedAt) VALUES (?, '', 'gemini', ?, ?)
           ON CONFLICT (scenarioId) DO UPDATE SET imageProvider = excluded.imageProvider, imageModel = excluded.imageModel, updatedAt = excluded.updatedAt`,
        ).run(sid, generated.model, now)
        return { status: 'saved' as const, art: result.art, previousPath: result.previousPath }
      })
      if (isFailure(saved) || saved.status === 'missing') {
        removeStoredImage(root, relativePath)
        return isFailure(saved) ? failureReply(reply, saved) : reply.code(404).send({ error: 'Cenário não encontrado nesta campanha.' })
      }
      if (saved.previousPath !== null && saved.previousPath !== relativePath) removeStoredImage(root, saved.previousPath)
      return reply.code(201).send({ art: saved.art, provider: 'gemini', model: generated.model })
    },
  )

  // ------------------------------------------------------------ Imagem do token (persistente por personagem)

  app.get<{ Params: { campaignId: string; characterId: string } }>(`${tabletop}/characters/:characterId/image`, { preHandler: localOnly }, async (request, reply) => {
    const cid = uuidOr(reply, request.params.characterId, 'Identificador de personagem inválido.')
    if (cid === null) return reply
    if (root === null) return reply.code(404).send({ error: 'Nenhuma imagem.' })
    const out = await withDb(request, databasePath, request.params.campaignId, 'tokens', (db, id) => {
      const row = characterImageRow(db, id, cid)
      if (row === null || row.relativePath === null || row.mimeType === null) return null
      return readStoredImage(root, row.relativePath, row.mimeType)
    })
    if (isFailure(out)) return failureReply(reply, out)
    if (out === null) return reply.code(404).send({ error: 'Nenhuma imagem.' })
    return reply.headers(storedImageHeaders(out.mime)).send(out.bytes)
  })

  app.put<{ Params: { campaignId: string; characterId: string } }>(`${tabletop}/characters/:characterId/image`, { preHandler: localOnly }, async (request, reply) => {
    const cid = uuidOr(reply, request.params.characterId, 'Identificador de personagem inválido.')
    if (cid === null) return reply
    if (root === null) return noRoot(reply)
    const body = request.body
    if (!Buffer.isBuffer(body)) return reply.code(415).send({ error: 'Envie a imagem como arquivo binário (PNG, JPEG ou WebP).' })
    const valid = validateImageBytes(body, sha256Of)
    if (!valid.ok) return reply.code(valid.status).send({ error: valid.error })
    const pre = await withDb(request, databasePath, request.params.campaignId, 'tokens', (db, id) => (characterImageRow(db, id, cid) ? id : null))
    if (isFailure(pre)) return failureReply(reply, pre)
    if (pre === null) return reply.code(404).send({ error: 'Personagem não encontrado nesta campanha.' })
    const relativePath = writeImageFile(root, `token-art/${pre}`, `${cid}-${randomSuffix()}`, valid.image.ext, body)
    const meta = {
      relativePath,
      mimeType: valid.image.mime,
      byteSize: valid.image.byteSize,
      sha256: valid.image.sha256,
      pixelWidth: valid.image.width,
      pixelHeight: valid.image.height,
      source: 'upload' as const,
      provider: null,
      model: null,
    }
    const saved = await withDb(request, databasePath, pre, 'tokens', (db, id) => saveCharacterImage(db, id, cid, meta))
    if (isFailure(saved) || saved.status === 'not_found') {
      removeStoredImage(root, relativePath)
      return isFailure(saved) ? failureReply(reply, saved) : reply.code(404).send({ error: 'Personagem não encontrado nesta campanha.' })
    }
    if (saved.previousPath !== null && saved.previousPath !== relativePath) removeStoredImage(root, saved.previousPath)
    const row = await withDb(request, databasePath, pre, 'tokens', (db, id) => characterImageRow(db, id, cid))
    if (isFailure(row) || row === null) return reply.code(500).send({ error: 'Imagem salva, mas não foi possível ler o registro.' })
    return reply.code(201).send({ image: tokenImageView(pre, row) })
  })

  app.delete<{ Params: { campaignId: string; characterId: string } }>(`${tabletop}/characters/:characterId/image`, { preHandler: localOnly }, async (request, reply) => {
    const cid = uuidOr(reply, request.params.characterId, 'Identificador de personagem inválido.')
    if (cid === null) return reply
    if (root === null) return noRoot(reply)
    const out = await withDb(request, databasePath, request.params.campaignId, 'tokens', (db, id) => clearCharacterImage(db, id, cid))
    if (isFailure(out)) return failureReply(reply, out)
    if (out.status === 'not_found') return reply.code(404).send({ error: 'Personagem não encontrado nesta campanha.' })
    if (out.status === 'no_image') return reply.code(404).send({ error: 'Este personagem não tem imagem de token.', code: 'no_image' })
    removeStoredImage(root, out.previousPath)
    return { removed: true }
  })

  // Token DE COSTAS do personagem (migração 0018): envio, leitura e remoção. Mesma validação do token de frente.
  app.get<{ Params: { campaignId: string; characterId: string } }>(`${tabletop}/characters/:characterId/image-back`, { preHandler: localOnly }, async (request, reply) => {
    const cid = uuidOr(reply, request.params.characterId, 'Identificador de personagem inválido.')
    if (cid === null) return reply
    if (root === null) return reply.code(404).send({ error: 'Nenhuma imagem.' })
    const out = await withDb(request, databasePath, request.params.campaignId, 'tokens', (db, id) => {
      const row = backImageRow(db, id, cid)
      if (row === null || row.path === null || row.mime === null) return null
      return readStoredImage(root, row.path, row.mime)
    })
    if (isFailure(out)) return failureReply(reply, out)
    if (out === null) return reply.code(404).send({ error: 'Nenhuma imagem.' })
    return reply.headers(storedImageHeaders(out.mime)).send(out.bytes)
  })

  app.put<{ Params: { campaignId: string; characterId: string } }>(`${tabletop}/characters/:characterId/image-back`, { preHandler: localOnly }, async (request, reply) => {
    const cid = uuidOr(reply, request.params.characterId, 'Identificador de personagem inválido.')
    if (cid === null) return reply
    if (root === null) return noRoot(reply)
    const body = request.body
    if (!Buffer.isBuffer(body)) return reply.code(415).send({ error: 'Envie a imagem como arquivo binário (PNG, JPEG ou WebP).' })
    const valid = validateImageBytes(body, sha256Of)
    if (!valid.ok) return reply.code(valid.status).send({ error: valid.error })
    const pre = await withDb(request, databasePath, request.params.campaignId, 'tokens', (db, id) => (backImageRow(db, id, cid) ? id : null))
    if (isFailure(pre)) return failureReply(reply, pre)
    if (pre === null) return reply.code(404).send({ error: 'Personagem não encontrado nesta campanha (ou o token de costas ainda não está disponível neste banco).' })
    const relativePath = writeImageFile(root, `token-art/${pre}`, `${cid}-costas-${randomSuffix()}`, valid.image.ext, body)
    const saved = await withDb(request, databasePath, pre, 'tokens', (db, id) => saveBackImage(db, id, cid, relativePath, valid.image.mime))
    if (isFailure(saved) || saved === null) {
      removeStoredImage(root, relativePath)
      return isFailure(saved) ? failureReply(reply, saved) : reply.code(404).send({ error: 'Personagem não encontrado nesta campanha.' })
    }
    if (saved.previousPath !== null && saved.previousPath !== relativePath) removeStoredImage(root, saved.previousPath)
    return reply.code(201).send({ image: { url: `/campaigns/${pre}/tabletop/characters/${cid}/image-back?v=${saved.version}`, version: saved.version } })
  })

  app.delete<{ Params: { campaignId: string; characterId: string } }>(`${tabletop}/characters/:characterId/image-back`, { preHandler: localOnly }, async (request, reply) => {
    const cid = uuidOr(reply, request.params.characterId, 'Identificador de personagem inválido.')
    if (cid === null) return reply
    if (root === null) return noRoot(reply)
    const out = await withDb(request, databasePath, request.params.campaignId, 'tokens', (db, id) => clearBackImage(db, id, cid))
    if (isFailure(out)) return failureReply(reply, out)
    if (out === null) return reply.code(404).send({ error: 'Este personagem não tem token de costas.', code: 'no_image' })
    removeStoredImage(root, out.previousPath)
    return { removed: true }
  })

  app.get<{ Params: { campaignId: string; characterId: string } }>(`${tabletop}/characters/:characterId/image/draft`, { preHandler: localOnly }, async (request, reply) => {
    const cid = uuidOr(reply, request.params.characterId, 'Identificador de personagem inválido.')
    if (cid === null) return reply
    const out = await withDb(request, databasePath, request.params.campaignId, 'tokens', (db, id) => {
      const facts = tokenPromptFacts(db, id, cid)
      if (facts === null) return null
      const master = getCampaignVisual(db, id).tokenPrompt
      const prompt = buildTokenPrompt({ master, ...facts, traits: [], campaignStyle: '' })
      return { ...draftView(prompt), masterPrompt: master, facts: { species: facts.species, appearance: facts.appearance, clothing: facts.clothing, equipment: facts.equipment, extra: facts.extra } }
    })
    if (isFailure(out)) return failureReply(reply, out)
    if (out === null) return reply.code(404).send({ error: 'Personagem não encontrado nesta campanha.' })
    return out
  })

  app.post<{ Params: { campaignId: string; characterId: string }; Body: Record<string, unknown> }>(
    `${tabletop}/characters/:characterId/image/generate`,
    { preHandler: localOnly, bodyLimit: GENERATE_BODY_LIMIT },
    async (request, reply) => {
      const body = objectOf(request.body)
      if (body.confirm !== true) return reply.code(400).send({ error: 'Confirme a geração. Ela faz uma chamada paga ao provedor.', code: 'confirmation_required' })
      const cid = uuidOr(reply, request.params.characterId, 'Identificador de personagem inválido.')
      if (cid === null) return reply
      const prompt = promptOf(body.prompt)
      if (!prompt.ok) return reply.code(400).send({ error: prompt.error, code: prompt.code })
      if (root === null) return noRoot(reply)
      const pre = await withDb(request, databasePath, request.params.campaignId, 'tokens', (db, id) => (characterImageRow(db, id, cid) ? id : null))
      if (isFailure(pre)) return failureReply(reply, pre)
      if (pre === null) return reply.code(404).send({ error: 'Personagem não encontrado nesta campanha.' })

      const generated = await generateWithImageSettings({ ...options, prompt: prompt.text })
      if (generated.status === 'not_ready') return reply.code(generated.httpStatus).send({ error: generated.message, code: generated.code })
      if (generated.status === 'failed') return reply.code(statusForGenerationCode(generated.code)).send({ error: generated.message, code: generated.code })

      const valid = validateImageBytes(generated.image.bytes, sha256Of)
      if (!valid.ok) return reply.code(502).send({ error: 'O provedor devolveu uma imagem inválida. Nada foi salvo.', code: 'invalid_image' })
      const relativePath = writeImageFile(root, `token-art/${pre}`, `${cid}-${randomSuffix()}`, valid.image.ext, generated.image.bytes)
      const meta = {
        relativePath,
        mimeType: valid.image.mime,
        byteSize: valid.image.byteSize,
        sha256: valid.image.sha256,
        pixelWidth: valid.image.width,
        pixelHeight: valid.image.height,
        source: 'generated' as const,
        provider: 'gemini',
        model: generated.model,
      }
      const saved = await withDb(request, databasePath, pre, 'tokens', (db, id) => saveCharacterImage(db, id, cid, meta))
      if (isFailure(saved) || saved.status === 'not_found') {
        removeStoredImage(root, relativePath)
        return isFailure(saved) ? failureReply(reply, saved) : reply.code(404).send({ error: 'Personagem não encontrado nesta campanha.' })
      }
      if (saved.previousPath !== null && saved.previousPath !== relativePath) removeStoredImage(root, saved.previousPath)
      const row = await withDb(request, databasePath, pre, 'tokens', (db, id) => characterImageRow(db, id, cid))
      if (isFailure(row) || row === null) return reply.code(500).send({ error: 'Imagem salva, mas não foi possível ler o registro.' })
      return reply.code(201).send({ image: tokenImageView(pre, row), provider: 'gemini', model: generated.model })
    },
  )

  // ------------------------------------------------------------ Snapshots narrativos (ligados à rodada)

  app.get<{ Params: { campaignId: string } }>(`${campaigns}/snapshots`, { preHandler: localOnly }, async (request, reply) => {
    const out = await withDb(request, databasePath, request.params.campaignId, 'snapshots', (db, id) => listSnapshots(db, id).map((row) => snapshotView(id, row)))
    if (isFailure(out)) return failureReply(reply, out)
    return { snapshots: out }
  })

  app.get<{ Params: { campaignId: string; snapshotId: string } }>(`${campaigns}/snapshots/:snapshotId/image`, { preHandler: localOnly }, async (request, reply) => {
    const snid = uuidOr(reply, request.params.snapshotId, 'Identificador de snapshot inválido.')
    if (snid === null) return reply
    if (root === null) return reply.code(404).send({ error: 'Nenhuma imagem.' })
    const out = await withDb(request, databasePath, request.params.campaignId, 'snapshots', (db, id) => {
      const row = snapshotById(db, id, snid)
      if (row === null) return null
      return readStoredImage(root, row.relativePath, row.mimeType)
    })
    if (isFailure(out)) return failureReply(reply, out)
    if (out === null) return reply.code(404).send({ error: 'Nenhuma imagem.' })
    return reply.headers(storedImageHeaders(out.mime)).send(out.bytes)
  })

  app.delete<{ Params: { campaignId: string; snapshotId: string } }>(`${campaigns}/snapshots/:snapshotId`, { preHandler: localOnly }, async (request, reply) => {
    const snid = uuidOr(reply, request.params.snapshotId, 'Identificador de snapshot inválido.')
    if (snid === null) return reply
    if (root === null) return noRoot(reply)
    const out = await withDb(request, databasePath, request.params.campaignId, 'snapshots', (db, id) => deleteSnapshot(db, id, snid))
    if (isFailure(out)) return failureReply(reply, out)
    if (out.status === 'not_found') return reply.code(404).send({ error: 'Snapshot não encontrado nesta campanha.' })
    removeStoredImage(root, out.relativePath)
    return { deleted: true }
  })

  // Rascunho do Snapshot a partir de uma rodada concluída. Não chama a API.
  app.get<{ Params: { campaignId: string; turnId: string } }>(`${campaigns}/rounds/:turnId/snapshot/draft`, { preHandler: localOnly }, async (request, reply) => {
    const tid = uuidOr(reply, request.params.turnId, 'Identificador de rodada inválido.')
    if (tid === null) return reply
    const out = await withDb(request, databasePath, request.params.campaignId, 'snapshots', (db, id) => {
      const round = completedRound(db, id, tid)
      if (round.status === 'not_found') return { status: 'missing' as const }
      if (round.status === 'not_completed') return { status: 'not_completed' as const }
      const facts = sceneFacts(db, id)
      const master = getCampaignVisual(db, id).snapshotPrompt
      const prompt = buildSnapshotPrompt({
        master,
        sceneText: `Ação do jogador:\n${round.round.playerText}\n\nResposta do narrador:\n${round.round.gmText}`,
        location: facts.location,
        characters: facts.characters,
        campaignStyle: '',
        extra: facts.scenarioPrompt,
      })
      return { status: 'ok' as const, body: { ...draftView(prompt), masterPrompt: master, characters: facts.characters.map((c) => c.name), existingSnapshots: listSnapshots(db, id).filter((s) => s.turnId === tid).length } }
    })
    if (isFailure(out)) return failureReply(reply, out)
    if (out.status === 'missing') return reply.code(404).send({ error: 'Rodada não encontrada nesta campanha.' })
    if (out.status === 'not_completed') return reply.code(409).send({ error: 'A rodada ainda não foi concluída. Snapshot só é feito de rodada concluída.', code: 'round_not_completed' })
    return out.body
  })

  // Gera o Snapshot de UMA rodada. Não exige imagem para toda rodada; cada chamada gera uma ilustração.
  app.post<{ Params: { campaignId: string; turnId: string }; Body: Record<string, unknown> }>(
    `${campaigns}/rounds/:turnId/snapshot/generate`,
    { preHandler: localOnly, bodyLimit: GENERATE_BODY_LIMIT },
    async (request, reply) => {
      const body = objectOf(request.body)
      if (body.confirm !== true) return reply.code(400).send({ error: 'Confirme a geração. Ela faz uma chamada paga ao provedor.', code: 'confirmation_required' })
      const tid = uuidOr(reply, request.params.turnId, 'Identificador de rodada inválido.')
      if (tid === null) return reply
      const prompt = promptOf(body.prompt)
      if (!prompt.ok) return reply.code(400).send({ error: prompt.error, code: prompt.code })
      if (root === null) return noRoot(reply)
      const pre = await withDb(request, databasePath, request.params.campaignId, 'snapshots', (db, id) => ({ round: completedRound(db, id, tid), references: collectReferenceImages(db, appData, id) }))
      if (isFailure(pre)) return failureReply(reply, pre)
      if (pre.round.status === 'not_found') return reply.code(404).send({ error: 'Rodada não encontrada nesta campanha.' })
      if (pre.round.status === 'not_completed') return reply.code(409).send({ error: 'A rodada ainda não foi concluída.', code: 'round_not_completed' })
      const campaignLower = request.params.campaignId.toLowerCase()

      // As photoplays dos personagens da cena vão junto: o modelo as vê e repete o rosto e as roupas de cada um.
      const generated = await generateWithImageSettings({ ...options, prompt: prompt.text, references: pre.references })
      if (generated.status === 'not_ready') return reply.code(generated.httpStatus).send({ error: generated.message, code: generated.code })
      if (generated.status === 'failed') return reply.code(statusForGenerationCode(generated.code)).send({ error: generated.message, code: generated.code })

      const valid = validateImageBytes(generated.image.bytes, sha256Of)
      if (!valid.ok) return reply.code(502).send({ error: 'O provedor devolveu uma imagem inválida. Nada foi salvo.', code: 'invalid_image' })
      const snapshotId = randomUUID()
      const relativePath = writeImageFile(root, `snapshots/${campaignLower}`, snapshotId, valid.image.ext, generated.image.bytes)
      const saved = await withDb(request, databasePath, campaignLower, 'snapshots', (db, id) => {
        const round = completedRound(db, id, tid)
        if (round.status !== 'ok') return { status: 'gone' as const }
        const row = insertSnapshot(db, {
          id: snapshotId,
          campaignId: id,
          turnId: tid,
          prompt: prompt.text,
          provider: 'gemini',
          model: generated.model,
          relativePath,
          mimeType: valid.image.mime,
          byteSize: valid.image.byteSize,
          sha256: valid.image.sha256,
          pixelWidth: valid.image.width,
          pixelHeight: valid.image.height,
        })
        return { status: 'saved' as const, row }
      })
      if (isFailure(saved) || saved.status === 'gone') {
        removeStoredImage(root, relativePath)
        return isFailure(saved) ? failureReply(reply, saved) : reply.code(409).send({ error: 'A rodada não está mais disponível. Nada foi salvo.', code: 'round_not_completed' })
      }
      return reply.code(201).send({ snapshot: snapshotView(campaignLower, saved.row), provider: 'gemini', model: generated.model })
    },
  )
}
