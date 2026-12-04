// Configuração e execução da IA de imagem (Fase 5). Acesso somente local, como as rotas do narrador.
// Regras que estas rotas garantem:
// - A chave NUNCA sai do processo nas respostas. Ela é lida do Gerenciador de Credenciais, usada numa chamada e descartada.
// - A IA de imagem usa a MESMA credencial da narração, mas não altera nenhuma preferência da narração.
// - Verificar o modelo (GET de metadados) exige confirmação. Gerar imagem (cobrável) é decidido por quem chama a rota
//   de geração, sempre com confirmação. Nada roda sozinho e nada é repetido automaticamente.
// - O identificador do modelo nunca é trocado em silêncio. Sem identificador salvo, a geração fica indisponível.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { CREDENTIAL_STORE_LABEL, CredentialStoreError, type CredentialStore } from '../narrator/credentialStore.js'
import { credentialTargetFor, readNarratorSettings } from '../narrator/narratorSettings.js'
import { localOnly } from '../narratorSettingsRoutes.js'
import type { SettingsBinding } from '../narrativeTurnRoutes.js'
import {
  DEFAULT_IMAGE_SETTINGS,
  IMAGE_PROVIDERS,
  deriveImageState,
  imageSettingsPathFor,
  readImageSettings,
  validateImageModel,
  writeImageSettings,
  type ImageSettings,
  type ImageProviderKind,
} from './imageSettings.js'
import {
  checkGeminiImageModel,
  generateGeminiImage,
  IMAGE_CODE_MESSAGES,
  type GeminiImageResult,
  type ImageCode,
  type ReferenceImage,
} from './geminiImage.js'

export interface ImageAiOptions {
  binding: SettingsBinding | null
  fetchImpl?: typeof fetch
  generationTimeoutMs?: number
  checkTimeoutMs?: number
}

type NarratorView = { model: string | null; credentialSource: 'none' | 'app' | 'windows-existing'; credentialStored: boolean }

// Dados da narração lidos do arquivo (sem a chave). Ausente ou inválido = sem credencial utilizável.
function narratorView(settingsPath: string): NarratorView {
  const read = readNarratorSettings(settingsPath)
  if (read.status !== 'ok') return { model: null, credentialSource: 'none', credentialStored: false }
  return { model: read.settings.model, credentialSource: read.settings.credentialSource, credentialStored: read.settings.credentialStored }
}

function readSettingsOrDefault(path: string): { settings: ImageSettings; invalid: boolean } {
  const read = readImageSettings(path)
  if (read.status === 'ok') return { settings: read.settings, invalid: false }
  return { settings: { ...DEFAULT_IMAGE_SETTINGS }, invalid: read.status === 'invalid' }
}

// Visão pública: nunca contém a chave. Não lê a credencial.
export function imageSettingsView(binding: SettingsBinding): Record<string, unknown> {
  const imagePath = imageSettingsPathFor(binding.settingsPath)
  const read = readImageSettings(imagePath)
  const settings = read.status === 'ok' ? read.settings : null
  const narrator = narratorView(binding.settingsPath)
  const derived = deriveImageState(read.status === 'invalid' ? null : settings ?? DEFAULT_IMAGE_SETTINGS, narrator.credentialStored, binding.storeSupported)
  return {
    state: derived.state,
    stateMessage: derived.message,
    provider: settings?.provider ?? null,
    model: settings?.model ?? null,
    lastCheck: settings?.lastCheck ?? null,
    lastGeneration: settings?.lastGeneration ?? null,
    availableProviders: [...IMAGE_PROVIDERS],
    // Só para avisar: o modelo de imagem não deve ser o mesmo da narração por engano. Não altera nada.
    narratorModel: narrator.model,
    sameModelAsNarrator: settings?.model !== null && settings?.model !== undefined && settings.model === narrator.model,
    credential: { stored: narrator.credentialStored, source: narrator.credentialSource, storeLabel: CREDENTIAL_STORE_LABEL, sharedWithNarrator: true },
    storeSupported: binding.storeSupported,
  }
}

type Body = Record<string, unknown>
function bodyOf(request: FastifyRequest): Body {
  const body = request.body
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Body) : {}
}

