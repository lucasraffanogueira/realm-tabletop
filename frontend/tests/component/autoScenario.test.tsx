// "Quer gerar este mapa? Sim": cria o cenário com o protagonista, as NPCs e os figurantes (lobos) já no mapa, gera a imagem
// com o prompt de mapa e pergunta sobre os tokens de quem ficou sem imagem. No mesmo local, quem entrou no mapa gera a
// mesma pergunta. Servidor simulado; nenhuma chamada real.
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { LocationSuggestionsBar } from '../../src/components/LocationSuggestions'
import { installFetch, json, type RecordedCall, type Route } from './fetchMock.ts'

const CAMPAIGN = '2f4c1a9e-7b3d-4e5f-8a6b-1c2d3e4f5a6b'
const OFFER = '44444444-4444-4444-8444-444444444444'
const PLAYER = '22222222-2222-4222-8222-222222222222'
const NPC = '66666666-6666-4666-8666-666666666666'
const SCENARIO = '11111111-1111-4111-8111-111111111111'
const NPC_CHAR = '88888888-8888-4888-8888-888888888888'
const WOLF_CHAR = '99999999-9999-4999-8999-999999999999'

const restorers: Array<() => void> = []
afterEach(() => {
  cleanup()
  while (restorers.length > 0) restorers.pop()?.()
})

function mount(routes: Route[]): RecordedCall[] {
  const installed = installFetch(routes)
  restorers.push(installed.restore)
  render(<LocationSuggestionsBar campaignId={CAMPAIGN} onOpenTabletop={() => undefined} />)
  return installed.calls
}

const STATUS_URL = new RegExp(`/api/campaigns/${CAMPAIGN}/tabletop/location-suggestions$`)
const offer = {
  id: OFFER,
  kind: 'new',
  status: 'pending',
  name: 'Clareira dos Lobos',
  narrativeLocation: 'Floresta de Brume',
  environment: 'exterior',
  reason: 'Os heróis entraram na clareira.',
  scenarioId: null,
  scenarioName: null,
  createdAt: '2026-11-25T10:00:00.000Z',
  updatedAt: '2026-11-25T10:00:00.000Z',
  draft: null,
}

const proposal = {
  name: 'Clareira dos Lobos',
  description: 'Clareira cercada de pinheiros.',
  narrativeLocation: 'Floresta de Brume',
  environment: 'exterior',
  preset: 'campo',
  cols: 12,
  rows: 10,
  metersPerCell: 1.5,
  diagonalRule: 'uniform',
  features: [{ kind: 'tree', x: 0, y: 0, label: '' }],
  placements: [
    { characterId: NPC, x: 3, y: 3, mode: 'move', reference: null },
    { characterId: 'new:1', x: 8, y: 4, mode: 'move', reference: null },
  ],
  narrativeElements: [],
  visualPrompt: 'Clareira ao luar.',
  newCharacters: [{ id: 'new:1', name: 'Lobo 1', kind: 'enemy', appearance: 'Lobo cinzento.' }],
}

const characters = [
  { id: PLAYER, name: 'Rafarum', kind: 'player', presentIn: [] },
  { id: NPC, name: 'Aelindwe', kind: 'npc', presentIn: [] },
  { id: 'new:1', name: 'Lobo 1', kind: 'enemy', presentIn: [] },
]

