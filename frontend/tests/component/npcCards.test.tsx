// Testes de componente do painel NPC Cards: lista e busca, ficha para leitura, criação com cor sugerida, cor manual e
// legibilidade, edição com envio apenas do que mudou, alterações não salvas, conflito 409, arquivamento, exclusão com
// nome exato, histórico com restauração e o estado indisponível sem a migração 0007.
// Servidor simulado com a mesma semântica da API (versões, 409, arquivamento, exclusão protegida e revisões).
// Executar, dentro de frontend/: npm run test:component
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { NpcCardsPanel } from '../../src/components/NpcCardsPanel'
import { installFetch, json, type RecordedCall, type Route } from './fetchMock.ts'

const CAMPAIGN = 'bb8d3ade-5a8d-46c0-9f72-e07d685c867e'
const BASE = `/api/campaigns/${CAMPAIGN}/npc-cards`
const FIRST_COLOR = '#E0B25A'
const SECOND_COLOR = '#56CCF2'
// Segunda cor da paleta do servidor (ordem: #E0B25A, #6FCF97, #56CCF2, ...): é a sugestão quando só a primeira está em uso.
const SUGGESTED_AFTER_FIRST = '#6FCF97'

interface StoredRevision {
  version: number
  name: string
  color: string
  description: string
  role: string
  appearance: string
  personality: string
  relations: string
  notes: string
  tags: string[]
  origin: 'create' | 'update' | 'restore'
  createdAt: string
}

interface StoredCard extends StoredRevision {
  id: string
  campaignId: string
  enabled: boolean
  archivedAt: string | null
  sortOrder: number
  createdAt: string
  updatedAt: string
  revisions: StoredRevision[]
}

const TEXTS = ['description', 'role', 'appearance', 'personality', 'relations', 'notes'] as const

function summary(card: StoredCard) {
  return {
    id: card.id,
    campaignId: card.campaignId,
    name: card.name,
    color: card.color,
    tags: card.tags,
    enabled: card.enabled,
    archived: card.archivedAt !== null,
    archivedAt: card.archivedAt,
    sortOrder: card.sortOrder,
    version: card.version,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
  }
}

function full(card: StoredCard) {
  return { ...summary(card), ...Object.fromEntries(TEXTS.map((key) => [key, card[key]])) }
}

// Ficha de teste com a primeira revisão (versão 1) já registrada, como o servidor faz na criação.
function makeCard(partial: Partial<StoredCard> & { id: string; name: string }): StoredCard {
  const card: StoredCard = {
    id: partial.id,
    campaignId: CAMPAIGN,
    name: partial.name,
    color: partial.color ?? FIRST_COLOR,
    description: partial.description ?? '',
    role: partial.role ?? '',
    appearance: partial.appearance ?? '',
    personality: partial.personality ?? '',
    relations: partial.relations ?? '',
    notes: partial.notes ?? '',
    tags: partial.tags ?? [],
    origin: 'create',
    createdAt: '2026-11-21T12:00:00.000Z',
    updatedAt: '2026-11-21T12:00:00.000Z',
    enabled: partial.enabled ?? true,
    archivedAt: partial.archivedAt ?? null,
    sortOrder: partial.sortOrder ?? 0,
    version: partial.version ?? 1,
    revisions: [],
  }
  card.revisions = partial.revisions ?? [revisionOf(card, 1, 'create')]
  return card
}

function revisionOf(card: StoredCard, version: number, origin: StoredRevision['origin']): StoredRevision {
  return {
    version,
    origin,
    name: card.name,
    color: card.color,
    description: card.description,
    role: card.role,
    appearance: card.appearance,
    personality: card.personality,
    relations: card.relations,
    notes: card.notes,
    tags: [...card.tags],
    createdAt: '2026-11-21T12:00:00.000Z',
  }
}

