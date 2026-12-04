// Narrador simulado determinístico (COMANDO 076). Não é IA: produz uma narração previsível a partir da ação e do
// histórico, para testar o ciclo sem nenhuma chamada externa. Sempre se identifica como simulado.
import { failure, type NarratorOutcome, type NarratorProvider, type NarratorRequest } from './provider.js'

export const SIMULATED_NARRATOR_LABEL = 'Narrador simulado (teste)'

export type SimulatedStep = 'ok' | 'error' | 'empty' | 'timeout' | 'slow' | 'invalid' | 'html'

export interface RecordedRequest {
  campaignId: string
  turnId: string
  roundNumber: number
  systemText: string
  userText: string
  actionText: string
  previousNarration: string | null
}

const PHRASES = [
  'A cena responde com um silêncio tenso, e cada presença observa o que você fez.',
  'O ambiente muda de forma sutil, como se a história tivesse notado a sua escolha.',
  'Um som distante ecoa, e a cena segue com novas consequências a serem descobertas.',
  'Os personagens trocam olhares, e o peso da decisão fica claro para todos.',
]

function excerpt(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

// Hash simples e estável (djb2), para escolher a frase sem aleatoriedade.
function stableIndex(text: string, modulo: number): number {
  let hash = 5381
  for (const char of text) hash = ((hash << 5) + hash + char.codePointAt(0)!) | 0
  return Math.abs(hash) % modulo
}

// A ação declarada entra inteira (até 2000 caracteres, o mesmo limite do excerto de local). Um corte menor fazia a
// detecção e a proposta de local receberem uma cena incompleta, sem que o teste percebesse.
const DECLARED_ACTION_MAX = 2000

export function buildSimulatedNarration(request: Pick<NarratorRequest, 'roundNumber' | 'actionText' | 'previousNarration'>): string {
  const lines = [
    `Narração simulada, rodada ${request.roundNumber}.`,
    `Você declarou: “${excerpt(request.actionText, DECLARED_ACTION_MAX)}”.`,
    request.previousNarration !== null
      ? `Retomando a cena anterior: “${excerpt(request.previousNarration, 160)}”.`
      : 'Esta é a primeira rodada desta história.',
    PHRASES[stableIndex(request.actionText, PHRASES.length)],
  ]
  return lines.join('\n\n')
}

// Roteiro de falhas para testes: cada chamada consome o próximo passo; ao acabar, responde normalmente.
export class SimulatedNarratorProvider implements NarratorProvider {
  readonly kind = 'simulated' as const
  readonly label = SIMULATED_NARRATOR_LABEL
  private script: SimulatedStep[] = []
  private recorded: RecordedRequest[] = []
  private readonly slowMs: number

  constructor(options: { slowMs?: number } = {}) {
    this.slowMs = options.slowMs ?? 50
  }

  queue(...steps: SimulatedStep[]): void {
    this.script.push(...steps)
  }

  requests(): readonly RecordedRequest[] {
    return this.recorded
  }

  lastRequest(): RecordedRequest | null {
    return this.recorded.length > 0 ? this.recorded[this.recorded.length - 1] : null
  }

  async generateTurn(request: NarratorRequest): Promise<NarratorOutcome> {
    this.recorded.push({
      campaignId: request.campaignId,
      turnId: request.turnId,
      roundNumber: request.roundNumber,
      systemText: request.systemText,
      userText: request.userText,
      actionText: request.actionText,
      previousNarration: request.previousNarration,
    })
    const step = this.script.shift() ?? 'ok'
    if (step === 'error') return failure('provider_error')
    if (step === 'empty') return { ok: true, text: '   ', model: null }
    if (step === 'invalid') return { ok: true, text: 'texto\u0000com controle', model: null }
    // Resposta com HTML perigoso: deve ser guardada como texto original e exibida só como texto seguro.
    if (step === 'html') return { ok: true, text: '<img src=x onerror="alert(1)"> **texto** do narrador', model: null }
    if (step === 'timeout') {
      // Espera até o cancelamento (tempo limite ou pedido do jogador).
      await new Promise<void>((resolve) => request.signal.addEventListener('abort', () => resolve(), { once: true }))
      throw new Error('cancelado')
    }
    if (step === 'slow') await new Promise((resolve) => setTimeout(resolve, this.slowMs))
    return { ok: true, text: buildSimulatedNarration(request), model: null }
  }
}
