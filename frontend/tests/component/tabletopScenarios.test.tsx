// Biblioteca de cenários do Tabletop (Fase 4): lista e pesquisa, criar, ativar, excluir com confirmação do nome,
// transferir personagem, alinhar a imagem e vê-la como camada do mapa. Servidor simulado COM estado.
import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { TabletopPanel } from '../../src/components/TabletopPanel'
import { installFetch, json, type RecordedCall, type Route } from './fetchMock.ts'

const CAMPAIGN = '2f4c1a9e-7b3d-4e5f-8a6b-1c2d3e4f5a6b'
const NOW = '2026-11-24T10:00:00.000Z'
const restorers: Array<() => void> = []

beforeEach(() => {
  try {
    window.localStorage.clear()
  } catch {
    /* sem armazenamento */
  }
})
afterEach(() => {
  cleanup()
  while (restorers.length > 0) restorers.pop()?.()
})

interface Scen {
  id: string
  name: string
  description: string
  narrativeLocation: string
  environment: 'interior' | 'exterior' | 'regional'
  environmentLabel: string
  preset: string
  cols: number
  rows: number
  metersPerCell: number
  widthMeters: number
  heightMeters: number
  diagonalRule: 'uniform'
  active: boolean
  archived: boolean
  archivedAt: string | null
  lastVisitedAt: string | null
  version: number
  createdAt: string
  updatedAt: string
  tokenCount: number
  art: null | Record<string, unknown>
  visualPrompt: string
}

function scenario(id: string, name: string, extra: Partial<Scen> = {}): Scen {
  return {
    id,
    name,
    description: '',
    narrativeLocation: '',
    environment: 'interior',
    environmentLabel: 'Interno',
    preset: 'vazio',
    cols: 12,
    rows: 10,
    metersPerCell: 1.5,
    widthMeters: 18,
    heightMeters: 15,
    diagonalRule: 'uniform',
    active: false,
    archived: false,
    archivedAt: null,
    lastVisitedAt: null,
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
    tokenCount: 0,
    art: null,
    visualPrompt: '',
    ...extra,
  }
}

const TAVERNA = '11111111-1111-4111-8111-111111111111'
const PORTO = '22222222-2222-4222-8222-222222222222'
const KAEL = '33333333-3333-4333-8333-333333333333'

