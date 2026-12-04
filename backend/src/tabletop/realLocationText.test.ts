// Teste real (somente ambiente de teste): o limite de chamadas do texto de local é rígido. Com um fetch falso:
// três chamadas passam, a quarta é recusada SEM nenhuma requisição, o modelo registrado é o de narração configurado,
// e um narrador simulado não gera nenhuma chamada. Nenhuma chave real é usada.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createTestSandbox } from '../db/writeGuard.js'
import { MemoryCredentialStore } from '../narrator/credentialStore.js'
import { credentialTargetFor, narratorSettingsPath } from '../narrator/narratorSettings.js'
import { REAL_LOCATION_TEXT_HARD_LIMIT, realLocationTextProvider } from './realLocationText.js'

const tempDir = createTestSandbox('realm-tabletop-real-location-')
after(() => rmSync(tempDir, { recursive: true, force: true }))
const FAKE_KEY = 'chave-falsa-de-teste'

function setup(provider: 'gemini' | 'simulated'): { settingsPath: string; logPath: string; store: MemoryCredentialStore; appData: string } {
  const appData = join(tempDir, `appdata-${provider}-${Math.random().toString(36).slice(2, 8)}`)
  const settingsPath = narratorSettingsPath(appData)
  mkdirSync(dirname(settingsPath), { recursive: true })
  writeFileSync(
    settingsPath,
    JSON.stringify({ schemaVersion: 1, provider, geminiEnabled: true, model: 'gemini-3.8-flash', thinkingLevel: 'default', credentialSource: 'app', credentialStored: true, lastTest: null }, null, 2),
  )
  const store = new MemoryCredentialStore()
  return { settingsPath, logPath: join(appData, 'calls.jsonl'), store, appData }
}

function fakeFetch(counter: { calls: number }): typeof fetch {
  return (async () => {
    counter.calls += 1
    const body = { modelVersion: 'gemini-3.8-flash-001', candidates: [{ content: { parts: [{ text: '{"locationChanged": false}' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
}

describe('Texto real de local: limite rígido de chamadas (somente teste)', () => {
  it('o limite padrão é 3; o quarto pedido é recusado sem nenhuma requisição', async () => {
    assert.equal(REAL_LOCATION_TEXT_HARD_LIMIT, 3)
    const { settingsPath, logPath, store } = setup('gemini')
    await store.write(credentialTargetFor('app') ?? '', FAKE_KEY)
    const counter = { calls: 0 }
    const provider = realLocationTextProvider({ settingsPath, store, logPath, fetchImpl: fakeFetch(counter) })()
    assert.ok(provider, 'Gemini configurada')
    for (let i = 0; i < 3; i += 1) {
      const outcome = await provider.generate('[DETECÇÃO DE LOCAL]\nx', 'y')
      assert.equal(outcome.ok, true)
    }
    const refused = await provider.generate('[DETECÇÃO DE LOCAL]\nx', 'y')
    assert.equal(refused.ok, false)
    assert.equal(refused.ok ? '' : refused.code, 'limite_de_chamadas_de_teste')
    assert.equal(counter.calls, 3, 'o quarto pedido não chegou a sair do processo')
    const lines = readFileSync(logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
    assert.equal(lines.length, 3, 'uma linha de registro por chamada real')
    assert.equal(lines[0]?.requestedModel, 'gemini-3.8-flash')
    assert.equal(lines[0]?.responseModel, 'gemini-3.8-flash-001', 'modelo efetivamente usado, como devolvido pela API')
    assert.equal(typeof lines[0]?.durationMs, 'number')
  })

  it('um limite maior que 3 é reduzido para 3', async () => {
    const { settingsPath, logPath, store } = setup('gemini')
    await store.write(credentialTargetFor('app') ?? '', FAKE_KEY)
    const counter = { calls: 0 }
    const provider = realLocationTextProvider({ settingsPath, store, logPath, maxCalls: 50, fetchImpl: fakeFetch(counter) })()
    assert.ok(provider)
    for (let i = 0; i < 5; i += 1) await provider.generate('[DETECÇÃO DE LOCAL]\nx', 'y')
    assert.equal(counter.calls, 3)
  })

  it('narrador simulado (provedor diferente de gemini): nenhum provedor real é criado', () => {
    const { settingsPath, store } = setup('simulated')
    const counter = { calls: 0 }
    const provider = realLocationTextProvider({ settingsPath, store, fetchImpl: fakeFetch(counter) })()
    assert.equal(provider, null)
    assert.equal(counter.calls, 0)
  })
})
