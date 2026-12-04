// Token da NPC na ficha: dá para enviar ou gerar o token ANTES de a NPC estar no mapa. O personagem da ficha é criado antes
// (sem colocar nada no mapa), e só então a imagem é enviada ou gerada para ele. A geração segue exigindo confirmação.
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { NpcTokenSlot } from '../../src/components/CharacterImageSlots'
import { installFetch, json, type RecordedCall, type Route } from './fetchMock.ts'

const CAMPAIGN = '2f4c1a9e-7b3d-4e5f-8a6b-1c2d3e4f5a6b'
const CARD = '55555555-5555-4555-8555-555555555555'
const CHAR = '77777777-7777-4777-8777-777777777777'

const restorers: Array<() => void> = []
afterEach(() => {
  cleanup()
  while (restorers.length > 0) restorers.pop()?.()
})

function mount(routes: Route[]): RecordedCall[] {
  const mock = installFetch(routes)
  restorers.push(mock.restore)
  render(<NpcTokenSlot campaignId={CAMPAIGN} cardId={CARD} />)
  return mock.calls
}

const noCharacters: Route = { method: 'GET', pattern: /\/tabletop\/characters$/, respond: () => json(200, { characters: [] }) }
const ensure: Route = {
  method: 'POST',
  pattern: /\/tabletop\/npc-cards\/[^/]+\/character$/,
  respond: () => json(201, { character: { id: CHAR, name: 'Alaror', kind: 'npc', npcCardId: CARD } }),
}

describe('token da NPC na ficha (antes de a NPC entrar no mapa)', () => {
  it('enviar o token cria primeiro o personagem da ficha e depois envia a imagem para ele', async () => {
    const calls = mount([
      noCharacters,
      ensure,
      { method: 'PUT', pattern: /\/tabletop\/characters\/[^/]+\/image$/, respond: () => json(201, { image: { url: 'x', version: 1 } }) },
    ])
    const input = await screen.findByLabelText('Arquivo do token da NPC')
    fireEvent.change(input, { target: { files: [new File([new Uint8Array([137, 80, 78, 71])], 'token.png', { type: 'image/png' })] } })
    await screen.findByText(/Token guardado/)
    const postAt = calls.findIndex((c) => c.method === 'POST' && c.url.includes('/npc-cards/'))
    const putAt = calls.findIndex((c) => c.method === 'PUT')
    assert.ok(postAt >= 0, 'o personagem da ficha foi criado')
    assert.ok(putAt > postAt, 'a imagem só é enviada depois do personagem existir')
    assert.match(calls[putAt].url, new RegExp(`/characters/${CHAR}/image$`))
  })

  it('gerar com IA prepara o prompt do personagem da ficha; a geração só acontece com a confirmação marcada', async () => {
    const calls = mount([
      noCharacters,
      ensure,
      { method: 'GET', pattern: /\/characters\/[^/]+\/image\/draft$/, respond: () => json(200, { prompt: 'PROMPT-NPC', promptLength: 10, limit: 20000, withinLimit: true, masterPrompt: '' }) },
      { method: 'POST', pattern: /\/characters\/[^/]+\/image\/generate$/, respond: () => json(201, { image: { url: 'x', version: 1 } }) },
    ])
    fireEvent.click(await screen.findByRole('button', { name: 'Gerar token com IA' }))
    await screen.findByDisplayValue('PROMPT-NPC')
    assert.equal(calls.some((c) => c.method === 'POST' && c.url.includes('/image/generate')), false, 'preparar não gera')
    const generate = screen.getByRole('button', { name: 'Gerar token' }) as HTMLButtonElement
    assert.equal(generate.disabled, true, 'sem confirmação, o botão de gerar fica desligado')
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(generate)
    await waitFor(() => assert.ok(calls.some((c) => c.method === 'POST' && c.url.includes('/image/generate'))))
    const order = calls.map((c) => `${c.method} ${c.url}`)
    const ensureAt = order.findIndex((text) => text.startsWith('POST') && text.includes('/npc-cards/'))
    const draftAt = order.findIndex((text) => text.includes('/image/draft'))
    assert.ok(ensureAt >= 0 && draftAt > ensureAt, 'o personagem é criado antes do rascunho do prompt')
    assert.deepEqual(calls.find((c) => c.url.includes('/image/generate'))?.body, { confirm: true, prompt: 'PROMPT-NPC' })
  })
})
