// Character Data hierárquico: pasta + seções + solta, Markdown, ativar/desativar, reordenar, busca, criar e excluir pasta.
// Servidor simulado com estado: cada gravação muda o que o próximo GET devolve (como o recarregamento real).
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { CharacterDataPanel } from '../../src/components/CharacterDataPanel'
import { installFetch, json, type RecordedCall } from './fetchMock.ts'

const CAMPAIGN = '2f4c1a9e-7b3d-4e5f-8a6b-1c2d3e4f5a6b'
const NOW = '2026-11-22T10:00:00.000Z'
const restorers: Array<() => void> = []
afterEach(() => {
  cleanup()
  while (restorers.length > 0) restorers.pop()?.()
})

type Sec = { id: string; campaignId: string; title: string; content: string; sortOrder: number; enabled: boolean; version: number; createdAt: string; updatedAt: string; folderId: string | null; folderEnabled: boolean }
const sec = (id: string, title: string, sortOrder: number, folderId: string | null, content = ''): Sec => ({ id, campaignId: CAMPAIGN, title, content, sortOrder, enabled: true, version: 1, createdAt: NOW, updatedAt: NOW, folderId, folderEnabled: true })
const fol = (id: string, title: string, sortOrder: number) => ({ id, campaignId: CAMPAIGN, title, sortOrder, enabled: true, version: 1, createdAt: NOW, updatedAt: NOW })

function mount() {
  const state = {
    folders: [fol('f1', 'Protagonista', 0)],
    sections: [sec('s1', 'Aparência', 0, 'f1', '**Cabelo** preto\n\n- cicatriz'), sec('s2', 'Histórico', 1, 'f1', 'Nasceu no porto.'), sec('s3', 'Poderes', 2, 'f1', 'Gomu Gomu'), sec('s4', 'Solta', 0, null, 'Texto solto')],
  }
  const mock = installFetch([
    { method: 'GET', pattern: /character-data-sections$/, respond: () => json(200, { sections: state.sections }) },
    { method: 'GET', pattern: /character-data-folders$/, respond: () => json(200, { folders: state.folders }) },
    {
      method: 'PUT',
      pattern: /character-data-order$/,
      respond: (_u, body) => {
        const order = body as { groups: Array<{ folderId: string | null; sectionIds: string[] }> }
        for (const group of order.groups) group.sectionIds.forEach((id, i) => { const s = state.sections.find((x) => x.id === id)!; s.sortOrder = i; s.folderId = group.folderId })
        return json(200, { ok: true })
      },
    },
    {
      method: 'PATCH',
      pattern: /character-data-sections\/s\d$/,
      respond: (url, body) => {
        const s = state.sections.find((x) => url.endsWith(x.id))!
        Object.assign(s, body as object, { version: s.version + 1 })
        return json(200, { section: s })
      },
    },
    { method: 'POST', pattern: /character-data-folders$/, respond: (_u, body) => { state.folders.push(fol('f2', (body as { title: string }).title, 1)); return json(201, { folder: state.folders[1] }) } },
    {
      method: 'DELETE',
      pattern: /character-data-folders\/f1/,
      respond: (url) => {
        const del = url.includes('sections=delete')
        const n = state.sections.filter((s) => s.folderId === 'f1').length
        state.sections = del ? state.sections.filter((s) => s.folderId !== 'f1') : state.sections.map((s) => (s.folderId === 'f1' ? { ...s, folderId: null } : s))
        state.folders = []
        return json(200, { deleted: true, sectionsAffected: n, sections: del ? 'delete' : 'keep' })
      },
    },
  ])
  restorers.push(mock.restore)
  render(
    <CharacterDataPanel campaign={{ kind: 'real', id: CAMPAIGN, name: 'Teste' }} form={null} onOpenCreate={() => undefined} onOpenEdit={() => undefined} onRequestCloseForm={() => undefined} onCloseForm={() => undefined} onUnsavedChange={() => undefined} onBusyChange={() => undefined} onNestedOpenChange={() => undefined} />,
  )
  return { state, calls: mock.calls as RecordedCall[] }
}

