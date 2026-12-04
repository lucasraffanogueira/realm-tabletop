// Cartão do token no mapa: a barra muda o tamanho na hora (prévia) e salva logo depois; "Subir token" envia a imagem do
// personagem certo. Servidor simulado.
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { TokenCard } from '../../src/components/TokenCard'
import { installFetch, json, type RecordedCall, type Route } from './fetchMock.ts'

const CAMPAIGN = '2f4c1a9e-7b3d-4e5f-8a6b-1c2d3e4f5a6b'
const CHAR = '77777777-7777-4777-8777-777777777777'
const token = {
  id: 't1',
  campaignId: CAMPAIGN,
  characterId: CHAR,
  name: 'Lobo',
  kind: 'enemy',
  x: 1,
  y: 1,
  color: null,
  icon: '',
  npcCardId: null,
  speed: null,
  tokenScale: 1,
  version: 1,
  createdAt: '2026-11-25T10:00:00.000Z',
  updatedAt: '2026-11-25T10:00:00.000Z',
}

const restorers: Array<() => void> = []
afterEach(() => {
  cleanup()
  while (restorers.length > 0) restorers.pop()?.()
})

function mount(routes: Route[], handlers: { changed?: () => void; draft?: (id: string, scale: number | null) => void; flip?: (id: string) => void; hasBack?: boolean; toggleBack?: (id: string) => void } = {}): RecordedCall[] {
  const mock = installFetch(routes)
  restorers.push(mock.restore)
  render(<TokenCard campaignId={CAMPAIGN} token={token as never} onClose={() => undefined} onChanged={handlers.changed ?? (() => undefined)} onScaleDraft={handlers.draft ?? (() => undefined)} flipped={false} onFlip={handlers.flip ?? (() => undefined)} hasBack={handlers.hasBack ?? false} facingBack={false} onToggleBack={handlers.toggleBack ?? (() => undefined)} />)
  return mock.calls
}

describe('cartão do token no mapa', () => {
  it('mover a barra mostra o tamanho na hora e salva o tamanho do personagem logo depois', async () => {
    let changed = 0
    const drafts: Array<[string, number | null]> = []
    const calls = mount([{ method: 'PATCH', pattern: /\/characters\/[^/]+\/token$/, respond: () => json(200, { updated: true }) }], {
      changed: () => {
        changed += 1
      },
      draft: (id, scale) => drafts.push([id, scale]),
    })
    fireEvent.change(screen.getByRole('slider', { name: 'Tamanho do token de Lobo' }), { target: { value: '200' } })
    assert.deepEqual(drafts.at(-1), [CHAR, 2], 'o mapa recebe o tamanho novo antes de salvar')
    assert.ok(screen.getByText('200%'))
    await waitFor(() => assert.ok(calls.some((c) => c.method === 'PATCH')))
    const patch = calls.find((c) => c.method === 'PATCH')
    assert.match(patch?.url ?? '', new RegExp(`/characters/${CHAR}/token$`))
    assert.deepEqual(patch?.body, { tokenScale: 2 })
    await waitFor(() => assert.equal(changed, 1, 'o mapa recarrega depois de salvar'))
  })

  it('"Girar" espelha o token do personagem certo e não chama o servidor nem gera imagem', () => {
    const flips: string[] = []
    const calls = mount([], { flip: (id) => flips.push(id) })
    fireEvent.click(screen.getByRole('button', { name: 'Girar' }))
    assert.deepEqual(flips, [CHAR])
    assert.equal(calls.length, 0)
  })

  it('"Subir token de costas" envia a imagem para o slot de costas; "De costas" só aparece quando o personagem já tem', async () => {
    const calls = mount([{ method: 'PUT', pattern: /\/characters\/[^/]+\/image-back$/, respond: () => json(201, { image: { url: 'x', version: 1 } }) }])
    assert.equal(screen.queryByRole('button', { name: 'De costas' }), null)
    fireEvent.change(screen.getByLabelText('Arquivo do token de costas de Lobo'), { target: { files: [new File([new Uint8Array([137, 80, 78, 71])], 'costas.png', { type: 'image/png' })] } })
    await screen.findByText(/Token de costas guardado/)
    assert.match(calls.find((c) => c.method === 'PUT')?.url ?? '', new RegExp(`/characters/${CHAR}/image-back$`))
    cleanup()
    const toggled: string[] = []
    mount([], { hasBack: true, toggleBack: (id) => toggled.push(id) })
    fireEvent.click(screen.getByRole('button', { name: 'De costas' }))
    assert.deepEqual(toggled, [CHAR])
  })

  it('"Subir token" envia a imagem para o personagem do token', async () => {
    const calls = mount([{ method: 'PUT', pattern: /\/characters\/[^/]+\/image$/, respond: () => json(201, { image: { url: 'x', version: 1 } }) }])
    assert.ok(screen.getByRole('button', { name: 'Subir token' }))
    fireEvent.change(screen.getByLabelText('Arquivo do token de Lobo'), { target: { files: [new File([new Uint8Array([137, 80, 78, 71])], 'lobo.png', { type: 'image/png' })] } })
    await screen.findByText('Token guardado.')
    assert.match(calls.find((c) => c.method === 'PUT')?.url ?? '', new RegExp(`/characters/${CHAR}/image$`))
  })
})
