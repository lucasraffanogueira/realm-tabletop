// GM Guides (reconstrução visual): "Expandir" mostra a prévia do texto salvo na lista; "Ler integral" abre a leitura
// completa na área larga do painel (formatada ou texto original); "Editar" abre o editor. Ler não altera nenhum guia.
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { GmGuidesPanel } from '../../src/components/GmGuidesPanel'
import { installFetch, json, type RecordedCall, type Route } from './fetchMock.ts'

const CAMPAIGN = 'bb8d3ade-5a8d-46c0-9f72-e07d685c867e'
const BASE = `/api/campaigns/${CAMPAIGN}/gm-guides`
const TEXT = 'Linha um do guia.\n\n**Negrito literal** e <b>tag</b> que não deve virar HTML.'

const summary = (id: string, title: string) => ({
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
  contentCharacters: TEXT.length,
  createdAt: '2026-11-21T12:00:00.000Z',
  updatedAt: '2026-11-21T12:00:00.000Z',
})

const restorers: Array<() => void> = []
afterEach(() => {
  cleanup()
  while (restorers.length > 0) restorers.pop()?.()
})

function mount(routes: Route[]): { calls: RecordedCall[] } {
  const mock = installFetch(routes)
  restorers.push(mock.restore)
  render(<GmGuidesPanel campaignId={CAMPAIGN} onUnsavedChange={() => undefined} onBusyChange={() => undefined} />)
  return mock
}

const routes = (): Route[] => [
  { method: 'GET', pattern: new RegExp(`${BASE}$`), respond: () => json(200, { guides: [summary('g1', 'Regras do mundo')] }) },
  { method: 'GET', pattern: new RegExp(`${BASE}/folders$`), respond: () => json(200, { folders: [], assignments: {} }) },
  {
    method: 'GET',
    pattern: new RegExp(`${BASE}/g1$`),
    respond: () => json(200, { guide: { ...summary('g1', 'Regras do mundo'), content: TEXT, version: 1 } }),
  },
]

describe('GM Guides: prévia expansível na lista', () => {
  it('"Expandir" mostra a prévia do texto salvo como texto puro, e "Recolher" a esconde', async () => {
    mount(routes())
    await screen.findByText('Regras do mundo')
    const toggle = screen.getByRole('button', { name: 'Expandir prévia de Regras do mundo' })
    assert.equal(toggle.getAttribute('aria-expanded'), 'false')
    fireEvent.click(toggle)
    const region = await screen.findByRole('region', { name: 'Texto de Regras do mundo' })
    assert.equal(screen.getByRole('button', { name: 'Recolher prévia de Regras do mundo' }).getAttribute('aria-expanded'), 'true')
    assert.equal(region.querySelector('pre')?.textContent, TEXT)
    assert.equal(region.querySelector('b'), null, 'a prévia não interpreta HTML')
    fireEvent.click(screen.getByRole('button', { name: 'Recolher prévia de Regras do mundo' }))
    await waitFor(() => assert.ok(screen.queryByRole('region', { name: 'Texto de Regras do mundo' }) === null))
  })
})

describe('GM Guides: leitura integral na área larga', () => {
  it('"Ler integral" abre a leitura formatada com a renderização segura (negrito, sem asteriscos nem HTML solto)', async () => {
    mount(routes())
    await screen.findByText('Regras do mundo')
    fireEvent.click(screen.getByRole('button', { name: 'Ler integral Regras do mundo' }))
    const reader = await screen.findByRole('region', { name: 'Leitura de Regras do mundo' })
    assert.equal(within(reader).getByRole('button', { name: 'Formatado' }).getAttribute('aria-pressed'), 'true')
    assert.ok(reader.querySelector('strong'), 'o trecho em negrito vira <strong>')
    assert.equal(reader.textContent?.includes('**'), false, 'sem asteriscos de Markdown na leitura formatada')
    assert.ok(reader.textContent?.includes('Negrito literal'))
  })

  it('"Texto original" mostra exatamente o texto gravado, sem interpretação', async () => {
    mount(routes())
    await screen.findByText('Regras do mundo')
    fireEvent.click(screen.getByRole('button', { name: 'Ler integral Regras do mundo' }))
    const reader = await screen.findByRole('region', { name: 'Leitura de Regras do mundo' })
    fireEvent.click(within(reader).getByRole('button', { name: 'Texto original' }))
    const original = within(reader).getByLabelText('Texto original do guia')
    assert.equal(original.textContent, TEXT)
    assert.equal(original.querySelector('b'), null)
  })

  it('"Editar este guia" passa da leitura para o editor com o texto no campo', async () => {
    mount(routes())
    await screen.findByText('Regras do mundo')
    fireEvent.click(screen.getByRole('button', { name: 'Ler integral Regras do mundo' }))
    const reader = await screen.findByRole('region', { name: 'Leitura de Regras do mundo' })
    fireEvent.click(within(reader).getByRole('button', { name: 'Editar este guia' }))
    const textarea = await waitFor(() => screen.getByLabelText('Conteúdo integral do guia', { selector: 'textarea' }))
    assert.equal((textarea as HTMLTextAreaElement).value, TEXT)
    assert.equal(screen.queryByRole('region', { name: 'Leitura de Regras do mundo' }), null)
  })

  it('"Editar" na lista abre o editor direto', async () => {
    mount(routes())
    await screen.findByText('Regras do mundo')
    fireEvent.click(screen.getByRole('button', { name: 'Editar Regras do mundo' }))
    await waitFor(() => assert.ok(screen.getByLabelText('Conteúdo integral do guia', { selector: 'textarea' })))
  })
})
