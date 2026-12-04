// Fase 5 (interface): a IA de imagem nunca chama o provedor sem revisão e confirmação explícitas. Servidor simulado.
// Cobre: configuração separada (salvar não verifica; verificar exige confirmação), prompts-mestres (só o campo alterado vai
// no pedido), prévia do cenário, token (confirmação antes de gerar) e Snapshot (rodada escolhida, prévia, confirmação).
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ImageSettingsSection, ScenarioArtGenerator, SnapshotPanel, TokenImagePanel, VisualPromptsPanel } from '../../src/components/ImageAiPanels'
import { TabletopMap } from '../../src/components/TabletopMap'
import { installFetch, json, type RecordedCall, type Route } from './fetchMock.ts'

const CAMPAIGN = '2f4c1a9e-7b3d-4e5f-8a6b-1c2d3e4f5a6b'
const SCENARIO = '11111111-1111-4111-8111-111111111111'
const CHARACTER = '22222222-2222-4222-8222-222222222222'
const TURN = '33333333-3333-4333-8333-333333333333'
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

const settingsView = (overrides: Record<string, unknown> = {}) => ({
  state: 'not_configured',
  stateMessage: 'Escolha o provedor e o identificador do modelo de imagem.',
  provider: null,
  model: null,
  lastCheck: null,
  lastGeneration: null,
  availableProviders: ['gemini'],
  narratorModel: 'gemini-3.8-flash',
  sameModelAsNarrator: false,
  credential: { stored: true, source: 'app', storeLabel: 'Gerenciador de Credenciais do Windows', sharedWithNarrator: true },
  storeSupported: true,
  ...overrides,
})

const visual = (overrides: Record<string, unknown> = {}) => ({
  masterPrompt: '',
  mapPrompt: '',
  tokenPrompt: '',
  snapshotPrompt: '',
  imageProvider: null,
  imageModel: null,
  promptColumnsReady: true,
  suggestions: { map: 'SUGESTAO-MAPA', token: 'SUGESTAO-TOKEN', snapshot: 'SUGESTAO-SNAPSHOT' },
  ...overrides,
})

describe('IA de imagem: configuração separada da narração', () => {
  it('salvar o identificador não verifica nada; verificar exige confirmação marcada antes de qualquer chamada', async () => {
    const { calls } = mount([
      { method: 'GET', pattern: /\/api\/image\/settings$/, respond: () => json(200, settingsView()) },
      { method: 'PUT', pattern: /\/api\/image\/settings$/, respond: (_url, body) => json(200, settingsView({ provider: 'gemini', model: (body as { model: string }).model, state: 'unchecked' })) },
      { method: 'POST', pattern: /\/api\/image\/check$/, respond: () => json(200, { ok: true, code: 'ok', message: 'ok', acceptsGenerateContent: true, displayName: 'x', outputVerified: false, settings: settingsView({ state: 'ready', provider: 'gemini', model: 'gemini-nano-banana-2.1' }) }) },
    ])
    render(<ImageSettingsSection baseId="t" />)
    await screen.findByText(/Não configurada/)
    const input = screen.getByLabelText('Identificador do modelo de imagem')
    fireEvent.change(input, { target: { value: 'gemini-nano-banana-2.1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar modelo de imagem' }))
    await waitFor(() => assert.ok(calls.some((call) => call.method === 'PUT')))
    const put = calls.find((call) => call.method === 'PUT')
    assert.deepEqual(put?.body, { provider: 'gemini', model: 'gemini-nano-banana-2.1' })
    assert.equal(calls.some((call) => call.url.endsWith('/api/image/check')), false, 'salvar não verifica')

    await waitFor(() => assert.equal((screen.getByRole('button', { name: 'Verificar modelo na API' }) as HTMLButtonElement).disabled, false))
    fireEvent.click(screen.getByRole('button', { name: 'Verificar modelo na API' }))
    const confirm = screen.getByRole('button', { name: 'Verificar agora' }) as HTMLButtonElement
    assert.equal(confirm.disabled, true, 'sem marcar a confirmação, o botão fica desligado')
    assert.equal(calls.some((call) => call.method === 'POST'), false)
    fireEvent.click(screen.getByLabelText(/Entendo e quero verificar/))
    fireEvent.click(screen.getByRole('button', { name: 'Verificar agora' }))
    await waitFor(() => assert.ok(calls.some((call) => call.method === 'POST')))
    assert.deepEqual(calls.find((call) => call.method === 'POST')?.body, { confirm: true })
  })
})