async function mount(setup: { scenarios?: Scen[]; activeId?: string; kaelIn?: string; art?: boolean } = {}) {
  const state = {
    scenarios: setup.scenarios ?? [scenario(TAVERNA, 'Taverna do Cervo', { active: true, narrativeLocation: 'Vila de Brumas', version: 3, art: setup.art ? { url: `/campaigns/${CAMPAIGN}/tabletop/scenarios/${TAVERNA}/art?v=1`, mimeType: 'image/png', pixelWidth: 800, pixelHeight: 600, byteSize: 2048, originX: 0, originY: 0, scale: 0.5, opacity: 0.85, visible: true, version: 1, updatedAt: NOW } : null }), scenario(PORTO, 'Porto de Brumas', { environment: 'exterior', environmentLabel: 'Externo', preset: 'vazio', cols: 16, rows: 12, metersPerCell: 3, widthMeters: 48, heightMeters: 36, version: 1 })],
    activeId: setup.activeId ?? TAVERNA,
    kaelIn: setup.kaelIn ?? TAVERNA,
  }
  const activeScenario = () => state.scenarios.find((s) => s.id === state.activeId)!
  const list = () => ({
    activeScenarioId: state.activeId,
    scenarios: state.scenarios.map((s) => ({ ...s, active: s.id === state.activeId, tokenCount: s.id === state.kaelIn ? 1 : 0 })),
  })
  const view = () => {
    const active = activeScenario()
    const cells = []
    for (let y = 0; y < active.rows; y += 1) for (let x = 0; x < active.cols; x += 1) cells.push({ x, y, cell: `${String.fromCharCode(65 + x)}${y + 1}`, terrain: 'normal', walkable: true, moveCost: 1, blocksSight: false, cover: 'none', elevation: 0, label: '', variant: (x + y) % 3, overridden: false })
    const tokens = state.kaelIn === active.id ? [{ id: 'pres-kael', campaignId: CAMPAIGN, name: 'Kael', kind: 'player', x: 1, y: 1, color: null, icon: '', npcCardId: null, speed: null, version: 1, createdAt: NOW, updatedAt: NOW, scenarioId: active.id, characterId: KAEL }] : []
    return {
      tabletop: { id: active.id, campaignId: CAMPAIGN, title: active.name, description: active.description, narrativeLocation: active.narrativeLocation, environment: active.environment, preset: active.preset, cols: active.cols, rows: active.rows, metersPerCell: active.metersPerCell, diagonalRule: 'uniform', active: true, archivedAt: null, lastVisitedAt: NOW, version: active.version, persisted: true, createdAt: NOW, updatedAt: NOW },
      tokens,
      cells,
    }
  }
  const characters = () => ({ characters: [{ id: KAEL, campaignId: CAMPAIGN, name: 'Kael', kind: 'player', color: null, icon: '', npcCardId: null, speed: null, createdAt: NOW, updatedAt: NOW, presentIn: state.kaelIn ? [state.kaelIn] : [] }] })
  const routes: Route[] = [
    { method: 'GET', pattern: /\/tabletop$/, respond: () => json(200, view()) },
    { method: 'GET', pattern: /\/tabletop\/history$/, respond: () => json(200, { visits: [{ scenarioId: TAVERNA, name: 'Taverna do Cervo', visitedAt: NOW, archived: false }] }) },
    { method: 'GET', pattern: /\/tabletop\/characters$/, respond: () => json(200, characters()) },
    { method: 'GET', pattern: /npc-cards$/, respond: () => json(200, { cards: [] }) },
    { method: 'GET', pattern: /\/tabletop\/scenarios(\?|$)/, respond: () => json(200, list()) },
    {
      method: 'POST',
      pattern: /\/tabletop\/scenarios$/,
      respond: (_u, body) => {
        const b = body as { name: string; environment: 'interior' | 'exterior' | 'regional'; metersPerCell: number; cols: number; rows: number; activate?: boolean }
        const created = scenario(`s-${state.scenarios.length + 1}`, b.name, { environment: b.environment, cols: b.cols, rows: b.rows, metersPerCell: b.metersPerCell })
        state.scenarios.push(created)
        if (b.activate) state.activeId = created.id
        return json(201, { scenario: created })
      },
    },
    {
      method: 'POST',
      pattern: /\/tabletop\/scenarios\/[^/]+\/activate$/,
      respond: (url) => {
        const id = url.split('/scenarios/')[1].split('/')[0]
        state.activeId = id
        return json(200, { scenario: state.scenarios.find((s) => s.id === id), changed: true, activeScenarioId: id })
      },
    },
    {
      method: 'POST',
      pattern: /\/tabletop\/travel$/,
      respond: (_u, body) => {
        const b = body as { characterId: string; toScenarioId: string; leaveBehind: boolean; activate: boolean }
        if (!b.leaveBehind) state.kaelIn = b.toScenarioId
        if (b.activate) state.activeId = b.toScenarioId
        return json(200, { travel: { characterId: b.characterId, presenceId: 'pres-kael', fromScenarioId: TAVERNA, toScenarioId: b.toScenarioId, leftBehind: b.leaveBehind, activeScenarioId: state.activeId, token: { x: 0, y: 0 } } })
      },
    },
    {
      method: 'PATCH',
      pattern: /\/tabletop\/scenarios\/[^/]+\/art$/,
      respond: (_u, body) => {
        const b = body as { expectedVersion: number; originX?: number; scale?: number }
        const target = state.scenarios.find((s) => s.id === state.activeId)!
        const art = target.art as Record<string, unknown>
        if (art.version !== b.expectedVersion) return json(409, { error: 'A imagem foi alterada em outra operação. Recarregue e tente de novo.', code: 'version_conflict', currentVersion: art.version })
        if (b.originX !== undefined) art.originX = b.originX
        if (b.scale !== undefined) art.scale = b.scale
        art.version = Number(art.version) + 1
        return json(200, { art })
      },
    },
    {
      method: 'DELETE',
      pattern: /\/tabletop\/scenarios\/[^/]+$/,
      respond: (url, body) => {
        const id = url.split('/scenarios/')[1].split('?')[0]
        const b = body as { confirmName?: string } | undefined
        const target = state.scenarios.find((s) => s.id === id)!
        if (b?.confirmName !== target.name) return json(400, { error: 'Para excluir, digite o nome exato do cenário.', code: 'confirmation_required' })
        state.scenarios = state.scenarios.filter((s) => s.id !== id)
        return new Response(null, { status: 204 })
      },
    },
    {
      method: 'PUT',
      pattern: /\/tabletop\/cells$/,
      respond: () => json(200, { tabletop: view().tabletop, changed: 0 }),
    },
  ]
  const mock = installFetch(routes)
  restorers.push(mock.restore)
  render(<TabletopPanel campaignId={CAMPAIGN} campaignName="Campanha de teste" onClose={() => undefined} advancedDefault />)
  await screen.findByRole('toolbar', { name: 'Ferramentas do Tabletop' })
  return { calls: mock.calls as RecordedCall[], state }
}

