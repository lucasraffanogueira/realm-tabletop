// Testes de componente do chat narrativo real: estados, envio, duplicidade, falhas, troca de campanha,
// respostas atrasadas, paginação, Unicode, texto extenso, migração pendente e modo narrador de teste.
// Executar, dentro de frontend/: npm run test:component (o runner carrega setupDom antes de qualquer teste).
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { NarrativeChat } from '../../src/components/NarrativeChat'
import type { NarrativeMessage } from '../../src/api/narrativeApi'
import { delayed, installFetch, json, type Route } from './fetchMock.ts'

const A = 'campanha-a'
const B = 'campanha-b'
const DEFAULT_ROUNDS = { completedRounds: 0, summaryIntervalRounds: 15 }

// Mensagem no formato real da API (tipo do contrato em src/api/narrativeApi.ts): os testes não divergem do contrato.
type Msg = NarrativeMessage

function msg(campaignId: string, sequence: number, overrides: Partial<Msg> = {}): Msg {
  return {
    id: `${campaignId}-m${sequence}`,
    campaignId,
    sequence,
    role: 'player',
    kind: 'action',
    authorName: null,
    content: `mensagem ${sequence} de ${campaignId}`,
    replyToId: null,
    regeneratesId: null,
    createdAt: '2026-11-21T12:00:00.000Z',
    ...overrides,
  }
}

function page(messages: Msg[], extra: Record<string, unknown> = {}) {
  const last = messages[messages.length - 1]

  return {
    messages,
    hasMore: false,
    nextAfterSequence: null,
    hasMoreBefore: false,
    nextBeforeSequence: null,
    latestSequence: last ? last.sequence : 0,
    pageLimit: 100,
    ...extra,
  }
}

// Ações do jogador passam pelo narrador (COMANDO 076-S). Estes testes cobrem o registro direto, usado pelos demais tipos.
function selectDialogue(): void {
  const kind = Array.from(document.querySelectorAll('select')).find((s) => s.querySelector('option[value="narration"]')) as HTMLSelectElement
  fireEvent.change(kind, { target: { value: 'dialogue' } })
}

const restorers: Array<() => void> = []
afterEach(() => {
  cleanup()
  // Rascunhos e envios pendentes ficam no localStorage do navegador simulado: limpar entre os testes.
  window.localStorage.clear()
  while (restorers.length > 0) restorers.pop()?.()
})

function mount(routes: Route[]) {
  const mock = installFetch(routes)
  restorers.push(mock.restore)
  return mock
}

function latestRoute(byCampaign: Record<string, Msg[] | 'hang' | { status: number; body: unknown }>, extra: Record<string, unknown> = {}): Route {
  return {
    method: 'GET',
    pattern: /\/narrative\/messages\?latest=true/,
    respond: (url) => {
      const id = decodeURIComponent(url.split('/campaigns/')[1].split('/')[0])
      const value = byCampaign[id] ?? []
      if (value === 'hang') return new Promise<Response>(() => undefined)
      if (!Array.isArray(value)) return json(value.status, value.body)
      return json(200, page(value, extra))
    },
  }
}

const roundsRoute: Route = { method: 'GET', pattern: /\/narrative\/rounds$/, respond: () => json(200, DEFAULT_ROUNDS) }

