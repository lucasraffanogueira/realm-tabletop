// Sugestões de local (Tabletop + narração): a barra do chat e a revisão da proposta. Servidor simulado.
// Cobre: desligada por padrão, ligar, proposta editável (protagonista só entra se marcado), recusa, retorno a cenário
// existente, nome parecido com confirmação, erro de validação do servidor, Gemini indisponível, migração pendente e
// garantia de que nenhuma chamada de imagem é feita.
import { StrictMode } from 'react'
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { LocationSuggestionsBar } from '../../src/components/LocationSuggestions'
import { installFetch, json, type RecordedCall, type Route } from './fetchMock.ts'

const CAMPAIGN = '2f4c1a9e-7b3d-4e5f-8a6b-1c2d3e4f5a6b'
const OFFER = '44444444-4444-4444-8444-444444444444'
const RETURN_OFFER = '55555555-5555-4555-8555-555555555555'
const PLAYER = '22222222-2222-4222-8222-222222222222'
const NPC = '66666666-6666-4666-8666-666666666666'
const SCENARIO = '11111111-1111-4111-8111-111111111111'
const restorers: Array<() => void> = []

afterEach(() => {
  cleanup()
  while (restorers.length > 0) restorers.pop()?.()
})

function mount(routes: Route[]): { calls: RecordedCall[] } {
  const installed = installFetch(routes)
  restorers.push(installed.restore)
  return installed
}

const proposal = (over: Record<string, unknown> = {}) => ({
  name: 'Mercado da Praça',
  description: 'Barracas e um poço.',
  narrativeLocation: 'Centro de Vila Brume',
  environment: 'exterior',
  preset: 'campo',
  cols: 12,
  rows: 10,
  metersPerCell: 1.5,
  diagonalRule: 'uniform',
  features: [
    { kind: 'wall', x: 2, y: 2, label: '' },
    { kind: 'door', x: 0, y: 3, label: '' },
  ],
  placements: [
    { characterId: PLAYER, x: 1, y: 1 },
    { characterId: NPC, x: 5, y: 5 },
  ],
  visualPrompt: 'Mercado ao amanhecer.',
  ...over,
})

const offerPending = (over: Record<string, unknown> = {}) => ({
  id: OFFER,
  kind: 'new',
  status: 'pending',
  name: 'Mercado da Praça',
  narrativeLocation: 'Centro de Vila Brume',
  environment: 'exterior',
  reason: 'Os heróis chegaram à praça.',
  scenarioId: null,
  scenarioName: null,
  createdAt: '2026-11-24T10:00:00.000Z',
  updatedAt: '2026-11-24T10:00:00.000Z',
  draft: null,
  ...over,
})

const returnOffer = {
  ...offerPending(),
  id: RETURN_OFFER,
  kind: 'return',
  name: 'Porto Velho',
  reason: 'Parece com "Porto Velho".',
  scenarioId: SCENARIO,
  scenarioName: 'Porto Velho',
}

const state = (over: Record<string, unknown> = {}) => ({ available: true, enabled: true, offers: [offerPending()], ...over })

const STATUS_URL = new RegExp(`/api/campaigns/${CAMPAIGN}/tabletop/location-suggestions$`)
const offerUrl = (id: string, action: string) => new RegExp(`/location-offers/${id}/${action}$`)

