// Pastas dos GM Guides (COMANDO 079, item 5): criar pasta, mover guia, recolher e excluir pasta sem apagar guias.
// Servidor simulado com a mesma semântica da API de organização. Nenhum conteúdo de guia é alterado.
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { GmGuidesPanel } from '../../src/components/GmGuidesPanel'
import { installFetch, json, type RecordedCall, type Route } from './fetchMock.ts'

const CAMPAIGN = 'bb8d3ade-5a8d-46c0-9f72-e07d685c867e'
const BASE = `/api/campaigns/${CAMPAIGN}/gm-guides`

const guide = (id: string, title: string) => ({
  id,
  campaignId: CAMPAIGN,
  title,
  description: '',
  tags: [],
  enabled: true,
  archived: false,
  archivedAt: null,
  sortOrder: 0,
  origin: 'manual',
  sourceFileName: null,
  version: 1,
  contentCharacters: 12,
  createdAt: '2026-11-21T12:00:00.000Z',
  updatedAt: '2026-11-21T12:00:00.000Z',
})

const restorers: Array<() => void> = []
afterEach(() => {
  cleanup()
  while (restorers.length > 0) restorers.pop()?.()
})

function fakeFolderServer(initialFolders: Array<{ id: string; name: string; collapsed: boolean }>, initialAssignments: Record<string, string>) {
  const folders = initialFolders.map((f) => ({ ...f }))
  const assignments: Record<string, string> = { ...initialAssignments }
  const guides = [guide('g1', 'Regras do mundo'), guide('g2', 'Estilo de narração')]
  const state = () => ({ folders: folders.map((f) => ({ ...f })), assignments: { ...assignments } })
  const routes: Route[] = [
    { method: 'GET', pattern: new RegExp(`${BASE}$`), respond: () => json(200, { guides }) },
    { method: 'GET', pattern: new RegExp(`${BASE}/folders$`), respond: () => json(200, state()) },
    {
      method: 'POST',
      pattern: new RegExp(`${BASE}/folders$`),
      respond: (_url, body) => {
        const name = (body as { name: string }).name
        folders.push({ id: `f-${folders.length + 1}`, name, collapsed: false })
        return json(201, { folder: folders[folders.length - 1] })
      },
    },
    {
      method: 'PUT',
      pattern: new RegExp(`${BASE}/folders/[^/]+/collapsed$`),
      respond: (url, body) => {
        const id = url.split('/folders/')[1].split('/')[0]
        const folder = folders.find((f) => f.id === id)
        if (folder) folder.collapsed = (body as { collapsed: boolean }).collapsed
        return json(200, { folder })
      },
    },
    {
      method: 'PUT',
      pattern: new RegExp(`${BASE}/[^/]+/folder$`),
      respond: (url, body) => {
        const guideId = url.split('/gm-guides/')[1].split('/')[0]
        const folderId = (body as { folderId: string | null }).folderId
        if (folderId === null) delete assignments[guideId]
        else assignments[guideId] = folderId
        return json(200, state())
      },
    },
    {
      method: 'DELETE',
      pattern: new RegExp(`${BASE}/folders/[^/]+$`),
      respond: (url) => {
        const id = url.split('/folders/')[1]
        const index = folders.findIndex((f) => f.id === id)
        if (index >= 0) folders.splice(index, 1)
        let moved = 0
        for (const [guideId, folderId] of Object.entries(assignments)) {
          if (folderId === id) {
            delete assignments[guideId]
            moved += 1
          }
        }
        return json(200, { movedGuides: moved, state: state() })
      },
    },
  ]
  return { routes, folders, assignments }
}

function mount(routes: Route[]): { calls: RecordedCall[] } {
  const mock = installFetch(routes)
  restorers.push(mock.restore)
  render(<GmGuidesPanel campaignId={CAMPAIGN} onUnsavedChange={() => undefined} onBusyChange={() => undefined} />)
  return mock
}

describe('GM Guides: pastas (COMANDO 079)', () => {
  it('cria uma pasta pelo nome digitado e mostra o aviso', async () => {
    const { routes, folders } = fakeFolderServer([], {})
    const mock = mount(routes)
    await screen.findByText('Regras do mundo')
    fireEvent.change(screen.getByLabelText('Nome da nova pasta'), { target: { value: 'Lore' } })
    fireEvent.click(screen.getByRole('button', { name: 'Criar pasta' }))
    assert.ok(await screen.findByText('Pasta "Lore" criada.'))
    assert.equal(folders.length, 1)
    assert.deepEqual(mock.calls.find((c) => c.method === 'POST')?.body, { name: 'Lore' })
  })

  it('move um guia para a pasta pelo seletor, sem alterar o guia', async () => {
    const { routes, folders, assignments } = fakeFolderServer([{ id: 'f-lore', name: 'Lore', collapsed: false }], {})
    const mock = mount(routes)
    await screen.findByText('Estilo de narração')
    fireEvent.change(screen.getByLabelText('Pasta de Estilo de narração'), { target: { value: 'f-lore' } })
    await waitFor(() => assert.equal(assignments.g2, 'f-lore'))
    const put = mock.calls.find((c) => c.method === 'PUT' && c.url.endsWith('/g2/folder'))
    assert.deepEqual(put?.body, { folderId: 'f-lore' })
    const section = await screen.findByRole('region', { name: 'Pasta Lore' })
    assert.ok(within(section).getByRole('button', { name: /^Estilo de narração/ }))
    assert.equal(folders.length, 1)
  })

  it('recolher a pasta esconde os guias e guarda o estado; excluir a pasta devolve os guias à raiz', async () => {
    const { routes, assignments } = fakeFolderServer([{ id: 'f-lore', name: 'Lore', collapsed: false }], { g1: 'f-lore' })
    mount(routes)
    const section = await screen.findByRole('region', { name: 'Pasta Lore' })
    const toggle = within(section).getByRole('button', { name: /^▾ Lore/ })
    assert.equal(toggle.getAttribute('aria-expanded'), 'true')
    fireEvent.click(toggle)
    await waitFor(() => assert.equal(screen.getByRole('button', { name: /^▸ Lore/ }).getAttribute('aria-expanded'), 'false'))
    assert.equal(within(screen.getByRole('region', { name: 'Pasta Lore' })).queryByRole('button', { name: /^Regras do mundo/ }), null)

    fireEvent.click(screen.getByRole('button', { name: 'Excluir pasta Lore' }))
    assert.ok(await screen.findByText(/nenhum guia foi apagado/))
    assert.equal(assignments.g1, undefined)
    assert.ok(await screen.findByRole('button', { name: /^Regras do mundo/ }), 'o guia continua na lista, agora na raiz')
  })
})