describe('histórico real: estados', () => {
  it('campanha sem mensagens mostra estado vazio verdadeiro, sem conversa inventada', async () => {
    mount([latestRoute({ [A]: [] }), roundsRoute])
    render(<NarrativeChat campaignId={A} campaignName="Campanha A" />)
    await screen.findByText('Nenhuma mensagem nesta campanha')
    assert.equal(screen.queryByText(/Aldric/), null)
    assert.equal(screen.queryByText(/Brenna/), null)
  })

  it('mostra carregamento enquanto o histórico é consultado', async () => {
    mount([latestRoute({ [A]: 'hang' }), roundsRoute])
    render(<NarrativeChat campaignId={A} campaignName="Campanha A" />)
    assert.ok(await screen.findByText('Carregando histórico...'))
  })

  it('erro de conexão é recuperável: mostra a mensagem e tenta de novo', async () => {
    let calls = 0
    mount([
      {
        method: 'GET',
        pattern: /\/narrative\/messages\?latest=true/,
        respond: () => {
          calls += 1
          return calls === 1 ? Promise.reject(new TypeError('rede')) : json(200, page([msg(A, 1)]))
        },
      },
      roundsRoute,
    ])
    render(<NarrativeChat campaignId={A} campaignName="Campanha A" />)
    await screen.findByText(/Não foi possível conectar ao servidor local/)
    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    await screen.findByText('mensagem 1 de campanha-a')
  })

  it('migração 0005 pendente (503 com código): explica, não mostra dados fictícios e não oferece envio', async () => {
    mount([
      latestRoute({ [A]: { status: 503, body: { error: 'pendente', code: 'narrative_migration_pending' } } }),
      roundsRoute,
    ])
    render(<NarrativeChat campaignId={A} campaignName="Campanha A" />)
    await screen.findByText('Histórico narrativo indisponível')
    assert.equal(screen.queryByRole('button', { name: 'Enviar' }), null)
    assert.equal(screen.queryByText('Nenhuma mensagem nesta campanha'), null)
  })
})