describe('Sugestões de local: barra no chat', () => {
  it('desligada por padrão: mostra o interruptor desmarcado e não exibe nenhuma oferta', async () => {
    mount([{ method: 'GET', pattern: STATUS_URL, respond: () => json(200, state({ enabled: false, offers: [] })) }])
    render(<LocationSuggestionsBar campaignId={CAMPAIGN} />)
    const toggle = await screen.findByRole('checkbox', { name: /Sugerir locais/ })
    assert.equal((toggle as HTMLInputElement).checked, false)
    assert.equal(screen.queryByText(/NOVO CENÁRIO DETECTADO/), null)
  })

  it('ligar a sugestão chama o servidor e mostra a oferta de local novo, com criar proposta e não criar', async () => {
    let enabled = false
    const { calls } = mount([
      {
        method: 'GET',
        pattern: STATUS_URL,
        respond: () => json(200, enabled ? state({ enabled: true }) : state({ enabled: false, offers: [] })),
      },
      {
        method: 'PUT',
        pattern: STATUS_URL,
        respond: (_url, body) => {
          enabled = (body as { enabled: boolean }).enabled
          return json(200, { enabled })
        },
      },
    ])
    render(<LocationSuggestionsBar campaignId={CAMPAIGN} />)
    fireEvent.click(await screen.findByRole('checkbox', { name: /Sugerir locais/ }))
    const group = await screen.findByRole('group', { name: 'Novo cenário detectado' })
    assert.ok(group.textContent?.includes('Mercado da Praça'))
    assert.ok(screen.getByRole('button', { name: 'Revisar antes' }))
    assert.ok(screen.getByRole('button', { name: 'Agora não' }))
    assert.equal(calls.filter((c) => c.method === 'PUT').length, 1)
  })

  it('oferta de retorno mostra "Voltar a", "Criar novo local" e "Não agora"', async () => {
    mount([{ method: 'GET', pattern: STATUS_URL, respond: () => json(200, state({ offers: [returnOffer] })) }])
    render(<LocationSuggestionsBar campaignId={CAMPAIGN} />)
    assert.ok(await screen.findByRole('button', { name: 'Voltar a Porto Velho' }))
    assert.ok(screen.getByRole('button', { name: 'Criar novo local' }))
    assert.ok(screen.getByRole('button', { name: 'Não agora' }))
  })

  it('Gemini indisponível com a sugestão ligada: avisa que está pausada e a narração segue', async () => {
    mount([{ method: 'GET', pattern: STATUS_URL, respond: () => json(200, state({ available: false, offers: [] })) }])
    render(<LocationSuggestionsBar campaignId={CAMPAIGN} />)
    assert.ok(await screen.findByText(/não está disponível para sugerir locais/))
  })

  it('migração 0016 pendente: a barra não aparece (o chat segue normal)', async () => {
    mount([{ method: 'GET', pattern: STATUS_URL, respond: () => json(409, { error: 'pendente', code: 'location_migration_pending' }) }])
    const { container } = render(<LocationSuggestionsBar campaignId={CAMPAIGN} />)
    await waitFor(() => assert.ok(container.querySelector('.location-bar') === null))
  })
})

