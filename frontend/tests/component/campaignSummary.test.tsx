// Testes de componente do Campaign Summary: criar, editar, persistir, histórico, ver versão, restaurar,
// conflito 409, alterações não salvas, falha de rede, duplo clique, Unicode, limite, carregamento,
// erro de carga e resposta atrasada após trocar de campanha.
// Executar, dentro de frontend/: npm run test:component
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CampaignSummaryPanel } from '../../src/components/CampaignSummaryPanel'
import type { CampaignSummary, RevisionDetail, RevisionInfo, SummaryOrigin } from '../../src/api/campaignSummaryApi'
import { SUMMARY_MAX_CHARACTERS } from '../../src/utils/summaryState'
import { delayed, installFetch, json, type RecordedCall, type Route } from './fetchMock.ts'

const A = 'campanha-a'
const B = 'campanha-b'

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

interface Tracker {
  values: boolean[]
  onUnsavedChange: (dirty: boolean) => void
}

function newTracker(): Tracker {
  const values: boolean[] = []
  return {
    values,
    onUnsavedChange: (dirty: boolean) => {
      values.push(dirty)
    },
  }
}

const noop = () => undefined

function panel(campaignId: string, tracker: Tracker) {
  return <CampaignSummaryPanel campaignId={campaignId} onUnsavedChange={tracker.onUnsavedChange} onBusyChange={noop} />
}

const editorOf = () => screen.getByLabelText(/Resumo \(Markdown\)/) as HTMLTextAreaElement
const saveButton = (name: 'Criar resumo' | 'Salvar nova versão') => screen.getByRole('button', { name }) as HTMLButtonElement

// Versão completa no formato real da API (tipo do contrato em src/api/campaignSummaryApi.ts).
type Revision = RevisionDetail

// Servidor simulado com a mesma semântica da API: versões imutáveis, 409 quando expectedVersion não confere,
// restauração cria nova versão. As rotas são restritas à campanha, para compor vários servidores no mesmo teste.
function fakeServer(campaignId: string, seed: string | null) {
  const revisions: Revision[] = []
  let current: Revision | null = null
  const base = `/campaigns/${campaignId}/summary`

  function add(content: string, origin: SummaryOrigin): Revision {
    const version = revisions.length + 1
    const rev: Revision = {
      id: `${campaignId}-r${version}`,
      campaignId,
      version,
      origin,
      createdAt: '2026-11-21T12:00:00.000Z',
      content,
    }
    revisions.push(rev)
    current = rev
    return rev
  }

  function summaryOf(rev: Revision): CampaignSummary {
    return {
      id: `${campaignId}-s`,
      campaignId,
      content: rev.content,
      version: rev.version,
      createdAt: rev.createdAt,
      updatedAt: rev.createdAt,
    }
  }

  function metaOf(rev: Revision): RevisionInfo {
    return { id: rev.id, campaignId: rev.campaignId, version: rev.version, origin: rev.origin, createdAt: rev.createdAt }
  }

  if (seed !== null) add(seed, 'manual')

  const routes: Route[] = [
    {
      method: 'GET',
      pattern: new RegExp(`${base}$`),
      respond: () => json(200, { summary: current ? summaryOf(current) : null }),
    },
    {
      method: 'PUT',
      pattern: new RegExp(`${base}$`),
      respond: (_url, body) => {
        const sent = body as { content: string; expectedVersion: number }
        const cur = current ? current.version : 0
        if (sent.expectedVersion !== cur) return json(409, { error: 'Resumo alterado', currentVersion: cur })
        if (current && sent.content === current.content) return json(200, { summary: summaryOf(current), changed: false })
        const rev = add(sent.content, 'manual')
        return json(cur === 0 ? 201 : 200, { summary: summaryOf(rev), changed: true })
      },
    },
    {
      method: 'GET',
      pattern: new RegExp(`${base}/revisions$`),
      respond: () => json(200, { revisions: [...revisions].reverse().map(metaOf) }),
    },
    {
      method: 'GET',
      pattern: new RegExp(`${base}/revisions/\\d+$`),
      respond: (url) => {
        const version = Number(url.slice(url.lastIndexOf('/') + 1))
        const rev = revisions.find((r) => r.version === version)
        return rev ? json(200, { revision: rev }) : json(404, { error: 'Versão não encontrada' })
      },
    },
    {
      method: 'POST',
      pattern: new RegExp(`${base}/restore$`),
      respond: (_url, body) => {
        const sent = body as { sourceVersion: number; expectedVersion: number }
        const cur = current ? current.version : 0
        if (sent.expectedVersion !== cur) return json(409, { error: 'Resumo alterado', currentVersion: cur })
        const source = revisions.find((r) => r.version === sent.sourceVersion)
        if (!source) return json(404, { error: 'Versão não encontrada' })
        const rev = add(source.content, 'restore')
        return json(200, { summary: summaryOf(rev), changed: true, restoredFromVersion: source.version })
      },
    },
  ]

  return {
    routes,
    get version() {
      return current ? current.version : 0
    },
    get content() {
      return current ? current.content : null
    },
    externalEdit(content: string) {
      add(content, 'manual')
    },
  }
}