// Servidor simulado com estado próprio.
function fakeNpcServer(initial: StoredCard[]) {
  const cards: StoredCard[] = initial.map((card, index) => ({ ...card, sortOrder: index }))
  const find = (id: string) => cards.find((card) => card.id === id)
  const sorted = () => [...cards].sort((a, b) => a.sortOrder - b.sortOrder)
  const idOf = (url: string) => url.split('/')[5]

  const routes: Route[] = [
    { method: 'GET', pattern: new RegExp(`${BASE}$`), respond: () => json(200, { cards: sorted().map(summary) }) },
    {
      method: 'GET',
      pattern: new RegExp(`${BASE}/[^/]+/revisions$`),
      respond: (url) => {
        const card = find(idOf(url))
        return card
          ? json(200, {
              revisions: [...card.revisions]
                .reverse()
                .map((r) => ({ id: `${card.id}-r${r.version}`, cardId: card.id, version: r.version, origin: r.origin, name: r.name, color: r.color, createdAt: r.createdAt })),
            })
          : json(404, { error: 'Ficha não encontrada nesta campanha.' })
      },
    },
    {
      method: 'GET',
      pattern: new RegExp(`${BASE}/[^/]+/revisions/\\d+$`),
      respond: (url) => {
        const card = find(idOf(url))
        const version = Number(url.split('/').pop())
        const revision = card?.revisions.find((r) => r.version === version)
        return revision ? json(200, { revision }) : json(404, { error: 'Versão não encontrada para esta ficha.' })
      },
    },
    {
      method: 'POST',
      pattern: new RegExp(`${BASE}/[^/]+/revisions/\\d+/restore$`),
      respond: (url, body) => {
        const card = find(idOf(url))
        const source = card?.revisions.find((r) => r.version === Number(url.split('/')[7]))
        if (!card || !source) return json(404, { error: 'Versão não encontrada para esta ficha.' })
        const expected = (body as { expectedVersion: number }).expectedVersion
        if (expected !== card.version) return json(409, { error: 'Esta ficha foi alterada em outra operação.', currentVersion: card.version })
        Object.assign(card, { name: source.name, color: source.color, tags: source.tags, ...Object.fromEntries(TEXTS.map((k) => [k, source[k]])) })
        card.version += 1
        card.revisions.push(revisionOf(card, card.version, 'restore'))
        return json(200, { card: full(card), changed: true, restoredFromVersion: source.version })
      },
    },
    {
      method: 'PUT',
      pattern: new RegExp(`${BASE}/order$`),
      respond: (_url, body) => {
        ;(body as { orderedIds: string[] }).orderedIds.forEach((id, index) => {
          const card = find(id)
          if (card) card.sortOrder = index
        })
        return json(200, { cards: sorted().map(summary) })
      },
    },
    {
      method: 'POST',
      pattern: new RegExp(`${BASE}$`),
      respond: (_url, body) => {
        const b = body as Partial<StoredCard> & { name: string; color: string | null; enabled: boolean }
        const id = `novo-${cards.length + 1}`
        const created = makeCard({
          id,
          name: b.name,
          color: b.color ?? FIRST_COLOR,
          role: b.role ?? '',
          description: b.description ?? '',
          enabled: b.enabled,
          sortOrder: cards.length,
        })
        cards.push(created)
        return json(201, { card: full(created) })
      },
    },
    {
      method: 'PATCH',
      pattern: new RegExp(`${BASE}/[^/]+/state$`),
      respond: (url, body) => {
        const card = find(idOf(url))
        if (!card) return json(404, { error: 'Ficha não encontrada nesta campanha.' })
        const b = body as { enabled?: boolean; archived?: boolean }
        if (b.enabled !== undefined) card.enabled = b.enabled
        if (b.archived !== undefined) card.archivedAt = b.archived ? '2026-11-21T13:00:00.000Z' : null
        return json(200, { card: full(card) })
      },
    },
    {
      method: 'PATCH',
      pattern: new RegExp(`${BASE}/[^/]+$`),
      respond: (url, body) => {
        const card = find(idOf(url))
        if (!card) return json(404, { error: 'Ficha não encontrada nesta campanha.' })
        const b = body as Partial<StoredCard> & { expectedVersion: number }
        if (b.expectedVersion !== card.version) {
          return json(409, { error: 'Esta ficha foi alterada em outra operação. Recarregue e tente novamente.', currentVersion: card.version })
        }
        const { expectedVersion: _e, ...patch } = b
        void _e
        const changed = Object.entries(patch).some(([key, value]) => (card as unknown as Record<string, unknown>)[key] !== value && !(key === 'tags' && JSON.stringify(card.tags) === JSON.stringify(value)))
        if (changed) {
          Object.assign(card, patch)
          card.version += 1
          card.revisions.push(revisionOf(card, card.version, 'update'))
        }
        return json(200, { card: full(card), changed })
      },
    },
    {
      method: 'DELETE',
      pattern: new RegExp(`${BASE}/[^/]+$`),
      respond: (url, body) => {
        const card = find(idOf(url))
        if (!card) return json(404, { error: 'Ficha não encontrada nesta campanha.' })
        if (card.archivedAt === null) return json(409, { error: 'Arquive a ficha antes de excluí-la definitivamente. Nada foi apagado.' })
        if ((body as { confirmName: string }).confirmName !== card.name) {
          return json(400, { error: 'O nome digitado não confere com o nome da ficha. Nada foi apagado.' })
        }
        cards.splice(cards.indexOf(card), 1)
        return new Response(null, { status: 204 })
      },
    },
    {
      method: 'GET',
      pattern: new RegExp(`${BASE}/[^/]+$`),
      respond: (url) => {
        const card = find(idOf(url))
        return card ? json(200, { card: full(card) }) : json(404, { error: 'Ficha não encontrada nesta campanha.' })
      },
    },
  ]
  return { routes, cards }
}