function storeErrorReply(reply: FastifyReply, error: unknown) {
  if (error instanceof CredentialStoreError && (error.code === 'unsupported')) {
    return reply.code(503).send({ error: 'O Gerenciador de Credenciais do Windows não está disponível neste sistema.', code: 'narrator_store_unsupported' })
  }
  if (error instanceof CredentialStoreError && (error.code === 'unavailable' || error.code === 'timeout')) {
    return reply.code(503).send({ error: 'Não foi possível acessar o Gerenciador de Credenciais agora. Tente novamente.', code: 'narrator_store_unavailable' })
  }
  return reply.code(500).send({ error: 'Não foi possível ler a credencial no Gerenciador de Credenciais. Nada foi alterado.', code: 'credential_store_error' })
}

// Lê a chave da narração para UMA ação. Devolve null quando não há chave utilizável. Nunca registra o valor.
async function readSharedKey(binding: SettingsBinding): Promise<{ apiKey: string | null; narrator: NarratorView }> {
  const narrator = narratorView(binding.settingsPath)
  // Provedor de imagem simulado (teste): a chave fictícia do binding de simulação, sem ler o Gerenciador de Credenciais.
  if (binding.simulatedApiKey !== undefined) return { apiKey: binding.simulatedApiKey, narrator }
  const target = credentialTargetFor(narrator.credentialSource)
  if (target === null || !narrator.credentialStored) return { apiKey: null, narrator }
  const apiKey = await binding.store.read(target)
  return { apiKey, narrator }
}

export function registerImageRoutes(app: FastifyInstance, options: ImageAiOptions): void {
  const { binding } = options
  const missing = (reply: FastifyReply) =>
    reply.code(503).send({ error: 'A configuração da IA de imagem não está disponível neste modo de execução.', code: 'image_settings_unavailable' })

  app.get('/image/settings', { preHandler: localOnly }, async (_request, reply) => {
    if (binding === null) return missing(reply)
    return imageSettingsView(binding)
  })

  // Troca o provedor/identificador. Não chama o provedor e não mexe na narração.
  app.put<{ Body: Body }>('/image/settings', { preHandler: localOnly, bodyLimit: 1024 }, async (request, reply) => {
    if (binding === null) return missing(reply)
    const body = bodyOf(request)
    const allowed = ['provider', 'model']
    const unknown = Object.keys(body).find((key) => !allowed.includes(key))
    if (unknown !== undefined) return reply.code(400).send({ error: `Campo desconhecido: ${unknown}.`, code: 'invalid' })
    const imagePath = imageSettingsPathFor(binding.settingsPath)
    const { settings: base, invalid } = readSettingsOrDefault(imagePath)
    if (invalid) return reply.code(409).send({ error: 'O arquivo da IA de imagem está inválido. Corrija ou remova o arquivo antes de salvar.', code: 'image_settings_invalid' })
    const provider = body.provider === undefined ? base.provider : body.provider
    if (provider !== null && !IMAGE_PROVIDERS.includes(provider as ImageProviderKind)) {
      return reply.code(400).send({ error: 'Provedor de imagem desconhecido.', code: 'invalid' })
    }
    let model: string | null = base.model
    if (body.model !== undefined) {
      if (body.model === null) model = null
      else {
        const checked = validateImageModel(body.model)
        if (!checked.ok) return reply.code(400).send({ error: checked.reason, code: 'invalid_model' })
        model = checked.value
      }
    }
    if (provider === null) model = null
    try {
      writeImageSettings(imagePath, { ...base, provider: provider as ImageProviderKind | null, model })
    } catch {
      return reply.code(500).send({ error: 'Não foi possível gravar a configuração da IA de imagem. Nada foi alterado.', code: 'image_settings_error' })
    }
    return imageSettingsView(binding)
  })

  // Verificação do modelo: UMA requisição de metadados, com confirmação. Não gera imagem e não cobra por geração.
  app.post<{ Body: Body }>('/image/check', { preHandler: localOnly, bodyLimit: 1024 }, async (request, reply) => {
    if (binding === null) return missing(reply)
    const body = bodyOf(request)
    if (body.confirm !== true) {
      return reply.code(400).send({ error: 'Confirme a verificação. Ela faz uma requisição ao provedor com a chave da narração.', code: 'confirmation_required' })
    }
    const imagePath = imageSettingsPathFor(binding.settingsPath)
    const { settings: base, invalid } = readSettingsOrDefault(imagePath)
    if (invalid) return reply.code(409).send({ error: 'O arquivo da IA de imagem está inválido.', code: 'image_settings_invalid' })
    if (base.provider !== 'gemini' || base.model === null) {
      return reply.code(409).send({ error: 'Escolha o provedor e o identificador do modelo de imagem antes de verificar.', code: 'image_not_ready' })
    }
    let read: { apiKey: string | null; narrator: NarratorView }
    try {
      read = await readSharedKey(binding)
    } catch (error) {
      return storeErrorReply(reply, error)
    }
    if (read.apiKey === null) {
      return reply.code(409).send({ error: 'Conecte a chave Gemini em Configurações da narração. A IA de imagem usa a mesma chave.', code: 'image_credential_missing' })
    }
    const result = await checkGeminiImageModel({ apiKey: read.apiKey, model: base.model, fetchImpl: options.fetchImpl, timeoutMs: options.checkTimeoutMs })
    read.apiKey = null
    const at = new Date().toISOString()
    try {
      writeImageSettings(imagePath, {
        ...base,
        lastCheck: { at, ok: result.ok, code: result.code, model: base.model, acceptsGenerateContent: result.acceptsGenerateContent },
      })
    } catch {
      return reply.code(500).send({ error: 'A verificação terminou, mas não foi possível registrar o resultado. Nada mais foi alterado.', code: 'image_settings_error' })
    }
    return {
      ok: result.ok,
      code: result.code,
      message: result.message,
      acceptsGenerateContent: result.acceptsGenerateContent,
      displayName: result.displayName,
      outputVerified: false,
      settings: imageSettingsView(binding),
    }
  })
}

