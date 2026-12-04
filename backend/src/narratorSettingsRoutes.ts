// Rotas das Configurações do Narrador (COMANDO 077). Acesso somente local (127.0.0.1), com validação de origem.
// Regras que estas rotas garantem:
// - A chave só entra por POST /narrator/credential e sai do processo apenas para o Gerenciador de Credenciais.
// - Nenhuma resposta contém a chave. Nenhuma rota grava a chave em arquivo, config.json ou banco.
// - Ler presença e usar a credencial histórica exigem ação explícita (confirm: true ou verificação pedida pelo usuário).
// - Trocar ou remover uma chave exige confirmação específica. A credencial histórica nunca é criada, alterada ou apagada.
// - O teste de conexão faz UMA requisição real, somente com confirm: true, sem retentativa, com mensagem neutra.
// - Nenhuma rota inicia narração. Salvar configuração não chama o provedor.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { CREDENTIAL_STORE_LABEL, CredentialStoreError, APP_CREDENTIAL_TARGET, HISTORICAL_CREDENTIAL_TARGET } from './narrator/credentialStore.js'
import {
  DEFAULT_NARRATOR_SETTINGS,
  credentialTargetFor,
  deriveSettingsState,
  readNarratorSettings,
  THINKING_LEVELS,
  validateModelId,
  type ThinkingLevel,
  writeNarratorSettings,
  type NarratorSettings,
} from './narrator/narratorSettings.js'
import { listGeminiModels, testGeminiConnection, type GeminiModelInfo } from './narrator/geminiAdapter.js'
import { narratorAvailabilityFor, refreshGeminiFromSettings, type NarratorRuntime } from './narrativeTurnRoutes.js'

// Última lista de modelos carregada por ação do usuário (memória do processo; some ao reiniciar). COMANDO 078.
type ModelCatalog = { models: GeminiModelInfo[]; loadedAt: string; ignored: number }
const modelCatalogs = new Map<string, ModelCatalog>()

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])
const API_KEY_PATTERN = /^[A-Za-z0-9_-]+$/
const MIN_KEY_LENGTH = 20
const MAX_KEY_LENGTH = 200

function hostnameOf(hostHeader: string): string {
  if (hostHeader.startsWith('[')) return hostHeader.slice(0, hostHeader.indexOf(']') + 1).toLowerCase()
  return hostHeader.split(':')[0].toLowerCase()
}

// Só aceita requisições cujo Host e cuja Origin (se houver) sejam locais. Protege contra acesso de outras origens.
export function isLocalRequest(request: FastifyRequest): boolean {
  const host = request.headers.host
  if (typeof host !== 'string' || !LOCAL_HOSTS.has(hostnameOf(host))) return false
  const origin = request.headers.origin
  if (origin === undefined) return true
  if (typeof origin !== 'string') return false
  try {
    return LOCAL_HOSTS.has(new URL(origin).hostname.toLowerCase())
  } catch {
    return false
  }
}

export async function localOnly(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> {
  if (isLocalRequest(request)) return undefined
  return reply.code(403).send({ error: 'Acesso permitido somente pela própria aplicação local.' })
}

type Body = Record<string, unknown>

function bodyOf(request: FastifyRequest): Body {
  const body = request.body
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Body) : {}
}

function onlyKeys(body: Body, allowed: string[]): string | null {
  for (const key of Object.keys(body)) if (!allowed.includes(key)) return key
  return null
}

// Erros de armazenamento: mensagem genérica, sem detalhes do PowerShell nem do sistema.
function storeErrorReply(reply: FastifyReply, error: unknown) {
  if (error instanceof CredentialStoreError) {
    if (error.code === 'unsupported') return reply.code(503).send({ error: 'O Gerenciador de Credenciais do Windows não está disponível neste sistema.', code: 'narrator_store_unsupported' })
    if (error.code === 'unavailable' || error.code === 'timeout') {
      return reply.code(503).send({ error: 'Não foi possível acessar o Gerenciador de Credenciais agora. Tente novamente.', code: 'narrator_store_unavailable' })
    }
    if (error.code === 'invalid_secret') return reply.code(400).send({ error: 'O valor da chave tem tamanho inválido.', code: 'invalid_key_format' })
    return reply.code(500).send({ error: 'Não foi possível concluir a operação no Gerenciador de Credenciais. Nada foi alterado na configuração.', code: 'credential_store_error' })
  }
  return reply.code(500).send({ error: 'Erro interno nas configurações do narrador. Nada foi alterado.', code: 'narrator_settings_error' })
}

