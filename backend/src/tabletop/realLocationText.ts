// TESTE REAL do texto das sugestões de local (só ambiente isolado). Ativado apenas com as DUAS variáveis:
//   REALM_NARRATOR_TEST_HOOKS=1 e REALM_LOCATION_TEXT=gemini
// O narrador continua simulado (nenhuma chamada de narração). Só a detecção e a proposta usam o Gemini configurado,
// com o mesmo modelo de narração e a mesma credencial (sem mostrar a chave). Limite rígido de chamadas por processo
// (REALM_LOCATION_TEXT_MAX_CALLS, nunca acima de 3). Cada chamada é registrada em REALM_LOCATION_TEXT_LOG
// (uma linha JSON, com o texto recebido: use somente em pasta de teste).
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { NOT_AUTHORIZED_CREDENTIALS, storedCredentialSource } from '../narrator/credentials.js'
import type { CredentialStore } from '../narrator/credentialStore.js'
import { GeminiNarratorAdapter, type GeminiAdapterOptions } from '../narrator/geminiAdapter.js'
import { credentialTargetFor, readNarratorSettings } from '../narrator/narratorSettings.js'
import type { LocationTextProvider } from './locationDetection.js'

export const REAL_LOCATION_TEXT_HARD_LIMIT = 3

export interface RealLocationTextOptions {
  settingsPath: string
  store: CredentialStore
  logPath?: string
  maxCalls?: number
  // Só para os testes automatizados deste módulo (ninguém passa isto no ambiente real).
  fetchImpl?: GeminiAdapterOptions['fetchImpl']
}

// Chamadas já registradas no log. O teto vale para o TOTAL de chamadas reais do teste, não para cada processo:
// reiniciar o backend não zera a conta.
function callsAlreadyLogged(logPath: string | undefined): number {
  if (!logPath || !existsSync(logPath)) return 0
  return readFileSync(logPath, 'utf8').split('\n').filter((line) => line.trim().length > 0).length
}

// Devolve um provedor que lê as preferências a cada uso (como o narrador). Sem Gemini configurada: null.
export function realLocationTextProvider(options: RealLocationTextOptions): () => LocationTextProvider | null {
  const limit = Math.min(REAL_LOCATION_TEXT_HARD_LIMIT, Math.max(1, options.maxCalls ?? REAL_LOCATION_TEXT_HARD_LIMIT))
  let calls = callsAlreadyLogged(options.logPath)
  return () => {
    const read = readNarratorSettings(options.settingsPath)
    if (read.status !== 'ok' || read.settings.provider !== 'gemini') return null
    const settings = read.settings
    const target = credentialTargetFor(settings.credentialSource)
    const credentials = target === null ? NOT_AUTHORIZED_CREDENTIALS : storedCredentialSource(options.store, target, settings.credentialStored)
    const adapter = new GeminiNarratorAdapter({ credentials, model: settings.model, maxOutputTokens: 8192, fetchImpl: options.fetchImpl })
    if (!adapter.status().configured) return null
    return {
      label: adapter.label,
      generate: async (systemText, userText) => {
        if (calls >= limit) return { ok: false, code: 'limite_de_chamadas_de_teste', message: `Limite de ${limit} chamadas reais atingido neste processo.` }
        calls += 1
        const index = calls
        const started = Date.now()
        const outcome = await adapter.generateTurn({
          campaignId: 'teste-real-local',
          turnId: `teste-real-local-${index}`,
          roundNumber: 0,
          systemText,
          userText,
          actionText: '',
          previousNarration: null,
          signal: AbortSignal.timeout(180_000),
        })
        const durationMs = Date.now() - started
        if (options.logPath) {
          const line = {
            index,
            kind: systemText.startsWith('[PROPOSTA DE CENÁRIO]') ? 'proposta' : systemText.startsWith('[DETECÇÃO DE LOCAL]') ? 'deteccao' : 'outro',
            at: new Date().toISOString(),
            requestedModel: settings.model,
            durationMs,
            ok: outcome.ok,
            code: outcome.ok ? null : outcome.code,
            responseModel: outcome.ok ? outcome.model : null,
            diagnostics: outcome.diagnostics ?? null,
            promptCharacters: Array.from(systemText + userText).length,
            text: outcome.ok ? outcome.text : null,
          }
          appendFileSync(options.logPath, JSON.stringify(line) + '\n')
        }
        return outcome.ok ? { ok: true, text: outcome.text } : { ok: false, code: outcome.code, message: outcome.message }
      },
    }
  }
}