describe('Campaign Summary: criar e editar', () => {
  it('sem resumo: o estado vazio explica o primeiro salvamento e o botão começa desabilitado', async () => {
    mount(fakeServer(A, null).routes)
    render(panel(A, newTracker()))
    await screen.findByText(/ainda não tem resumo/)
    assert.equal(saveButton('Criar resumo').disabled, true)
    assert.ok(screen.getByText('Sem resumo', { selector: 'span.badge' }))
    assert.ok(screen.getByText('Nenhuma versão salva ainda.'))
  })

  it('criar o primeiro resumo grava a versão 1 com expectedVersion 0 e aparece no histórico', async () => {
    const server = fakeServer(A, null)
    const mock = mount(server.routes)
    render(panel(A, newTracker()))
    fireEvent.change(await screen.findByLabelText(/Resumo \(Markdown\)/), { target: { value: 'Primeiro resumo da campanha' } })
    fireEvent.click(saveButton('Criar resumo'))
    await screen.findByRole('button', { name: 'Salvar nova versão' })
    assert.deepEqual(mock.calls.find((c) => c.method === 'PUT')?.body, { content: 'Primeiro resumo da campanha', expectedVersion: 0 })
    assert.equal(server.version, 1)
    await screen.findByText('Atual')
    assert.ok(screen.getByText('Versão 1', { selector: 'span.badge' }))
  })

  it('editar e salvar gera uma nova versão e mantém a anterior no histórico', async () => {
    const server = fakeServer(A, 'Versão inicial')
    mount(server.routes)
    render(panel(A, newTracker()))
    fireEvent.change(await screen.findByLabelText(/Resumo \(Markdown\)/), { target: { value: 'Versão revisada' } })
    fireEvent.click(saveButton('Salvar nova versão'))
    await waitFor(() => assert.equal(server.version, 2))
    await screen.findByText('Versão 2', { selector: 'strong' })
    assert.ok(screen.getByText('Versão 1', { selector: 'strong' }))
    assert.equal(server.content, 'Versão revisada')
  })

  it('o texto salvo persiste: ao reabrir a campanha, o editor mostra a última versão', async () => {
    const server = fakeServer(A, null)
    mount(server.routes)
    const first = render(panel(A, newTracker()))
    fireEvent.change(await screen.findByLabelText(/Resumo \(Markdown\)/), { target: { value: 'Texto que deve persistir' } })
    fireEvent.click(saveButton('Criar resumo'))
    await screen.findByRole('button', { name: 'Salvar nova versão' })
    first.unmount()
    render(panel(A, newTracker()))
    const again = await screen.findByLabelText(/Resumo \(Markdown\)/)
    assert.equal((again as HTMLTextAreaElement).value, 'Texto que deve persistir')
  })

  it('texto com Unicode e quebras de linha é gravado exatamente como digitado', async () => {
    const server = fakeServer(A, null)
    const mock = mount(server.routes)
    render(panel(A, newTracker()))
    const text = 'Açúcar, ação e ñandú 🎲\n\n- item com  espaços duplos\n\tfim'
    fireEvent.change(await screen.findByLabelText(/Resumo \(Markdown\)/), { target: { value: text } })
    fireEvent.click(saveButton('Criar resumo'))
    await screen.findByRole('button', { name: 'Salvar nova versão' })
    assert.equal((mock.calls.find((c) => c.method === 'PUT')?.body as { content: string } | undefined)?.content, text)
    assert.equal(server.content, text)
  })

  it('texto acima do limite não pode ser salvo e mostra o motivo', async () => {
    const server = fakeServer(A, null)
    mount(server.routes)
    render(panel(A, newTracker()))
    fireEvent.change(await screen.findByLabelText(/Resumo \(Markdown\)/), { target: { value: 'x'.repeat(SUMMARY_MAX_CHARACTERS + 1) } })
    assert.ok(screen.getByText(/passa do limite/))
    assert.equal(saveButton('Criar resumo').disabled, true)
    assert.equal(server.version, 0)
  })

  it('duplo clique em salvar dispara uma única gravação', async () => {
    const server = fakeServer(A, null)
    const gate = delayed<null>(null)
    const put = server.routes.find((r) => r.method === 'PUT')
    assert.ok(put)
    const mock = mount([
      { method: 'PUT', pattern: put.pattern, respond: async (url, body) => {
        await gate.promise
        return put.respond(url, body)
      } },
      ...server.routes,
    ])
    render(panel(A, newTracker()))
    fireEvent.change(await screen.findByLabelText(/Resumo \(Markdown\)/), { target: { value: 'Gravação única' } })
    const button = saveButton('Criar resumo')
    fireEvent.click(button)
    fireEvent.click(button)
    gate.release()
    await screen.findByRole('button', { name: 'Salvar nova versão' })
    assert.equal(mock.calls.filter((c) => c.method === 'PUT').length, 1)
    assert.equal(server.version, 1)
  })

  it('alterações não salvas são informadas ao contêiner e somem depois de salvar', async () => {
    const server = fakeServer(A, 'Texto base')
    mount(server.routes)
    const tracker = newTracker()
    render(panel(A, tracker))
    fireEvent.change(await screen.findByLabelText(/Resumo \(Markdown\)/), { target: { value: 'Texto base editado' } })
    assert.ok(screen.getByText('Alterações não salvas'))
    assert.equal(tracker.values[tracker.values.length - 1], true)
    fireEvent.click(saveButton('Salvar nova versão'))
    await waitFor(() => assert.equal(tracker.values[tracker.values.length - 1], false))
    assert.ok(screen.getByText('Nenhuma alteração pendente'))
  })
})

