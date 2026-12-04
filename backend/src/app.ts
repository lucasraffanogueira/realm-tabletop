import { existsSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify'
import { isValidCampaignId, parseNewCampaign } from './campaignInput.js'
import { campaignExists, createCampaign, listCampaigns } from './db/campaignRepository.js'
import {
  CharacterSheetConfirmationRequiredError,
  CharacterSheetCountChangedError,
  DeletionNameMismatchError,
  DeletionNeedsMigrationError,
  deleteCampaignWithProtection,
  GmGuidesConfirmationRequiredError,
  GmGuidesCountChangedError,
  NameConfirmationRequiredError,
  NpcCardsConfirmationRequiredError,
  NpcCardsCountChangedError,
  parseDeletionConfirmation,
  previewCampaignDeletion,
} from './db/campaignDeletion.js'
import { removeCampaignFiles } from './campaignFiles.js'
import { registerCharacterSheetRoutes } from './characterSheetRoutes.js'
import { registerCharacterDataFolderRoutes } from './characterDataFolderRoutes.js'
import { FolderUnavailableError, createCharacterDataSection, deleteCharacterDataSection, listCharacterDataSections, updateCharacterDataSection } from './db/characterDataRepository.js'
import { CHARACTER_DATA_BODY_LIMIT_BYTES, parseCharacterDataPatch, parseNewCharacterDataSection } from './characterDataInput.js'
import { openDatabase } from './db/connection.js'
import { registerCampaignSummaryRoutes } from './campaignSummaryRoutes.js'
import { registerNarrativeRoutes } from './narrativeRoutes.js'
import { registerGmGuideRoutes } from './gmGuideRoutes.js'
import { registerNpcCardRoutes } from './npcCardRoutes.js'
import { createNarratorRuntime, registerNarrativeTurnRoutes, type NarratorRuntime, type SettingsBinding } from './narrativeTurnRoutes.js'
import { SimulatedNarratorProvider } from './narrator/simulatedProvider.js'
import { SimulatedLocationText } from './tabletop/locationDetection.js'
import { realLocationTextProvider } from './tabletop/realLocationText.js'
import { registerLocationSuggestionRoutes } from './tabletop/locationSuggestionRoutes.js'
import { join, resolve, sep } from 'node:path'
import { FileMemoryStore } from './memory/memoryStore.js'
import { scheduleAutoSummary } from './memory/memoryCore.js'
import { registerMemoryRoutes } from './memory/memoryRoutes.js'
import { registerDiceRoutes } from './dice/diceRoutes.js'
import { DiceStore } from './dice/diceStore.js'
import { registerGmGuideFolderRoutes } from './gmGuideFolderRoutes.js'
import { GuideFolderStore } from './gmGuideFolders.js'
import { tmpdir } from 'node:os'
import { MemoryCredentialStore, WindowsCredentialStore, type CredentialStore } from './narrator/credentialStore.js'
import { narratorSettingsPath } from './narrator/narratorSettings.js'
import { registerPortraitRoutes } from './portraitRoutes.js'
import { registerNpcPortraitRoutes } from './npcPortraitRoutes.js'
import { registerAssistantRoutes } from './assistants/assistantRoutes.js'
import { registerTabletopRoutes } from './tabletop/tabletopRoutes.js'
import { registerTabletopScenarioRoutes } from './tabletop/tabletopScenarioRoutes.js'
import { registerNarratorSettingsRoutes } from './narratorSettingsRoutes.js'
import { registerImageRoutes } from './imageAi/imageRoutes.js'
import { registerGenerationRoutes } from './imageAi/generationRoutes.js'
import { NARRATOR_PROVIDER_ENV, parseNarratorSelection } from './narrator/availability.js'
import { simulatedImageBinding, simulatedImageEnabled, simulatedImageFetch } from './imageAi/simulatedImage.js'

export interface AppOptions {
  databasePath: string
  logger?: boolean
  // Narrador do ciclo narrativo. Sem valor, o padrão vem da configuração do ambiente (ver defaultNarratorRuntime).
  narrator?: NarratorRuntime
  // Fase 5 (IA de imagem). Injetáveis para teste: nenhum teste automático chama o provedor real.
  imageFetch?: typeof fetch
  imageTimeoutMs?: number
}

// Seleção do narrador pelo ambiente (COMANDO 076-S). Sem REALM_NARRATOR_PROVIDER não há narrador: não existe padrão simulado.
// - "simulated": cria o simulador, que ainda assim só funciona em banco temporário isolado (narrator/availability.ts).
// - "gemini": cria o adaptador, que só fica disponível com integração configurada e autorizada. Hoje não está.
// - Qualquer outro valor é configuração inválida: nenhum provedor é criado e nada cai no simulador.
// Ganchos de teste só com REALM_NARRATOR_TEST_HOOKS=1. Tempo limite de teste: REALM_NARRATOR_TIMEOUT_MS.
// Armazenamento da chave. Em memória SOMENTE em modo de teste (REALM_NARRATOR_TEST_HOOKS=1) com pasta temporária de
// configuração: nunca no processo de produção. Os E2E usam esse modo e não tocam no Gerenciador de Credenciais.
let testMemoryStore: MemoryCredentialStore | null = null
function defaultCredentialStore(env: NodeJS.ProcessEnv): { store: CredentialStore; supported: boolean } {
  const appData = env.APPDATA
  const inTemp = typeof appData === 'string' && resolve(appData).toLowerCase().startsWith(resolve(tmpdir()).toLowerCase() + sep)
  if (env.REALM_CREDENTIAL_STORE === 'memory' && env.REALM_NARRATOR_TEST_HOOKS === '1' && inTemp) {
    testMemoryStore ??= new MemoryCredentialStore()
    return { store: testMemoryStore, supported: true }
  }
  return { store: new WindowsCredentialStore(), supported: process.platform === 'win32' }
}

// Seleção do narrador pelo ambiente (COMANDO 076-S e 077).
// - "simulated": simulador, que ainda assim só funciona em banco temporário isolado (narrator/availability.ts).
// - valor desconhecido: configuração inválida. Nenhum provedor é criado e nada cai no simulador.
// - ausente ou "gemini" (valor antigo, apenas aviso): as Configurações do Narrador decidem. Variável nenhuma habilita a Gemini.
// Ganchos de teste só com REALM_NARRATOR_TEST_HOOKS=1. Tempo limite de teste: REALM_NARRATOR_TIMEOUT_MS.
export function defaultNarratorRuntime(env: NodeJS.ProcessEnv = process.env, options: { credentialStore?: CredentialStore } = {}): NarratorRuntime {
  const testHooks = env.REALM_NARRATOR_TEST_HOOKS === '1'
  // Tempo limite configurável só para testes (padrão: 45 s). Valor inválido volta ao padrão.
  const configured = Number(env.REALM_NARRATOR_TIMEOUT_MS)
  const timeoutMs = Number.isInteger(configured) && configured >= 100 ? configured : undefined
  const selection = parseNarratorSelection(env[NARRATOR_PROVIDER_ENV])
  if (selection === 'simulated') {
    // Teste real do texto de local (somente com ganchos de teste): o narrador segue simulado; a detecção e a proposta
    // usam o Gemini configurado, com limite de chamadas. Não existe caminho para isto fora do ambiente de teste.
    if (testHooks && env.REALM_LOCATION_TEXT === 'gemini' && env.APPDATA) {
      const store = options.credentialStore ?? defaultCredentialStore(env).store
      const maxCalls = Number(env.REALM_LOCATION_TEXT_MAX_CALLS)
      return createNarratorRuntime({
        provider: new SimulatedNarratorProvider(),
        environment: env,
        testHooks,
        timeoutMs,
        locationText: realLocationTextProvider({ settingsPath: narratorSettingsPath(env.APPDATA), store, logPath: env.REALM_LOCATION_TEXT_LOG, maxCalls: Number.isInteger(maxCalls) && maxCalls > 0 ? maxCalls : undefined }),
      })
    }
    // Sugestões de local no simulador: só com ganchos de teste (roteiro próprio, sem chamada externa).
    return createNarratorRuntime({ provider: new SimulatedNarratorProvider(), environment: env, testHooks, timeoutMs, simulatedLocation: testHooks ? new SimulatedLocationText() : undefined })
  }
  if (selection === 'invalid') {
    return createNarratorRuntime({ provider: null, invalidConfiguration: true, environment: env, testHooks, timeoutMs })
  }
  const injected = options.credentialStore
  const { store, supported } = injected ? { store: injected, supported: true } : defaultCredentialStore(env)
  const settings: SettingsBinding | null = env.APPDATA
    ? { settingsPath: narratorSettingsPath(env.APPDATA), store, storeSupported: supported, testTimeoutMs: testHooks ? timeoutMs : undefined }
    : null
  // Diário e preferências da memória (COMANDO 079) ficam na pasta de configuração do usuário, fora do banco.
  const memoryStore = env.APPDATA ? new FileMemoryStore(join(env.APPDATA, 'RealmTabletop', 'memory')) : undefined
  return createNarratorRuntime({ provider: null, settings, legacyEnvIgnored: selection === 'gemini', environment: env, testHooks, timeoutMs, memoryStore })
}

// Mensagens genéricas: caminhos, nomes de tabelas e detalhes do banco ficam apenas nos logs internos.
const MSG_DB_UNAVAILABLE = 'Banco de dados indisponível no momento.'
const MSG_INTERNAL_ERROR = 'Erro interno ao consultar campanhas.'
const MSG_SERVER_ERROR = 'Erro interno no servidor.'
const MSG_SECTIONS_ERROR = 'Erro interno ao consultar seções de Character Data.'
const MSG_SECTION_CREATE_ERROR = 'Erro interno ao criar seção de Character Data.'
const MSG_SECTION_DELETE_ERROR = 'Erro interno ao excluir seção de Character Data.'
const MSG_SECTION_UPDATE_ERROR = 'Erro interno ao atualizar seção de Character Data.'

const CLIENT_ERROR_MESSAGES: Record<number, string> = {
  400: 'Corpo da requisição inválido. Envie um JSON válido.',
  413: 'Corpo da requisição grande demais.',
  415: 'Use o cabeçalho Content-Type: application/json.',
}

export function buildApp(options: AppOptions): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? true })

  // Erros de requisição (JSON malformado, tipo errado, corpo grande) viram mensagens curtas e seguras.
  app.setErrorHandler((error: FastifyError, request, reply) => {
    const status = error.statusCode ?? 500
    if (status >= 400 && status < 500) {
      return reply.code(status).send({ error: CLIENT_ERROR_MESSAGES[status] ?? 'Requisição inválida.' })
    }
    request.log.error({ err: error }, 'Erro não tratado')
    return reply.code(500).send({ error: MSG_SERVER_ERROR })
  })

  app.get('/health', async () => {
    return { status: 'ok', name: 'realm-tabletop' }
  })

  app.get('/campaigns', async (request, reply) => {
    // Consultar não deve criar um banco novo por acidente.
    if (!existsSync(options.databasePath)) {
      request.log.error('Arquivo do banco de dados não encontrado')
      return reply.code(503).send({ error: MSG_DB_UNAVAILABLE })
    }

    // Conexão aberta só durante a consulta e sempre fechada ao final.
    let db: DatabaseSync | null = null
    try {
      db = openDatabase(options.databasePath)
      const campaigns = listCampaigns(db)
      return { campaigns }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao consultar campanhas')
      return reply.code(500).send({ error: MSG_INTERNAL_ERROR })
    } finally {
      db?.close()
    }
  })

  app.post('/campaigns', async (request, reply) => {
    const parsed = parseNewCampaign(request.body)
    if (!parsed.ok) {
      return reply.code(400).send({ error: parsed.error })
    }

    if (!existsSync(options.databasePath)) {
      request.log.error('Arquivo do banco de dados não encontrado')
      return reply.code(503).send({ error: MSG_DB_UNAVAILABLE })
    }

    let db: DatabaseSync | null = null
    try {
      db = openDatabase(options.databasePath)
      const campaign = createCampaign(db, parsed.data)
      return reply.code(201).send({ campaign })
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao criar campanha')
      return reply.code(500).send({ error: MSG_INTERNAL_ERROR })
    } finally {
      db?.close()
    }
  })

  // Aviso antes da exclusão: quantidade de GM Guides e histórico narrativo. Somente leitura.
  app.get<{ Params: { id: string } }>('/campaigns/:id/deletion-preview', async (request, reply) => {
    const { id } = request.params
    if (!isValidCampaignId(id)) {
      return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
    }
    if (!existsSync(options.databasePath)) {
      return reply.code(503).send({ error: MSG_DB_UNAVAILABLE })
    }
    let db: DatabaseSync | null = null
    try {
      db = openDatabase(options.databasePath)
      const preview = previewCampaignDeletion(db, id.toLowerCase())
      if (!preview) return reply.code(404).send({ error: 'Campanha não encontrada.' })
      return preview
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao montar o aviso de exclusão')
      return reply.code(500).send({ error: MSG_INTERNAL_ERROR })
    } finally {
      db?.close()
    }
  })

  // Exclusão completa da campanha (decisão de 22/11/2026): banco (histórico, guias, fichas, revisões) e arquivos da campanha
  // em %APPDATA%. A confirmação (nome exato e quantidades vistas no aviso) é validada aqui, no servidor, na mesma transação.
  app.delete<{ Params: { id: string }; Body: unknown }>('/campaigns/:id', async (request, reply) => {
    const { id } = request.params
    if (!isValidCampaignId(id)) {
      return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
    }

    if (!existsSync(options.databasePath)) {
      request.log.error('Arquivo do banco de dados não encontrado')
      return reply.code(503).send({ error: MSG_DB_UNAVAILABLE })
    }

    const confirmation = parseDeletionConfirmation(request.body)
    if (!confirmation.ok) {
      return reply.code(400).send({ error: confirmation.error })
    }

    let db: DatabaseSync | null = null
    try {
      db = openDatabase(options.databasePath)
      const campaignId = id.toLowerCase()
      const deleted = deleteCampaignWithProtection(db, campaignId, confirmation.value)
      if (!deleted) {
        return reply.code(404).send({ error: 'Campanha não encontrada.' })
      }
      // Depois do commit no banco: remove os arquivos da campanha fora do banco. Uma falha aqui não desfaz a exclusão
      // (o banco já é definitivo); o que ficou é registrado no log, com o caminho e sem conteúdo.
      const appData = narrator.environment.APPDATA
      if (appData) {
        const files = removeCampaignFiles(join(appData, 'RealmTabletop'), campaignId)
        if (files.failed.length > 0) request.log.warn({ failed: files.failed }, 'Campanha excluída, mas alguns arquivos dela não foram removidos')
      }
      return reply.code(204).send()
    } catch (error) {
      if (error instanceof GmGuidesConfirmationRequiredError) {
        return reply.code(409).send({ error: error.message, code: 'gm_guides_confirmation_required', gmGuideCount: error.gmGuideCount })
      }
      if (error instanceof DeletionNameMismatchError) {
        return reply.code(400).send({ error: error.message, code: 'name_mismatch' })
      }
      if (error instanceof GmGuidesCountChangedError) {
        return reply.code(409).send({ error: error.message, code: 'gm_guides_count_changed', currentGmGuideCount: error.currentGmGuideCount })
      }
      if (error instanceof NpcCardsConfirmationRequiredError) {
        return reply.code(409).send({ error: error.message, code: 'npc_cards_confirmation_required', npcCardCount: error.npcCardCount })
      }
      if (error instanceof NpcCardsCountChangedError) {
        return reply.code(409).send({ error: error.message, code: 'npc_cards_count_changed', currentNpcCardCount: error.currentNpcCardCount })
      }
      if (error instanceof CharacterSheetConfirmationRequiredError) {
        return reply
          .code(409)
          .send({ error: error.message, code: 'character_sheet_confirmation_required', characterSheetItemCount: error.characterSheetItemCount })
      }
      if (error instanceof CharacterSheetCountChangedError) {
        return reply
          .code(409)
          .send({ error: error.message, code: 'character_sheet_count_changed', currentCharacterSheetItemCount: error.currentCharacterSheetItemCount })
      }
      if (error instanceof NameConfirmationRequiredError) {
        return reply.code(409).send({ error: error.message, code: 'name_confirmation_required' })
      }
      if (error instanceof DeletionNeedsMigrationError) {
        // Histórico narrativo sem a migração 0010 aplicada: nada foi removido.
        return reply.code(409).send({ error: error.message, code: 'deletion_migration_pending' })
      }
      request.log.error({ err: error }, 'Falha ao excluir campanha')
      return reply.code(500).send({ error: MSG_INTERNAL_ERROR })
    } finally {
      db?.close()
    }
  })

  app.get<{ Params: { campaignId: string } }>('/campaigns/:campaignId/character-data-sections', async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) {
      return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
    }

    if (!existsSync(options.databasePath)) {
      request.log.error('Arquivo do banco de dados não encontrado')
      return reply.code(503).send({ error: MSG_DB_UNAVAILABLE })
    }

    let db: DatabaseSync | null = null
    try {
      db = openDatabase(options.databasePath)
      const id = campaignId.toLowerCase()
      if (!campaignExists(db, id)) {
        return reply.code(404).send({ error: 'Campanha não encontrada.' })
      }
      // Todas as seções da campanha, inclusive as desativadas, em ordem estável.
      const sections = listCharacterDataSections(db, id)
      return { sections }
    } catch (error) {
      request.log.error({ err: error }, 'Falha ao consultar seções de Character Data')
      return reply.code(500).send({ error: MSG_SECTIONS_ERROR })
    } finally {
      db?.close()
    }
  })

  app.post<{ Params: { campaignId: string } }>(
    '/campaigns/:campaignId/character-data-sections',
    { bodyLimit: CHARACTER_DATA_BODY_LIMIT_BYTES },
    async (request, reply) => {
      const { campaignId } = request.params
      if (!isValidCampaignId(campaignId)) {
        return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
      }

      // O ID, a versão e as datas são definidos pelo servidor. Campos desconhecidos já são rejeitados na validação.
      const parsed = parseNewCharacterDataSection(request.body)
      if (!parsed.ok) {
        return reply.code(400).send({ error: parsed.error })
      }

      if (!existsSync(options.databasePath)) {
        request.log.error('Arquivo do banco de dados não encontrado')
        return reply.code(503).send({ error: MSG_DB_UNAVAILABLE })
      }

      let db: DatabaseSync | null = null
      try {
        db = openDatabase(options.databasePath)
        const id = campaignId.toLowerCase()
        if (!campaignExists(db, id)) {
          return reply.code(404).send({ error: 'Campanha não encontrada.' })
        }
        const section = createCharacterDataSection(db, { campaignId: id, ...parsed.data })
        return reply.code(201).send({ section })
      } catch (error) {
        if (error instanceof FolderUnavailableError) return reply.code(409).send({ error: error.message, code: 'folder_unavailable' })
        request.log.error({ err: error }, 'Falha ao criar seção de Character Data')
        return reply.code(500).send({ error: MSG_SECTION_CREATE_ERROR })
      } finally {
        db?.close()
      }
    },
  )

  app.delete<{ Params: { campaignId: string; sectionId: string } }>(
    '/campaigns/:campaignId/character-data-sections/:sectionId',
    async (request, reply) => {
      const { campaignId, sectionId } = request.params
      if (!isValidCampaignId(campaignId)) {
        return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
      }
      if (!isValidCampaignId(sectionId)) {
        return reply.code(400).send({ error: 'Identificador de seção inválido.' })
      }

      if (!existsSync(options.databasePath)) {
        request.log.error('Arquivo do banco de dados não encontrado')
        return reply.code(503).send({ error: MSG_DB_UNAVAILABLE })
      }

      let db: DatabaseSync | null = null
      try {
        db = openDatabase(options.databasePath)
        const campaign = campaignId.toLowerCase()
        if (!campaignExists(db, campaign)) {
          return reply.code(404).send({ error: 'Campanha não encontrada.' })
        }
        // A exclusão filtra por seção E campanha: uma seção de outra campanha nunca é removida por aqui.
        const deleted = deleteCharacterDataSection(db, sectionId.toLowerCase(), campaign)
        if (!deleted) {
          return reply.code(404).send({ error: 'Seção não encontrada nesta campanha.' })
        }
        return reply.code(204).send()
      } catch (error) {
        request.log.error({ err: error }, 'Falha ao excluir seção de Character Data')
        return reply.code(500).send({ error: MSG_SECTION_DELETE_ERROR })
      } finally {
        db?.close()
      }
    },
  )

  app.patch<{ Params: { campaignId: string; sectionId: string } }>(
    '/campaigns/:campaignId/character-data-sections/:sectionId',
    { bodyLimit: CHARACTER_DATA_BODY_LIMIT_BYTES },
    async (request, reply) => {
      const { campaignId, sectionId } = request.params
      if (!isValidCampaignId(campaignId)) {
        return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
      }
      if (!isValidCampaignId(sectionId)) {
        return reply.code(400).send({ error: 'Identificador de seção inválido.' })
      }

      const parsed = parseCharacterDataPatch(request.body)
      if (!parsed.ok) {
        return reply.code(400).send({ error: parsed.error })
      }

      if (!existsSync(options.databasePath)) {
        request.log.error('Arquivo do banco de dados não encontrado')
        return reply.code(503).send({ error: MSG_DB_UNAVAILABLE })
      }

      let db: DatabaseSync | null = null
      try {
        db = openDatabase(options.databasePath)
        const campaign = campaignId.toLowerCase()
        if (!campaignExists(db, campaign)) {
          return reply.code(404).send({ error: 'Campanha não encontrada.' })
        }
        const result = updateCharacterDataSection(db, {
          sectionId: sectionId.toLowerCase(),
          campaignId: campaign,
          expectedVersion: parsed.expectedVersion,
          patch: parsed.patch,
        })
        if (result.status === 'not_found') {
          return reply.code(404).send({ error: 'Seção não encontrada nesta campanha.' })
        }
        if (result.status === 'folder_not_found') {
          return reply.code(404).send({ error: 'Pasta não encontrada nesta campanha.', code: 'folder_not_found' })
        }
        if (result.status === 'version_conflict') {
          return reply.code(409).send({
            error: 'Esta seção foi alterada em outra operação. Recarregue a seção e tente salvar novamente.',
            currentVersion: result.currentVersion,
          })
        }
        return reply.code(200).send({ section: result.section })
      } catch (error) {
        request.log.error({ err: error }, 'Falha ao atualizar seção de Character Data')
        return reply.code(500).send({ error: MSG_SECTION_UPDATE_ERROR })
      } finally {
        db?.close()
      }
    },
  )

  // Campaign Summary: rotas em módulo próprio, com limite de corpo só para as rotas de Summary.
  registerCampaignSummaryRoutes(app, options.databasePath)
  const narrator = options.narrator ?? defaultNarratorRuntime()
  // COMANDO 079: mensagem do jogador salva pela rota de mensagens também dispara a checagem do resumo (em segundo plano).
  registerNarrativeRoutes(app, options.databasePath, {
    onPlayerMessage: (campaignId) => scheduleAutoSummary(options.databasePath, campaignId, narrator.memory),
  })
  registerGmGuideRoutes(app, options.databasePath)
  registerCharacterDataFolderRoutes(app, options.databasePath)
  registerTabletopRoutes(app, options.databasePath)
  registerTabletopScenarioRoutes(app, options.databasePath, narrator.environment.APPDATA)
  registerLocationSuggestionRoutes(app, options.databasePath, narrator)
  registerNpcCardRoutes(app, options.databasePath, narrator.environment.APPDATA)
  registerCharacterSheetRoutes(app, options.databasePath)
  registerNarrativeTurnRoutes(app, options.databasePath, narrator)
  registerNarratorSettingsRoutes(app, narrator, options.databasePath)
  // IA de imagem: a configuração da narração em produção; no modo simulado de teste (temporário), um binding próprio e o fetch simulado.
  const imageBinding = narrator.settings ?? simulatedImageBinding(narrator.environment)
  const imageFetch = options.imageFetch ?? (simulatedImageEnabled(narrator.environment) ? simulatedImageFetch() : undefined)
  registerImageRoutes(app, { binding: imageBinding, fetchImpl: imageFetch })
  registerGenerationRoutes(app, options.databasePath, narrator.environment.APPDATA, { binding: imageBinding, fetchImpl: imageFetch, generationTimeoutMs: options.imageTimeoutMs })
  registerMemoryRoutes(app, narrator, options.databasePath)
  // PhotoPlayer (COMANDO 078): retratos locais na pasta de configuração do ambiente do narrador (em testes, temporária).
  registerPortraitRoutes(app, options.databasePath, narrator.environment.APPDATA)
  registerNpcPortraitRoutes(app, options.databasePath, narrator.environment.APPDATA)
  registerAssistantRoutes(app, options.databasePath, narrator)
  registerDiceRoutes(app, options.databasePath, new DiceStore(narrator.environment.APPDATA ? join(narrator.environment.APPDATA, 'RealmTabletop', 'dice') : null))
  registerGmGuideFolderRoutes(app, options.databasePath, new GuideFolderStore(narrator.environment.APPDATA ? join(narrator.environment.APPDATA, 'RealmTabletop', 'organization') : null))

  return app
}