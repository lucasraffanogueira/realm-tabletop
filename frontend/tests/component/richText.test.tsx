// Testes de componente da renderização segura: chat narrativo real, pré-visualização e versões do Campaign Summary.
// Executar, dentro de frontend/: npm run test:component (o runner carrega setupDom antes de qualquer teste).
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { NarrativeChat } from '../../src/components/NarrativeChat'
import { CampaignSummaryPanel } from '../../src/components/CampaignSummaryPanel'
import type { NarrativeMessage } from '../../src/api/narrativeApi'
import type { CampaignSummary, RevisionDetail, RevisionInfo } from '../../src/api/campaignSummaryApi'
import { installFetch, json, type Route } from './fetchMock.ts'

const CAMPAIGN = 'campanha-rica'
const ROUNDS = { completedRounds: 0, summaryIntervalRounds: 15 }

const restorers: Array<() => void> = []
afterEach(() => {
  cleanup()
  window.localStorage.clear()
  while (restorers.length > 0) restorers.pop()?.()
})

function mount(routes: Route[]) {
  const mock = installFetch(routes)
  restorers.push(mock.restore)
  return mock
}

function narrativeMessage(content: string, sequence = 1): NarrativeMessage {
  return {
    id: `${CAMPAIGN}-m${sequence}`,
    campaignId: CAMPAIGN,
    sequence,
    role: 'player',
    kind: 'action',
    authorName: null,
    content,
    replyToId: null,
    regeneratesId: null,
    createdAt: '2026-11-21T12:00:00.000Z',
  }
}

function chatRoutes(messages: NarrativeMessage[]): Route[] {
  return [
    {
      method: 'GET',
      pattern: /\/narrative\/messages\?latest=true/,
      respond: () =>
        json(200, {
          messages,
          hasMore: false,
          nextAfterSequence: null,
          hasMoreBefore: false,
          nextBeforeSequence: null,
          latestSequence: messages.length,
          pageLimit: 100,
        }),
    },
    { method: 'GET', pattern: /\/narrative\/rounds$/, respond: () => json(200, ROUNDS) },
  ]
}

// Texto da mensagem renderizada (o elemento tem a classe narrative-text).
function messageBody(container: HTMLElement): HTMLElement {
  const el = container.querySelector('.narrative-text')
  assert.ok(el instanceof HTMLElement, 'a mensagem deveria ser exibida')
  return el
}

describe('chat narrativo: mensagens renderizadas', () => {
  it('Markdown vira formatação e os marcadores somem da tela', async () => {
    mount(chatRoutes([narrativeMessage('# Chegada\n\nA **porta** rangeu.')]))
    const { container } = render(<NarrativeChat campaignId={CAMPAIGN} campaignName="Rica" />)
    await screen.findByRole('heading', { name: 'Chegada' })
    const body = messageBody(container)
    assert.equal(body.querySelector('strong')?.textContent, 'porta')
    assert.equal(body.textContent?.includes('**'), false)
  })

  it('conteúdo perigoso não chega ao DOM: sem script, sem imagem externa, sem evento', async () => {
    const payload = '<img src="https://exemplo.com/x.png" onerror="window.__pwned = true"><script>window.__pwned = true</script>Texto seguro'
    mount(chatRoutes([narrativeMessage(payload)]))
    const { container } = render(<NarrativeChat campaignId={CAMPAIGN} campaignName="Rica" />)
    await screen.findByText(/Texto seguro/)
    const body = messageBody(container)
    assert.equal(body.querySelector('script'), null)
    assert.equal(body.querySelector('img'), null)
    assert.equal(body.innerHTML.includes('onerror'), false)
    assert.equal((window as unknown as Record<string, unknown>).__pwned, undefined)
  })

  it('link externo abre em nova aba com rel seguro; link javascript: não existe', async () => {
    mount(chatRoutes([narrativeMessage('[mapa](https://exemplo.com/mapa) e <a href="javascript:alert(1)">truque</a>')]))
    const { container } = render(<NarrativeChat campaignId={CAMPAIGN} campaignName="Rica" />)
    await screen.findByText(/truque/)
    const body = messageBody(container)
    const link = body.querySelector<HTMLAnchorElement>('a[href="https://exemplo.com/mapa"]')
    assert.ok(link, 'o link https deveria existir')
    assert.equal(link.getAttribute('target'), '_blank')
    assert.equal(link.getAttribute('rel'), 'noopener noreferrer')
    for (const anchor of Array.from(body.querySelectorAll('a'))) {
      assert.equal((anchor.getAttribute('href') ?? '').toLowerCase().startsWith('javascript:'), false)
    }
  })

  it('quebras de linha simples continuam visíveis', async () => {
    mount(chatRoutes([narrativeMessage('primeira linha\nsegunda linha')]))
    const { container } = render(<NarrativeChat campaignId={CAMPAIGN} campaignName="Rica" />)
    await screen.findByText(/segunda linha/)
    assert.ok(messageBody(container).querySelector('br'))
  })
})