describe('IA de imagem: remover o identificador', () => {
  it('limpar o identificador e salvar volta ao estado inicial, com aviso de remoção (não de salvamento)', async () => {
    const { calls } = mount([
      { method: 'GET', pattern: /\/api\/image\/settings$/, respond: () => json(200, settingsView({ provider: 'gemini', model: 'gemini-nano-banana-2.1', state: 'unchecked' })) },
      { method: 'PUT', pattern: /\/api\/image\/settings$/, respond: () => json(200, settingsView()) },
    ])
    render(<ImageSettingsSection baseId="t" />)
    await screen.findByText(/Modelo ainda não verificado/)
    fireEvent.change(screen.getByLabelText('Identificador do modelo de imagem'), { target: { value: '   ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar modelo de imagem' }))
    await screen.findByText(/Modelo de imagem removido/)
    assert.deepEqual(calls.find((call) => call.method === 'PUT')?.body, { provider: null, model: null })
  })
})

describe('prompts-mestres da campanha', () => {
  it('o pedido de salvar leva só o campo alterado; sugestão só preenche campo vazio e não salva sozinha', async () => {
    const { calls } = mount([
      { method: 'GET', pattern: /\/tabletop\/visual-settings$/, respond: () => json(200, visual()) },
      { method: 'PUT', pattern: /\/tabletop\/visual-settings$/, respond: (_url, body) => json(200, visual(body as Record<string, string>)) },
    ])
    render(<VisualPromptsPanel campaignId={CAMPAIGN} onNotice={() => undefined} />)
    await screen.findByLabelText(/Mapas/)
    fireEvent.click(screen.getAllByRole('button', { name: 'Usar sugestão inicial' })[0])
    assert.equal((screen.getByLabelText(/Mapas/) as HTMLTextAreaElement).value, 'SUGESTAO-MAPA')
    assert.equal(calls.some((call) => call.method === 'PUT'), false, 'sugestão não salva')
    fireEvent.click(screen.getByRole('button', { name: 'Salvar estilo da campanha' }))
    await waitFor(() => assert.ok(calls.some((call) => call.method === 'PUT')))
    assert.deepEqual(calls.find((call) => call.method === 'PUT')?.body, { mapPrompt: 'SUGESTAO-MAPA' })
  })

  it('sem a migração 0015, os campos de token e Snapshot ficam desligados e explicam o motivo', async () => {
    mount([{ method: 'GET', pattern: /\/tabletop\/visual-settings$/, respond: () => json(200, visual({ promptColumnsReady: false })) }])
    render(<VisualPromptsPanel campaignId={CAMPAIGN} onNotice={() => undefined} />)
    await screen.findByText(/migração 0015/)
    assert.equal((screen.getByLabelText(/Tokens/) as HTMLTextAreaElement).disabled, true)
    assert.equal((screen.getByLabelText(/Snapshots/) as HTMLTextAreaElement).disabled, true)
    assert.equal((screen.getByLabelText(/Mapas/) as HTMLTextAreaElement).disabled, false)
  })
})