export type ImageGenerationOutcome =
  | { status: 'not_ready'; httpStatus: number; code: string; message: string }
  | { status: 'failed'; model: string; code: ImageCode; message: string }
  | { status: 'generated'; model: string; image: Extract<GeminiImageResult, { ok: true }> }

// Uma única geração real, usando a configuração salva e a chave da narração. Registra o resultado (sem chave, sem prompt).
// Quem chama já deve ter a confirmação do usuário. Nunca repete a chamada.
export async function generateWithImageSettings(options: ImageAiOptions & { prompt: string; references?: readonly ReferenceImage[] }): Promise<ImageGenerationOutcome> {
  const { binding } = options
  if (binding === null) return { status: 'not_ready', httpStatus: 503, code: 'image_unavailable', message: 'A geração de imagem não está disponível neste modo de execução.' }
  const imagePath = imageSettingsPathFor(binding.settingsPath)
  const { settings: base, invalid } = readSettingsOrDefault(imagePath)
  if (invalid) return { status: 'not_ready', httpStatus: 409, code: 'image_settings_invalid', message: 'O arquivo da IA de imagem está inválido.' }
  if (base.provider !== 'gemini' || base.model === null) {
    return { status: 'not_ready', httpStatus: 409, code: 'image_not_ready', message: 'Escolha o provedor e o identificador do modelo de imagem antes de gerar.' }
  }
  let read: { apiKey: string | null }
  try {
    read = await readSharedKey(binding)
  } catch {
    return { status: 'not_ready', httpStatus: 503, code: 'narrator_store_unavailable', message: 'Não foi possível acessar o Gerenciador de Credenciais agora. Tente novamente.' }
  }
  if (read.apiKey === null) {
    return { status: 'not_ready', httpStatus: 409, code: 'image_credential_missing', message: 'Conecte a chave Gemini em Configurações da narração. A IA de imagem usa a mesma chave.' }
  }
  const result = await generateGeminiImage({
    apiKey: read.apiKey,
    model: base.model,
    prompt: options.prompt,
    references: options.references,
    fetchImpl: options.fetchImpl,
    timeoutMs: options.generationTimeoutMs,
  })
  read.apiKey = null
  const at = new Date().toISOString()
  const code: ImageCode = result.ok ? 'ok' : result.code
  try {
    writeImageSettings(imagePath, { ...base, lastGeneration: { at, ok: result.ok, code, model: base.model } })
  } catch {
    // O resultado da geração continua valendo; só o registro de diagnóstico falhou.
  }
  if (!result.ok) return { status: 'failed', model: base.model, code: result.code, message: IMAGE_CODE_MESSAGES[result.code] }
  return { status: 'generated', model: base.model, image: result }
}
