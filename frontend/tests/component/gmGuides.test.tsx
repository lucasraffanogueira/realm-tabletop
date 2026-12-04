// Testes de componente do painel GM Guides: lista, editor, pré-visualização, guarda de alterações não salvas,
// conflito 409, criação, ativação, ordem, arquivamento, exclusão protegida, importação e respostas atrasadas.
// Servidor simulado com a mesma semântica da API (versões, 409, ordem e exclusão protegida).
// Executar, dentro de frontend/: npm run test:component
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { GmGuidesPanel } from '../../src/components/GmGuidesPanel'
import { delayed, installFetch, json, type RecordedCall, type Route } from './fetchMock.ts'

const CAMPAIGN = 'bb8d3ade-5a8d-46c0-9f72-e07d685c867e'
const BASE = `/api/campaigns/${CAMPAIGN}/gm-guides`

interface StoredGuide {
  id: string
  campaignId: string
  title: string
  description: string
  tags: string[]
  enabled: boolean
  archivedAt: string | null
  sortOrder: number
  origin: 'manual' | 'import_txt' | 'import_md'
  sourceFileName: string | null
  version: number
  content: string
  createdAt: string
  updatedAt: string
  revisions: { version: number; title: string; content: string; origin: string }[]
}

// Servidor simulado com estado próprio (mesma semântica do backend).
function fakeGuidesServer(initial: Array<Partial<StoredGuide> & { id: string; title: string; content: string }>) {
  const guides: StoredGuide[] = initial.map((g, index) => ({
    description: '',
    tags: [],
    enabled: true,
    archivedAt: null,
    sortOrder: index,
    origin: 'manual',
    sourceFileName: null,
    version: 1,
    createdAt: '2026-11-21T12:00:00.000Z',
    updatedAt: '2026-11-21T12:00:00.000Z',
    campaignId: CAMPAIGN,
    revisions: [{ version: 1, title: g.title, content: g.content, origin: 'create' }],
    ...g,
  }))
  const find = (id: string) => guides.find((g) => g.id === id)
  const sorted = () => [...guides].sort((a, b) => a.sortOrder - b.sortOrder)

  const routes: Route[] = [
    { method: 'GET', pattern: new RegExp(`${BASE}$`), respond: () => json(200, { guides: sorted().map(publicSummary) }) },
    {
      method: 'PUT',
      pattern: new RegExp(`${BASE}/order$`),
      respond: (_url, body) => {
        const ids = (body as { orderedIds: string[] }).orderedIds
        ids.forEach((id, index) => {
          const g = find(id)
          if (g) g.sortOrder = index
        })
        return json(200, { guides: sorted().map(publicSummary) })
      },
    },
    {
      method: 'POST',
      pattern: new RegExp(`${BASE}$`),
      respond: (_url, body) => {
        const b = body as { title: string; content: string; enabled: boolean }
        const id = `novo-${guides.length + 1}`
        const created: StoredGuide = {
          ...summaryBase(id, b.title, b.content),
          enabled: b.enabled,
          sortOrder: guides.length,
          revisions: [{ version: 1, title: b.title, content: b.content, origin: 'create' }],
        }
        guides.push(created)
        return json(201, { guide: full(created) })
      },
    },
    {
      method: 'POST',
      pattern: new RegExp(`${BASE}/import$`),
      respond: (_url, body) => {
        const b = body as { fileName: string; format: string; content: string; title?: string }
        const id = `imp-${guides.length + 1}`
        const created: StoredGuide = {
          ...summaryBase(id, b.title ?? 'Importado', b.content),
          origin: b.format === 'md' ? 'import_md' : 'import_txt',
          sourceFileName: b.fileName.split(/[\\/]/).pop() ?? null,
          sortOrder: guides.length,
          revisions: [{ version: 1, title: b.title ?? 'Importado', content: b.content, origin: 'import' }],
        }
        guides.push(created)
        return json(201, { guide: full(created), bomRemoved: false })
      },
    },
    {
      method: 'GET',
      pattern: new RegExp(`${BASE}/[^/]+$`),
      respond: (url) => {
        const id = url.slice(url.lastIndexOf('/') + 1)
        const g = find(id)
        return g ? json(200, { guide: full(g) }) : json(404, { error: 'Guia não encontrado nesta campanha.' })
      },
    },
    {
      method: 'PATCH',
      pattern: new RegExp(`${BASE}/[^/]+$`),
      respond: (url, body) => {
        const id = url.slice(url.lastIndexOf('/') + 1)
        const g = find(id)
        if (!g) return json(404, { error: 'Guia não encontrado nesta campanha.' })
        const b = body as { expectedVersion: number; title?: string; content?: string; description?: string; tags?: string[] }
        if (b.expectedVersion !== g.version) return json(409, { error: 'Este guia foi alterado em outra operação.', currentVersion: g.version })
        if (b.title !== undefined) g.title = b.title
        if (b.content !== undefined) g.content = b.content
        if (b.description !== undefined) g.description = b.description
        if (b.tags !== undefined) g.tags = b.tags
        g.version += 1
        g.revisions.push({ version: g.version, title: g.title, content: g.content, origin: 'update' })
        return json(200, { guide: full(g), changed: true })
      },
    },
    {
      method: 'PATCH',
      pattern: new RegExp(`${BASE}/[^/]+/state$`),
      respond: (url, body) => {
        const id = url.split('/')[url.split('/').length - 2]
        const g = find(id)
        if (!g) return json(404, { error: 'Guia não encontrado nesta campanha.' })
        const b = body as { enabled?: boolean; archived?: boolean }
        if (b.enabled !== undefined) g.enabled = b.enabled
        if (b.archived !== undefined) g.archivedAt = b.archived ? '2026-11-21T13:00:00.000Z' : null
        return json(200, { guide: full(g) })
      },
    },
    {
      method: 'DELETE',
      pattern: new RegExp(`${BASE}/[^/]+$`),
      respond: (url, body) => {
        const id = url.slice(url.lastIndexOf('/') + 1)
        const g = find(id)
        if (!g) return json(404, { error: 'Guia não encontrado nesta campanha.' })
        if (g.archivedAt === null) return json(409, { error: 'Arquive o guia antes de excluí-lo definitivamente. Nada foi apagado.' })
        if ((body as { confirmTitle: string }).confirmTitle !== g.title) return json(400, { error: 'O título digitado não confere.' })
        guides.splice(guides.indexOf(g), 1)
        return new Response(null, { status: 204 })
      },
    },
    {
      method: 'GET',
      pattern: new RegExp(`${BASE}/[^/]+/revisions$`),
      respond: (url) => {
        const id = url.split('/')[url.split('/').length - 2]
        const g = find(id)
        if (!g) return json(404, { error: 'Guia não encontrado nesta campanha.' })
        return json(200, {
          revisions: [...g.revisions].reverse().map((r) => ({
            id: `${g.id}-r${r.version}`,
            guideId: g.id,
            version: r.version,
            origin: r.origin,
            title: r.title,
            contentCharacters: Array.from(r.content).length,
            createdAt: '2026-11-21T12:00:00.000Z',
          })),
        })
      },
    },
    {
      method: 'GET',
      pattern: new RegExp(`${BASE}/[^/]+/revisions/\\d+$`),
      respond: (url) => {
        const parts = url.split('/')
        const version = Number(parts[parts.length - 1])
        const g = find(parts[parts.length - 3])
        const r = g?.revisions.find((x) => x.version === version)
        return r ? json(200, { revision: { id: `${g!.id}-r${version}`, guideId: g!.id, version, origin: r.origin, title: r.title, description: '', tags: [], content: r.content, contentCharacters: Array.from(r.content).length, createdAt: '2026-11-21T12:00:00.000Z' } }) : json(404, { error: 'Versão não encontrada para este guia.' })
      },
    },
  ]

  return { routes, guides }
}