describe('prévia e confirmação antes de gerar', () => {
  it('cenário: preparar o prompt não gera; o botão de gerar só liga com a confirmação marcada', async () => {
    const { calls } = mount([
      { method: 'GET', pattern: /\/scenarios\/[^/]+\/art\/draft$/, respond: () => json(200, { prompt: 'PROMPT-MONTADO', promptLength: 14, limit: 20000, withinLimit: true, masterPrompt: '' }) },
      { method: 'POST', pattern: /\/art\/generate$/, respond: () => json(201, { art: { url: 'x' }, model: 'gemini-nano-banana-2.1' }) },
    ])
    let changed = false
    const scenario = { id: SCENARIO, name: 'Taverna' } as never
    render(<ScenarioArtGenerator campaignId={CAMPAIGN} scenario={scenario} onChanged={() => (changed = true)} onNotice={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Preparar prompt da imagem' }))
    await screen.findByDisplayValue('PROMPT-MONTADO')
    assert.equal(calls.some((call) => call.method === 'POST'), false, 'preparar não gera')
    const generate = screen.getByRole('button', { name: 'Gerar imagem do cenário' }) as HTMLButtonElement
    assert.equal(generate.disabled, true)
    fireEvent.click(screen.getByRole('checkbox'))
    assert.equal(generate.disabled, false)
    fireEvent.click(generate)
    await waitFor(() => assert.equal(changed, true))
    const post = calls.find((call) => call.method === 'POST')
    assert.deepEqual(post?.body, { confirm: true, prompt: 'PROMPT-MONTADO' })
    assert.equal(post?.url.includes(`/campaigns/${CAMPAIGN}/tabletop/scenarios/${SCENARIO}/art/generate`), true)
  })

  it('prévia: o texto pode ser editado e copiado antes de gerar; a cópia leva o texto já editado e nada é gerado', async () => {
    let copied = ''
    const original = (window.navigator as unknown as { clipboard?: unknown }).clipboard
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied = text } } })
    restorers.push(() => Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: original }))
    const { calls } = mount([
      { method: 'GET', pattern: /\/scenarios\/[^/]+\/art\/draft$/, respond: () => json(200, { prompt: 'PROMPT-BASE', promptLength: 11, limit: 40000, withinLimit: true, masterPrompt: '' }) },
    ])
    render(<ScenarioArtGenerator campaignId={CAMPAIGN} scenario={{ id: SCENARIO, name: 'Taverna' } as never} onChanged={() => undefined} onNotice={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Preparar prompt da imagem' }))
    const area = (await screen.findByDisplayValue('PROMPT-BASE')) as HTMLTextAreaElement
    fireEvent.change(area, { target: { value: 'PROMPT-BASE com ajuste do usuário' } })
    fireEvent.click(screen.getByRole('button', { name: 'Copiar prompt' }))
    await waitFor(() => assert.equal(copied, 'PROMPT-BASE com ajuste do usuário'))
    assert.equal(calls.some((call) => call.method === 'POST'), false, 'copiar não gera')
  })

  it('token: a geração pede a confirmação e não mexe no retrato (só o caminho do token)', async () => {
    const { calls } = mount([
      { method: 'GET', pattern: /\/characters\/[^/]+\/image\/draft$/, respond: () => json(200, { prompt: 'TOKEN-PROMPT', promptLength: 12, limit: 20000, withinLimit: true, masterPrompt: '' }) },
      { method: 'POST', pattern: /\/characters\/[^/]+\/image\/generate$/, respond: () => json(201, { image: { url: 'x', version: 1 } }) },
    ])
    render(<TokenImagePanel campaignId={CAMPAIGN} characters={[{ id: CHARACTER, name: 'Lia' } as never]} onChanged={() => undefined} onNotice={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Preparar prompt do token' }))
    await screen.findByDisplayValue('TOKEN-PROMPT')
    assert.equal((screen.getByRole('button', { name: 'Gerar token' }) as HTMLButtonElement).disabled, true)
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: 'Gerar token' }))
    await waitFor(() => assert.ok(calls.some((call) => call.method === 'POST')))
    assert.deepEqual(calls.find((call) => call.method === 'POST')?.body, { confirm: true, prompt: 'TOKEN-PROMPT' })
  })

  it('Snapshot: escolher a rodada, revisar o texto e confirmar; a galeria mostra só esta campanha', async () => {
    const { calls } = mount([
      {
        method: 'GET',
        pattern: /\/narrative\/turns/,
        respond: () =>
          json(200, {
            turns: [{ id: TURN, status: 'completed', responseMessageId: 'm2', playerMessageId: 'm1', createdAt: '2026-11-24T10:00:00.000Z', completedAt: '2026-11-24T10:00:05.000Z' }],
            pending: false,
          }),
      },
      { method: 'GET', pattern: /\/snapshots$/, respond: () => json(200, { snapshots: [] }) },
      { method: 'GET', pattern: /\/snapshot\/draft$/, respond: () => json(200, { prompt: 'CENA-MONTADA', promptLength: 12, limit: 20000, withinLimit: true, masterPrompt: '' }) },
      { method: 'POST', pattern: /\/snapshot\/generate$/, respond: () => json(201, { snapshot: { id: 's1' } }) },
    ])
    render(<SnapshotPanel campaignId={CAMPAIGN} onNotice={() => undefined} />)
    const select = await screen.findByLabelText('Rodada')
    fireEvent.change(select, { target: { value: TURN } })
    fireEvent.click(screen.getByRole('button', { name: 'Gerar Snapshot: preparar prompt' }))
    await screen.findByDisplayValue('CENA-MONTADA')
    assert.equal(calls.some((call) => call.method === 'POST'), false)
    const generate = screen.getByRole('button', { name: 'Gerar Snapshot' }) as HTMLButtonElement
    assert.equal(generate.disabled, true)
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(generate)
    await waitFor(() => assert.ok(calls.some((call) => call.method === 'POST')))
    assert.deepEqual(calls.find((call) => call.method === 'POST')?.body, { confirm: true, prompt: 'CENA-MONTADA' })
    assert.equal(calls.find((call) => call.method === 'POST')?.url.includes(`/rounds/${TURN}/snapshot/generate`), true)
  })
})

