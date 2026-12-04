// Estado puro das Configurações do Narrador (COMANDO 077). Sem React e sem rede. A validação aqui espelha a do servidor,
// que continua sendo a autoridade: a interface só antecipa erros óbvios.
import type { CredentialSourceKind, NarratorSettingsState, NarratorSettingsView } from '../api/narratorSettingsApi'

export const MODEL_MAX_LENGTH = 64
export const API_KEY_MIN_LENGTH = 20
export const API_KEY_MAX_LENGTH = 200
const MODEL_PATTERN = /^[a-z0-9][a-z0-9.-]{1,63}$/
const API_KEY_PATTERN = /^[A-Za-z0-9_-]+$/

export const TEST_CONFIRMATION_TEXT =
  'Esta ação fará uma requisição real à API Gemini. Ela pode consumir cota ou gerar custo. Será enviada uma mensagem neutra, sem dados de campanha, somente uma vez. Nenhuma nova tentativa será feita automaticamente.'

export const USE_EXISTING_CONFIRMATION_TEXT =
  'O Realm Tabletop vai verificar a credencial existente no Gerenciador de Credenciais do Windows e registrá-la como sua chave. Ela não será exibida nem copiada. O valor só é lido quando você enviar uma ação com a narração pela Gemini ligada ou fizer o teste de conexão.'

export const REMOVE_CONFIRMATION_TEXT =
  'Remove a chave guardada pelo aplicativo e desliga a narração pela Gemini. A credencial existente do Windows, se houver, não é apagada.'

export function stateTitle(state: NarratorSettingsState | 'loading'): string {
  switch (state) {
    case 'loading':
      return 'Carregando'
    case 'not_configured':
      return 'Não configurado'
    case 'key_unverified':
      return 'Chave não verificada'
    case 'ready':
      return 'Pronto'
    case 'error':
      return 'Erro no último teste'
    case 'unavailable':
      return 'Indisponível neste sistema'
    case 'invalid':
      return 'Configuração inválida'
  }
}

export function stateTone(state: NarratorSettingsState | 'loading'): 'neutral' | 'warning' | 'ok' | 'error' {
  if (state === 'ready') return 'ok'
  if (state === 'error' || state === 'invalid' || state === 'unavailable') return 'error'
  if (state === 'key_unverified') return 'warning'
  return 'neutral'
}

export function credentialSourceLabel(source: CredentialSourceKind): string {
  if (source === 'app') return 'Chave guardada pelo aplicativo no Gerenciador de Credenciais do Windows'
  if (source === 'windows-existing') return 'Credencial Windows existente (RealmTabletop/GeminiAPI), usada com a sua autorização'
  return 'Nenhuma chave conectada'
}

// A narração pela Gemini só pode ser ligada com provedor, modelo e chave registrados.
export function canEnableNarration(view: NarratorSettingsView): boolean {
  return view.provider === 'gemini' && view.model !== null && view.credential.stored
}

export function validateModelInput(raw: string): string | null {
  const value = raw.trim()
  if (value.length === 0) return 'Informe o identificador do modelo.'
  if (value.toLowerCase().startsWith('models/')) return 'Informe só o identificador, sem o prefixo "models/".'
  if (value.length > MODEL_MAX_LENGTH || !MODEL_PATTERN.test(value)) {
    return 'Use apenas letras minúsculas, números, ponto e hífen, como aparece na lista de modelos da Google AI Studio.'
  }
  return null
}

export function validateApiKeyInput(raw: string): string | null {
  const value = raw.trim()
  if (value.length === 0) return null // campo vazio: nada a validar ainda
  if (value.length < API_KEY_MIN_LENGTH || value.length > API_KEY_MAX_LENGTH || !API_KEY_PATTERN.test(value)) {
    return 'O formato da chave não é válido. Copie a chave inteira, sem espaços.'
  }
  return null
}

// Mensagens compreensíveis para os códigos de erro das rotas de configuração. Nunca exibe texto técnico do provedor.
export function settingsErrorMessage(code: string | null, fallback: string): string {
  switch (code) {
    case 'credential_replace_confirmation_required':
      return 'Já existe uma chave guardada. Marque a confirmação de substituição para trocá-la.'
    case 'credential_not_found':
      return 'Não encontrei a credencial existente no Gerenciador de Credenciais do Windows.'
    case 'narrator_settings_incomplete':
      return 'Para ligar a narração, escolha o modelo e conecte uma chave primeiro. Nenhuma narração foi iniciada.'
    case 'narrator_test_not_ready':
      return 'Escolha o modelo e conecte uma chave antes de testar a conexão.'
    case 'credential_missing':
      return 'A chave não está mais no Gerenciador de Credenciais. Conecte a chave novamente.'
    case 'invalid_key_format':
      return 'O formato da chave não é válido. Copie a chave inteira, sem espaços.'
    case 'invalid_model':
      return fallback
    case 'narrator_store_unsupported':
      return 'O Gerenciador de Credenciais do Windows não está disponível neste sistema.'
    case 'narrator_store_unavailable':
      return 'Não foi possível acessar o Gerenciador de Credenciais agora. Tente novamente.'
    case 'network':
      return fallback
    default:
      return fallback
  }
}

// Resumo do que impede a narração pela Gemini, em ordem de prioridade. null quando a narração pode acontecer.
export function narrationBlocker(view: NarratorSettingsView): string | null {
  if (view.provider !== 'gemini') return 'Escolha Google Gemini como provedor.'
  if (view.model === null) return 'Escolha o modelo da Gemini.'
  if (!view.credential.stored) return 'Conecte uma chave da Gemini.'
  if (!view.geminiEnabled) return 'A narração pela Gemini está desligada.'
  return null
}