describe('Sugestões de local: revisão da proposta', () => {
  it('criar proposta gera o rascunho sem criar nada; o protagonista e quem a proposta posicionou já vêm marcados para entrar', async () => {
    const { calls } = mount([
      { method: 'GET', pattern: STATUS_URL, respond: () => json(200, state()) },
      {
        method: 'POST',
        pattern: offerUrl(OFFER, 'draft'),
        respond: () =>
          json(200, {
            offer: offerPending({ status: 'drafted' }),
            proposal: proposal(),
            notices: ['Elemento descartado: casa (99, 0) fora do mapa.'],
            characters: [
              { id: PLAYER, name: 'Aria', kind: 'player', presentIn: [] },
              { id: NPC, name: 'Brenn', kind: 'npc', presentIn: [] },
            ],
          }),
      },
    ])
    render(<LocationSuggestionsBar campaignId={CAMPAIGN} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Revisar antes' }))
    const name = (await screen.findByLabelText('Nome')) as HTMLInputElement
    assert.equal(name.value, 'Mercado da Praça')
    assert.ok(screen.getByText(/Elemento descartado: casa \(99, 0\)/), 'avisos do rascunho aparecem')
    assert.equal((screen.getByRole('combobox', { name: 'Situação de Aria' }) as HTMLSelectElement).value, 'move', 'o protagonista vai para o local novo (a narração o levou para lá)')
    assert.equal((screen.getByRole('combobox', { name: 'Situação de Brenn' }) as HTMLSelectElement).value, 'move', 'o NPC que a proposta posicionou já vem marcado')
    assert.ok(screen.getByText(/Prompt visual do cenário \(\d+\/4000\)/))
    assert.equal(calls.some((c) => c.method === 'POST' && /\/approve$/.test(c.url)), false, 'nada foi criado antes da aprovação')
  })

  it('edita o nome e aprova: envia o que foi editado, com os personagens marcados, e mostra GERAR IMAGEM e IMPORTAR IMAGEM sem gerar nada', async () => {
    const { calls } = mount([
      { method: 'GET', pattern: STATUS_URL, respond: () => json(200, state()) },
      {
        method: 'POST',
        pattern: offerUrl(OFFER, 'draft'),
        respond: () =>
          json(200, {
            offer: offerPending({ status: 'drafted' }),
            proposal: proposal(),
            notices: [],
            characters: [
              { id: PLAYER, name: 'Aria', kind: 'player', presentIn: [] },
              { id: NPC, name: 'Brenn', kind: 'npc', presentIn: [] },
            ],
          }),
      },
      {
        method: 'POST',
        pattern: offerUrl(OFFER, 'approve'),
        respond: () => json(201, { scenario: { id: SCENARIO, name: 'Mercado da Praça Central', active: true, visualPrompt: 'Mercado ao amanhecer.' }, offer: offerPending({ status: 'accepted' }), activeScenarioId: SCENARIO }),
      },
    ])
    const onOpenTabletop = () => undefined
    render(<LocationSuggestionsBar campaignId={CAMPAIGN} onOpenTabletop={onOpenTabletop} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Revisar antes' }))
    const name = (await screen.findByLabelText('Nome')) as HTMLInputElement
    fireEvent.change(name, { target: { value: 'Mercado da Praça Central' } })
    fireEvent.click(screen.getByRole('button', { name: 'Aprovar e criar' }))
    const done = await screen.findByText(/Cenário criado/)
    assert.ok(done.textContent?.includes('Mercado da Praça Central'))
    assert.ok(screen.getByRole('button', { name: 'Gerar imagem' }))
    assert.ok(screen.getByRole('button', { name: 'Importar imagem' }))
    const approve = calls.find((c) => c.method === 'POST' && /\/approve$/.test(c.url))
    assert.ok(approve, 'a aprovação foi enviada')
    const body = approve.body as { proposal: { name: string; placements: Array<{ characterId: string; mode: string }> }; activate: boolean; confirmSimilar: boolean }
    assert.equal(body.proposal.name, 'Mercado da Praça Central')
    assert.deepEqual(
      body.proposal.placements.map((p) => [p.characterId, p.mode]),
      [
        [PLAYER, 'move'],
        [NPC, 'move'],
      ],
      'o protagonista e o NPC posicionado entram ao aprovar',
    )
    assert.equal(body.activate, true)
    assert.equal(body.confirmSimilar, false)
    assert.equal(calls.some((c) => /\/image\//.test(c.url) || /\/art$/.test(c.url) || /generate/.test(c.url)), false, 'nenhuma chamada de imagem')
  })

  it('ajustar na planta (setas) leva a casa escolhida do personagem e do objeto para a aprovação', async () => {
    const { calls } = mount([
      { method: 'GET', pattern: STATUS_URL, respond: () => json(200, state()) },
      {
        method: 'POST',
        pattern: offerUrl(OFFER, 'draft'),
        respond: () =>
          json(200, {
            offer: offerPending({ status: 'drafted' }),
            proposal: proposal(),
            notices: [],
            characters: [
              { id: PLAYER, name: 'Aria', kind: 'player', presentIn: [] },
              { id: NPC, name: 'Brenn', kind: 'npc', presentIn: [] },
            ],
          }),
      },
      {
        method: 'POST',
        pattern: offerUrl(OFFER, 'approve'),
        respond: () => json(201, { scenario: { id: SCENARIO, name: 'Mercado da Praça', active: true, visualPrompt: 'Mercado ao amanhecer.' }, offer: offerPending({ status: 'accepted' }), activeScenarioId: SCENARIO }),
      },
    ])
    render(<LocationSuggestionsBar campaignId={CAMPAIGN} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Revisar antes' }))
    await screen.findByRole('group', { name: 'Planta do cenário proposto' })
    // Aria está sugerida em B2 (coluna 1, linha 1): a seta para a direita a leva a C2 e a escolhe para entrar ao criar.
    fireEvent.keyDown(screen.getByRole('button', { name: /^Aria, B2\./ }), { key: 'ArrowRight' })
    // A porta está em A4 (coluna 0, linha 3): a seta para a direita a leva a B4.
    fireEvent.keyDown(screen.getByRole('button', { name: /^Porta, A4\./ }), { key: 'ArrowRight' })
    fireEvent.click(screen.getByRole('button', { name: 'Aprovar e criar' }))
    await screen.findByText(/Cenário criado/)
    const approve = calls.find((c) => c.method === 'POST' && /\/approve$/.test(c.url))
    const body = approve?.body as { proposal: { features: Array<{ kind: string; x: number; y: number }>; placements: Array<{ characterId: string; x: number; y: number; mode: string }> } }
    assert.deepEqual(
      body.proposal.placements.map((p) => [p.characterId, p.x, p.y, p.mode]),
      [
        [PLAYER, 2, 1, 'move'],
        [NPC, 5, 5, 'move'],
      ],
      'só a Aria foi escolhida para entrar, na casa arrastada',
    )
    assert.equal(body.proposal.features.find((f) => f.kind === 'door')?.x, 1, 'a porta foi para a casa ao lado')
  })

  it('contexto arquitetônico: confirmado com a fonte citada, inferência e lacunas em colunas separadas', async () => {
    mount([
      { method: 'GET', pattern: STATUS_URL, respond: () => json(200, state()) },
      {
        method: 'POST',
        pattern: offerUrl(OFFER, 'draft'),
        respond: () =>
          json(200, {
            offer: offerPending({ status: 'drafted' }),
            proposal: proposal(),
            notices: [],
            characters: [{ id: PLAYER, name: 'Aria', kind: 'player', presentIn: [] }],
            architecture: {
              confirmed: [{ text: 'O palácio tem três andares.', source: 'S1' }],
              inferred: [{ text: 'Porta de serviço nos fundos.' }],
              gaps: ['Há um segundo andar?'],
              demoted: 0,
            },
            sources: [{ id: 'S1', kind: 'memoria', label: 'Memória da campanha' }],
          }),
      },
    ])
    render(<LocationSuggestionsBar campaignId={CAMPAIGN} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Revisar antes' }))
    const context = await screen.findByRole('region', { name: 'Contexto arquitetônico' })
    assert.ok(context.textContent?.includes('Confirmado pela campanha'))
    assert.ok(context.textContent?.includes('O palácio tem três andares.'))
    assert.ok(context.textContent?.includes('fonte: Memória da campanha'), 'o confirmado mostra a fonte')
    assert.ok(context.textContent?.includes('Inferência plausível'))
    assert.ok(context.textContent?.includes('Porta de serviço nos fundos.'))
    assert.ok(context.textContent?.includes('Lacunas: a decidir'))
    assert.ok(context.textContent?.includes('Há um segundo andar?'))
  })

  it('sem nenhuma informação da campanha, o contexto avisa que tudo na planta é sugestão', async () => {
    mount([
      { method: 'GET', pattern: STATUS_URL, respond: () => json(200, state()) },
      {
        method: 'POST',
        pattern: offerUrl(OFFER, 'draft'),
        respond: () =>
          json(200, {
            offer: offerPending({ status: 'drafted' }),
            proposal: proposal(),
            notices: [],
            characters: [],
            architecture: { confirmed: [], inferred: [], gaps: [], demoted: 0 },
            sources: [],
          }),
      },
    ])
    render(<LocationSuggestionsBar campaignId={CAMPAIGN} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Revisar antes' }))
    const context = await screen.findByRole('region', { name: 'Contexto arquitetônico' })
    assert.ok(context.textContent?.includes('A campanha ainda não tem informação sobre este lugar'))
    assert.ok(context.textContent?.includes('Nada confirmado.'))
  })

  it('recusar a proposta chama o servidor e tira a oferta da barra', async () => {
    let offers = [offerPending()]
    const { calls } = mount([
      { method: 'GET', pattern: STATUS_URL, respond: () => json(200, state({ offers })) },
      {
        method: 'POST',
        pattern: offerUrl(OFFER, 'reject'),
        respond: () => {
          offers = []
          return json(200, { offer: offerPending({ status: 'rejected' }) })
        },
      },
    ])
    render(<LocationSuggestionsBar campaignId={CAMPAIGN} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Agora não' }))
    await waitFor(() => assert.ok(screen.queryByRole('group', { name: 'Novo cenário detectado' }) === null))
    assert.equal(calls.some((c) => c.method === 'POST' && /\/reject$/.test(c.url)), true)
  })

  it('nome parecido: o servidor pede confirmação e só cria depois de "Criar mesmo assim"', async () => {
    const approveBodies: Array<{ confirmSimilar: boolean }> = []
    mount([
      { method: 'GET', pattern: STATUS_URL, respond: () => json(200, state()) },
      {
        method: 'POST',
        pattern: offerUrl(OFFER, 'draft'),
        respond: () => json(200, { offer: offerPending({ status: 'drafted' }), proposal: proposal(), notices: [], characters: [] }),
      },
      {
        method: 'POST',
        pattern: offerUrl(OFFER, 'approve'),
        respond: (_url, body) => {
          const parsed = body as { confirmSimilar: boolean }
          approveBodies.push({ confirmSimilar: parsed.confirmSimilar })
          if (!parsed.confirmSimilar) return json(409, { error: 'Há um cenário com nome parecido. Confirme que é outro local para criar.', code: 'similar_name', similar: ['Mercado da Praça'] })
          return json(201, { scenario: { id: SCENARIO, name: 'Mercado da Praça', active: true, visualPrompt: '' }, offer: offerPending({ status: 'accepted' }), activeScenarioId: SCENARIO })
        },
      },
    ])
    render(<LocationSuggestionsBar campaignId={CAMPAIGN} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Revisar antes' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Aprovar e criar' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Criar mesmo assim (é outro local)' }))
    await screen.findByText(/Cenário criado/)
    assert.deepEqual(approveBodies, [{ confirmSimilar: false }, { confirmSimilar: true }])
  })

  it('erro de geometria do servidor (422): mostra a lista de problemas e não cria nada', async () => {
    mount([
      { method: 'GET', pattern: STATUS_URL, respond: () => json(200, state()) },
      {
        method: 'POST',
        pattern: offerUrl(OFFER, 'draft'),
        respond: () => json(200, { offer: offerPending({ status: 'drafted' }), proposal: proposal(), notices: [], characters: [] }),
      },
      {
        method: 'POST',
        pattern: offerUrl(OFFER, 'approve'),
        respond: () => json(422, { error: 'Colunas: de 4 a 40.', errors: ['Colunas: de 4 a 40.', 'Casa (99, 0) fora do mapa.'], code: 'invalid_proposal' }),
      },
    ])
    render(<LocationSuggestionsBar campaignId={CAMPAIGN} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Revisar antes' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Aprovar e criar' }))
    assert.ok(await screen.findByText('Casa (99, 0) fora do mapa.'))
    assert.equal(screen.queryByText(/Cenário criado/), null)
  })

  it('retorno a cenário existente: ativa o cenário e informa que ninguém foi movido', async () => {
    let offers = [returnOffer]
    const { calls } = mount([
      { method: 'GET', pattern: STATUS_URL, respond: () => json(200, state({ offers })) },
      {
        method: 'POST',
        pattern: offerUrl(RETURN_OFFER, 'return'),
        respond: () => {
          offers = []
          return json(200, { scenario: { id: SCENARIO, name: 'Porto Velho', active: true, visualPrompt: 'Cais.' }, changed: true, offer: returnOffer })
        },
      },
    ])
    render(<LocationSuggestionsBar campaignId={CAMPAIGN} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Voltar a Porto Velho' }))
    const done = await screen.findByText(/Voltou ao cenário/)
    assert.ok(done.textContent?.includes('Nenhum personagem foi movido'))
    assert.equal(calls.some((c) => c.method === 'POST' && /\/return$/.test(c.url)), true)
  })
})

describe('Sugestões de local: garantias', () => {
  it('nenhuma chamada de imagem ocorre em nenhum passo da barra e da revisão', async () => {
    const { calls } = mount([
      { method: 'GET', pattern: STATUS_URL, respond: () => json(200, state()) },
      {
        method: 'POST',
        pattern: offerUrl(OFFER, 'draft'),
        respond: () => json(200, { offer: offerPending({ status: 'drafted' }), proposal: proposal(), notices: [], characters: [] }),
      },
      { method: 'POST', pattern: offerUrl(OFFER, 'approve'), respond: () => json(201, { scenario: { id: SCENARIO, name: 'X', active: false, visualPrompt: '' }, offer: offerPending({ status: 'accepted' }), activeScenarioId: null }) },
    ])
    render(<LocationSuggestionsBar campaignId={CAMPAIGN} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Revisar antes' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Aprovar e criar' }))
    await screen.findByText(/Cenário criado/)
    const imageCalls = calls.filter((c) => /image|art|generate|\/api\/image/.test(c.url))
    assert.deepEqual(imageCalls, [], 'a barra nunca chama a API de imagem')
  })
})

describe('Sugestões de local: transferências na revisão', () => {
  it('quem vem marcado pode ser desmarcado: escolher "Não mover" deixa o NPC onde está; a aprovação envia só quem entra', async () => {
    const withPresence = [
      { id: PLAYER, name: 'Aria', kind: 'player', presentIn: [{ id: SCENARIO, name: 'Acampamento' }] },
      { id: NPC, name: 'Brenn', kind: 'npc', presentIn: [{ id: SCENARIO, name: 'Acampamento' }] },
    ]
    const { calls } = mount([
      { method: 'GET', pattern: STATUS_URL, respond: () => json(200, state()) },
      {
        method: 'POST',
        pattern: offerUrl(OFFER, 'draft'),
        respond: () => json(200, { offer: offerPending({ status: 'drafted' }), proposal: proposal(), notices: [], characters: withPresence }),
      },
      {
        method: 'POST',
        pattern: offerUrl(OFFER, 'approve'),
        respond: () => json(201, { scenario: { id: SCENARIO, name: 'Mercado da Praça', active: true, visualPrompt: '' }, offer: offerPending({ status: 'accepted' }), activeScenarioId: SCENARIO }),
      },
    ])
    render(<LocationSuggestionsBar campaignId={CAMPAIGN} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Revisar antes' }))
    assert.equal((await screen.findAllByText(/Hoje em: Acampamento/)).length, 2, 'a revisão mostra onde cada um está hoje')
    assert.equal((await screen.findByRole('combobox', { name: 'Situação de Aria' }) as HTMLSelectElement).value, 'move', 'o protagonista já vem marcado')
    fireEvent.change(screen.getByRole('combobox', { name: 'Situação de Brenn' }), { target: { value: 'none' } })
    fireEvent.click(screen.getByRole('button', { name: 'Aprovar e criar' }))
    await screen.findByText(/Cenário criado/)
    const approve = calls.find((c) => c.method === 'POST' && /\/approve$/.test(c.url))
    const body = approve?.body as { proposal: { placements: Array<{ characterId: string; mode: string }> } }
    assert.deepEqual(
      body.proposal.placements.map((p) => [p.characterId, p.mode]),
      [[PLAYER, 'move']],
      'só Aria entra; Brenn, desmarcada pelo usuário, não é tocada',
    )
  })
})

describe('Sugestões de local: chamadas pagas', () => {
  it('StrictMode (dev): o rascunho é pedido UMA vez; nenhuma segunda chamada ao modelo', async () => {
    const { calls } = mount([
      { method: 'GET', pattern: STATUS_URL, respond: () => json(200, state()) },
      {
        method: 'POST',
        pattern: offerUrl(OFFER, 'draft'),
        respond: () => json(200, { offer: offerPending({ status: 'drafted' }), proposal: proposal(), notices: [], characters: [] }),
      },
    ])
    render(
      <StrictMode>
        <LocationSuggestionsBar campaignId={CAMPAIGN} />
      </StrictMode>,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Revisar antes' }))
    await screen.findByRole('dialog', { name: 'Revisar cenário proposto' })
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(calls.filter((c) => c.method === 'POST' && /\/draft$/.test(c.url)).length, 1)
  })
})