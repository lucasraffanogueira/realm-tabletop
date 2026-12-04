// NPC Cards: grade com retrato/miniatura, imagem padrão, ordenação e etiqueta, e o retrato na edição
// (enviar binário, validar tipo/tamanho, confirmar substituição e remoção). Servidor simulado.
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { NpcCardsPanel } from '../../src/components/NpcCardsPanel'
import { installFetch, json, type RecordedCall } from './fetchMock.ts'

const CAMPAIGN = 'bb8d3ade-5a8d-46c0-9f72-e07d685c867e'
const NOW = '2026-11-21T12:00:00.000Z'
const restorers: Array<() => void> = []
afterEach(() => {
  cleanup()
  while (restorers.length > 0) restorers.pop()?.()
})

const card = (id: string, name: string, sortOrder: number, tags: string[], portrait: { hasPortrait: boolean; hasThumb: boolean; version: number | null }, updatedAt = NOW) => ({
  id, campaignId: CAMPAIGN, name, color: '#E0B25A', tags, enabled: true, archived: false, archivedAt: null, sortOrder, version: 1, createdAt: NOW, updatedAt,
  excerpt: `Trecho de ${name}`, portrait,
  description: `**${name}** descrição`, role: '', appearance: '', personality: '', relations: '', notes: '',
})
const NONE = { hasPortrait: false, hasThumb: false, version: null }

function mount(initial = [card('n1', 'Zoro', 0, ['pirata'], { hasPortrait: true, hasThumb: true, version: 11 }), card('n2', 'Álvaro', 1, ['marinha'], NONE, '2026-11-25T00:00:00.000Z')]) {
  const state = { cards: initial }
  const mock = installFetch([
    { method: 'GET', pattern: /npc-cards$/, respond: () => json(200, { cards: state.cards }) },
    { method: 'GET', pattern: /npc-cards\/n\d$/, respond: (url) => json(200, { card: state.cards.find((c) => url.endsWith(c.id)) }) },
    {
      method: 'PUT',
      pattern: /npc-cards\/n\d\/portrait/,
      respond: (url) => {
        const c = state.cards.find((x) => url.includes(`/${x.id}/`))!
        c.portrait = url.includes('size=thumb') ? { ...c.portrait, hasThumb: true } : { hasPortrait: true, hasThumb: c.portrait.hasThumb, version: 99 }
        return json(200, { ok: true })
      },
    },
    {
      method: 'DELETE',
      pattern: /npc-cards\/n\d\/portrait/,
      respond: (url) => {
        const c = state.cards.find((x) => url.includes(`/${x.id}/`))!
        c.portrait = NONE
        return json(200, { removed: true })
      },
    },
  ])
  restorers.push(mock.restore)
  render(<NpcCardsPanel campaignId={CAMPAIGN} onUnsavedChange={() => undefined} onBusyChange={() => undefined} />)
  return { calls: mock.calls as RecordedCall[], state }
}

async function openEditorOf(name: string) {
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${name}\\.`) }))
  fireEvent.click(await screen.findByRole('button', { name: 'Editar ficha' }))
  return screen.findByRole('region', { name: 'Retrato do NPC' })
}

const png = (name = 'retrato.png') => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])], name, { type: 'image/png' })

describe('NPC Cards: biblioteca e retrato', () => {
  it('a grade mostra a miniatura de quem tem retrato e a imagem padrão de quem não tem, com trecho da descrição', async () => {
    mount()
    await screen.findByRole('button', { name: /^Zoro\./ })
    const img = document.querySelector('.npc-grid img') as HTMLImageElement
    assert.match(img.getAttribute('src') ?? '', /npc-cards\/n1\/portrait\?size=thumb&v=11$/)
    assert.equal(img.alt, 'Retrato de Zoro')
    assert.equal(document.querySelectorAll('.npc-grid .npc-portrait-default').length, 1, 'Álvaro usa a imagem padrão')
    assert.ok(screen.getByText('Trecho de Zoro'))
  })

  it('ordenar por nome muda só a exibição e desliga as setas; etiqueta filtra', async () => {
    const { calls } = mount()
    await screen.findByRole('button', { name: /^Zoro\./ })
    const names = () => [...document.querySelectorAll('.npc-grid .npc-row-title')].map((e) => e.textContent)
    assert.deepEqual(names(), ['Zoro', 'Álvaro'])
    fireEvent.change(screen.getByLabelText('Ordenar por'), { target: { value: 'name' } })
    assert.deepEqual(names(), ['Álvaro', 'Zoro'])
    assert.equal((screen.getByRole('button', { name: 'Descer prioridade de Álvaro' }) as HTMLButtonElement).disabled, true)
    fireEvent.change(screen.getByLabelText('Etiqueta'), { target: { value: 'pirata' } })
    assert.deepEqual(names(), ['Zoro'])
    assert.equal(calls.filter((c) => c.method !== 'GET').length, 0, 'nada foi gravado')
  })

  it('escolher imagem envia o arquivo binário e mostra o resultado; tipo errado é recusado antes de enviar', async () => {
    const { calls } = mount()
    const region = await openEditorOf('Álvaro')
    const input = within(region).getByLabelText('Arquivo de imagem do retrato') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['<svg/>'], 'x.svg', { type: 'image/svg+xml' })] } })
    assert.match((await within(region).findByRole('alert')).textContent ?? '', /PNG, JPEG ou WebP/)
    assert.equal(calls.filter((c) => c.method === 'PUT').length, 0)
    fireEvent.change(input, { target: { files: [png()] } })
    await waitFor(() => assert.ok(calls.some((c) => c.method === 'PUT' && c.url.includes('size=full'))))
    await within(region).findByText(/Imagem guardada/)
    assert.equal(within(region).getByRole('button', { name: 'Substituir imagem' }).textContent, 'Substituir imagem')
  })

  it('substituir pede confirmação; remover pede confirmação e volta à imagem padrão', async () => {
    const { calls, state } = mount()
    const region = await openEditorOf('Zoro')
    fireEvent.change(within(region).getByLabelText('Arquivo de imagem do retrato'), { target: { files: [png('novo.png')] } })
    const confirm = await within(region).findByRole('group', { name: 'Confirmar substituição da imagem' })
    assert.equal(calls.filter((c) => c.method === 'PUT').length, 0, 'nada enviado antes de confirmar')
    fireEvent.click(within(confirm).getByRole('button', { name: 'Substituir' }))
    await waitFor(() => assert.ok(calls.some((c) => c.method === 'PUT' && c.url.includes('size=full'))))
    fireEvent.click(await within(region).findByRole('button', { name: 'Remover imagem' }))
    const removeConfirm = within(region).getByRole('group', { name: 'Confirmar remoção da imagem' })
    assert.equal(calls.filter((c) => c.method === 'DELETE').length, 0)
    fireEvent.click(within(removeConfirm).getByRole('button', { name: 'Remover imagem' }))
    await waitFor(() => assert.equal(state.cards[0].portrait.hasPortrait, false))
    await within(region).findByText(/Imagem removida/)
    assert.ok(within(region).getByRole('button', { name: 'Escolher imagem' }))
  })
})