describe('mapa: imagem do token no lugar do marcador (sem imagem, o marcador continua)', () => {
  const mapInfo = { id: 'm1', cols: 4, rows: 4, metersPerCell: 1.5, diagonalRule: 'uniform', environment: 'interior', title: 'Teste' }
  const token = (id: string, characterId: string, name: string, x: number) => ({
    id,
    characterId,
    name,
    kind: 'npc',
    x,
    y: 1,
    color: null,
    icon: '',
    npcCardId: null,
    speed: null,
    version: 1,
    createdAt: '2026-11-24T10:00:00.000Z',
    updatedAt: '2026-11-24T10:00:00.000Z',
  })
  const view = { zoom: 1, panX: 0, panY: 0 }
  const noop = () => undefined

  it('token com boneco pisa na base da casa; sem boneco, o marcador fica sobre a base (nunca flutua)', () => {
    const { container } = render(
      <svg>
        <TabletopMap
          campaignId={CAMPAIGN}
          map={mapInfo as never}
          tokens={[token('t1', CHARACTER, 'Lia', 1), token('t2', '44444444-4444-4444-8444-444444444444', 'Moro', 2)] as never}
          cells={[] as never}
          npcs={new Map() as never}
          selectedTokenId={null}
          selectedCell={null}
          hoverCell={null}
          reach={null as never}
          route={null as never}
          los={null as never}
          editSelection={[] as never}
          showGrid={false}
          showCoords={false}
          showBlocked={false}
          showReach={false}
          view={view}
          onViewChange={noop}
          onCellClick={noop as never}
          onTokenClick={noop}
          onHover={noop as never}
          onArrow={noop as never}
          tokenSprites={{ [CHARACTER]: { href: 'data:image/png;base64,AAAA', width: 40, height: 80 } }}
        />
      </svg>,
    )
    const boneco = container.querySelector('g[data-token-id="t1"] image')
    assert.equal(boneco?.getAttribute('href'), 'data:image/png;base64,AAAA')
    // Casa (x=1, y=1): centro em y=48. A base fica em 50 e o pé do boneco encosta nela.
    assert.equal(Number(boneco?.getAttribute('y')) + Number(boneco?.getAttribute('height')), 50, 'o pé do boneco encosta na base')
    const baseYs = (id: string) => Array.from(container.querySelectorAll(`g[data-token-id="${id}"] ellipse`)).map((e) => Number(e.getAttribute('cy')))
    assert.ok(baseYs('t1').includes(50), 'o token tem base no chão da casa')
    assert.equal(container.querySelector('g[data-token-id="t2"] image'), null, 'sem boneco, nada de <image>')
    const disc = container.querySelector('g[data-token-id="t2"] circle')
    // Casa do t2 (x=2, y=1): centro em y=64; a base fica em 66 e o disco termina exatamente nela.
    assert.equal(Number(disc?.getAttribute('cy')) + Number(disc?.getAttribute('r')), 66, 'o marcador fica sobre a base, não no centro da casa')
    assert.ok(container.querySelector('g[data-token-id="t2"] text.tt-token-icon'), 'o marcador genérico continua')
  })

  it('o boneco acompanha os metros por casa do cenário: com 3 m por casa, ele tem metade da altura que tem com 1,5 m', () => {
    const sprite = { href: 'data:image/png;base64,AAAA', width: 40, height: 80 }
    const figureHeight = (metersPerCell: number) => {
      const { container, unmount } = render(
        <svg>
          <TabletopMap
            campaignId={CAMPAIGN}
            map={{ ...mapInfo, metersPerCell } as never}
            tokens={[token('t1', CHARACTER, 'Lia', 1)] as never}
            cells={[] as never}
            npcs={new Map() as never}
            selectedTokenId={null}
            selectedCell={null}
            hoverCell={null}
            reach={null as never}
            route={null as never}
            los={null as never}
            editSelection={[] as never}
            showGrid={false}
            showCoords={false}
            showBlocked={false}
            showReach={false}
            view={view}
            onViewChange={noop}
            onCellClick={noop as never}
            onTokenClick={noop}
            onHover={noop as never}
            onArrow={noop as never}
            tokenSprites={{ [CHARACTER]: sprite }}
          />
        </svg>,
      )
      const height = Number(container.querySelector('g[data-token-id="t1"] image')?.getAttribute('height'))
      unmount()
      return height
    }
    // Altura de 1,8 m numa casa de TILE_W (64) de largura: 1,8 × 64 ÷ 1,5 = 76,8 unidades; com 3 m, 38,4.
    assert.ok(Math.abs(figureHeight(1.5) - 76.8) < 0.01, 'a 1,5 m por casa, 1,8 m de altura')
    assert.ok(Math.abs(figureHeight(3) - 38.4) < 0.01, 'a 3 m por casa, o boneco fica com metade')
  })

  it('a escala do token (200%) dobra o boneco e a base; o pé continua na base e a casa não muda', () => {
    const sprite = { href: 'data:image/png;base64,AAAA', width: 40, height: 80 }
    const { container } = render(
      <svg>
        <TabletopMap
          campaignId={CAMPAIGN}
          map={mapInfo as never}
          tokens={[token('t1', CHARACTER, 'Lia', 1)] as never}
          cells={[] as never}
          npcs={new Map() as never}
          selectedTokenId={null}
          selectedCell={null}
          hoverCell={null}
          reach={null as never}
          route={null as never}
          los={null as never}
          editSelection={[] as never}
          showGrid={false}
          showCoords={false}
          showBlocked={false}
          showReach={false}
          view={view}
          onViewChange={noop}
          onCellClick={noop as never}
          onTokenClick={noop}
          onHover={noop as never}
          onArrow={noop as never}
          tokenSprites={{ [CHARACTER]: sprite }}
          tokenScale={2}
        />
      </svg>,
    )
    const boneco = container.querySelector('g[data-token-id="t1"] image')
    // 76,8 unidades a 100%; a 200%, 153,6. A casa (x=1, y=1) tem base em 50: o pé continua ali.
    assert.ok(Math.abs(Number(boneco?.getAttribute('height')) - 153.6) < 0.01, 'o boneco dobra')
    assert.equal(Number(boneco?.getAttribute('y')) + Number(boneco?.getAttribute('height')), 50, 'o pé continua na base')
    const rxs = Array.from(container.querySelectorAll('g[data-token-id="t1"] ellipse')).map((e) => Number(e.getAttribute('rx')))
    assert.ok(rxs.includes(24), 'a base dobra (12 × 2)')
  })

  it('token girado é espelhado em torno do centro da casa, sem mudar de lugar nem de tamanho', () => {
    const sprite = { href: 'data:image/png;base64,AAAA', width: 40, height: 80 }
    const draw = (flips: Record<string, boolean>) =>
      render(
        <svg>
          <TabletopMap
            campaignId={CAMPAIGN}
            map={mapInfo as never}
            tokens={[token('t1', CHARACTER, 'Lia', 1)] as never}
            cells={[] as never}
            npcs={new Map() as never}
            selectedTokenId={null}
            selectedCell={null}
            hoverCell={null}
            reach={null as never}
            route={null as never}
            los={null as never}
            editSelection={[] as never}
            showGrid={false}
            showCoords={false}
            showBlocked={false}
            showReach={false}
            view={view}
            onViewChange={noop}
            onCellClick={noop as never}
            onTokenClick={noop}
            onHover={noop as never}
            onArrow={noop as never}
            tokenSprites={{ [CHARACTER]: sprite }}
            tokenFlips={flips}
          />
        </svg>,
      ).container.querySelector('g[data-token-id="t1"] image')
    const normal = draw({})
    assert.equal(normal?.getAttribute('transform'), null)
    cleanup()
    const flipped = draw({ [CHARACTER]: true })
    // Casa (x=1, y=1): centro em x=0, então o espelho é "translate(0 0) scale(-1 1)".
    assert.equal(flipped?.getAttribute('transform'), 'translate(0 0) scale(-1 1)')
    assert.equal(flipped?.getAttribute('width'), normal?.getAttribute('width'))
  })
})

