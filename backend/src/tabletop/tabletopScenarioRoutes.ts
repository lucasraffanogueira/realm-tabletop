// Rotas da biblioteca de cenários do Tabletop (Fase 4, migração 0014). Base: /campaigns/:campaignId/tabletop
//   GET/POST   /scenarios                       listar (com pesquisa e arquivados) e criar
//   GET/PATCH  /scenarios/:id                   ler e editar (versão obrigatória; reduzir com presença/célula fora é recusado)
//   POST       /scenarios/:id/activate          tornar ativo (não move ninguém)
//   POST       /scenarios/:id/archive|unarchive arquivar (o ativo não arquiva) e desarquivar
//   DELETE     /scenarios/:id  {confirmName}    excluir com confirmação do nome exato (o ativo não exclui)
//   GET        /history                         cenários visitados (mais recentes primeiro)
//   GET        /characters                      personagens (entidades) da campanha e em quais cenários estão
//   DELETE     /characters/:id                  excluir personagem e todas as presenças dele
//   POST       /travel                          transferir personagem do cenário ativo para outro (opcional: ativar)
//   PUT/GET/PATCH/DELETE /scenarios/:id/art     imagem de cenário (camada visual; alinhamento; nunca toca em regras)
//   PUT        /scenarios/:id/visual            prompt visual do cenário (metadado; sem geração)
//   GET/PUT    /visual-settings                 prompt mestre da campanha e slots reservados de provedor/modelo
// Segurança: somente acesso local; a imagem é reconhecida pelos bytes (PNG, JPEG ou WebP; SVG/GIF/HTML recusados);
// o nome em disco vem só dos IDs; a resposta da imagem tem nosniff e CSP restritiva.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { isValidCampaignId } from '../campaignInput.js'
import { campaignExists } from '../db/campaignRepository.js'
import { openDatabase } from '../db/connection.js'
import { DEFAULT_METERS_PER_CELL, hasTabletopTables, isEnvironment, environmentFor, listCharacters, deleteCharacter, ensureNpcCharacter, updateCharacterToken, type CharacterTokenPatch, type Environment } from '../db/tabletopRepository.js'
import {
  type ArtAlignmentPatch,
  type ScenarioInput,
  type TravelInput,
  activateScenario,
  createScenario,
  deleteScenario,
  getArt,
  getCampaignVisual,
  hasCampaignVisualPromptColumns,
  listScenarios,
  listVisits,
  removeArt,
  saveArt,
  scenarioById,
  setArchived,
  setCampaignVisual,
  setScenarioVisualPrompt,
  type MasterPromptKind,
  sha256Of,
  travelCharacter,
  updateArtAlignment,
  updateScenario,
} from '../db/tabletopScenarios.js'
import { localOnly } from '../narratorSettingsRoutes.js'
import { MASTER_PROMPT_SUGGESTIONS } from '../imageAi/imagePrompts.js'
import { backImageIndex, characterImageIndex } from '../db/tokenImages.js'
import { detectImageKind, readImageDimensions } from '../portraitRoutes.js'
import { isDiagonalRule, type DiagonalRule } from './movement.js'
import { isPreset, type TabletopPreset } from './tabletopGrid.js'

export const ART_MAX_BYTES = 25 * 1024 * 1024
const ART_MAX_SIDE = 12_000
const ART_MAX_PIXELS = 40_000_000
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const MSG_DB = 'O banco de dados não está disponível. Nada foi alterado.'
const MSG_PENDING = 'O Tabletop ainda não está disponível neste banco (migração 0014 pendente). Nada foi alterado.'
const MSG_NO_CAMPAIGN = 'Campanha não encontrada.'
const MSG_NO_SCENARIO = 'Cenário não encontrado nesta campanha.'

type Params = { campaignId: string }
type ScenarioParams = { campaignId: string; scenarioId: string }
type CharacterParams = { campaignId: string; characterId: string }

const asObject = (value: unknown): Record<string, unknown> | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null)

const SCENARIO_KEYS = ['name', 'description', 'narrativeLocation', 'environment', 'preset', 'cols', 'rows', 'metersPerCell', 'diagonalRule']

