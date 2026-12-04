// Disponibilidade do narrador automático (COMANDO 076-S).
//
// Regras:
// - Sem REALM_NARRATOR_PROVIDER, o narrador automático fica NÃO CONFIGURADO. Não existe padrão simulado.
// - Valor desconhecido em REALM_NARRATOR_PROVIDER: CONFIGURAÇÃO INVÁLIDA. Nenhuma substituição pelo simulador.
// - "simulated" só funciona quando o banco é comprovadamente isolado (dentro da pasta temporária do sistema) e não
//   está em nenhuma área protegida de produção. Em banco de produção, ou quando o armazenamento não pode ser
//   verificado, o simulador fica desligado.
// - "gemini" só é usável quando a integração estiver configurada e autorizada. Hoje não está: não há credencial autorizada.
// - Nenhuma falha de conexão é substituída por resposta simulada: quem decide a disponibilidade é esta função,
//   antes de qualquer gravação. O roteamento de turnos chama este módulo no início de cada operação.
import { tmpdir } from 'node:os'
import { canonicalizePath, computeProtection, isInsideFolder } from '../db/writeGuard.js'

export type NarratorSelection = 'none' | 'simulated' | 'gemini' | 'invalid'
export type StorageClass = 'isolated' | 'production' | 'unverified'
export type AvailabilityCode =
  | 'available'
  | 'not_configured'
  | 'configuration_invalid'
  | 'simulator_forbidden_for_production'
  | 'simulator_storage_unverified'
  | 'gemini_disabled'
  | 'gemini_model_missing'
  | 'gemini_key_missing'
  | 'compatible_disabled'
  | 'compatible_incomplete'
  | 'compatible_key_missing'

export interface NarratorAvailability {
  available: boolean
  code: AvailabilityCode
  // Mensagem curta, em português, sem caminhos nem detalhes técnicos.
  message: string
}

export const NARRATOR_PROVIDER_ENV = 'REALM_NARRATOR_PROVIDER'

// Interpretação estrita: só os valores exatos são aceitos. Qualquer outro texto é configuração inválida.
export function parseNarratorSelection(raw: string | undefined): NarratorSelection {
  if (raw === undefined || raw === '') return 'none'
  if (raw === 'simulated') return 'simulated'
  if (raw === 'gemini') return 'gemini'
  return 'invalid'
}

const IS_WINDOWS = process.platform === 'win32'

function keyOf(path: string): string {
  return IS_WINDOWS ? path.toLowerCase() : path
}

// Classifica o armazenamento do banco. Nunca abre o banco e nunca grava nada.
// Áreas protegidas fora da pasta temporária são produção (banco legado do repositório e pastas de dados reais).
// Uma pasta de dados configurada DENTRO da pasta temporária é sandbox de teste (isolado): o armazenamento real nunca
// fica na pasta temporária. Qualquer outro caminho é não verificado.
export function classifyStorage(databasePath: string, env: Readonly<Record<string, string | undefined>> = process.env): StorageClass {
  const target = canonicalizePath(databasePath)
  if (!target.ok) return 'unverified'
  const protection = computeProtection(env)
  if (protection.status !== 'ok') return 'unverified'
  const temp = canonicalizePath(tmpdir())
  if (!temp.ok) return 'unverified'
  const targetKey = keyOf(target.canonical)
  const tempKey = keyOf(temp.canonical)
  for (const root of protection.roots) {
    const rootKey = keyOf(root)
    if (isInsideFolder(rootKey, tempKey)) continue
    if (isInsideFolder(targetKey, rootKey)) return 'production'
  }
  return isInsideFolder(targetKey, tempKey) ? 'isolated' : 'unverified'
}

const AVAILABLE: NarratorAvailability = { available: true, code: 'available', message: '' }

function unavailable(code: Exclude<AvailabilityCode, 'available'>, message: string): NarratorAvailability {
  return { available: false, code, message }
}