function publicSummary(g: StoredGuide) {
  const { content, revisions: _revisions, ...rest } = g
  return { ...rest, archived: g.archivedAt !== null, contentCharacters: Array.from(content).length }
}

function summaryBase(id: string, title: string, content: string): StoredGuide {
  return {
    id,
    campaignId: CAMPAIGN,
    title,
    description: '',
    tags: [],
    enabled: true,
    archivedAt: null,
    sortOrder: 0,
    origin: 'manual',
    sourceFileName: null,
    version: 1,
    content,
    createdAt: '2026-11-21T12:00:00.000Z',
    updatedAt: '2026-11-21T12:00:00.000Z',
    revisions: [],
  }
}

function full(g: StoredGuide) {
  const { revisions: _revisions, ...rest } = g
  return { ...rest, archived: g.archivedAt !== null, contentCharacters: Array.from(g.content).length }
}

const restorers: Array<() => void> = []
afterEach(() => {
  cleanup()
  while (restorers.length > 0) restorers.pop()?.()
})

function mount(routes: Route[]): { calls: RecordedCall[] } {
  const mock = installFetch(routes)
  restorers.push(mock.restore)
  return mock
}

const noop = () => undefined
function panel() {
  return <GmGuidesPanel campaignId={CAMPAIGN} onUnsavedChange={noop} onBusyChange={noop} />
}