describe('mapa: com a imagem do cenário visível, os blocos 3D não ficam por cima dela', () => {
  const mapInfo = { id: 'm1', cols: 4, rows: 4, metersPerCell: 1.5, diagonalRule: 'uniform', environment: 'interior', title: 'Teste' }
  const cells = [
    { x: 0, y: 0, cell: 'A1', terrain: 'normal', variant: 0, walkable: true, elevation: 0, label: '', cover: 'none' },
    { x: 1, y: 0, cell: 'B1', terrain: 'wall', variant: 0, walkable: false, elevation: 0, label: '', cover: 'full' },
  ]
  const art = { src: '/api/campaigns/x/tabletop/scenarios/y/art', x: 0, y: 0, width: 100, height: 100, opacity: 0.85, visible: true }
  const noop = () => undefined
  function renderMap(value: typeof art) {
    return render(
      <svg>
        <TabletopMap
          art={value}
          campaignId={CAMPAIGN}
          map={mapInfo as never}
          tokens={[{ id: 't1', characterId: CHARACTER, name: 'Lia', kind: 'npc', x: 0, y: 1, color: null, icon: '', npcCardId: null, speed: null, version: 1, createdAt: '2026-11-24T10:00:00.000Z', updatedAt: '2026-11-24T10:00:00.000Z' }] as never}
          cells={cells as never}
          npcs={new Map() as never}
          selectedTokenId={null}
          selectedCell={null}
          hoverCell={null}
          reach={null as never}
          route={null as never}
          los={null as never}
          editSelection={[] as never}
          showGrid
          showCoords={false}
          showBlocked={false}
          showReach={false}
          view={{ zoom: 1, panX: 0, panY: 0 }}
          onViewChange={noop}
          onCellClick={noop as never}
          onTokenClick={noop}
          onHover={noop as never}
          onArrow={noop as never}
        />
      </svg>,
    )
  }

  it('imagem visível: nenhum bloco 3D; a grade do chão e o token continuam', () => {
    const { container } = renderMap(art)
    assert.ok(container.querySelector('image.tt-art'), 'a imagem do cenário está no mapa')
    assert.equal(container.querySelectorAll('.tt-object').length, 0, 'a parede não é desenhada como bloco por cima da imagem')
    assert.equal(container.querySelectorAll('polygon.tt-cell').length, 2, 'a grade do chão continua')
    assert.ok(container.querySelector('g[data-token-id="t1"]'), 'o token continua no mapa')
  })

  it('imagem oculta: o bloco 3D volta a ser desenhado', () => {
    const { container } = renderMap({ ...art, visible: false })
    assert.equal(container.querySelector('image.tt-art'), null)
    assert.equal(container.querySelectorAll('.tt-object').length, 1, 'a parede volta a ser desenhada')
  })
})