export interface AvailabilityInput {
  provider: 'simulated' | 'gemini' | 'compatible' | null
  // Verdadeiro quando REALM_NARRATOR_PROVIDER tem um valor não reconhecido (nenhum provedor foi criado).
  invalidConfiguration: boolean
  storage: StorageClass
  integrationConfigured: boolean
  // Motivo específico da Gemini, vindo das Configurações do Narrador (COMANDO 077). Ausente ou null = sem motivo extra.
  geminiReason?: 'gemini_disabled' | 'gemini_model_missing' | 'gemini_key_missing' | null
  // O mesmo para o serviço no formato OpenAI.
  compatibleReason?: 'compatible_disabled' | 'compatible_incomplete' | 'compatible_key_missing' | null
}

// Decisão pura: não lê disco nem ambiente.
export function decideAvailability(input: AvailabilityInput): NarratorAvailability {
  if (input.provider === null) {
    return input.invalidConfiguration
      ? unavailable('configuration_invalid', 'Configuração do narrador inválida. Nenhuma narração foi iniciada e nada foi gravado.')
      : unavailable('not_configured', 'Narrador não configurado. Nenhuma narração foi iniciada e nada foi gravado.')
  }
  if (input.provider === 'gemini') {
    if (input.geminiReason === 'gemini_disabled') {
      return unavailable('gemini_disabled', 'A narração pela Gemini está desabilitada. Habilite-a em Configurações do Narrador. Nada foi gravado.')
    }
    if (input.geminiReason === 'gemini_model_missing') {
      return unavailable('gemini_model_missing', 'Escolha o modelo da Gemini em Configurações do Narrador. Nada foi gravado.')
    }
    if (input.geminiReason === 'gemini_key_missing') {
      return unavailable('gemini_key_missing', 'Conecte uma chave da Gemini em Configurações do Narrador. Nada foi gravado.')
    }
    return input.integrationConfigured
      ? AVAILABLE
      : unavailable('not_configured', 'Narrador não configurado: a integração real não está configurada ou autorizada. Nenhuma narração foi iniciada e nada foi gravado.')
  }
  if (input.provider === 'compatible') {
    if (input.compatibleReason === 'compatible_disabled') {
      return unavailable('compatible_disabled', 'A narração por IA está desligada. Ligue-a em Configurações do Narrador. Nada foi gravado.')
    }
    if (input.compatibleReason === 'compatible_incomplete') {
      return unavailable('compatible_incomplete', 'Escolha o serviço e o modelo em Configurações do Narrador. Nada foi gravado.')
    }
    if (input.compatibleReason === 'compatible_key_missing') {
      return unavailable('compatible_key_missing', 'Conecte a chave do serviço em Configurações do Narrador. Nada foi gravado.')
    }
    return input.integrationConfigured
      ? AVAILABLE
      : unavailable('not_configured', 'Narrador não configurado: a integração real não está configurada ou autorizada. Nenhuma narração foi iniciada e nada foi gravado.')
  }
  if (input.storage === 'isolated') return AVAILABLE
  if (input.storage === 'production') {
    return unavailable('simulator_forbidden_for_production', 'O narrador simulado não funciona no banco de produção. Nenhuma narração foi iniciada e nada foi gravado.')
  }
  return unavailable('simulator_storage_unverified', 'Não foi possível confirmar que este banco é isolado, então o narrador simulado está desligado. Nada foi gravado.')
}

// Código HTTP de recusa (409) para cada indisponibilidade.
export function availabilityErrorCode(code: AvailabilityCode): string {
  switch (code) {
    case 'not_configured':
      return 'narrator_not_configured'
    case 'configuration_invalid':
      return 'narrator_configuration_invalid'
    case 'simulator_forbidden_for_production':
      return 'narrator_simulator_forbidden'
    case 'simulator_storage_unverified':
      return 'narrator_simulator_storage_unverified'
    case 'gemini_disabled':
      return 'narrator_gemini_disabled'
    case 'gemini_model_missing':
      return 'narrator_model_missing'
    case 'gemini_key_missing':
      return 'narrator_key_missing'
    case 'compatible_disabled':
      return 'narrator_disabled'
    case 'compatible_incomplete':
      return 'narrator_model_missing'
    case 'compatible_key_missing':
      return 'narrator_key_missing'
    case 'available':
      return 'narrator_available'
  }
}