// Converte o corpo em campos de cenário. Campo desconhecido é recusado (erro de digitação vira aviso, não valor ignorado).
function scenarioFields(data: Record<string, unknown>, allowed: readonly string[]): { ok: true; value: Partial<ScenarioInput> } | { ok: false; error: string } {
  const unknown = Object.keys(data).filter((key) => !allowed.includes(key))
  if (unknown.length > 0) return { ok: false, error: `Campo desconhecido: ${unknown[0]}.` }
  const value: Partial<ScenarioInput> = {}
  if (data.name !== undefined) {
    if (typeof data.name !== 'string') return { ok: false, error: 'O nome do cenário deve ser texto.' }
    value.name = data.name
  }
  if (data.description !== undefined) {
    if (typeof data.description !== 'string') return { ok: false, error: 'A descrição deve ser texto.' }
    value.description = data.description
  }
  if (data.narrativeLocation !== undefined) {
    if (typeof data.narrativeLocation !== 'string') return { ok: false, error: 'O local narrativo deve ser texto.' }
    value.narrativeLocation = data.narrativeLocation
  }
  if (data.environment !== undefined) {
    if (!isEnvironment(data.environment)) return { ok: false, error: 'Ambiente desconhecido. Use interno, externo ou regional.' }
    value.environment = data.environment as Environment
  }
  if (data.preset !== undefined) {
    if (!isPreset(data.preset)) return { ok: false, error: 'Desenho desconhecido. Escolha um dos desenhos disponíveis.' }
    value.preset = data.preset as TabletopPreset
  }
  if (data.cols !== undefined) {
    if (typeof data.cols !== 'number' || !Number.isSafeInteger(data.cols)) return { ok: false, error: 'Colunas: informe um número inteiro.' }
    value.cols = data.cols
  }
  if (data.rows !== undefined) {
    if (typeof data.rows !== 'number' || !Number.isSafeInteger(data.rows)) return { ok: false, error: 'Linhas: informe um número inteiro.' }
    value.rows = data.rows
  }
  if (data.metersPerCell !== undefined) {
    if (typeof data.metersPerCell !== 'number' || !Number.isFinite(data.metersPerCell)) return { ok: false, error: 'A escala deve ser um número de metros por casa.' }
    value.metersPerCell = data.metersPerCell
  }
  if (data.diagonalRule !== undefined) {
    if (!isDiagonalRule(data.diagonalRule)) return { ok: false, error: 'Regra diagonal inválida. Use none, uniform ou alternating.' }
    value.diagonalRule = data.diagonalRule as DiagonalRule
  }
  return { ok: true, value }
}