const restorers: Array<() => void> = []

afterEach(() => {
  cleanup()
  while (restorers.length > 0) restorers.pop()?.()
})

function mount(routes: Route[]): { calls: RecordedCall[] } {
  const mock = installFetch(routes)
  restorers.push(mock.restore)
  render(<NpcCardsPanel campaignId={CAMPAIGN} onUnsavedChange={() => undefined} onBusyChange={() => undefined} />)
  return mock
}

const writes = (calls: RecordedCall[], method: string) => calls.filter((call) => call.method === method)

async function openCard(name: string) {
  const row = await screen.findByRole('button', { name: new RegExp(`^${name}\\.`) })
  fireEvent.click(row)
  return screen.findByRole('article', { name: new RegExp(`^Ficha de ${name}$`) })
}

describe('NPC Cards: lista, busca e estados vazios', () => {
  it('sem fichas: mensagem clara e o botão Nova ficha disponível', async () => {
    mount(fakeNpcServer([]).routes)
    assert.ok(await screen.findByText(/Nenhuma ficha ainda/))
    assert.equal((screen.getByRole('button', { name: 'Nova ficha' }) as HTMLButtonElement).disabled, false)
  })

  it('a busca reduz a lista pelo nome e a ordem por setas fica bloqueada enquanto houver busca', async () => {
    const server = fakeNpcServer([makeCard({ id: 'c1', name: 'Capitã Mira', sortOrder: 0 }), makeCard({ id: 'c2', name: 'Torin', color: SECOND_COLOR, sortOrder: 1 })])
    mount(server.routes)
    await screen.findByRole('button', { name: /^Torin\./ })
    fireEvent.change(screen.getByLabelText('Buscar por nome ou etiqueta'), { target: { value: 'tor' } })
    assert.equal(screen.queryByRole('button', { name: /^Capitã Mira\./ }), null)
    const down = screen.getByRole('button', { name: 'Descer prioridade de Torin' }) as HTMLButtonElement
    assert.equal(down.disabled, true, 'com busca ativa, a posição visível não é a real: a seta fica bloqueada')
  })
})

