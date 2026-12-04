// "Gerar imagem do cenário" (etapa 4): o prompt é montado sem ação do usuário e só é lido; nada é gerado ao abrir; a geração
// só libera depois de o modelo estar escolhido e verificado e da confirmação; erros mostram a causa real e não repetem sozinhos.
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ScenarioImageDialog } from '../../src/components/ScenarioImageDialog'
import { installFetch, json, type RecordedCall, type Route } from './fetchMock.ts'

const CAMPAIGN = 'campanha-1'
const SCENARIO = { id: 'cenario-1', name: 'Taverna do Javali' }
const MODEL = 'gemini-nano-banana-2.1'
const PROMPT = 'Vista isométrica da taverna, lareira acesa, mesas de madeira.'

const draftBody = (over: Record<string, unknown> = {}) => ({ prompt: PROMPT, promptLength: PROMPT.length, limit: 4000, withinLimit: true, masterPrompt: 'Mapas em aquarela.', hasImage: false, ...over })
const checkOk = { at: '2026-11-25T12:00:00.000Z', ok: true, code: 'ok', model: MODEL, acceptsGenerateContent: true }
const settingsBody = (over: Record<string, unknown> = {}) => ({
  state: 'unchecked',
  stateMessage: 'Modelo escolhido, ainda não verificado.',
  provider: 'gemini',
  model: MODEL,
  lastCheck: null,
  lastGeneration: null,
  availableProviders: ['gemini'],
  narratorModel: 'gemini-3.8-flash',
  sameModelAsNarrator: false,
  credential: { stored: true, source: 'app', storeLabel: 'Cofre do Windows', sharedWithNarrator: true },
  storeSupported: true,
  ...over,
})

const draftRoute: Route = { method: 'GET', pattern: /\/art\/draft$/, respond: () => json(200, draftBody()) }
const settingsRoute = (over: Record<string, unknown> = {}): Route => ({ method: 'GET', pattern: /\/image\/settings$/, respond: () => json(200, settingsBody(over)) })
const checkRoute: Route = {
  method: 'POST',
  pattern: /\/image\/check$/,
  respond: () => json(200, { ok: true, code: 'ok', message: 'Modelo encontrado.', acceptsGenerateContent: true, displayName: 'Modelo', outputVerified: false, settings: settingsBody({ state: 'ready', lastCheck: checkOk }) }),
}
const generateRoute: Route = { method: 'POST', pattern: /\/art\/generate$/, respond: () => json(201, { art: { id: 'arte-1' }, provider: 'gemini', model: MODEL }) }

let restore: () => void = () => undefined
afterEach(() => {
  cleanup()
  restore()
  restore = () => undefined
})

function mount(routes: Route[], onApplied = () => undefined): RecordedCall[] {
  const mock = installFetch(routes)
  restore = mock.restore
  render(<ScenarioImageDialog campaignId={CAMPAIGN} scenario={SCENARIO} onClose={() => undefined} onApplied={onApplied} />)
  return mock.calls
}

const generateButton = () => screen.getByRole('button', { name: 'Gerar imagem do cenário' }) as HTMLButtonElement

describe('gerar imagem do cenário: confirmação e verificação', () => {
  it('monta o prompt sozinho, mostra o modelo e não gera nada ao abrir; a geração fica bloqueada sem verificação', async () => {
    const calls = mount([draftRoute, settingsRoute(), checkRoute, generateRoute])
    await screen.findByText('Ainda não verificado para este modelo.')
    assert.equal(generateButton().disabled, true, 'sem verificação não gera')
    assert.equal(calls.some((c) => c.method === 'POST' && /\/art\/generate$/.test(c.url)), false, 'nada foi gerado ao abrir')
    assert.ok(screen.getByText(PROMPT, { exact: false }), 'o texto usado fica visível para leitura')
    assert.ok(screen.getByText(/Regra fixa: a imagem não deve mostrar texto escrito/))
  })

  it('verificar o modelo (só metadados) libera a confirmação; gerar envia o prompt montado e aplica ao cenário', async () => {
    let applied = 0
    const calls = mount([draftRoute, settingsRoute(), checkRoute, generateRoute], () => {
      applied += 1
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Verificar modelo' }))
    await screen.findByText(/Modelo verificado/)
    const checkCall = calls.find((c) => c.method === 'POST' && /\/image\/check$/.test(c.url))
    assert.ok(checkCall, 'a verificação foi pedida')
    assert.equal(calls.some((c) => /\/art\/generate$/.test(c.url)), false, 'verificar não gera imagem')

    assert.equal(generateButton().disabled, true, 'ainda falta a confirmação')
    fireEvent.click(screen.getByRole('checkbox', { name: /Confirmo a geração/ }))
    await waitFor(() => assert.equal(generateButton().disabled, false))
    fireEvent.click(generateButton())
    await screen.findByText(/Imagem gerada e aplicada ao cenário/)
    const generate = calls.find((c) => c.method === 'POST' && /\/art\/generate$/.test(c.url))
    assert.deepEqual(generate?.body, { confirm: true, prompt: PROMPT }, 'o prompt enviado é o montado, sem edição')
    assert.equal(applied, 1, 'a campanha é avisada da imagem aplicada')
    assert.equal(calls.filter((c) => /\/art\/generate$/.test(c.url)).length, 1, 'uma confirmação, uma chamada')
  })

  it('sem modelo escolhido, explica o que falta e não oferece a geração', async () => {
    mount([draftRoute, settingsRoute({ state: 'not_configured', stateMessage: 'Escolha o modelo de imagem.', provider: null, model: null }), checkRoute, generateRoute])
    await screen.findByText('Nenhum modelo de imagem escolhido.')
    assert.ok(screen.getByText(/Escolha o modelo em Configurações do Narrador/))
    assert.equal(generateButton().disabled, true)
  })

  it('erro de credencial mostra a causa e não tenta de novo sozinho', async () => {
    let attempts = 0
    const failing: Route = {
      method: 'POST',
      pattern: /\/art\/generate$/,
      respond: () => {
        attempts += 1
        return json(409, { error: 'Conecte a chave Gemini em Configurações da narração.', code: 'image_credential_missing' })
      },
    }
    mount([draftRoute, settingsRoute({ state: 'ready', lastCheck: checkOk }), failing])
    fireEvent.click(await screen.findByRole('checkbox', { name: /Confirmo a geração/ }))
    fireEvent.click(generateButton())
    const alert = await screen.findByRole('alert')
    assert.match(alert.textContent ?? '', /Conecte a chave Gemini/)
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(attempts, 1, 'nenhuma repetição automática')
    assert.equal(generateButton().disabled, true, 'a confirmação foi desfeita: tentar de novo exige nova confirmação')
  })

  it('prompt acima do limite impede a geração e diz o motivo', async () => {
    mount([draftRoute, settingsRoute({ state: 'ready', lastCheck: checkOk })].map((r) => (r === draftRoute ? { ...r, respond: () => json(200, draftBody({ withinLimit: false, promptLength: 4500 })) } : r)))
    await screen.findByText(/Passou do limite/)
    fireEvent.click(await screen.findByRole('checkbox', { name: /Confirmo a geração/ }))
    assert.equal(generateButton().disabled, true)
  })
})