describe('Character Data hierárquico (painel)', () => {
  it('mostra a pasta com 3 seções e a seção solta; o conteúdo é Markdown renderizado', async () => {
    mount()
    await screen.findByRole('heading', { name: 'Protagonista' })
    assert.ok(screen.getByText('3 seções'))
    assert.ok(screen.getByRole('heading', { name: 'Aparência' }))
    assert.ok(screen.getByRole('heading', { name: 'Sem pasta' }))
    assert.ok(screen.getByRole('heading', { name: 'Solta' }))
    const bold = document.querySelector('.cd-content strong')
    assert.equal(bold?.textContent, 'Cabelo')
    assert.ok(document.querySelector('.cd-content ul li'), 'lista Markdown renderizada')
  })

  it('subir/descer grava a ordem completa no servidor e a tela reflete depois do recarregamento', async () => {
    const { calls, state } = mount()
    await screen.findByRole('heading', { name: 'Protagonista' })
    fireEvent.click(screen.getByRole('button', { name: 'Descer seção Aparência' }))
    await waitFor(() => assert.ok(calls.some((c) => c.method === 'PUT')))
    const put = calls.find((c) => c.method === 'PUT')!.body as { folders: string[]; groups: Array<{ folderId: string | null; sectionIds: string[] }> }
    assert.deepEqual(put.groups[0], { folderId: 'f1', sectionIds: ['s2', 's1', 's3'] })
    assert.deepEqual(put.groups[1], { folderId: null, sectionIds: ['s4'] })
    await waitFor(() => assert.equal(screen.getAllByRole('heading', { level: 4 })[0].textContent, 'Histórico'))
    assert.deepEqual(state.sections.filter((s) => s.folderId === 'f1').sort((a, b) => a.sortOrder - b.sortOrder).map((s) => s.id), ['s2', 's1', 's3'])
  })

  it('desativar uma seção envia só enabled:false com a versão e não apaga nada', async () => {
    const { calls, state } = mount()
    await screen.findByRole('heading', { name: 'Protagonista' })
    fireEvent.click(screen.getByRole('button', { name: 'Desativar seção Poderes' }))
    await waitFor(() => assert.ok(calls.some((c) => c.method === 'PATCH')))
    assert.deepEqual(calls.find((c) => c.method === 'PATCH')!.body, { version: 1, enabled: false })
    await screen.findByText(/fora do contexto do narrador/)
    assert.equal(state.sections.length, 4)
  })

  it('mover seção para fora da pasta pelo seletor', async () => {
    const { calls } = mount()
    await screen.findByRole('heading', { name: 'Protagonista' })
    fireEvent.change(screen.getByLabelText('Mover seção Histórico para'), { target: { value: '' } })
    await waitFor(() => assert.ok(calls.some((c) => c.method === 'PUT')))
    const put = calls.find((c) => c.method === 'PUT')!.body as { groups: Array<{ folderId: string | null; sectionIds: string[] }> }
    assert.deepEqual(put.groups[1], { folderId: null, sectionIds: ['s4', 's2'] })
  })

  it('busca por conteúdo filtra, desliga a reordenação e mostra a contagem', async () => {
    mount()
    await screen.findByRole('heading', { name: 'Protagonista' })
    fireEvent.change(screen.getByLabelText('Buscar na Character Data'), { target: { value: 'porto' } })
    await screen.findByText(/1 seção encontrada/)
    assert.equal(screen.queryByText('Solta'), null)
    assert.ok(screen.getByText('Histórico'))
    assert.equal((screen.getByRole('button', { name: 'Descer seção Histórico' }) as HTMLButtonElement).disabled, true)
  })

  it('criar pasta envia o nome ao servidor', async () => {
    const { calls } = mount()
    await screen.findByRole('heading', { name: 'Protagonista' })
    fireEvent.click(screen.getByRole('button', { name: '+ Nova pasta' }))
    fireEvent.change(screen.getByLabelText('Nome da pasta'), { target: { value: 'Aliados' } })
    fireEvent.click(screen.getByRole('button', { name: 'Criar pasta' }))
    await waitFor(() => assert.ok(calls.some((c) => c.method === 'POST')))
    assert.deepEqual(calls.find((c) => c.method === 'POST')!.body, { title: 'Aliados' })
    await screen.findByRole('heading', { name: 'Aliados' })
  })

  it('excluir pasta pede confirmação com a contagem; por padrão as seções ficam soltas', async () => {
    const { calls, state } = mount()
    await screen.findByRole('heading', { name: 'Protagonista' })
    fireEvent.click(screen.getByRole('button', { name: 'Excluir pasta Protagonista' }))
    const confirm = screen.getByRole('group', { name: /Confirmar exclusão da pasta Protagonista/ })
    assert.match(confirm.textContent ?? '', /3 seções/)
    assert.equal(calls.filter((c) => c.method === 'DELETE').length, 0, 'nada excluído antes de confirmar')
    fireEvent.click(within(confirm).getByRole('button', { name: 'Excluir pasta' }))
    await waitFor(() => assert.ok(calls.some((c) => c.method === 'DELETE')))
    assert.ok(calls.find((c) => c.method === 'DELETE')!.url.endsWith('sections=keep'))
    await waitFor(() => assert.ok(screen.queryByRole('heading', { name: 'Protagonista' }) === null))
    assert.equal(state.sections.length, 4)
    assert.ok(await screen.findByRole('heading', { name: 'Aparência' }))
  })
})