const seed = () => [
  { id: 'g-regras', title: 'Regras do mundo', content: 'Magia custa vida.', enabled: true },
  { id: 'g-estilo', title: 'Estilo de narração', content: 'Frases curtas.', enabled: true },
  { id: 'g-antigo', title: 'Rascunho antigo', content: 'Não usar.', enabled: false },
]

describe('GM Guides: lista e editor', () => {
  it('lista os guias com estado (ativo, inativo) e mostra o conjunto ativo', async () => {
    const { routes } = fakeGuidesServer(seed())
    mount(routes)
    render(panel())
    await screen.findByText('Regras do mundo')
    assert.ok(screen.getByText('Rascunho antigo'))
    assert.ok(screen.getByRole('button', { name: /Conjunto ativo \(2\)/ }))
  })

  it('abrir um guia mostra o texto original integral no modo Editar', async () => {
    const { routes } = fakeGuidesServer(seed())
    mount(routes)
    render(panel())
    fireEvent.click(await screen.findByRole('button', { name: /^Regras do mundo/ }))
    const textarea = (await screen.findByLabelText('Conteúdo integral do guia')) as HTMLTextAreaElement
    assert.equal(textarea.value, 'Magia custa vida.')
  })

  it('salvar envia só o campo alterado com a versão atual e mostra a nova versão', async () => {
    const { routes } = fakeGuidesServer(seed())
    const mock = mount(routes)
    render(panel())
    fireEvent.click(await screen.findByRole('button', { name: /^Regras do mundo/ }))
    const title = (await screen.findByLabelText('Título')) as HTMLInputElement
    fireEvent.change(title, { target: { value: 'Regras revisadas' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar alterações' }))
    await screen.findByText(/Alterações salvas\. Versão 2\./)
    const patch = mock.calls.find((c) => c.method === 'PATCH' && c.url.endsWith('/g-regras'))
    assert.deepEqual(patch?.body, { expectedVersion: 1, title: 'Regras revisadas' })
  })

  it('conflito (409): o texto digitado continua na tela e a versão atual é oferecida', async () => {
    const { routes, guides } = fakeGuidesServer(seed())
    mount(routes)
    render(panel())
    fireEvent.click(await screen.findByRole('button', { name: /^Regras do mundo/ }))
    const textarea = (await screen.findByLabelText('Conteúdo integral do guia')) as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'Minha versão' } })
    guides[0].version = 5
    fireEvent.click(screen.getByRole('button', { name: 'Salvar alterações' }))
    await screen.findByRole('button', { name: 'Recarregar versão atual' })
    assert.equal(textarea.value, 'Minha versão', 'o texto digitado não pode desaparecer no conflito')
  })

  it('pré-visualizar mostra Markdown formatado e bloqueia script, sem alterar o texto original', async () => {
    const content = '**Forte** e <script>window.__gm_pwned = true</script>fim'
    const { routes } = fakeGuidesServer([{ id: 'g-x', title: 'Preview', content }])
    mount(routes)
    render(panel())
    fireEvent.click(await screen.findByRole('button', { name: /^Preview/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Pré-visualizar' }))
    const region = await screen.findByRole('region', { name: 'Pré-visualização do guia' })
    assert.equal(region.querySelector('strong')?.textContent, 'Forte')
    assert.equal(region.querySelector('script'), null)
    assert.equal((window as unknown as Record<string, unknown>).__gm_pwned, undefined)
    fireEvent.click(screen.getByRole('button', { name: 'Editar texto original' }))
    assert.equal((screen.getByLabelText('Conteúdo integral do guia') as HTMLTextAreaElement).value, content)
  })

  it('migração 0006 ausente: estado de indisponível explicado, sem criação', async () => {
    mount([
      {
        method: 'GET',
        pattern: new RegExp(`${BASE}$`),
        respond: () => json(503, { error: 'Os GM Guides ainda não estão disponíveis neste banco (migração 0006 pendente).', code: 'gm_guides_migration_pending' }),
      },
    ])
    render(panel())
    await screen.findByText('GM Guides indisponíveis neste banco')
    assert.equal((screen.getByRole('button', { name: 'Novo guia' }) as HTMLButtonElement).disabled, true, 'criar fica desabilitado enquanto a migração está pendente')
  })
})

describe('GM Guides: guarda de alterações não salvas', () => {
  it('trocar de guia com alterações pede confirmação; "Continuar editando" mantém o texto', async () => {
    const { routes } = fakeGuidesServer(seed())
    mount(routes)
    render(panel())
    fireEvent.click(await screen.findByRole('button', { name: /^Regras do mundo/ }))
    const textarea = (await screen.findByLabelText('Conteúdo integral do guia')) as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'Rascunho em curso' } })
    fireEvent.click(screen.getByRole('button', { name: /^Estilo de narração/ }))
    const dialog = await screen.findByRole('alertdialog')
    assert.ok(within(dialog).getByText(/alterações não salvas neste guia/))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continuar editando' }))
    assert.equal((screen.getByLabelText('Conteúdo integral do guia') as HTMLTextAreaElement).value, 'Rascunho em curso')
  })

  it('"Descartar alterações" troca de guia sem perder o texto que já estava salvo', async () => {
    const { routes } = fakeGuidesServer(seed())
    mount(routes)
    render(panel())
    fireEvent.click(await screen.findByRole('button', { name: /^Regras do mundo/ }))
    const textarea = (await screen.findByLabelText('Conteúdo integral do guia')) as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'descartável' } })
    fireEvent.click(screen.getByRole('button', { name: /^Estilo de narração/ }))
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Descartar alterações' }))
    await screen.findByDisplayValue('Frases curtas.')
    assert.equal(screen.queryByDisplayValue('descartável'), null)
  })

  it('resposta atrasada de um guia antigo não sobrescreve o guia escolhido depois', async () => {
    const slow = delayed(json(200, { guide: { ...full(summaryBase('g-regras', 'Regras do mundo', 'TEXTO ANTIGO ATRASADO')), archived: false, contentCharacters: 20 } }))
    const { routes } = fakeGuidesServer(seed())
    // Rota lenta só para o guia antigo; os demais guias continuam respondendo pela rota geral.
    routes.unshift({
      method: 'GET',
      pattern: /\/gm-guides\/g-regras$/,
      respond: () => slow.promise,
    })
    mount(routes)
    render(panel())
    fireEvent.click(await screen.findByRole('button', { name: /^Regras do mundo/ }))
    fireEvent.click(await screen.findByRole('button', { name: /^Estilo de narração/ }))
    await screen.findByDisplayValue('Frases curtas.')
    slow.release()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal((screen.getByLabelText('Conteúdo integral do guia') as HTMLTextAreaElement).value, 'Frases curtas.')
    assert.equal(screen.queryByText('TEXTO ANTIGO ATRASADO'), null)
  })
})