// Gravação com mensagem genérica: nenhum caminho ou detalhe do sistema chega ao cliente.
function persistOrFail(reply: FastifyReply, path: string, next: NarratorSettings): boolean {
  try {
    writeNarratorSettings(path, next)
    return true
  } catch {
    void reply.code(500).send({ error: 'Não foi possível gravar as configurações do narrador. Nada foi alterado.', code: 'narrator_settings_error' })
    return false
  }
}

function currentSettings(path: string): { settings: NarratorSettings; invalid: boolean } {
  const read = readNarratorSettings(path)
  if (read.status === 'ok') return { settings: read.settings, invalid: false }
  return { settings: { ...DEFAULT_NARRATOR_SETTINGS }, invalid: read.status === 'invalid' }
}

export function registerNarratorSettingsRoutes(app: FastifyInstance, runtime: NarratorRuntime, databasePath: string): void {
  const binding = () => runtime.settings

  // Visão pública: nunca contém a chave. Não lê a credencial: só o arquivo de preferências e a disponibilidade.
  const view = (settingsPath: string, storeSupported: boolean) => {
    const read = readNarratorSettings(settingsPath)
    const settings = read.status === 'ok' ? read.settings : null
    const derived = deriveSettingsState(read.status === 'invalid' ? null : settings ?? DEFAULT_NARRATOR_SETTINGS, storeSupported)
    refreshGeminiFromSettings(runtime)
    return {
      state: derived.state,
      stateMessage: derived.message,
      provider: settings?.provider ?? null,
      geminiEnabled: settings?.geminiEnabled ?? false,
      model: settings?.model ?? null,
      thinkingLevel: settings?.thinkingLevel ?? 'default',
      credential: {
        source: settings?.credentialSource ?? 'none',
        stored: settings?.credentialStored ?? false,
        storeLabel: CREDENTIAL_STORE_LABEL,
      },
      lastTest: settings?.lastTest ?? null,
      legacyEnvIgnored: runtime.legacyEnvIgnored,
      storeSupported,
      availability: narratorAvailabilityFor(runtime, databasePath),
    }
  }

  const missingBinding = (reply: FastifyReply) =>
    reply.code(503).send({ error: 'As configurações do narrador não estão disponíveis neste modo de execução.', code: 'narrator_settings_unavailable' })

  app.get('/narrator/settings', { preHandler: localOnly }, async (_request, reply) => {
    const b = binding()
    if (b === null) return missingBinding(reply)
    return view(b.settingsPath, b.storeSupported)
  })

  app.put<{ Body: Body }>('/narrator/settings', { preHandler: localOnly, bodyLimit: 2048 }, async (request, reply) => {
    const b = binding()
    if (b === null) return missingBinding(reply)
    const body = bodyOf(request)
    const extra = onlyKeys(body, ['provider', 'model', 'geminiEnabled', 'thinkingLevel'])
    if (extra !== null) return reply.code(400).send({ error: 'Campo não permitido nas configurações do narrador.', code: 'invalid_settings' })
    const { settings: base } = currentSettings(b.settingsPath)
    const next: NarratorSettings = { ...base }
    if ('provider' in body) {
      if (body.provider !== null && body.provider !== 'gemini') return reply.code(400).send({ error: 'Escolha Google Gemini ou nenhum provedor.', code: 'invalid_settings' })
      next.provider = body.provider as 'gemini' | null
      if (next.provider === null) next.geminiEnabled = false
    }
    if ('model' in body) {
      if (body.model === null) {
        next.model = null
        next.geminiEnabled = false
      } else {
        const checked = validateModelId(body.model)
        if (!checked.ok) return reply.code(400).send({ error: checked.reason, code: 'invalid_model' })
        if (checked.value !== base.model) next.lastTest = null
        next.model = checked.value
      }
    }
    if ('thinkingLevel' in body) {
      if (typeof body.thinkingLevel !== 'string' || !(THINKING_LEVELS as readonly string[]).includes(body.thinkingLevel)) {
        return reply.code(400).send({ error: 'Nível de raciocínio inválido. Use padrão do modelo, baixo, médio ou alto.', code: 'invalid_settings' })
      }
      next.thinkingLevel = body.thinkingLevel as ThinkingLevel
    }
    if ('geminiEnabled' in body) {
      if (typeof body.geminiEnabled !== 'boolean') return reply.code(400).send({ error: 'Valor de habilitação inválido.', code: 'invalid_settings' })
      if (body.geminiEnabled === true && (next.provider !== 'gemini' || next.model === null || !next.credentialStored)) {
        return reply.code(409).send({
          error: 'Para habilitar a narração pela Gemini, escolha o modelo e conecte uma chave primeiro. Nenhuma narração foi iniciada.',
          code: 'narrator_settings_incomplete',
        })
      }
      next.geminiEnabled = body.geminiEnabled
    }
    try {
      writeNarratorSettings(b.settingsPath, next)
    } catch {
      return reply.code(500).send({ error: 'Não foi possível gravar as configurações do narrador. Nada foi alterado.', code: 'narrator_settings_error' })
    }
    return view(b.settingsPath, b.storeSupported)
  })

  // Grava a chave digitada pelo usuário no Gerenciador de Credenciais. A resposta não traz o valor.
  app.post<{ Body: Body }>('/narrator/credential', { preHandler: localOnly, bodyLimit: 4096 }, async (request, reply) => {
    const b = binding()
    if (b === null) return missingBinding(reply)
    if (!b.storeSupported) return storeErrorReply(reply, new CredentialStoreError('unsupported', ''))
    const body = bodyOf(request)
    const extra = onlyKeys(body, ['apiKey', 'replace'])
    if (extra !== null) return reply.code(400).send({ error: 'Campo não permitido.', code: 'invalid_settings' })
    const raw = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
    if (raw.length < MIN_KEY_LENGTH || raw.length > MAX_KEY_LENGTH || !API_KEY_PATTERN.test(raw)) {
      return reply.code(400).send({ error: 'O formato da chave não é válido. Copie a chave inteira, sem espaços.', code: 'invalid_key_format' })
    }
    if (body.replace !== undefined && typeof body.replace !== 'boolean') return reply.code(400).send({ error: 'Confirmação inválida.', code: 'invalid_settings' })
    try {
      const present = (await b.store.presence(APP_CREDENTIAL_TARGET)) === 'present'
      if (present && body.replace !== true) {
        return reply.code(409).send({
          error: 'Já existe uma chave guardada pelo aplicativo. Confirme a substituição para trocá-la.',
          code: 'credential_replace_confirmation_required',
        })
      }
      await b.store.write(APP_CREDENTIAL_TARGET, raw)
    } catch (error) {
      return storeErrorReply(reply, error)
    }
    const { settings: base } = currentSettings(b.settingsPath)
    const next: NarratorSettings = { ...base, credentialSource: 'app', credentialStored: true, lastTest: null }
    if (!persistOrFail(reply, b.settingsPath, next)) return reply
    return view(b.settingsPath, b.storeSupported)
  })

  // Usa a credencial Windows já existente (RealmTabletop/GeminiAPI). Somente com ação explícita; apenas registra a referência.
  app.post<{ Body: Body }>('/narrator/credential/use-existing', { preHandler: localOnly, bodyLimit: 1024 }, async (request, reply) => {
    const b = binding()
    if (b === null) return missingBinding(reply)
    if (!b.storeSupported) return storeErrorReply(reply, new CredentialStoreError('unsupported', ''))
    const body = bodyOf(request)
    if (body.confirm !== true) return reply.code(400).send({ error: 'Confirme o uso da credencial existente para continuar.', code: 'confirmation_required' })
    try {
      const presence = await b.store.presence(HISTORICAL_CREDENTIAL_TARGET)
      if (presence !== 'present') {
        return reply.code(404).send({ error: 'Não encontrei a credencial existente no Gerenciador de Credenciais.', code: 'credential_not_found' })
      }
    } catch (error) {
      return storeErrorReply(reply, error)
    }
    const { settings: base } = currentSettings(b.settingsPath)
    if (!persistOrFail(reply, b.settingsPath, { ...base, credentialSource: 'windows-existing', credentialStored: true, lastTest: null })) return reply
    return view(b.settingsPath, b.storeSupported)
  })

  // Verificação explícita da chave já registrada: confere a presença (sem ler o valor) e corrige o registro se ela sumiu.
  app.post('/narrator/credential/verify', { preHandler: localOnly }, async (_request, reply) => {
    const b = binding()
    if (b === null) return missingBinding(reply)
    if (!b.storeSupported) return storeErrorReply(reply, new CredentialStoreError('unsupported', ''))
    const { settings: base } = currentSettings(b.settingsPath)
    const target = credentialTargetFor(base.credentialSource)
    if (target === null || !base.credentialStored) {
      return reply.code(409).send({ error: 'Nenhuma chave está conectada para verificar.', code: 'credential_not_connected' })
    }
    try {
      const presence = await b.store.presence(target)
      if (presence === 'absent') {
        writeNarratorSettings(b.settingsPath, { ...base, credentialSource: 'none', credentialStored: false, geminiEnabled: false, lastTest: null })
      }
    } catch (error) {
      return storeErrorReply(reply, error)
    }
    return view(b.settingsPath, b.storeSupported)
  })

  // Remove a chave guardada pelo aplicativo, ou apenas desvincula a credencial existente (nunca apaga a histórica).
  app.delete<{ Body: Body }>('/narrator/credential', { preHandler: localOnly, bodyLimit: 1024 }, async (request, reply) => {
    const b = binding()
    if (b === null) return missingBinding(reply)
    const body = bodyOf(request)
    if (body.confirm !== true) return reply.code(400).send({ error: 'Confirme a remoção para continuar.', code: 'confirmation_required' })
    const { settings: base } = currentSettings(b.settingsPath)
    if (base.credentialSource === 'app' && b.storeSupported) {
      try {
        await b.store.remove(APP_CREDENTIAL_TARGET)
      } catch (error) {
        return storeErrorReply(reply, error)
      }
    }
    if (!persistOrFail(reply, b.settingsPath, { ...base, credentialSource: 'none', credentialStored: false, geminiEnabled: false, lastTest: null })) return reply
    return view(b.settingsPath, b.storeSupported)
  })

  // Teste de conexão: uma única requisição, somente com confirmação explícita. Não grava texto nenhum como narrativa.
  app.post<{ Body: Body }>('/narrator/test-connection', { preHandler: localOnly, bodyLimit: 1024 }, async (request, reply) => {
    const b = binding()
    if (b === null) return missingBinding(reply)
    const body = bodyOf(request)
    if (body.confirm !== true) return reply.code(400).send({ error: 'Confirme o teste para continuar. O teste faz uma requisição real ao provedor.', code: 'confirmation_required' })
    const { settings: base } = currentSettings(b.settingsPath)
    const target = credentialTargetFor(base.credentialSource)
    if (base.provider !== 'gemini' || base.model === null || target === null || !base.credentialStored) {
      return reply.code(409).send({ error: 'Escolha o modelo e conecte uma chave antes de testar a conexão.', code: 'narrator_test_not_ready' })
    }
    let apiKey: string | null
    try {
      apiKey = await b.store.read(target)
    } catch (error) {
      return storeErrorReply(reply, error)
    }
    if (apiKey === null) {
      if (!persistOrFail(reply, b.settingsPath, { ...base, credentialSource: 'none', credentialStored: false, geminiEnabled: false, lastTest: null })) return reply
      return reply.code(409).send({ error: 'A chave não está mais no Gerenciador de Credenciais. Conecte a chave novamente.', code: 'credential_missing' })
    }
    const result = await testGeminiConnection({ model: base.model, apiKey, timeoutMs: b.testTimeoutMs })
    apiKey = null
    if (!persistOrFail(reply, b.settingsPath, { ...base, lastTest: { at: new Date().toISOString(), ok: result.ok, code: result.code } })) return reply
    return { ok: result.ok, code: result.code, message: result.message, settings: view(b.settingsPath, b.storeSupported) }
  })

  // Lista de modelos (COMANDO 078). Carregar exige confirmação: lê a chave e faz UMA requisição de listagem
  // (GET /v1beta/models), sem gerar texto. Nada muda nas preferências: o modelo só muda quando o usuário salva um.
  // A última lista fica só na memória do servidor, para reabrir a janela sem nova requisição.
  app.get('/narrator/models', { preHandler: localOnly }, async (_request, reply) => {
    const b = binding()
    if (b === null) return missingBinding(reply)
    return modelCatalogs.get(b.settingsPath) ?? { models: [], loadedAt: null, ignored: 0 }
  })

  app.post<{ Body: Body }>('/narrator/models', { preHandler: localOnly, bodyLimit: 1024 }, async (request, reply) => {
    const b = binding()
    if (b === null) return missingBinding(reply)
    const body = bodyOf(request)
    if (body.confirm !== true) return reply.code(400).send({ error: 'Confirme para carregar a lista. Ela faz uma requisição ao provedor com a sua chave.', code: 'confirmation_required' })
    const { settings: base } = currentSettings(b.settingsPath)
    const target = credentialTargetFor(base.credentialSource)
    if (base.provider !== 'gemini' || target === null || !base.credentialStored) {
      return reply.code(409).send({ error: 'Escolha a Gemini e conecte uma chave antes de carregar os modelos.', code: 'narrator_models_not_ready' })
    }
    let apiKey: string | null
    try {
      apiKey = await b.store.read(target)
    } catch (error) {
      return storeErrorReply(reply, error)
    }
    if (apiKey === null) return reply.code(409).send({ error: 'A chave não está mais no Gerenciador de Credenciais. Conecte a chave novamente.', code: 'credential_missing' })
    const result = await listGeminiModels({ apiKey, timeoutMs: b.testTimeoutMs })
    apiKey = null
    if (!result.ok) return reply.code(502).send({ error: result.message, code: `models_${result.code}` })
    const catalog: ModelCatalog = { models: result.models, loadedAt: new Date().toISOString(), ignored: result.ignored }
    modelCatalogs.set(b.settingsPath, catalog)
    return catalog
  })
}