describe('NPC Cards: ficha para leitura', () => {
  it('ao abrir, mostra a ficha organizada, a cor e a prévia da fala', async () => {
    const server = fakeNpcServer([
      makeCard({ id: 'c1', name: 'Capitã Mira', role: 'Guarda do porto', personality: 'Desconfiada', color: FIRST_COLOR, tags: ['guarda'] }),
    ])
    mount(server.routes)
    const article = await openCard('Capitã Mira')
    assert.ok(within(article).getByRole('heading', { name: 'Capitã Mira' }))
    assert.ok(within(article).getByRole('region', { name: 'Papel na história' }).textContent?.includes('Guarda do porto'))
    assert.ok(within(article).getByRole('region', { name: 'Personalidade' }).textContent?.includes('Desconfiada'))
    assert.ok(within(article).getByRole('region', { name: 'Notas livres' }).textContent?.includes('Não preenchido'))
    assert.ok(screen.getByRole('region', { name: 'Prévia da cor na narração' }))
    assert.ok(within(article).getByText(FIRST_COLOR))
  })
})

describe('NPC Cards: criação e cor', () => {
  it('a cor sugerida é a primeira livre da paleta; a criação envia nome e cor e a ficha aparece na lista', async () => {
    const server = fakeNpcServer([makeCard({ id: 'c1', name: 'Capitã Mira', color: FIRST_COLOR })])
    const mock = mount(server.routes)
    await screen.findByRole('button', { name: /^Capitã Mira\./ })
    fireEvent.click(screen.getByRole('button', { name: 'Nova ficha' }))
    const hex = screen.getByLabelText('Cor em hexadecimal') as HTMLInputElement
    assert.equal(hex.value, SUGGESTED_AFTER_FIRST, 'a primeira cor já está em uso, então a próxima livre é sugerida')
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Torin' } })
    fireEvent.click(screen.getByRole('button', { name: 'Criar ficha' }))
    await waitFor(() => assert.ok(screen.getByRole('button', { name: /^Torin\./ })))
    const post = writes(mock.calls, 'POST')[0]
    assert.equal((post.body as { name: string }).name, 'Torin')
    assert.equal((post.body as { color: string }).color, SUGGESTED_AFTER_FIRST)
    // Regressão: depois de criar, a ficha recém-criada precisa poder ser editada (o painel não pode ficar ocupado).
    await screen.findByRole('article', { name: 'Ficha de Torin' })
    assert.equal((screen.getByRole('button', { name: 'Editar ficha' }) as HTMLButtonElement).disabled, false)
  })

  it('cor manual: hexadecimal inválida mostra alerta e não muda a cor; #abc vira #AABBCC', async () => {
    mount(fakeNpcServer([]).routes)
    await screen.findByText(/Nenhuma ficha ainda/)
    fireEvent.click(screen.getByRole('button', { name: 'Nova ficha' }))
    const hex = screen.getByLabelText('Cor em hexadecimal') as HTMLInputElement
    fireEvent.change(hex, { target: { value: 'azul' } })
    assert.ok(screen.getByRole('alert').textContent?.includes('#RRGGBB'))
    fireEvent.change(hex, { target: { value: '#abc' } })
    assert.equal(hex.value, '#AABBCC')
    assert.equal(screen.queryByRole('alert'), null)
  })

  it('uma cor escura demais avisa que a fala pode ficar difícil de ler', async () => {
    mount(fakeNpcServer([]).routes)
    await screen.findByText(/Nenhuma ficha ainda/)
    fireEvent.click(screen.getByRole('button', { name: 'Nova ficha' }))
    fireEvent.change(screen.getByLabelText('Cor em hexadecimal'), { target: { value: '#222222' } })
    assert.ok(screen.getByText(/Contraste baixo: a fala pode ficar difícil de ler/))
    // Legibilidade garantida: a prévia não usa a cor ilegível e explica o motivo.
    assert.ok(screen.getByText(/Esta cor não é legível sobre o fundo: a fala aparece no texto padrão/))
    const sample = screen.getByText('"Esta é a cor da fala deste NPC."')
    assert.equal(sample.closest('span[style]'), null, 'a fala não pode carregar a cor ilegível')
  })
})

