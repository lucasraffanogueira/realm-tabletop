// Botão Snapshot no fim da narração: o clique usa o prompt de snapshot da campanha, gera a cena daquela rodada e mostra a imagem
// no próprio quadro. Sem a rodada da mensagem, não há botão. Servidor simulado.
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SnapshotButton } from '../../src/components/SnapshotButton'
import { installFetch, json, type RecordedCall, type Route } from './fetchMock.ts'

const CAMPAIGN = '2f4c1a9e-7b3d-4e5f-8a6b-1c2d3e4f5a6b'
const TURN = '33333333-3333-4333-8333-333333333333'
const snapshot = { id: 's1', turnId: TURN, prompt: 'p', provider: 'gemini', model: 'm', mimeType: 'image/png', byteSize: 1, pixelWidth: 1, pixelHeight: 1, createdAt: '2026-11-25T10:00:00.000Z', imageUrl: '/campaigns/x/snapshots/s1/image' }

const restorers: Array<() => void> = []
afterEach(() => {
  cleanup()
  while (restorers.length > 0) restorers.pop()?.()
})

function mount(routes: Route[], props: { turnId: string | null; existing: typeof snapshot | null; onGenerated?: () => void }): RecordedCall[] {
  const mock = installFetch(routes)
  restorers.push(mock.restore)
  render(<SnapshotButton campaignId={CAMPAIGN} turnId={props.turnId} existing={props.existing} onGenerated={props.onGenerated ?? (() => undefined)} />)
  return mock.calls
}

describe('botão Snapshot da narração', () => {
  it('um clique gera a cena da rodada com o prompt de snapshot da campanha', async () => {
    let generated = 0
    const calls = mount(
      [
        { method: 'GET', pattern: /\/rounds\/[^/]+\/snapshot\/draft$/, respond: () => json(200, { prompt: 'PROMPT-SNAPSHOT', promptLength: 15, limit: 20000, withinLimit: true, masterPrompt: '' }) },
        { method: 'POST', pattern: /\/rounds\/[^/]+\/snapshot\/generate$/, respond: () => json(201, { snapshot }) },
      ],
      { turnId: TURN, existing: null, onGenerated: () => (generated += 1) },
    )
    fireEvent.click(screen.getByRole('button', { name: 'Snapshot' }))
    await waitFor(() => assert.equal(generated, 1))
    assert.deepEqual(calls.find((c) => c.method === 'POST')?.body, { confirm: true, prompt: 'PROMPT-SNAPSHOT' })
    assert.match(calls.find((c) => c.method === 'POST')?.url ?? '', new RegExp(`/rounds/${TURN}/snapshot/generate$`))
  })

  it('com snapshot já gerado, mostra a imagem no quadro e deixa esconder; sem rodada, não há botão', () => {
    mount([], { turnId: TURN, existing: snapshot })
    assert.ok(screen.getByRole('img', { name: 'Snapshot da cena desta narração' }))
    fireEvent.click(screen.getByRole('button', { name: 'Esconder cena' }))
    assert.equal(screen.queryByRole('img', { name: 'Snapshot da cena desta narração' }), null)
    cleanup()
    mount([], { turnId: null, existing: null })
    assert.equal(screen.queryByRole('button', { name: 'Snapshot' }), null)
  })
})