describe('histórico real: exibição', () => {
  it('mostra jogador e narrador com nome, tipo, número e data; preserva Unicode e quebras de linha', async () => {
    const texto = 'Linha um 🌙\n\tAção com acentos ç ã õ “aspas”'
    mount([
      latestRoute({
        [A]: [
          msg(A, 1, { role: 'player', kind: 'action', authorName: 'Aldric', content: texto }),
          msg(A, 2, { role: 'gm', kind: 'narration', authorName: 'Mestre', content: 'A chuva para.', replyToId: A + '-m1' }),
        ],
      }),
      roundsRoute,
    ])
    render(<NarrativeChat campaignId={A} campaignName="Campanha A" />)
    await screen.findByText('Aldric')
    const body = screen.getByText((content) => content.startsWith('Linha um'))
    // Markdown remove a tabulação do início da linha de parágrafo (espaço em branco sem efeito em HTML); o resto é idêntico.
    assert.equal(body.textContent, texto.replace('\t', ''), 'o texto aparece integralmente')
    assert.ok(screen.getByText('Mestre'))
    assert.ok(screen.getByText(/Ação · #1/))
    assert.ok(screen.getByText(/Narração · #2/))
    assert.ok(screen.getByText('Respondida'))
  })

  it('narração do narrador sem vínculo é sinalizada como não contando rodada', async () => {
    mount([latestRoute({ [A]: [msg(A, 1, { role: 'gm', kind: 'narration', authorName: null, content: 'Abertura.' })] }), roundsRoute])
    render(<NarrativeChat campaignId={A} campaignName="Campanha A" />)
    await screen.findByText('Narração sem vínculo (não conta rodada)')
  })

  it('texto extenso é exibido por inteiro, sem truncamento silencioso', async () => {
    const grande = 'Parágrafo de teste com acentos ç ã e emoji 🌙.\n'.repeat(4000)
    mount([latestRoute({ [A]: [msg(A, 1, { role: 'gm', kind: 'narration', authorName: 'Mestre', content: grande })] }), roundsRoute])
    render(<NarrativeChat campaignId={A} campaignName="Campanha A" />)
    const el = await screen.findByText((content) => content.startsWith('Parágrafo de teste'))
    // O Markdown não deixa a quebra final depois do último bloco; todo o resto do texto precisa estar presente.
    assert.equal(el.textContent, grande.trimEnd())
  })
})

describe('envio e falhas', () => {
  it('envio bem-sucedido: grava pela API, mostra a mensagem confirmada e limpa o campo', async () => {
    const mock = mount([
      latestRoute({ [A]: [] }),
      roundsRoute,
      {
        method: 'POST',
        pattern: /\/narrative\/messages$/,
        respond: (_url, body) => {
          const sent = body as { content: string; role: string }
          return json(201, { message: msg(A, 1, { content: sent.content }) })
        },
      },
    ])
    render(<NarrativeChat campaignId={A} campaignName="Campanha A" />)
    await screen.findByText('Nenhuma mensagem nesta campanha')
    selectDialogue()
    const input = screen.getByLabelText('Texto da mensagem') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: 'Abro a porta 🌙' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    await screen.findByText('Abro a porta 🌙')
    assert.equal(input.value, '')
    const post = mock.calls.find((c) => c.method === 'POST')
    assert.deepEqual(post?.body, { role: 'player', kind: 'dialogue', content: 'Abro a porta 🌙', authorName: null, replyToId: null })
  })

  it('erro 400 do servidor: mostra o motivo e mantém o texto digitado', async () => {
    mount([
      latestRoute({ [A]: [] }),
      roundsRoute,
      { method: 'POST', pattern: /\/narrative\/messages$/, respond: () => json(400, { error: 'Dados da mensagem inválidos.' }) },
    ])
    render(<NarrativeChat campaignId={A} campaignName="Campanha A" />)
    await screen.findByText('Nenhuma mensagem nesta campanha')
    selectDialogue()
    const input = screen.getByLabelText('Texto da mensagem') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: 'texto que não pode sumir' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    await screen.findByText('Dados da mensagem inválidos.')
    assert.equal(input.value, 'texto que não pode sumir')
  })

  it('falha de conexão no envio: resultado incerto, texto preservado e nenhum reenvio automático', async () => {
    const mock = mount([
      latestRoute({ [A]: [] }),
      roundsRoute,
      { method: 'POST', pattern: /\/narrative\/messages$/, respond: () => Promise.reject(new TypeError('rede caiu')) },
    ])
    render(<NarrativeChat campaignId={A} campaignName="Campanha A" />)
    await screen.findByText('Nenhuma mensagem nesta campanha')
    selectDialogue()
    const input = screen.getByLabelText('Texto da mensagem') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: 'pode ter sido gravada' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    await screen.findByRole('button', { name: 'Verificar no histórico' })
    assert.equal(input.value, 'pode ter sido gravada')
    assert.equal(input.closest('fieldset')?.disabled, true, 'o campo fica bloqueado até a verificação')
    assert.equal(mock.calls.filter((c) => c.method === 'POST').length, 1, 'nenhum reenvio automático')
  })

  it('verificação encontra a mensagem gravada: não duplica, limpa o campo e não reenvia', async () => {
    let posts = 0
    const mock = mount([
      latestRoute({ [A]: [] }),
      roundsRoute,
      {
        method: 'POST',
        pattern: /\/narrative\/messages$/,
        respond: () => {
          posts += 1
          return Promise.reject(new TypeError('rede caiu depois da gravação'))
        },
      },
      {
        method: 'GET',
        pattern: /afterSequence=/,
        // A verificação só reconhece a mensagem com o mesmo tipo e papel do envio (Diálogo, jogador).
        respond: () => json(200, page([msg(A, 1, { role: 'player', kind: 'dialogue', content: 'pode ter sido gravada' })])),
      },
    ])
    render(<NarrativeChat campaignId={A} campaignName="Campanha A" />)
    await screen.findByText('Nenhuma mensagem nesta campanha')
    selectDialogue()
    const input = screen.getByLabelText('Texto da mensagem') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: 'pode ter sido gravada' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Verificar no histórico' }))
    await waitFor(() => assert.equal(input.value, ''))
    assert.equal(posts, 1)
    assert.ok(mock.calls.some((c) => c.method === 'GET' && c.url.includes('afterSequence=')))
  })

  it('duplo clique no envio dispara uma única gravação', async () => {
    let posts = 0
    mount([
      latestRoute({ [A]: [] }),
      roundsRoute,
      {
        method: 'POST',
        pattern: /\/narrative\/messages$/,
        respond: () => {
          posts += 1
          return new Promise<Response>((resolve) => setTimeout(() => resolve(json(201, { message: msg(A, 1, { content: 'uma vez' }) })), 30))
        },
      },
    ])
    render(<NarrativeChat campaignId={A} campaignName="Campanha A" />)
    await screen.findByText('Nenhuma mensagem nesta campanha')
    selectDialogue()
    fireEvent.change(screen.getByLabelText('Texto da mensagem'), { target: { value: 'uma vez' } })
    const button = screen.getByRole('button', { name: 'Enviar' })
    fireEvent.click(button)
    fireEvent.click(button)
    fireEvent.submit(button.closest('form') as HTMLFormElement)
    await screen.findByText('uma vez')
    assert.equal(posts, 1)
  })

  it('conflito 409 de resposta ativa: informa o motivo e mantém o texto', async () => {
    mount([
      latestRoute({ [A]: [msg(A, 1), msg(A, 2, { role: 'gm', kind: 'narration', content: 'já respondida', replyToId: A + '-m1' })] }),
      roundsRoute,
      {
        method: 'POST',
        pattern: /\/narrative\/messages$/,
        respond: () => json(409, { error: 'Esta mensagem do jogador já tem resposta ativa.', activeMessageId: A + '-m2' }),
      },
    ])
    render(<NarrativeChat campaignId={A} campaignName="Campanha A" />)
    await screen.findByText('mensagem 1 de campanha-a')
    // COMANDO 078: mensagem já respondida não mostra mais o botão de escolher alvo (antes era um botão desativado).
    assert.equal(screen.queryByRole('button', { name: /Escolher a mensagem #1/ }), null)
    selectDialogue()
    fireEvent.change(screen.getByLabelText('Texto da mensagem'), { target: { value: 'outra resposta' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    await screen.findByText(/já tem resposta ativa/)
    assert.equal((screen.getByLabelText('Texto da mensagem') as HTMLTextAreaElement).value, 'outra resposta')
  })
})

describe('campanhas, respostas atrasadas e paginação', () => {
  it('trocar de campanha mostra só o histórico da nova campanha', async () => {
    mount([latestRoute({ [A]: [msg(A, 1, { content: 'só da A' })], [B]: [msg(B, 1, { content: 'só da B' })] }), roundsRoute])
    const { rerender } = render(<NarrativeChat campaignId={A} campaignName="A" />)
    await screen.findByText('só da A')
    rerender(<NarrativeChat key={B} campaignId={B} campaignName="B" />)
    await screen.findByText('só da B')
    assert.equal(screen.queryByText('só da A'), null)
  })

  it('resposta atrasada da campanha A não aparece depois de trocar para a B', async () => {
    const late = delayed(json(200, page([msg(A, 1, { content: 'resposta atrasada da A' })])))
    mount([
      {
        method: 'GET',
        pattern: /\/campaigns\/campanha-a\/narrative\/messages\?latest=true/,
        respond: () => late.promise,
      },
      latestRoute({ [B]: [msg(B, 1, { content: 'conteúdo da B' })] }),
      roundsRoute,
    ])
    const { rerender } = render(<NarrativeChat campaignId={A} campaignName="A" />)
    rerender(<NarrativeChat key={B} campaignId={B} campaignName="B" />)
    await screen.findByText('conteúdo da B')
    late.release()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(screen.queryByText('resposta atrasada da A'), null)
    assert.ok(screen.getByText('conteúdo da B'))
  })

  it('carregar mensagens anteriores acrescenta no topo e mantém as mais recentes', async () => {
    mount([
      latestRoute({ [A]: [msg(A, 11, { content: 'mensagem 11' }), msg(A, 12, { content: 'mensagem 12' })] }, { hasMoreBefore: true, nextBeforeSequence: 11 }),
      {
        method: 'GET',
        pattern: /beforeSequence=11/,
        respond: () => json(200, page([msg(A, 9, { content: 'mensagem 9' }), msg(A, 10, { content: 'mensagem 10' })])),
      },
      roundsRoute,
    ])
    render(<NarrativeChat campaignId={A} campaignName="A" />)
    // Limite explícito: sob carga de execução paralela, o padrão de 1 s não basta para o carregamento assíncrono.
    // A verificação do conteúdo e da ordem continua exata.
    await screen.findByText('mensagem 12', undefined, { timeout: 5000 })
    fireEvent.click(screen.getByRole('button', { name: 'Carregar mensagens anteriores' }))
    await screen.findByText('mensagem 9', undefined, { timeout: 5000 })
    const items = Array.from(document.querySelectorAll('.narrative-text')).map((el) => el.textContent)
    assert.deepEqual(items, ['mensagem 9', 'mensagem 10', 'mensagem 11', 'mensagem 12'])
  })
})

describe('modo narrador de teste', () => {
  it('responde a uma mensagem escolhida: grava com papel narrador, vínculo e nome identificado', async () => {
    const mock = mount([
      latestRoute({ [A]: [msg(A, 1, { content: 'Abro a porta.' })] }),
      roundsRoute,
      {
        method: 'POST',
        pattern: /\/narrative\/messages$/,
        respond: (_url, body) => {
          const sent = body as { content: string }
          return json(201, { message: msg(A, 2, { role: 'gm', kind: 'narration', authorName: 'Narrador (teste manual)', content: sent.content, replyToId: A + '-m1' }) })
        },
      },
    ])
    render(<NarrativeChat campaignId={A} campaignName="A" />)
    await screen.findByText('Abro a porta.')
    fireEvent.click(screen.getByRole('button', { name: /Escolher a mensagem #1/ }))
    assert.ok(screen.getByText(/Respondendo à mensagem #1/))
    fireEvent.change(screen.getByLabelText('Texto da mensagem'), { target: { value: 'A dobradiça range.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    await screen.findByText('A dobradiça range.')
    const post = mock.calls.find((c) => c.method === 'POST')
    assert.deepEqual(post?.body, {
      role: 'gm',
      kind: 'narration',
      content: 'A dobradiça range.',
      authorName: 'Narrador (teste manual)',
      replyToId: A + '-m1',
    })
    assert.ok(screen.getByText('Narrador (teste manual)'))
  })

  it('narração sem mensagem escolhida é avisada como não contando rodada', async () => {
    mount([latestRoute({ [A]: [] }), roundsRoute])
    render(<NarrativeChat campaignId={A} campaignName="A" />)
    await screen.findByText('Nenhuma mensagem nesta campanha')
    fireEvent.change(screen.getByLabelText('Quem escreve'), { target: { value: 'gm' } })
    assert.ok(screen.getByText(/será gravada sem vínculo e não conta como rodada completa/))
  })
})

describe('rascunho por campanha', () => {
  it('rascunho guardado no navegador volta ao reabrir o chat (como após recarregar a página)', async () => {
    const key = `realm-tabletop:narrative-draft:${A}`
    window.localStorage.setItem(key, 'Rascunho guardado')
    try {
      mount([latestRoute({ [A]: [] }), roundsRoute])
      render(<NarrativeChat campaignId={A} campaignName="A" />)
      await screen.findByText('Nenhuma mensagem nesta campanha')
      assert.equal((screen.getByLabelText('Texto da mensagem') as HTMLTextAreaElement).value, 'Rascunho guardado')
    } finally {
      window.localStorage.removeItem(key)
    }
  })
})

describe('tipo padrão do narrador de teste na interface', () => {
  it('trocar para o narrador de teste seleciona Narração no campo Tipo, sem ação do usuário', async () => {
    mount([latestRoute({ [A]: [] }), roundsRoute])
    render(<NarrativeChat campaignId={A} campaignName="A" />)
    await screen.findByText('Nenhuma mensagem nesta campanha')
    const roleSelect = Array.from(document.querySelectorAll('select')).find((s) => s.querySelector('option[value="gm"]')) as HTMLSelectElement
    fireEvent.change(roleSelect, { target: { value: 'gm' } })
    const kindSelect = Array.from(document.querySelectorAll('select')).find((s) => s.querySelector('option[value="narration"]')) as HTMLSelectElement
    assert.equal(kindSelect.value, 'narration')
  })
})

describe('contagem de rodadas na interface', () => {
  it('depois de responder como narrador de teste, a contagem mostra a rodada completa sem recarregar a página', async () => {
    let completed = 0
    const rounds: Route = {
      method: 'GET',
      pattern: /\/narrative\/rounds$/,
      respond: () => json(200, { completedRounds: completed, summaryIntervalRounds: 15 }),
    }
    mount([
      latestRoute({ [A]: [msg(A, 1, { content: 'Abro a porta.' })] }),
      rounds,
      {
        method: 'POST',
        pattern: /\/narrative\/messages$/,
        respond: (_url, body) => {
          const sent = body as { role: 'player' | 'gm'; kind: string; content: string; replyToId: string | null }
          if (sent.role === 'gm' && sent.replyToId !== null) completed = 1
          return json(201, {
            message: msg(A, 2, { role: sent.role, kind: 'narration', authorName: 'Narrador (teste manual)', content: sent.content, replyToId: sent.replyToId }),
          })
        },
      },
    ])
    render(<NarrativeChat campaignId={A} campaignName="A" />)
    await screen.findByText('Abro a porta.')
    await screen.findByText('0 rodadas completas')
    fireEvent.click(screen.getByRole('button', { name: /Escolher a mensagem #1 / }))
    fireEvent.change(screen.getByLabelText('Texto da mensagem'), { target: { value: 'A dobradiça range.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    await screen.findByText('1 rodada completa')
  })
})

describe('verificação de envio incerto em várias páginas', () => {
  it('a verificação percorre as páginas seguintes até achar a mensagem, sem reenviar', async () => {
    let posts = 0
    const mock = mount([
      latestRoute({ [A]: [] }),
      roundsRoute,
      {
        method: 'POST',
        pattern: /\/narrative\/messages$/,
        respond: () => {
          posts += 1
          return Promise.reject(new TypeError('rede caiu'))
        },
      },
      {
        method: 'GET',
        pattern: /\/narrative\/messages\?afterSequence=/,
        respond: (url) => {
          const after = Number(new URL(url, 'http://local').searchParams.get('afterSequence'))
          if (after === 0) {
            const filler = Array.from({ length: 100 }, (_, i) => msg(A, i + 1, { content: `outra mensagem ${i + 1}` }))
            return json(200, page(filler, { hasMore: true, nextAfterSequence: 100, latestSequence: 101 }))
          }
          if (after === 100) return json(200, page([msg(A, 101, { role: 'player', kind: 'dialogue', content: 'pode ter sido gravada' })], { latestSequence: 101 }))
          return json(200, page([], { latestSequence: 101 }))
        },
      },
    ])
    render(<NarrativeChat campaignId={A} campaignName="A" />)
    await screen.findByText('Nenhuma mensagem nesta campanha')
    selectDialogue()
    fireEvent.change(screen.getByLabelText('Texto da mensagem'), { target: { value: 'pode ter sido gravada' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Verificar no histórico' }))
    await screen.findByText('pode ter sido gravada')
    assert.equal(posts, 1, 'nenhum reenvio automático')
    assert.equal((screen.getByLabelText('Texto da mensagem') as HTMLTextAreaElement).value, '')
    const verifyGets = mock.calls.filter((c) => c.method === 'GET' && c.url.includes('afterSequence='))
    assert.equal(verifyGets.length, 2, 'as duas páginas foram consultadas')
  })
})