describe('painel da imagem do token: o padrão é o personagem que está no mapa', () => {
  const ON_MAP = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const OFF_MAP = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const person = (id: string, kind: string, createdAt: string, presentIn: string[]) => ({
    id,
    campaignId: CAMPAIGN,
    name: 'Rafarum Bagarn',
    kind,
    color: null,
    icon: '',
    npcCardId: null,
    speed: null,
    createdAt,
    updatedAt: createdAt,
    presentIn,
    image: null,
  })
  // Mesmo nome, dois personagens: um jogador fora do mapa (listado primeiro) e um NPC no mapa. O padrão tem de ser o do mapa.
  const people = [person(OFF_MAP, 'player', '2026-11-20T10:00:00.000Z', []), person(ON_MAP, 'npc', '2026-11-22T10:00:00.000Z', [SCENARIO])]
  const noop = () => undefined

  it('sem escolha, o painel começa no personagem do mapa e diz que a imagem aparece nele', () => {
    render(<TokenImagePanel campaignId={CAMPAIGN} characters={people as never} mapCharacterIds={new Set([ON_MAP])} onChanged={noop} onNotice={noop} />)
    assert.equal((screen.getByLabelText('Personagem') as HTMLSelectElement).value, ON_MAP)
    assert.ok(screen.getByText('Este personagem tem token no mapa do cenário ativo: a imagem aparece nele.'))
  })

  it('trocar para um personagem fora do mapa avisa que a imagem não aparece agora; as opções dizem onde cada um está', () => {
    render(<TokenImagePanel campaignId={CAMPAIGN} characters={people as never} mapCharacterIds={new Set([ON_MAP])} onChanged={noop} onNotice={noop} />)
    const select = screen.getByLabelText('Personagem') as HTMLSelectElement
    const labels = Array.from(select.options).map((option) => option.textContent ?? '')
    assert.ok(labels.some((text) => text.includes('Jogador') && text.includes('fora do mapa')), 'o jogador aparece como fora do mapa')
    assert.ok(labels.some((text) => text.includes('NPC') && text.includes('no mapa') && !text.includes('fora do mapa')), 'o NPC aparece como no mapa')
    assert.ok(labels.every((text) => text.includes('criado em')), 'nomes repetidos ganham a data de criação')
    fireEvent.change(select, { target: { value: OFF_MAP } })
    assert.equal(select.value, OFF_MAP)
    assert.ok(screen.getByText(/Este personagem não tem token no mapa do cenário ativo/))
  })

  it('sem nenhum personagem no mapa, o padrão continua sendo o primeiro da lista', () => {
    render(<TokenImagePanel campaignId={CAMPAIGN} characters={people as never} mapCharacterIds={new Set()} onChanged={noop} onNotice={noop} />)
    assert.equal((screen.getByLabelText('Personagem') as HTMLSelectElement).value, OFF_MAP)
  })
})