describe('Campaign Summary: histórico, versões e restauração', () => {
  it('ver uma versão mostra o conteúdo em somente leitura sem alterar o resumo atual', async () => {
    const server = fakeServer(A, 'Conteúdo antigo')
    server.externalEdit('Conteúdo atual')
    mount(server.routes)
    render(panel(A, newTracker()))
    await screen.findByText('Atual')
    fireEvent.click(screen.getByRole('button', { name: 'Ver a versão 1' }))
    await screen.findByText('Versão 1 (somente leitura)')
    assert.equal(document.querySelector('.summary-content')?.textContent, 'Conteúdo antigo')
    assert.equal(editorOf().value, 'Conteúdo atual')
    assert.equal(server.version, 2)
  })

  it('restaurar uma versão antiga cria uma nova versão e preserva todo o histórico', async () => {
    const server = fakeServer(A, 'Texto da versão um')
    server.externalEdit('Texto da versão dois')
    const mock = mount(server.routes)
    render(panel(A, newTracker()))
    await screen.findByText('Atual')
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar a versão 1' }))
    await screen.findByText(/Restaurar a versão 1 cria uma nova versão/)
    fireEvent.click(screen.getByRole('button', { name: 'Sim, restaurar' }))
    await waitFor(() => assert.equal(server.version, 3))
    await waitFor(() => assert.equal(editorOf().value, 'Texto da versão um'))
    assert.equal(server.content, 'Texto da versão um')
    assert.deepEqual(mock.calls.find((c) => c.method === 'POST')?.body, { sourceVersion: 1, expectedVersion: 2 })
    await screen.findByText(/Restauração ·/)
    assert.ok(screen.getByText('Versão 2', { selector: 'strong' }))
  })

  it('restaurar com conflito 409 informa o motivo e pede para atualizar o resumo', async () => {
    const server = fakeServer(A, 'Versão um')
    server.externalEdit('Versão dois')
    mount(server.routes)
    render(panel(A, newTracker()))
    await screen.findByText('Atual')
    server.externalEdit('Versão três')
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar a versão 1' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Sim, restaurar' }))
    await screen.findByText(/O resumo mudou desde que você abriu o histórico/)
    assert.equal(server.version, 3)
    assert.ok(screen.getByRole('button', { name: 'Recarregar versão atual' }))
  })
})

