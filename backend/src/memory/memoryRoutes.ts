// Rotas da memória (COMANDO 079): estado do Auto-Summary, diário, execução manual e preferências.
// Acesso somente local (mesma regra das configurações do narrador). Nenhuma rota chama o provedor sem ação explícita
// do usuário, exceto a checagem automática após uma mensagem salva (memoryCore.ts).
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { campaignExists } from '../db/campaignRepository.js'
import { openDatabase } from '../db/connection.js'
import { isValidCampaignId } from '../campaignInput.js'
import { localOnly } from '../narratorSettingsRoutes.js'
import type { NarratorRuntime } from '../narrativeTurnRoutes.js'
import { autoSummaryStatus, runAutoSummaryForCampaign } from './autoSummary.js'
import { lastAutoUpdateSummary } from './autoUpdate.js'
import {
  hasCulturalControlCharacters,
  hasNameControlCharacters,
  normalizeNomenclature,
  type AutoSummaryPreference,
  type AutoUpdatePreference,
  type MemoryPreferences,
} from './memoryStore.js'

type Body = Record<string, unknown>

function bodyOf(request: FastifyRequest): Body {
  const body = request.body
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Body) : {}
}

// Valida a preferência de Auto-Summary ou Auto-Update enviada pela interface. Retorna a mensagem de erro ou null.
function preferenceErrorOf(value: Body, focusKey: 'stylePreference' | 'focus'): string | null {
  if (typeof value.enabled !== 'boolean') return 'Informe se a atualização está ligada (true ou false).'
  const text = value[focusKey]
  if (typeof text !== 'string') return 'O texto de preferência deve ser texto.'
  return null
}

// Valida as Nomenclaturas. Sem limites de tamanho ou de quantidade (decisão do usuário): só validações técnicas,
// tipo e caracteres de controle. Nomes entram no prompt do narrador, então cada nome é uma linha limpa.
function nomenclatureErrorOf(value: Body): string | null {
  if (typeof value.enabled !== 'boolean') return 'Informe se as Nomenclaturas estão ligadas (true ou false).'
  if (typeof value.cultural !== 'string') return 'As regras culturais devem ser texto.'
  if (hasCulturalControlCharacters(value.cultural)) return 'As regras culturais não podem conter caracteres de controle.'
  for (const key of ['bannedNames', 'canonicalNames']) {
    const list = value[key]
    if (!Array.isArray(list) || list.some((item) => typeof item !== 'string')) return `A lista ${key} deve conter apenas textos.`
    if (list.some((item) => hasNameControlCharacters(item as string))) return `A lista ${key} tem nomes com quebra de linha ou caractere de controle. Um nome por linha.`
  }
  return null
}

export function registerMemoryRoutes(app: FastifyInstance, runtime: NarratorRuntime, databasePath: string): void {
  const store = () => runtime.memory.store
  const open = () => openDatabase(databasePath)

  app.get<{ Params: { campaignId: string } }>('/campaigns/:campaignId/memory/status', async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
    const db = open()
    try {
      if (!campaignExists(db, campaignId.toLowerCase())) return reply.code(404).send({ error: 'Campanha não encontrada.' })
      return {
        ...autoSummaryStatus(db, campaignId.toLowerCase(), store()),
        providerAvailable: runtime.memory.summaryProvider() !== null,
        autoUpdateAvailable: runtime.memory.updateProvider() !== null,
        lastAutoUpdate: lastAutoUpdateSummary(store(), campaignId.toLowerCase()),
      }
    } finally {
      db.close()
    }
  })

  // Diário: consolidações, falhas, limites e conflitos. Sem nenhum texto de narração.
  app.get<{ Params: { campaignId: string } }>('/campaigns/:campaignId/memory/journal', async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
    return { entries: store().readJournal(campaignId.toLowerCase()) }
  })

  // Execução manual (repetir uma consolidação que falhou). O mesmo bloco não é consolidado duas vezes.
  app.post<{ Params: { campaignId: string } }>('/campaigns/:campaignId/memory/auto-summary/run', { preHandler: localOnly }, async (request, reply) => {
    const { campaignId } = request.params
    if (!isValidCampaignId(campaignId)) return reply.code(400).send({ error: 'Identificador de campanha inválido.' })
    const results = await runAutoSummaryForCampaign(campaignId.toLowerCase(), open, { store: store(), provider: runtime.memory.summaryProvider() })
    return { results }
  })

  app.get('/memory/preferences', { preHandler: localOnly }, async () => store().readPreferences())

  // Atualiza uma seção de preferências: section = "autoSummary" (padrão), "autoUpdate" ou "nomenclature".
  // Auto-Summary e Auto-Update podem herdar a global (scope "campaign" com inherit). Nomenclaturas são sempre por campanha.
  // Desligar exige escolha explícita (enabled=false); preferência vazia mantém o padrão ligado.
  // Limite de corpo técnico (proteção contra payload gigante), não limite de conteúdo criativo.
  app.put('/memory/preferences', { preHandler: localOnly, bodyLimit: 1024 * 1024 }, async (request, reply) => {
    const body = bodyOf(request)
    const section = body.section === undefined ? 'autoSummary' : body.section
    if (section !== 'autoSummary' && section !== 'autoUpdate' && section !== 'nomenclature') {
      return reply.code(400).send({ error: 'Seção de preferência inválida.' })
    }
    const error = section === 'nomenclature' ? nomenclatureErrorOf(body) : preferenceErrorOf(body, section === 'autoSummary' ? 'stylePreference' : 'focus')
    if (error !== null) return reply.code(400).send({ error })
    const current: MemoryPreferences = store().readPreferences()
    const valueFor = (): AutoSummaryPreference | AutoUpdatePreference | ReturnType<typeof normalizeNomenclature> => {
      if (section === 'nomenclature') return normalizeNomenclature(body)
      if (section === 'autoSummary') return { enabled: body.enabled as boolean, stylePreference: (body.stylePreference as string).trim() }
      return { enabled: body.enabled as boolean, focus: (body.focus as string).trim() }
    }
    const next = valueFor()
    if (body.scope === 'global') {
      if (section === 'nomenclature') return reply.code(400).send({ error: 'Nomenclaturas são configuradas por campanha.' })
      if (section === 'autoSummary') current.global.autoSummary = next as AutoSummaryPreference
      else current.global.autoUpdate = next as AutoUpdatePreference
    } else if (body.scope === 'campaign' && typeof body.campaignId === 'string' && isValidCampaignId(body.campaignId)) {
      const id = body.campaignId.toLowerCase()
      const previous = current.campaigns[id]
      const inherit = body.inherit === true
      const base = previous ?? { inherit: true, autoSummary: current.global.autoSummary, autoUpdate: current.global.autoUpdate, nomenclature: normalizeNomenclature({}) }
      current.campaigns[id] = {
        ...base,
        inherit: section === 'nomenclature' ? base.inherit : inherit,
        autoSummary: section === 'autoSummary' ? (next as AutoSummaryPreference) : base.autoSummary,
        autoUpdate: section === 'autoUpdate' ? (next as AutoUpdatePreference) : base.autoUpdate,
        nomenclature: section === 'nomenclature' ? (next as ReturnType<typeof normalizeNomenclature>) : base.nomenclature,
      }
    } else {
      return reply.code(400).send({ error: 'Escolha o escopo: "global" ou "campaign" com o identificador da campanha.' })
    }
    store().writePreferences(current)
    return store().readPreferences()
  })
}