describe('NPC Cards: edição, versões e alterações não salvas', () => {
  it('editar envia só o campo alterado, com a versão atual, e confirma o salvamento', async () => {
    const server = fakeNpcServer([makeCard({ id: 'c1', name: 'Capitã Mira', role: 'Guarda', version: 3 })])
    const mock = mount(server.routes)
    const article = await openCard('Capitã Mira')
    fireEvent.click(within(article).getByRole('button', { name: 'Editar ficha' }))
    fireEvent.change(screen.getByLabelText('Papel na história'), { target: { value: 'Capitã da guarda' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar alterações' }))
    await waitFor(() => assert.ok(screen.getByText(/Alterações salvas\. Versão 4\./)))
    const patch = writes(mock.calls, 'PATCH').find((call) => !call.url.endsWith('/state'))
    assert.deepEqual(patch?.body, { expectedVersion: 3, role: 'Capitã da guarda' })
  })

  it('trocar de ficha com alterações não salvas pede confirmação; continuar editando mantém o texto', async () => {
    const server = fakeNpcServer([makeCard({ id: 'c1', name: 'Capitã Mira' }), makeCard({ id: 'c2', name: 'Torin', color: SECOND_COLOR })])
    mount(server.routes)
    const article = await openCard('Capitã Mira')
    fireEvent.click(within(article).getByRole('button', { name: 'Editar ficha' }))
    fireEvent.change(screen.getByLabelText('Personalidade'), { target: { value: 'Digitada' } })
    fireEvent.click(screen.getByRole('button', { name: /^Torin\./ }))
    const dialog = await screen.findByRole('alertdialog')
    assert.ok(within(dialog).getByText(/alterações não salvas nesta ficha/))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continuar editando' }))
    assert.equal((screen.getByLabelText('Personalidade') as HTMLTextAreaElement).value, 'Digitada')
  })

  it('conflito de versão mostra a mensagem, preserva o texto digitado e oferece recarregar', async () => {
    const server = fakeNpcServer([makeCard({ id: 'c1', name: 'Capitã Mira', version: 2 })])
    // Só o salvamento de conteúdo responde 409; o arquivamento continua funcionando.
    const routes = server.routes.map((route) =>
      route.method === 'PATCH' && !route.pattern.source.endsWith('state$')
        ? {
            ...route,
            respond: () => json(409, { error: 'Esta ficha foi alterada em outra operação. Recarregue e tente novamente.', currentVersion: 5 }),
          }
        : route,
    )
    mount(routes)
    const article = await openCard('Capitã Mira')
    fireEvent.click(within(article).getByRole('button', { name: 'Editar ficha' }))
    fireEvent.change(screen.getByLabelText('Relações'), { target: { value: 'Texto que não pode sumir' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar alterações' }))
    const alert = await screen.findByRole('alert')
    assert.ok(alert.textContent?.includes('alterada em outra operação'))
    assert.equal((screen.getByLabelText('Relações') as HTMLTextAreaElement).value, 'Texto que não pode sumir')
    assert.ok(screen.getByRole('button', { name: 'Recarregar versão atual' }))
  })
})

describe('NPC Cards: arquivamento, recuperação e exclusão', () => {
  it('arquivar pede confirmação; a ficha arquivada oferece recuperar e só depois excluir', async () => {
    const server = fakeNpcServer([makeCard({ id: 'c1', name: 'Capitã Mira' })])
    mount(server.routes)
    const article = await openCard('Capitã Mira')
    fireEvent.click(within(article).getByRole('button', { name: 'Editar ficha' }))
    fireEvent.click(screen.getByRole('button', { name: 'Arquivar ficha' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sim, arquivar' }))
    await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Recuperar ficha' })))
    assert.ok(screen.getByRole('button', { name: 'Excluir definitivamente…' }))
  })

  it('exclusão definitiva só libera o botão com o nome exato e remove a ficha', async () => {
    const server = fakeNpcServer([makeCard({ id: 'c1', name: 'Capitã Mira', archivedAt: '2026-11-21T13:00:00.000Z' })])
    const mock = mount(server.routes)
    // A ficha está arquivada: aparece no filtro "Arquivadas", que é o caminho real para encontrá-la.
    fireEvent.change(await screen.findByLabelText('Mostrar'), { target: { value: 'archived' } })
    const article = await openCard('Capitã Mira')
    fireEvent.click(within(article).getByRole('button', { name: 'Editar ficha' }))
    fireEvent.click(screen.getByRole('button', { name: 'Excluir definitivamente…' }))
    const confirm = screen.getByRole('button', { name: 'Excluir definitivamente' }) as HTMLButtonElement
    assert.equal(confirm.disabled, true)
    fireEvent.change(screen.getByLabelText('Nome da ficha'), { target: { value: 'capitã mira' } })
    assert.equal(confirm.disabled, true, 'a diferença de maiúsculas não libera a exclusão')
    fireEvent.change(screen.getByLabelText('Nome da ficha'), { target: { value: 'Capitã Mira' } })
    fireEvent.click(confirm)
    // Dentro de waitFor, comparar o elemento com null a cada tentativa faz o erro de asserção inspecionar o DOM do jsdom:
    // a espera levava ~27 s e acumulava memória. A espera usa booleano.
    await waitFor(() => assert.ok(screen.queryByRole('button', { name: /^Capitã Mira\./ }) === null))
    assert.deepEqual(writes(mock.calls, 'DELETE')[0].body, { confirmName: 'Capitã Mira' })
  })
})

describe('NPC Cards: histórico e restauração', () => {
  it('restaurar uma versão antiga pede confirmação e cria uma nova versão', async () => {
    const server = fakeNpcServer([makeCard({ id: 'c1', name: 'Capitã Mira', role: 'Antiga' })])
    const mock = mount(server.routes)
    const article = await openCard('Capitã Mira')
    fireEvent.click(within(article).getByRole('button', { name: 'Editar ficha' }))
    fireEvent.change(screen.getByLabelText('Papel na história'), { target: { value: 'Nova' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar alterações' }))
    await waitFor(() => assert.ok(screen.getByText(/Versão 2\./)))
    fireEvent.click(screen.getByRole('button', { name: 'Histórico de versões' }))
    const restore = await screen.findByRole('button', { name: 'Restaurar' })
    fireEvent.click(restore)
    fireEvent.click(screen.getByRole('button', { name: 'Sim, restaurar como nova versão' }))
    await waitFor(() => assert.ok(screen.getByText(/restaurada como nova versão 3/)))
    const restoreCall = writes(mock.calls, 'POST').find((call) => call.url.includes('/restore'))
    assert.deepEqual(restoreCall?.body, { expectedVersion: 2 })
  })
})

describe('NPC Cards: recurso indisponível sem a migração 0007', () => {
  it('mostra o estado indisponível e não permite criar nada', async () => {
    mount([
      {
        method: 'GET',
        pattern: new RegExp(`${BASE}$`),
        respond: () => json(503, { error: 'As NPC Cards ainda não estão disponíveis neste banco (migração 0007 pendente). Nada foi alterado.', code: 'npc_cards_migration_pending' }),
      },
    ])
    assert.ok(await screen.findByText('NPC Cards indisponíveis neste banco'))
    assert.equal((screen.getByRole('button', { name: 'Nova ficha' }) as HTMLButtonElement).disabled, true)
  })
})