// --- Campaign Summary ---

function summaryRevision(version: number, content: string): RevisionDetail {
  return { id: `${CAMPAIGN}-r${version}`, campaignId: CAMPAIGN, version, origin: 'manual', createdAt: '2026-11-21T12:00:00.000Z', content }
}

function summaryMeta(rev: RevisionDetail): RevisionInfo {
  return { id: rev.id, campaignId: rev.campaignId, version: rev.version, origin: rev.origin, createdAt: rev.createdAt }
}

function summaryOf(rev: RevisionDetail): CampaignSummary {
  return { id: `${CAMPAIGN}-s`, campaignId: CAMPAIGN, content: rev.content, version: rev.version, createdAt: rev.createdAt, updatedAt: rev.createdAt }
}

// Servidor simulado do Summary com uma versão inicial (somente leitura da API, sem gravação nestes testes).
function summaryRoutes(seed: string): Route[] {
  const rev = summaryRevision(1, seed)
  const base = `/campaigns/${CAMPAIGN}/summary`
  return [
    { method: 'GET', pattern: new RegExp(`${base}$`), respond: () => json(200, { summary: summaryOf(rev) }) },
    { method: 'GET', pattern: new RegExp(`${base}/revisions$`), respond: () => json(200, { revisions: [summaryMeta(rev)] }) },
    { method: 'GET', pattern: new RegExp(`${base}/revisions/1$`), respond: () => json(200, { revision: rev }) },
  ]
}

const noop = () => undefined

describe('Campaign Summary: pré-visualização e versões renderizadas', () => {
  it('pré-visualizar mostra o texto digitado renderizado, sem script; voltar ao editor preserva o texto', async () => {
    const seed = '# Diário\n\nA **chuva** parou.\n\n<script>window.__pwned = true</script>'
    mount(summaryRoutes(seed))
    render(<CampaignSummaryPanel campaignId={CAMPAIGN} onUnsavedChange={noop} onBusyChange={noop} />)
    const editor = (await screen.findByLabelText(/Resumo \(Markdown\)/)) as HTMLTextAreaElement
    assert.equal(editor.value, seed)

    fireEvent.click(screen.getByRole('button', { name: 'Pré-visualizar' }))
    const preview = screen.getByRole('region', { name: 'Pré-visualização do resumo' })
    assert.ok(preview.querySelector('h1'))
    assert.equal(preview.querySelector('strong')?.textContent, 'chuva')
    assert.equal(preview.querySelector('script'), null)
    assert.equal(screen.queryByLabelText(/Resumo \(Markdown\)/), null)

    fireEvent.click(screen.getByRole('button', { name: 'Editar' }))
    assert.equal((screen.getByLabelText(/Resumo \(Markdown\)/) as HTMLTextAreaElement).value, seed)
  })

  it('pré-visualizar um resumo vazio informa que não há o que mostrar', async () => {
    mount([
      { method: 'GET', pattern: new RegExp(`/campaigns/${CAMPAIGN}/summary$`), respond: () => json(200, { summary: null }) },
      { method: 'GET', pattern: new RegExp(`/campaigns/${CAMPAIGN}/summary/revisions$`), respond: () => json(200, { revisions: [] }) },
    ])
    render(<CampaignSummaryPanel campaignId={CAMPAIGN} onUnsavedChange={noop} onBusyChange={noop} />)
    await screen.findByLabelText(/Resumo \(Markdown\)/)
    fireEvent.click(screen.getByRole('button', { name: 'Pré-visualizar' }))
    await screen.findByText('Nada para mostrar: o resumo está vazio.')
  })

  it('uma versão antiga abre renderizada, em somente leitura', async () => {
    mount(summaryRoutes('Versão **antiga** da campanha'))
    const { container } = render(<CampaignSummaryPanel campaignId={CAMPAIGN} onUnsavedChange={noop} onBusyChange={noop} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Ver a versão 1' }))
    const viewer = await screen.findByRole('region', { name: 'Versão 1, somente leitura' })
    assert.equal(viewer.querySelector('strong')?.textContent, 'antiga')
    assert.equal(viewer.textContent?.includes('**'), false)
    assert.ok(container.querySelector('.summary-viewer'))
  })
})