describe('Campaign Summary: conflito, falhas e recarga', () => {
  it('conflito 409 ao salvar mantém o texto digitado e não sobrescreve a versão do servidor', async () => {
    const server = fakeServer(A, 'Versão original')
    mount(server.routes)
    render(panel(A, newTracker()))
    fireEvent.change(await screen.findByLabelText(/Resumo \(Markdown\)/), { target: { value: 'Minha edição' } })
    server.externalEdit('Edição feita em outra aba')
    fireEvent.click(saveButton('Salvar nova versão'))
    await screen.findByText(/alterado em outra operação/)
    assert.equal(editorOf().value, 'Minha edição')
    assert.ok(screen.getByText('A versão atual salva é a 2.'))
    assert.equal(server.content, 'Edição feita em outra aba')
  })

  it('recarregar após conflito pede confirmação e substitui o texto pela versão salva', async () => {
    const server = fakeServer(A, 'Versão original')
    mount(server.routes)
    render(panel(A, newTracker()))
    fireEvent.change(await screen.findByLabelText(/Resumo \(Markdown\)/), { target: { value: 'Minha edição' } })
    server.externalEdit('Edição feita em outra aba')
    fireEvent.click(saveButton('Salvar nova versão'))
    fireEvent.click(await screen.findByRole('button', { name: 'Recarregar versão atual' }))
    await screen.findByText(/Recarregar substitui o texto digitado/)
    fireEvent.click(screen.getByRole('button', { name: 'Sim, substituir pela versão atual' }))
    await waitFor(() => assert.equal(editorOf().value, 'Edição feita em outra aba'))
  })

  it('falha de rede ao salvar mantém o texto e informa que ele continua no editor', async () => {
    const server = fakeServer(A, 'Base')
    const routes = server.routes.map((r) => (r.method === 'PUT' ? { ...r, respond: () => Promise.reject(new TypeError('rede caiu')) } : r))
    mount(routes)
    render(panel(A, newTracker()))
    fireEvent.change(await screen.findByLabelText(/Resumo \(Markdown\)/), { target: { value: 'Texto digitado durante a falha' } })
    fireEvent.click(saveButton('Salvar nova versão'))
    await screen.findByText(/Não foi possível salvar o resumo/)
    assert.equal(editorOf().value, 'Texto digitado durante a falha')
    assert.equal(server.version, 1)
  })

  it('carregando: mostra o estado de carregamento até a resposta chegar', async () => {
    const gate = delayed(json(200, { summary: null }))
    mount([{ method: 'GET', pattern: new RegExp(`/campaigns/${A}/summary$`), respond: () => gate.promise }, ...fakeServer(A, null).routes])
    render(panel(A, newTracker()))
    assert.ok(await screen.findByText('Carregando resumo...'))
    gate.release()
    await screen.findByText(/ainda não tem resumo/)
  })

  it('erro ao carregar mostra a mensagem e recupera com Tentar novamente', async () => {
    let fail = true
    const server = fakeServer(A, 'Resumo recuperado')
    mount([
      {
        method: 'GET',
        pattern: new RegExp(`/campaigns/${A}/summary$`),
        respond: (url, body) => (fail ? json(500, { error: 'falha interna' }) : server.routes[0].respond(url, body)),
      },
      ...server.routes,
    ])
    render(panel(A, newTracker()))
    await screen.findByText('Não foi possível carregar o resumo. Tente novamente.')
    fail = false
    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    await waitFor(() => assert.equal(editorOf().value, 'Resumo recuperado'))
  })

  it('resposta atrasada da campanha A não aparece depois de trocar para a campanha B', async () => {
    const serverA = fakeServer(A, 'Resumo da campanha A')
    const serverB = fakeServer(B, 'Resumo da campanha B')
    const lateA = delayed(json(200, {
      summary: { id: 'atrasado', campaignId: A, content: 'Resumo ANTIGO da A', version: 1, createdAt: '2026-11-21T12:00:00.000Z', updatedAt: '2026-11-21T12:00:00.000Z' },
    }))
    mount([{ method: 'GET', pattern: new RegExp(`/campaigns/${A}/summary$`), respond: () => lateA.promise }, ...serverA.routes, ...serverB.routes])
    const tracker = newTracker()
    const view = render(panel(A, tracker))
    view.rerender(panel(B, tracker))
    await waitFor(() => assert.equal(editorOf().value, 'Resumo da campanha B'))
    lateA.release()
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(editorOf().value, 'Resumo da campanha B')
    assert.equal(screen.queryByText('Resumo ANTIGO da A'), null)
  })
})