const library = () => screen.getByRole('region', { name: 'Biblioteca de cenários' })
const rowOf = (name: string) => screen.getAllByTestId('scenario-row').find((row) => within(row).queryByText(name) !== null) as HTMLElement

describe('Biblioteca de cenários: lista, pesquisa e criação', () => {
  it('lista os cenários com estado atual e local, sem medidas técnicas; a geometria aparece só ao editar', async () => {
    await mount()
    await within(library()).findByText('Porto de Brumas')
    assert.equal(within(rowOf('Taverna do Cervo')).getByText('ativo').textContent, 'ativo')
    assert.match(within(rowOf('Taverna do Cervo')).getByTestId('scenario-state').textContent ?? '', /Em uso agora/)
    assert.equal(within(rowOf('Porto de Brumas')).queryByText(/casas ·/), null, 'a lista não mostra dimensões nem escala')
    fireEvent.click(within(rowOf('Porto de Brumas')).getByRole('button', { name: 'Editar Porto de Brumas' }))
    const editForm = screen.getByRole('form', { name: 'Editar Porto de Brumas' })
    assert.match(within(editForm).getByTestId('scenario-area').textContent ?? '', /48 m × 36 m/)
    fireEvent.change(within(library()).getByLabelText('Pesquisar cenários'), { target: { value: 'PORTO' } })
    assert.equal(screen.getAllByTestId('scenario-row').length, 1)
    fireEvent.change(within(library()).getByLabelText('Pesquisar cenários'), { target: { value: 'vila de brumas' } })
    assert.equal(within(rowOf('Taverna do Cervo')).queryByText('ativo') !== null, true, 'a pesquisa acha pelo local narrativo')
  })

  it('criar cenário envia nome, ambiente, dimensões e escala; a área aparece antes de salvar', async () => {
    const { calls } = await mount()
    await within(library()).findByText('Porto de Brumas')
    fireEvent.click(within(library()).getByRole('button', { name: 'Novo cenário' }))
    const form = screen.getByRole('form', { name: 'Novo cenário' })
    fireEvent.change(within(form).getByLabelText('Nome'), { target: { value: 'Ponte das Brumas' } })
    fireEvent.change(within(form).getByLabelText('Ambiente'), { target: { value: 'exterior' } })
    fireEvent.change(within(form).getByLabelText('Colunas (letras)'), { target: { value: '20' } })
    fireEvent.change(within(form).getByLabelText('Linhas (números)'), { target: { value: '8' } })
    fireEvent.change(within(form).getByLabelText('Metros por casa'), { target: { value: '2' } })
    assert.match(within(form).getByTestId('scenario-area').textContent ?? '', /1 casa = 2 m; área de 40 m × 16 m/)
    assert.equal((within(form).getByRole('button', { name: 'Criar cenário' }) as HTMLButtonElement).disabled, false, 'o botão de criar está liberado')
    // O navegador só envia o formulário se os campos passarem na validação nativa (passo, mínimo, máximo).
    assert.equal((form as HTMLFormElement).checkValidity(), true, 'o formulário passa na validação do navegador')
    fireEvent.submit(form)
    await waitFor(() => assert.ok(calls.some((c) => c.method === 'POST' && c.url.endsWith('/scenarios')), `sem POST: ${calls.map((c) => c.method + ' ' + c.url).join(' | ')}`))
    await within(library()).findByText('Ponte das Brumas')
    const post = calls.find((c) => c.method === 'POST' && c.url.endsWith('/scenarios'))
    assert.ok(post, 'o formulário enviou o cenário ao servidor')
    const sent = post.body as Record<string, unknown>
    assert.deepEqual([sent.name, sent.environment, sent.cols, sent.metersPerCell], ['Ponte das Brumas', 'exterior', 20, 2])
  })
})