describe('mapa com um clique', () => {
  it('"Sim, gerar o mapa" cria o cenário com todos no mapa, gera a imagem com o prompt de mapa e pergunta sobre os tokens', async () => {
    const calls = mount([
      { method: 'GET', pattern: STATUS_URL, respond: () => json(200, { available: true, enabled: true, offers: [offer], pendingTokens: [] }) },
      { method: 'POST', pattern: /\/location-offers\/[^/]+\/draft$/, respond: () => json(200, { offer: { ...offer, status: 'drafted' }, proposal, notices: [], layout: { notices: [] }, characters, architecture: { confirmed: [], inferred: [], gaps: [] }, sources: [] }) },
      { method: 'POST', pattern: /\/location-offers\/[^/]+\/approve$/, respond: () => json(201, { scenario: { id: SCENARIO, name: 'Clareira dos Lobos', active: true, visualPrompt: '' }, offer: { ...offer, status: 'accepted' }, activeScenarioId: SCENARIO }) },
      { method: 'GET', pattern: /\/scenarios\/[^/]+\/art\/draft$/, respond: () => json(200, { prompt: 'PROMPT-MAPA', promptLength: 11, limit: 20000, withinLimit: true, masterPrompt: '' }) },
      { method: 'POST', pattern: /\/scenarios\/[^/]+\/art\/generate$/, respond: () => json(201, { art: {}, model: 'simulado' }) },
      {
        method: 'GET',
        pattern: /\/tabletop\/characters$/,
        respond: () =>
          json(200, {
            characters: [
              { id: PLAYER, name: 'Rafarum', kind: 'player', presentIn: [SCENARIO], image: { url: '/x' } },
              { id: NPC_CHAR, name: 'Aelindwe', kind: 'npc', presentIn: [SCENARIO], image: null },
              { id: WOLF_CHAR, name: 'Lobo 1', kind: 'enemy', presentIn: [SCENARIO], image: null },
            ],
          }),
      },
      { method: 'GET', pattern: /\/characters\/[^/]+\/image\/draft$/, respond: () => json(200, { prompt: 'PROMPT-TOKEN', promptLength: 12, limit: 20000, withinLimit: true, masterPrompt: '' }) },
      { method: 'POST', pattern: /\/characters\/[^/]+\/image\/generate$/, respond: () => json(201, { image: { url: 'x', version: 1 } }) },
      { method: 'PATCH', pattern: /\/characters\/[^/]+\/token$/, respond: () => json(200, { updated: true }) },
    ])
    fireEvent.click(await screen.findByRole('button', { name: 'Sim, gerar o mapa' }))
    const done = await screen.findByRole('status', { name: 'Mapa criado' })
    assert.ok(done.textContent?.includes('Clareira dos Lobos'))
    const approve = calls.find((c) => c.method === 'POST' && c.url.endsWith('/approve'))
    const body = approve?.body as { proposal: { placements: Array<{ characterId: string }>; newCharacters: Array<{ id: string }> }; activate: boolean }
    assert.deepEqual(
      body.proposal.placements.map((p) => p.characterId).sort(),
      [NPC, PLAYER, 'new:1'].sort(),
      'o protagonista, a NPC e o lobo entram',
    )
    assert.deepEqual(
      body.proposal.newCharacters.map((n) => n.id),
      ['new:1'],
    )
    assert.equal(body.activate, true)
    assert.deepEqual(calls.find((c) => c.url.endsWith('/art/generate'))?.body, { confirm: true, prompt: 'PROMPT-MAPA' }, 'imagem com o prompt de mapa')
    assert.ok(done.textContent?.includes('Aelindwe, Lobo 1'), 'pergunta só sobre quem está sem imagem')
    assert.equal(calls.some((c) => c.url.includes('/image/generate')), false, 'nenhum token é gerado antes do "Pode criar"')

    fireEvent.click(screen.getByRole('button', { name: 'Pode criar os tokens' }))
    await waitFor(() => assert.equal(calls.filter((c) => c.url.includes('/image/generate')).length, 2))
    await waitFor(() => assert.equal(calls.filter((c) => c.method === 'PATCH').length, 2, 'a pergunta não volta para eles'))
    assert.deepEqual(calls.find((c) => c.method === 'PATCH')?.body, { tokenPending: false })
  })

  it('mesmo local: quem entrou no mapa sem imagem gera a pergunta; "Eu subo" só encerra a pergunta, sem gerar nada', async () => {
    const calls = mount([
      { method: 'GET', pattern: STATUS_URL, respond: () => json(200, { available: true, enabled: true, offers: [], pendingTokens: [{ id: WOLF_CHAR, name: 'Lobo 1' }] }) },
      { method: 'PATCH', pattern: /\/characters\/[^/]+\/token$/, respond: () => json(200, { updated: true }) },
    ])
    const card = await screen.findByRole('group', { name: 'Entraram no mapa' })
    assert.ok(card.textContent?.includes('Lobo 1'))
    fireEvent.click(screen.getByRole('button', { name: 'Eu subo' }))
    await waitFor(() => assert.ok(calls.some((c) => c.method === 'PATCH')))
    assert.match(calls.find((c) => c.method === 'PATCH')?.url ?? '', new RegExp(`/characters/${WOLF_CHAR}/token$`))
    assert.equal(calls.some((c) => c.url.includes('/image/')), false, 'nenhuma imagem foi gerada')
  })
})