describe('GM Guides: criação, ativação, ordem e arquivamento', () => {
  it('criar um guia envia título, conteúdo e ativo, e o abre na tela', async () => {
    const { routes } = fakeGuidesServer([])
    const mock = mount(routes)
    render(panel())
    fireEvent.click(await screen.findByRole('button', { name: 'Novo guia' }))
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: 'Mapa da cidade' } })
    fireEvent.change(screen.getByLabelText('Conteúdo integral'), { target: { value: 'Portão norte fechado.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Criar guia' }))
    await screen.findByLabelText('Conteúdo integral do guia')
    const post = mock.calls.find((c) => c.method === 'POST' && c.url.endsWith('/gm-guides'))
    assert.deepEqual(post?.body, { title: 'Mapa da cidade', description: '', content: 'Portão norte fechado.', tags: [], enabled: true })
  })

  it('desativar um guia envia só o estado (sem nova versão de conteúdo)', async () => {
    const { routes } = fakeGuidesServer(seed())
    const mock = mount(routes)
    render(panel())
    await screen.findByText('Regras do mundo')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ativar Regras do mundo no conjunto' }))
    await screen.findByRole('button', { name: /Conjunto ativo \(1\)/ })
    const put = mock.calls.find((c) => c.method === 'PATCH' && c.url.endsWith('/g-regras/state'))
    assert.deepEqual(put?.body, { enabled: false })
  })

  it('reordenar com as setas envia a nova ordem completa', async () => {
    const { routes } = fakeGuidesServer(seed())
    const mock = mount(routes)
    render(panel())
    await screen.findByText('Estilo de narração')
    fireEvent.click(screen.getByRole('button', { name: 'Subir prioridade de Estilo de narração' }))
    // A chamada PUT sai de forma assíncrona: espera o registro antes de conferir o corpo.
    await waitFor(() => assert.ok(mock.calls.some((c) => c.method === 'PUT')))
    const put = mock.calls.find((c) => c.method === 'PUT')
    assert.deepEqual(put?.body, { orderedIds: ['g-estilo', 'g-regras', 'g-antigo'] })
  })

  it('arquivar pede confirmação e não apaga o texto', async () => {
    const { routes, guides } = fakeGuidesServer(seed())
    mount(routes)
    render(panel())
    fireEvent.click(await screen.findByRole('button', { name: /^Regras do mundo/ }))
    await screen.findByLabelText('Conteúdo integral do guia')
    fireEvent.click(screen.getByRole('button', { name: 'Arquivar guia' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sim, arquivar' }))
    await screen.findByRole('button', { name: 'Desarquivar guia' })
    assert.equal(guides[0].content, 'Magia custa vida.')
  })

  it('excluir definitivamente exige arquivar antes e digitar o título exato', async () => {
    const { routes, guides } = fakeGuidesServer([{ id: 'g-arq', title: 'Para apagar', content: 'Conteúdo final', enabled: false, archivedAt: '2026-11-21T10:00:00.000Z' }])
    mount(routes)
    render(panel())
    fireEvent.click(await screen.findByRole('button', { name: /^Para apagar/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Excluir definitivamente…' }))
    const confirm = screen.getByRole('button', { name: 'Excluir definitivamente' }) as HTMLButtonElement
    assert.equal(confirm.disabled, true)
    fireEvent.change(screen.getByLabelText('Título do guia'), { target: { value: 'para apagar' } })
    assert.equal(confirm.disabled, true, 'título diferente de maiúsculas não confere')
    fireEvent.change(screen.getByLabelText('Título do guia'), { target: { value: 'Para apagar' } })
    assert.equal(confirm.disabled, false)
    fireEvent.click(confirm)
    await screen.findByText('Selecione um guia')
    assert.equal(guides.length, 0)
  })
})

describe('GM Guides: importação e histórico', () => {
  it('importar um .txt com BOM envia o texto sem a marca e lista o resultado', async () => {
    const { routes } = fakeGuidesServer([])
    const mock = mount(routes)
    const { container } = render(panel())
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File([new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('Capítulo 1\r\nFim')])], 'Cenário - Torre.txt')
    fireEvent.change(input, { target: { files: [file] } })
    await screen.findByText(/Importado como "Cenário - Torre"/)
    const post = mock.calls.find((c) => c.method === 'POST' && c.url.endsWith('/import'))
    // O navegador informa o BOM retirado (o texto enviado já vem sem ele): o contrato carrega essa informação.
    assert.deepEqual(post?.body, { fileName: 'Cenário - Torre.txt', format: 'txt', content: 'Capítulo 1\r\nFim', title: 'Cenário - Torre', bomRemoved: true })
    assert.ok(screen.getByText(/Nenhum guia existente é substituído/))
  })

  it('arquivo não suportado é recusado na própria tela, sem envio', async () => {
    const { routes } = fakeGuidesServer([])
    const mock = mount(routes)
    const { container } = render(panel())
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['x'], 'planilha.xlsx')] } })
    await screen.findByText(/Formato não aceito/)
    assert.equal(mock.calls.filter((c) => c.method === 'POST').length, 0)
  })

  it('histórico lista versões e mostra o texto de uma versão anterior como texto puro', async () => {
    const { routes, guides } = fakeGuidesServer(seed())
    mount(routes)
    render(panel())
    fireEvent.click(await screen.findByRole('button', { name: /^Regras do mundo/ }))
    await screen.findByLabelText('Conteúdo integral do guia')
    guides[0].version = 2
    guides[0].revisions.push({ version: 2, title: 'Regras do mundo', content: 'Nova **versão**', origin: 'update' })
    guides[0].content = 'Nova **versão**'
    fireEvent.click(screen.getByRole('button', { name: 'Histórico de versões' }))
    fireEvent.click((await screen.findAllByRole('button', { name: 'Ver' }))[1])
    const view = await screen.findByRole('region', { name: 'Texto da versão 1' })
    assert.equal(view.querySelector('pre')?.textContent, 'Magia custa vida.')
  })
})