describe('Biblioteca de cenários: ativar, excluir e transferir', () => {
  it('visualizar abre a prévia sem mudar o cenário ativo nem os personagens; só o botão de entrar muda o ativo', async () => {
    const { calls, state } = await mount()
    await within(library()).findByText('Porto de Brumas')
    assert.ok(within(rowOf('Porto de Brumas')).getByText('Sem imagem'), 'sem imagem salva, a miniatura mostra o texto de lugar vazio')
    fireEvent.click(within(rowOf('Porto de Brumas')).getByRole('button', { name: 'Visualizar Porto de Brumas' }))
    const preview = screen.getByRole('dialog', { name: 'Visualizar Porto de Brumas' })
    assert.ok(within(preview).getByText('Visualizar não muda o cenário ativo nem move personagens.'))
    assert.equal(state.activeId, TAVERNA, 'o cenário ativo continua o mesmo')
    assert.equal(calls.some((c) => c.method === 'POST' && /activate/.test(c.url)), false, 'visualizar não ativa nada')
    fireEvent.click(within(preview).getByRole('button', { name: 'Entrar neste cenário' }))
    await waitFor(() => assert.equal(state.activeId, PORTO))
    assert.equal(state.kaelIn, TAVERNA, 'entrar no cenário não move ninguém')
  })

  it('ativar troca o cenário ativo sem mover personagens', async () => {
    const { calls, state } = await mount()
    await within(library()).findByText('Porto de Brumas')
    fireEvent.click(within(rowOf('Porto de Brumas')).getByRole('button', { name: 'Entrar em Porto de Brumas' }))
    await waitFor(() => assert.equal(state.activeId, PORTO))
    assert.ok(calls.some((c) => c.method === 'POST' && c.url.endsWith(`/scenarios/${PORTO}/activate`)))
    assert.equal(state.kaelIn, TAVERNA, 'Kael continua onde estava')
    await screen.findByText(/é o cenário ativo agora/)
  })

  it('excluir pede o nome exato: o botão só libera com o nome digitado, e a exclusão leva o cenário embora', async () => {
    const { calls, state } = await mount()
    await within(library()).findByText('Porto de Brumas')
    fireEvent.click(within(library()).getByRole('button', { name: 'Excluir Porto de Brumas' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Confirmar exclusão de Porto de Brumas' })
    const confirm = within(dialog).getByRole('button', { name: 'Excluir cenário' }) as HTMLButtonElement
    assert.equal(confirm.disabled, true, 'sem o nome exato, não libera')
    fireEvent.change(within(dialog).getByLabelText('Digite o nome exato para confirmar'), { target: { value: 'Porto' } })
    assert.equal(confirm.disabled, true)
    fireEvent.change(within(dialog).getByLabelText('Digite o nome exato para confirmar'), { target: { value: 'Porto de Brumas' } })
    fireEvent.click(confirm)
    await waitFor(() => assert.equal(state.scenarios.some((s) => s.id === PORTO), false))
    const del = calls.find((c) => c.method === 'DELETE' && c.url.endsWith(`/scenarios/${PORTO}`))
    assert.deepEqual(del?.body, { confirmName: 'Porto de Brumas' })
  })

  it('transferir o protagonista: sai do local anterior (sem cópia) e o destino vira o ativo', async () => {
    const { calls, state } = await mount()
    await within(library()).findByText('Porto de Brumas')
    const panel = await screen.findByRole('region', { name: 'Personagens e transferências' })
    const to = within(panel).getByLabelText('Levar para') as HTMLSelectElement
    assert.equal(to.value, PORTO, 'o destino padrão é o outro cenário')
    // Não existe mais opção de deixar cópia no local anterior: quem se desloca sai (sem cópia simultânea).
    assert.equal(within(panel).queryByLabelText('Continua no local anterior'), null, 'a cópia simultânea não é oferecida')
    fireEvent.click(within(panel).getByRole('button', { name: 'Levar Kael' }))
    await waitFor(() => assert.equal(state.kaelIn, PORTO))
    const travel = calls.find((c) => c.method === 'POST' && c.url.endsWith('/travel'))
    assert.deepEqual(travel?.body, { characterId: KAEL, toScenarioId: PORTO, leaveBehind: false, activate: true })
    assert.equal(state.activeId, PORTO)
  })
})

describe('Imagem do cenário: alinhamento e camada no mapa', () => {
  it('alinhar a imagem envia a versão e a nova origem; a imagem aparece no mapa com a opacidade escolhida', async () => {
    const { calls } = await mount({ art: true })
    const art = await screen.findByRole('region', { name: 'Imagem do cenário' })
    assert.equal((await within(art).findByTestId('art-info')).textContent, '800×600 px · 2 KB · PNG')
    const layer = await waitFor(() => {
      const el = document.querySelector('image.tt-art')
      assert.ok(el, 'camada da imagem no mapa')
      return el as SVGImageElement
    })
    assert.equal(layer.getAttribute('opacity'), '0.85')
    fireEvent.change(within(art).getByLabelText('Origem X'), { target: { value: '-5' } })
    fireEvent.click(within(art).getByRole('button', { name: 'Salvar alinhamento' }))
    await waitFor(() => assert.ok(calls.some((c) => c.method === 'PATCH' && c.url.endsWith('/art'))))
    const patch = calls.find((c) => c.method === 'PATCH' && c.url.endsWith('/art'))
    assert.equal((patch!.body as { expectedVersion: number }).expectedVersion, 1)
    assert.equal((patch!.body as { originX: number }).originX, -5)
  })

  it('marcar os quatro cantos do piso preenche origem e escala (sem gravar); só o botão de salvar envia o PATCH', async () => {
    const { calls } = await mount({ art: true })
    const art = await screen.findByRole('region', { name: 'Imagem do cenário' })
    await within(art).findByTestId('art-info')
    fireEvent.click(within(art).getByRole('button', { name: 'Marcar cantos do piso' }))
    const img = within(art).getByRole('img', { name: 'Imagem do cenário para marcar os cantos do piso' }) as HTMLElement
    // Imagem de 800 × 600 px exibida em 400 × 300 px: cada clique em (cx, cy) na tela vale (2 cx, 2 cy) em pixels da imagem.
    img.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
    // Mapa 12 × 10 (Taverna). Cantos do piso (esquerdo, cima, direito, baixo) convertidos para pixels da imagem com
    // escala 0,7 e origem (−320; 0): pixel = (posição do mapa − origem) / escala. Conta exata, sem arredondar.
    const SCALE = 0.7
    const ORIGIN = { x: -320, y: 0 }
    const toPixel = (corner: { x: number; y: number }) => ({ x: (corner.x - ORIGIN.x) / SCALE, y: (corner.y - ORIGIN.y) / SCALE })
    const clicks = [
      toPixel({ x: -320, y: 160 }),
      toPixel({ x: 0, y: 0 }),
      toPixel({ x: 384, y: 192 }),
      toPixel({ x: 64, y: 352 }),
    ]
    const clickAt = (p: { x: number; y: number }) => fireEvent.click(img, { clientX: p.x / 2, clientY: p.y / 2 })
    clickAt(clicks[0])
    assert.match(within(art).getByText(/Clique no canto de cima \(fundo\) do piso na imagem \(2 de 4\)/).textContent ?? '', /2 de 4/)
    clickAt(clicks[1])
    clickAt(clicks[2])
    clickAt(clicks[3])
    const result = within(art).getByTestId('fit-result').textContent ?? ''
    assert.match(result, /Escala 0\.7000/)
    assert.match(result, /origem \(-320\.0; -?0\.0\)/)
    // Ainda não gravou: nenhum PATCH até o usuário salvar.
    assert.equal(calls.some((c) => c.method === 'PATCH'), false, 'marcar não grava')
    fireEvent.click(within(art).getByRole('button', { name: 'Usar estes valores' }))
    assert.ok(Math.abs(Number((within(art).getByLabelText('Origem X') as HTMLInputElement).value) + 320) < 1e-6, 'origem X preenchida')
    assert.ok(Math.abs(Number((within(art).getByLabelText('Escala (unidades por px)') as HTMLInputElement).value) - 0.7) < 1e-6, 'escala preenchida')
    assert.equal(calls.some((c) => c.method === 'PATCH'), false, 'usar os valores ainda não grava')
    fireEvent.click(within(art).getByRole('button', { name: 'Salvar alinhamento' }))
    await waitFor(() => assert.ok(calls.some((c) => c.method === 'PATCH' && c.url.endsWith('/art'))))
    const patch = calls.find((c) => c.method === 'PATCH' && c.url.endsWith('/art'))
    const body = patch?.body as { originX: number; originY: number; scale: number }
    assert.ok(Math.abs(body.originX + 320) < 1e-6 && Math.abs(body.originY) < 1e-6 && Math.abs(body.scale - 0.7) < 1e-6, `PATCH ${JSON.stringify(body)}`)
  })

  it('cantos repetidos mostram o motivo e não preenchem o formulário', async () => {
    await mount({ art: true })
    const art = await screen.findByRole('region', { name: 'Imagem do cenário' })
    await within(art).findByTestId('art-info')
    fireEvent.click(within(art).getByRole('button', { name: 'Marcar cantos do piso' }))
    const img = within(art).getByRole('img', { name: 'Imagem do cenário para marcar os cantos do piso' }) as HTMLElement
    img.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
    for (let i = 0; i < 4; i += 1) fireEvent.click(img, { clientX: 100, clientY: 100 })
    assert.match(within(art).getByRole('alert').textContent ?? '', /mesmo ponto/)
    assert.equal(within(art).queryByRole('button', { name: 'Usar estes valores' }), null)
  })
})