export function registerTabletopScenarioRoutes(app: FastifyInstance, databasePath: string, appData: string | undefined): void {
  // Imagem: corpo binário bruto, com o tipo declarado conferido pelos bytes depois.
  app.addContentTypeParser(['image/png', 'image/jpeg', 'image/webp'], { parseAs: 'buffer', bodyLimit: ART_MAX_BYTES + 1024 * 1024 }, (_request, body, done) => done(null, body))

  // Abre o banco, valida campanha e migração, executa e fecha. Exceções viram 500 sem detalhes técnicos.
  async function withDb(
    request: { log: { error: (o: unknown, m: string) => void } },
    reply: FastifyReply,
    campaignId: string,
    work: (db: DatabaseSync, id: string) => unknown,
  ): Promise<unknown> {
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
    if (!existsSync(databasePath)) return reply.code(503).send({ error: MSG_DB })
    let db: DatabaseSync | null = null
    try {
      db = openDatabase(databasePath)
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) return reply.code(404).send({ error: MSG_NO_CAMPAIGN })
      if (!hasTabletopTables(db)) return reply.code(409).send({ error: MSG_PENDING, code: 'tabletop_migration_pending' })
      return work(db, id)
    } catch (error) {
      request.log.error({ err: error }, 'Falha na biblioteca de cenários')
      return reply.code(500).send({ error: 'Não foi possível concluir. Nada foi alterado.' })
    } finally {
      db?.close()
    }
  }

  const scenarioIdOf = (reply: FastifyReply, value: string): string | null => {
    if (!UUID.test(value)) {
      void reply.code(400).send({ error: 'Identificador de cenário inválido.' })
      return null
    }
    return value.toLowerCase()
  }

  const base = '/campaigns/:campaignId/tabletop'

  app.get<{ Params: Params; Querystring: { q?: string; archived?: string } }>(`${base}/scenarios`, async (request, reply) =>
    withDb(request, reply, request.params.campaignId, (db, id) => {
      const q = typeof request.query.q === 'string' ? request.query.q.slice(0, 200) : ''
      return listScenarios(db, id, { query: q, includeArchived: request.query.archived === '1' })
    }),
  )

  app.post<{ Params: Params }>(`${base}/scenarios`, async (request, reply) => {
    const data = asObject(request.body)
    if (!data) return reply.code(400).send({ error: 'Envie um objeto JSON com o cenário.' })
    const parsed = scenarioFields(data, [...SCENARIO_KEYS, 'activate'])
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error })
    if (parsed.value.name === undefined) return reply.code(400).send({ error: 'Dê um nome ao cenário.' })
    const preset = parsed.value.preset ?? 'vazio'
    const input: ScenarioInput = {
      name: parsed.value.name,
      description: parsed.value.description ?? '',
      narrativeLocation: parsed.value.narrativeLocation ?? '',
      environment: parsed.value.environment ?? environmentFor(preset),
      preset,
      cols: parsed.value.cols ?? 16,
      rows: parsed.value.rows ?? 12,
      metersPerCell: parsed.value.metersPerCell ?? DEFAULT_METERS_PER_CELL,
      diagonalRule: parsed.value.diagonalRule ?? 'uniform',
    }
    const activate = data.activate === true
    return withDb(request, reply, request.params.campaignId, (db, id) => {
      const result = createScenario(db, id, input, { activate })
      if (result.status === 'invalid') return reply.code(400).send({ error: result.reason, code: 'invalid' })
      if (result.status === 'name_taken') return reply.code(409).send({ error: 'Já existe um cenário com este nome nesta campanha.', code: 'name_taken' })
      return reply.code(201).send({ scenario: result.scenario })
    })
  })

  app.get<{ Params: ScenarioParams }>(`${base}/scenarios/:scenarioId`, async (request, reply) => {
    const sid = scenarioIdOf(reply, request.params.scenarioId)
    if (sid === null) return reply
    return withDb(request, reply, request.params.campaignId, (db, id) => {
      const scenario = scenarioById(db, id, sid)
      return scenario ? { scenario } : reply.code(404).send({ error: MSG_NO_SCENARIO })
    })
  })

  app.patch<{ Params: ScenarioParams }>(`${base}/scenarios/:scenarioId`, async (request, reply) => {
    const sid = scenarioIdOf(reply, request.params.scenarioId)
    if (sid === null) return reply
    const data = asObject(request.body)
    if (!data) return reply.code(400).send({ error: 'Envie um objeto JSON.' })
    if (!Number.isSafeInteger(data.expectedVersion) || (data.expectedVersion as number) < 1) return reply.code(400).send({ error: 'Informe a versão atual do cenário em expectedVersion.' })
    const parsed = scenarioFields(data, [...SCENARIO_KEYS, 'expectedVersion'])
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error })
    if (Object.keys(parsed.value).length === 0) return reply.code(400).send({ error: 'Envie ao menos um campo para alterar.' })
    return withDb(request, reply, request.params.campaignId, (db, id) => {
      const result = updateScenario(db, id, sid, data.expectedVersion as number, parsed.value)
      if (result.status === 'not_found') return reply.code(404).send({ error: MSG_NO_SCENARIO })
      if (result.status === 'conflict') return reply.code(409).send({ error: 'O cenário foi alterado em outra operação. Recarregue e tente de novo.', code: 'version_conflict', currentVersion: result.currentVersion })
      if (result.status === 'invalid') return reply.code(400).send({ error: result.reason, code: 'invalid' })
      if (result.status === 'name_taken') return reply.code(409).send({ error: 'Já existe um cenário com este nome nesta campanha.', code: 'name_taken' })
      if (result.status === 'tokens_outside') return reply.code(409).send({ error: `Estes personagens ficariam fora do mapa menor: ${result.names.join(', ')}. Mova-os antes.`, code: 'tokens_outside' })
      if (result.status === 'cells_outside') return reply.code(409).send({ error: `Estas casas editadas ficariam fora do mapa menor: ${result.labels.slice(0, 12).join(', ')}. Restaure-as antes.`, code: 'cells_outside' })
      return { scenario: result.scenario }
    })
  })

  app.post<{ Params: ScenarioParams }>(`${base}/scenarios/:scenarioId/activate`, async (request, reply) => {
    const sid = scenarioIdOf(reply, request.params.scenarioId)
    if (sid === null) return reply
    return withDb(request, reply, request.params.campaignId, (db, id) => {
      const result = activateScenario(db, id, sid)
      if (result.status === 'not_found') return reply.code(404).send({ error: MSG_NO_SCENARIO })
      if (result.status === 'archived') return reply.code(409).send({ error: 'Este cenário está arquivado. Desarquive-o antes de ativar.', code: 'scenario_archived' })
      return { scenario: result.scenario, changed: result.changed, activeScenarioId: sid }
    })
  })

  const archiveRoute = (archived: boolean) => async (request: { params: ScenarioParams; log: { error: (o: unknown, m: string) => void } }, reply: FastifyReply) => {
    const sid = scenarioIdOf(reply, request.params.scenarioId)
    if (sid === null) return reply
    return withDb(request, reply, request.params.campaignId, (db, id) => {
      const result = setArchived(db, id, sid, archived)
      if (result.status === 'not_found') return reply.code(404).send({ error: MSG_NO_SCENARIO })
      if (result.status === 'is_active') return reply.code(409).send({ error: 'O cenário ativo não pode ser arquivado. Ative outro cenário antes.', code: 'scenario_active' })
      return { scenario: result.scenario }
    })
  }
  app.post<{ Params: ScenarioParams }>(`${base}/scenarios/:scenarioId/archive`, archiveRoute(true))
  app.post<{ Params: ScenarioParams }>(`${base}/scenarios/:scenarioId/unarchive`, archiveRoute(false))

  app.delete<{ Params: ScenarioParams }>(`${base}/scenarios/:scenarioId`, async (request, reply) => {
    const sid = scenarioIdOf(reply, request.params.scenarioId)
    if (sid === null) return reply
    const data = asObject(request.body) ?? {}
    const confirmName = typeof data.confirmName === 'string' ? data.confirmName : null
    return withDb(request, reply, request.params.campaignId, (db, id) => {
      const result = deleteScenario(db, id, sid, confirmName)
      if (result.status === 'not_found') return reply.code(404).send({ error: MSG_NO_SCENARIO })
      if (result.status === 'is_active') return reply.code(409).send({ error: 'O cenário ativo não pode ser excluído. Ative outro cenário antes.', code: 'scenario_active' })
      if (result.status === 'confirmation_required') return reply.code(400).send({ error: 'Para excluir, digite o nome exato do cenário.', code: 'confirmation_required' })
      if (result.artPath) rmSync(join(appData ?? '', 'RealmTabletop', result.artPath), { force: true })
      return reply.code(204).send()
    })
  })

  app.get<{ Params: Params }>(`${base}/history`, async (request, reply) => withDb(request, reply, request.params.campaignId, (db, id) => ({ visits: listVisits(db, id) })))

  // Cada personagem traz "image" (URL da imagem do token e versão) ou null. A imagem NÃO entra nas respostas de presença.
  app.get<{ Params: Params }>(`${base}/characters`, async (request, reply) =>
    withDb(request, reply, request.params.campaignId, (db, id) => {
      const images = characterImageIndex(db, id)
      const backs = backImageIndex(db, id)
      return {
        characters: listCharacters(db, id).map((character) => {
          const image = images.get(character.id)
          const back = backs.get(character.id)
          return {
            ...character,
            image: image ? { url: `/campaigns/${id}/tabletop/characters/${character.id}/image?v=${image.version}` } : null,
            // Token de costas (migração 0018): null quando não há.
            backImage: back ? { url: `/campaigns/${id}/tabletop/characters/${character.id}/image-back?v=${back.version}` } : null,
          }
        }),
      }
    }),
  )

  // Personagem da ficha de NPC, SEM colocar nada no mapa: é o que permite subir ou gerar o token antes de a NPC entrar num cenário.
  // Idempotente: uma ficha tem no máximo um personagem. 201 quando cria, 200 quando já existia.
  app.post<{ Params: Params & { cardId: string } }>(`${base}/npc-cards/:cardId/character`, async (request, reply) => {
    const cardId = request.params.cardId.toLowerCase()
    if (!UUID.test(cardId)) return reply.code(400).send({ error: 'Identificador de ficha inválido.' })
    return withDb(request, reply, request.params.campaignId, (db, id) => {
      const character = ensureNpcCharacter(db, id, cardId)
      if (character === null) return reply.code(404).send({ error: 'Ficha de NPC não encontrada nesta campanha.', code: 'npc_not_found' })
      return reply.code(character.created ? 201 : 200).send({ character: { id: character.id, name: character.name, kind: 'npc', npcCardId: cardId } })
    })
  })

  // Ajustes do token de um personagem: tamanho (tokenScale), aparência de NPC genérico e a pendência "gerar ou subir".
  app.patch<{ Params: CharacterParams }>(`${base}/characters/:characterId/token`, async (request, reply) => {
    if (!UUID.test(request.params.characterId)) return reply.code(400).send({ error: 'Identificador de personagem inválido.' })
    const body = (typeof request.body === 'object' && request.body !== null ? request.body : {}) as Record<string, unknown>
    const patch: CharacterTokenPatch = {}
    if (body.tokenScale !== undefined) {
      if (typeof body.tokenScale !== 'number') return reply.code(400).send({ error: 'O tamanho do token deve ser um número.' })
      patch.tokenScale = body.tokenScale
    }
    if (body.appearance !== undefined) {
      if (typeof body.appearance !== 'string') return reply.code(400).send({ error: 'A aparência deve ser um texto.' })
      patch.appearance = body.appearance
    }
    if (body.tokenPending !== undefined) {
      if (typeof body.tokenPending !== 'boolean') return reply.code(400).send({ error: 'tokenPending deve ser verdadeiro ou falso.' })
      patch.tokenPending = body.tokenPending
    }
    return withDb(request, reply, request.params.campaignId, (db, id) => {
      const result = updateCharacterToken(db, id, request.params.characterId.toLowerCase(), patch)
      if (result.status === 'not_found') return reply.code(404).send({ error: 'Personagem não encontrado nesta campanha.' })
      if (result.status === 'unavailable') return reply.code(409).send({ error: 'O tamanho do token ainda não está disponível neste banco (migração 0017 pendente).', code: 'token_migration_pending' })
      if (result.status === 'invalid') return reply.code(400).send({ error: result.reason })
      return { updated: true }
    })
  })

  app.delete<{ Params: CharacterParams }>(`${base}/characters/:characterId`, async (request, reply) => {
    if (!UUID.test(request.params.characterId)) return reply.code(400).send({ error: 'Identificador de personagem inválido.' })
    return withDb(request, reply, request.params.campaignId, (db, id) => {
      if (!deleteCharacter(db, id, request.params.characterId.toLowerCase())) return reply.code(404).send({ error: 'Personagem não encontrado nesta campanha.' })
      return reply.code(204).send()
    })
  })

  app.post<{ Params: Params }>(`${base}/travel`, async (request, reply) => {
    const data = asObject(request.body)
    if (!data) return reply.code(400).send({ error: 'Envie um objeto JSON com a transferência.' })
    const unknown = Object.keys(data).filter((key) => !['characterId', 'toScenarioId', 'x', 'y', 'leaveBehind', 'activate'].includes(key))
    if (unknown.length > 0) return reply.code(400).send({ error: `Campo desconhecido: ${unknown[0]}.` })
    if (typeof data.characterId !== 'string' || !UUID.test(data.characterId)) return reply.code(400).send({ error: 'Identificador de personagem inválido.' })
    if (typeof data.toScenarioId !== 'string' || !UUID.test(data.toScenarioId)) return reply.code(400).send({ error: 'Identificador de cenário inválido.' })
    if (data.x !== undefined && !Number.isSafeInteger(data.x)) return reply.code(400).send({ error: 'Coluna da casa inválida.' })
    if (data.y !== undefined && !Number.isSafeInteger(data.y)) return reply.code(400).send({ error: 'Linha da casa inválida.' })
    if (data.leaveBehind !== undefined && typeof data.leaveBehind !== 'boolean') return reply.code(400).send({ error: 'leaveBehind deve ser verdadeiro ou falso.' })
    if (data.activate !== undefined && typeof data.activate !== 'boolean') return reply.code(400).send({ error: 'activate deve ser verdadeiro ou falso.' })
    return withDb(request, reply, request.params.campaignId, (db, id) => {
      const characterId = data.characterId as string
      const character = listCharacters(db, id).find((c) => c.id === characterId.toLowerCase())
      // Sem cópias simultâneas: quem se desloca SAI do local anterior (presença atual única). "Deixar uma cópia"
      // (leaveBehind=true) é recusado pelo serviço. Quem não se desloca simplesmente não é transferido.
      const leaveBehind = data.leaveBehind === true
      const input: TravelInput = {
        characterId: characterId.toLowerCase(),
        toScenarioId: (data.toScenarioId as string).toLowerCase(),
        x: data.x as number | undefined,
        y: data.y as number | undefined,
        leaveBehind,
        activate: data.activate === true,
      }
      const result = travelCharacter(db, id, input)
      switch (result.status) {
        case 'traveled':
          return { travel: result }
        case 'no_active':
          return reply.code(409).send({ error: 'Ative um cenário antes de transferir personagens.', code: 'no_active' })
        case 'character_not_found':
          return reply.code(404).send({ error: 'Personagem não encontrado nesta campanha.', code: 'character_not_found' })
        case 'not_in_active':
          return reply.code(409).send({ error: 'Este personagem não está no cenário ativo. Ative o cenário dele para transferi-lo.', code: 'not_in_active' })
        case 'destination_not_found':
          return reply.code(404).send({ error: MSG_NO_SCENARIO, code: 'destination_not_found' })
        case 'destination_archived':
          return reply.code(409).send({ error: 'O cenário de destino está arquivado. Desarquive-o antes.', code: 'destination_archived' })
        case 'same_scenario':
          return reply.code(409).send({ error: 'O personagem já está neste cenário.', code: 'same_scenario' })
        case 'no_simultaneous_copies':
          return reply.code(409).send({ error: 'Não é permitido deixar uma cópia do personagem no cenário de origem. Quem não se desloca não é transferido.', code: 'no_simultaneous_copies' })
        case 'already_there':
          return reply.code(409).send({ error: 'O personagem já tem presença no cenário de destino.', code: 'already_there' })
        case 'out_of_bounds':
          return reply.code(400).send({ error: 'Essa casa fica fora do mapa de destino.', code: 'out_of_bounds' })
        case 'cell_occupied':
          return reply.code(409).send({ error: `Essa casa já está ocupada por ${result.occupiedBy} no destino.`, code: 'cell_occupied' })
        case 'cell_blocked':
          return reply.code(409).send({ error: `A casa ${result.label} do destino é bloqueada. Escolha outra.`, code: 'cell_blocked' })
        case 'map_full':
          return reply.code(409).send({ error: 'Não há casa livre e transitável no destino.', code: 'map_full' })
        case 'limit_reached':
          return reply.code(409).send({ error: 'O mapa de destino já tem o máximo de personagens.', code: 'limit_reached' })
      }
      return reply.code(500).send({ error: 'Não foi possível concluir. Nada foi alterado.' })
    })
  })

  // ---------------------------------------------------------------- Imagem do cenário

  app.put<{ Params: ScenarioParams }>(`${base}/scenarios/:scenarioId/art`, { preHandler: localOnly, bodyLimit: ART_MAX_BYTES + 1024 * 1024 }, async (request, reply) => {
    const sid = scenarioIdOf(reply, request.params.scenarioId)
    if (sid === null) return reply
    if (!appData) return reply.code(503).send({ error: 'A pasta de configuração local não está disponível.' })
    const root = join(appData, 'RealmTabletop')
    const body = request.body
    if (!Buffer.isBuffer(body)) return reply.code(415).send({ error: 'Envie a imagem como arquivo binário (PNG, JPEG ou WebP).' })
    if (body.length === 0) return reply.code(400).send({ error: 'Imagem vazia.' })
    if (body.length > ART_MAX_BYTES) return reply.code(413).send({ error: 'A imagem passa de 25 MB. Escolha uma imagem menor.' })
    const kind = detectImageKind(body)
    if (kind === null) return reply.code(415).send({ error: 'O arquivo não é uma imagem PNG, JPEG ou WebP válida (o conteúdo é conferido, não o nome). SVG, GIF e outros formatos não são aceitos.' })
    const dims = readImageDimensions(body, kind)
    if (dims === null || dims.width < 1 || dims.height < 1) return reply.code(415).send({ error: 'Não consegui ler as dimensões desta imagem. Envie outro arquivo PNG, JPEG ou WebP.' })
    if (dims.width > ART_MAX_SIDE || dims.height > ART_MAX_SIDE || dims.width * dims.height > ART_MAX_PIXELS) {
      return reply.code(413).send({ error: 'A imagem tem dimensões grandes demais (máximo de 12.000 px por lado e 40 megapixels).' })
    }
    const sha = sha256Of(body)
    const campaignLower = request.params.campaignId.toLowerCase()
    const relativePath = `scenario-art/${campaignLower}/${sid}.${kind.ext}`
    return withDb(request, reply, request.params.campaignId, (db, id) => {
      const target = join(root, relativePath)
      // A imagem enviada volta ao alinhamento padrão da sua largura (como a geração); opacidade e visibilidade são mantidas.
      const result = saveArt(db, id, sid, { relativePath, mimeType: kind.mime, byteSize: body.length, sha256: sha, pixelWidth: dims.width, pixelHeight: dims.height }, undefined, { recalculateAlignment: true })
      if (result.status === 'not_found') return reply.code(404).send({ error: MSG_NO_SCENARIO })
      // Grava o arquivo novo de forma atômica; a arte anterior (outro formato) sai só depois, sem perder o alinhamento.
      mkdirSync(join(root, 'scenario-art', campaignLower), { recursive: true })
      const temp = `${target}.tmp-${process.pid}`
      writeFileSync(temp, body)
      renameSync(temp, target)
      for (const ext of ['png', 'jpg', 'webp']) {
        if (`${sid}.${ext}` !== `${sid}.${kind.ext}`) rmSync(join(root, 'scenario-art', campaignLower, `${sid}.${ext}`), { force: true })
      }
      if (result.previousPath && result.previousPath !== relativePath) rmSync(join(root, result.previousPath), { force: true })
      return reply.code(201).send({ art: result.art })
    })
  })

  app.get<{ Params: ScenarioParams }>(`${base}/scenarios/:scenarioId/art`, { preHandler: localOnly }, async (request, reply) => {
    const sid = scenarioIdOf(reply, request.params.scenarioId)
    if (sid === null) return reply
    if (!appData) return reply.code(404).send({ error: 'Nenhuma imagem.' })
    const root = join(appData, 'RealmTabletop')
    return withDb(request, reply, request.params.campaignId, (db, id) => {
      const art = getArt(db, id, sid)
      if (!art) return reply.code(404).send({ error: 'Nenhuma imagem.' })
      const file = join(root, art.relativePath)
      if (!existsSync(file)) return reply.code(404).send({ error: 'Nenhuma imagem.' })
      const bytes = readFileSync(file)
      const kind = detectImageKind(bytes)
      if (kind === null || kind.mime !== art.mimeType) return reply.code(404).send({ error: 'Nenhuma imagem válida.' })
      return reply
        .header('Content-Type', kind.mime)
        .header('X-Content-Type-Options', 'nosniff')
        .header('Cache-Control', 'private, max-age=0, must-revalidate')
        .header('Content-Security-Policy', "default-src 'none'")
        .send(bytes)
    })
  })

  app.patch<{ Params: ScenarioParams }>(`${base}/scenarios/:scenarioId/art`, async (request, reply) => {
    const sid = scenarioIdOf(reply, request.params.scenarioId)
    if (sid === null) return reply
    const data = asObject(request.body)
    if (!data) return reply.code(400).send({ error: 'Envie um objeto JSON com o alinhamento.' })
    const allowed = ['expectedVersion', 'originX', 'originY', 'scale', 'opacity', 'visible']
    const unknown = Object.keys(data).filter((key) => !allowed.includes(key))
    if (unknown.length > 0) return reply.code(400).send({ error: `Campo desconhecido: ${unknown[0]}.` })
    if (!Number.isSafeInteger(data.expectedVersion) || (data.expectedVersion as number) < 1) return reply.code(400).send({ error: 'Informe a versão atual da imagem em expectedVersion.' })
    const patch: ArtAlignmentPatch = {}
    for (const key of ['originX', 'originY', 'scale', 'opacity'] as const) {
      if (data[key] !== undefined) {
        if (typeof data[key] !== 'number') return reply.code(400).send({ error: `${key} deve ser um número.` })
        patch[key] = data[key] as number
      }
    }
    if (data.visible !== undefined) {
      if (typeof data.visible !== 'boolean') return reply.code(400).send({ error: 'visible deve ser verdadeiro ou falso.' })
      patch.visible = data.visible
    }
    return withDb(request, reply, request.params.campaignId, (db, id) => {
      const result = updateArtAlignment(db, id, sid, data.expectedVersion as number, patch)
      if (result.status === 'not_found') return reply.code(404).send({ error: MSG_NO_SCENARIO })
      if (result.status === 'no_art') return reply.code(404).send({ error: 'Este cenário não tem imagem.', code: 'no_art' })
      if (result.status === 'conflict') return reply.code(409).send({ error: 'A imagem foi alterada em outra operação. Recarregue e tente de novo.', code: 'version_conflict', currentVersion: result.currentVersion })
      if (result.status === 'invalid') return reply.code(400).send({ error: result.reason, code: 'invalid' })
      return { art: result.art }
    })
  })

  app.delete<{ Params: ScenarioParams }>(`${base}/scenarios/:scenarioId/art`, async (request, reply) => {
    const sid = scenarioIdOf(reply, request.params.scenarioId)
    if (sid === null) return reply
    return withDb(request, reply, request.params.campaignId, (db, id) => {
      const result = removeArt(db, id, sid)
      if (result.status === 'not_found') return reply.code(404).send({ error: MSG_NO_SCENARIO })
      if (result.status === 'no_art') return reply.code(404).send({ error: 'Este cenário não tem imagem.', code: 'no_art' })
      if (appData) rmSync(join(appData, 'RealmTabletop', result.relativePath), { force: true })
      return reply.code(204).send()
    })
  })

  // ---------------------------------------------------------------- Metadados visuais (sem geração de imagem)

  app.put<{ Params: ScenarioParams }>(`${base}/scenarios/:scenarioId/visual`, async (request, reply) => {
    const sid = scenarioIdOf(reply, request.params.scenarioId)
    if (sid === null) return reply
    const data = asObject(request.body)
    if (!data || typeof data.prompt !== 'string') return reply.code(400).send({ error: 'Envie o prompt visual em "prompt" (texto).' })
    return withDb(request, reply, request.params.campaignId, (db, id) => {
      const result = setScenarioVisualPrompt(db, id, sid, data.prompt as string)
      if (result.status === 'not_found') return reply.code(404).send({ error: MSG_NO_SCENARIO })
      if (result.status === 'invalid') return reply.code(400).send({ error: result.reason, code: 'invalid' })
      return { prompt: result.prompt, generation: 'não implementada: apenas metadado' }
    })
  })

  // Prompts-mestres por campanha (Fase 5): mapa, token e Snapshot. "masterPrompt" continua aceito como alias do mapa.
  app.get<{ Params: Params }>(`${base}/visual-settings`, async (request, reply) =>
    withDb(request, reply, request.params.campaignId, (db, id) => ({
      ...getCampaignVisual(db, id),
      promptColumnsReady: hasCampaignVisualPromptColumns(db),
      suggestions: MASTER_PROMPT_SUGGESTIONS,
    })),
  )

  app.put<{ Params: Params }>(`${base}/visual-settings`, async (request, reply) => {
    const data = asObject(request.body)
    const allowed = ['masterPrompt', 'mapPrompt', 'tokenPrompt', 'snapshotPrompt']
    if (!data) return reply.code(400).send({ error: 'Envie um objeto JSON com os prompts-mestres.' })
    const unknown = Object.keys(data).find((key) => !allowed.includes(key))
    if (unknown !== undefined) return reply.code(400).send({ error: `Campo desconhecido: ${unknown}.` })
    const patch: Partial<Record<MasterPromptKind, string>> & { masterPrompt?: string } = {}
    for (const key of allowed) {
      if (data[key] === undefined) continue
      if (typeof data[key] !== 'string') return reply.code(400).send({ error: `${key} deve ser texto.` })
    }
    if (typeof data.masterPrompt === 'string') patch.map = data.masterPrompt
    if (typeof data.mapPrompt === 'string') patch.map = data.mapPrompt
    if (typeof data.tokenPrompt === 'string') patch.token = data.tokenPrompt
    if (typeof data.snapshotPrompt === 'string') patch.snapshot = data.snapshotPrompt
    if (Object.keys(patch).length === 0) return reply.code(400).send({ error: 'Envie ao menos um prompt-mestre.' })
    return withDb(request, reply, request.params.campaignId, (db, id) => {
      if (!hasCampaignVisualPromptColumns(db) && (patch.token !== undefined || patch.snapshot !== undefined)) {
        return reply.code(409).send({ error: 'Os prompts de tokens e de Snapshots ainda não estão disponíveis: a migração 0015 não foi aplicada.', code: 'tabletop_migration_pending' })
      }
      const result = setCampaignVisual(db, id, patch)
      if (result.status === 'invalid') return reply.code(400).send({ error: result.reason, code: 'invalid' })
      return { ...getCampaignVisual(db, id), promptColumnsReady: hasCampaignVisualPromptColumns(db), suggestions: MASTER_PROMPT_SUGGESTIONS }
    })
  })
}
