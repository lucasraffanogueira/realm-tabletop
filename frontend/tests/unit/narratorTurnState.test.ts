// Estado puro do ciclo narrativo na interface (COMANDO 076): repetição, rótulos do narrador e identificadores.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { NarratorStatus, TurnView } from '../../src/api/narratorApi.ts'
import { actionBlockReason, canRetryTurn, isNarratorReady, isTurnPending, narratorModeShortLabel, narratorModeText, newClientRequestId, turnStatusText } from '../../src/utils/narratorTurnState.ts'

function turn(overrides: Partial<TurnView> = {}): TurnView {
  return {
    id: 't1',
    clientRequestId: 'req-abc12345',
    status: 'failed',
    errorCode: 'provider_error',
    errorMessage: 'O narrador falhou ao gerar a resposta. Sua ação foi guardada; você pode repetir a resposta.',
    retryable: true,
    attempts: 1,
    maxAttempts: 3,
    providerKind: 'simulated',
    providerLabel: 'Narrador simulado (teste)',
    playerMessageId: 'm1',
    responseMessageId: null,
    createdAt: '2026-11-21T12:00:00.000Z',
    updatedAt: '2026-11-21T12:00:00.000Z',
    completedAt: null,
    ...overrides,
  }
}

const SIMULATED: NarratorStatus = {
  provider: { kind: 'simulated', label: 'Narrador simulado (teste)', simulated: true },
  availability: { available: true, code: 'available', message: '' },
  integration: null,
  maxAttempts: 3,
  timeoutMs: 45000,
  testHooks: false,
}

describe('repetição de rodadas', () => {
  it('pode repetir uma falha recuperável dentro do limite de tentativas', () => {
    assert.equal(canRetryTurn(turn()), true)
    assert.equal(canRetryTurn(turn({ attempts: 3 })), false, 'limite atingido')
    assert.equal(canRetryTurn(turn({ retryable: false })), false, 'falha definitiva')
    assert.equal(canRetryTurn(turn({ status: 'completed' })), false)
    assert.equal(canRetryTurn(null), false)
  })

  it('turno pendente é reconhecido como em andamento ou interrompido', () => {
    assert.equal(isTurnPending(turn({ status: 'pending' })), true)
    assert.equal(isTurnPending(turn({ status: 'failed' })), false)
    assert.equal(isTurnPending(null), false)
  })

  it('o texto do estado usa a mensagem segura do servidor', () => {
    assert.equal(turnStatusText(turn()), turn().errorMessage)
    assert.equal(turnStatusText(turn({ status: 'completed' })), null)
  })
})

function unavailable(code: string, message: string, kind: 'simulated' | 'gemini' | null = null): NarratorStatus {
  return {
    ...SIMULATED,
    provider: { kind, label: kind === null ? null : 'Rótulo de teste', simulated: kind === 'simulated' },
    availability: { available: false, code, message },
  }
}

describe('rótulos do narrador', () => {
  it('o narrador simulado é sempre identificado como simulado, sem prometer IA', () => {
    assert.equal(narratorModeShortLabel(SIMULATED), 'Narrador simulado (teste)')
    assert.ok(narratorModeText(SIMULATED).includes('sem IA'))
    assert.equal(narratorModeShortLabel(null), 'Verificando o narrador')
  })

  it('sem provedor configurado, a interface diz "Narrador não configurado" (estado real, sem simulação)', () => {
    const none = unavailable('not_configured', 'Narrador não configurado. Nenhuma narração foi iniciada e nada foi gravado.')
    assert.equal(narratorModeShortLabel(none), 'Narrador não configurado')
    assert.ok(narratorModeText(none).includes('nada foi gravado'))
  })

  it('configuração inválida, simulador em banco de produção e banco não verificado têm rótulos próprios', () => {
    assert.equal(narratorModeShortLabel(unavailable('configuration_invalid', 'x')), 'Configuração do narrador inválida')
    assert.equal(narratorModeShortLabel(unavailable('simulator_forbidden_for_production', 'x', 'simulated')), 'Narrador simulado indisponível neste banco')
    assert.equal(narratorModeShortLabel(unavailable('simulator_storage_unverified', 'x', 'simulated')), 'Narrador indisponível: banco não verificado')
  })

  it('integração real disponível é identificada como real, sem o rótulo de simulado', () => {
    const real: NarratorStatus = {
      ...SIMULATED,
      provider: { kind: 'gemini', label: 'Gemini (integração real)', simulated: false },
      availability: { available: true, code: 'available', message: '' },
    }
    assert.equal(narratorModeShortLabel(real), 'Narrador: integração real')
  })
})

describe('envio de ação e narrador', () => {
  it('só há envio automático quando o servidor confirma a disponibilidade', () => {
    assert.equal(isNarratorReady(null), false)
    assert.equal(isNarratorReady(SIMULATED), true)
    assert.equal(isNarratorReady(unavailable('not_configured', 'x')), false)
  })

  it('ação bloqueada explica o estado e indica o registro manual por escolha explícita', () => {
    assert.equal(actionBlockReason(SIMULATED), null)
    assert.ok(actionBlockReason(null)?.includes('Verificando o narrador'))
    const reason = actionBlockReason(unavailable('not_configured', 'Narrador não configurado. Nenhuma narração foi iniciada e nada foi gravado.'))
    assert.ok(reason?.startsWith('Narrador não configurado.'))
    assert.ok(reason?.includes('escolha outro tipo'), 'o registro manual continua disponível, por escolha do jogador')
  })
})

describe('identificador de requisição', () => {
  it('é prefixado e usa o gerador informado (determinístico nos testes)', () => {
    assert.equal(newClientRequestId(() => 'fixo123'), 'req-fixo123')
  })

  it('valores gerados pelo navegador são distintos entre envios', () => {
    const a = newClientRequestId()
    const b = newClientRequestId()
    assert.notEqual(a, b)
    assert.ok(/^req-[A-Za-z0-9_-]{8,}$/.test(a), 'compatível com o formato aceito pelo servidor')
  })
})
