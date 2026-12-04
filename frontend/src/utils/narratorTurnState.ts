// Estado puro do ciclo narrativo na interface (COMANDO 076). Sem React e sem HTTP.
import type { NarratorStatus, TurnView } from '../api/narratorApi'

// Identificador da requisição do cliente: repetir o envio com o mesmo valor não cria nova ação no servidor.
export function newClientRequestId(random: () => string = defaultRandom): string {
  return `req-${random()}`
}

function defaultRandom(): string {
  const cryptoApi = globalThis.crypto
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID().replace(/-/g, '')
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`
}

// Pode ser repetida por ação explícita do jogador (falha recuperável e dentro do limite de tentativas).
export function canRetryTurn(turn: TurnView | null): boolean {
  return turn !== null && turn.status === 'failed' && turn.retryable && turn.attempts < turn.maxAttempts
}

// Turno que ainda aguarda o narrador (ou que ficou sem execução).
export function isTurnPending(turn: TurnView | null): boolean {
  return turn !== null && turn.status === 'pending'
}

// Só o servidor decide a disponibilidade (COMANDO 076-S). A interface apenas mostra o estado e bloqueia o envio automático.
export function isNarratorReady(status: NarratorStatus | null): boolean {
  return status !== null && status.availability.available
}

// Rótulo curto do narrador. Quando não está disponível, diz o estado real (por exemplo, "Narrador não configurado").
export function narratorModeShortLabel(status: NarratorStatus | null): string {
  if (status === null) return 'Verificando o narrador'
  if (status.availability.available) {
    return status.provider.kind === 'simulated' ? 'Narrador simulado (teste)' : 'Narrador: integração real'
  }
  switch (status.availability.code) {
    case 'not_configured':
      return 'Narrador não configurado'
    case 'configuration_invalid':
      return 'Configuração do narrador inválida'
    case 'simulator_forbidden_for_production':
      return 'Narrador simulado indisponível neste banco'
    case 'simulator_storage_unverified':
      return 'Narrador indisponível: banco não verificado'
    default:
      return 'Narrador indisponível'
  }
}

// Texto explicativo do estado do narrador.
export function narratorModeText(status: NarratorStatus | null): string {
  if (status === null) return 'Verificando o narrador...'
  if (status.availability.available) {
    return status.provider.kind === 'simulated'
      ? 'Narrador simulado (teste): as respostas são geradas localmente, sem IA.'
      : 'Integração real com o narrador configurada.'
  }
  return status.availability.message
}

// Motivo para não enviar uma ação como turno automático. null quando o envio automático pode seguir.
// Em qualquer motivo, o registro manual continua disponível por escolha explícita (outro tipo ou o papel de narrador).
export function actionBlockReason(status: NarratorStatus | null): string | null {
  if (status === null) return 'Verificando o narrador antes de enviar a ação.'
  if (status.availability.available) return null
  return `${status.availability.message} Para registrar esta mensagem sem narração, escolha outro tipo (por exemplo, Diálogo) ou o papel Narrador (modo manual de teste).`
}

export function turnStatusText(turn: TurnView | null): string | null {
  if (turn === null) return null
  if (turn.status === 'pending') return 'O narrador está respondendo. Sua ação já foi guardada.'
  if (turn.status === 'failed') return turn.errorMessage ?? 'A rodada falhou. Sua ação foi guardada.'
  return null
}
