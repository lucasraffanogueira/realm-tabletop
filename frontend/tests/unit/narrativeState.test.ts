// Testes do reducer do chat narrativo: isolamento entre campanhas, respostas atrasadas, envio duplicado,
// falhas com texto preservado, resultado incerto, conflito, verificação e paginação.
// Executar, dentro de frontend/: node --test tests/unit/narrativeState.test.ts
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { NarrativeMessage, NarrativePage } from '../../src/api/narrativeApi.ts'
import { buildNarrativePayload, MANUAL_GM_AUTHOR } from '../../src/utils/narrativeChat.ts'
import {
  initialNarrativeState,
  narrativeReducer,
  payloadFromDraft,
  sendBlockReason,
  type NarrativeAction,
  type NarrativeChatState,
  type PendingSend,
} from '../../src/utils/narrativeState.ts'

function msg(partial: Partial<NarrativeMessage> & { sequence: number }): NarrativeMessage {
  return {
    id: `id-${partial.sequence}`,
    campaignId: 'camp-a',
    role: 'player',
    kind: 'action',
    authorName: null,
    content: `texto ${partial.sequence}`,
    replyToId: null,
    regeneratesId: null,
    createdAt: '2026-11-21T12:00:00.000Z',
    ...partial,
  }
}

function page(messages: NarrativeMessage[], extra: Partial<NarrativePage> = {}): NarrativePage {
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

function run(state: NarrativeChatState, ...actions: NarrativeAction[]): NarrativeChatState {
  return actions.reduce(narrativeReducer, state)
}

// Campanha carregada com as mensagens dadas.
function ready(campaignId: string, messages: NarrativeMessage[], extra: Partial<NarrativePage> = {}): NarrativeChatState {
  return run(
    initialNarrativeState(campaignId),
    { type: 'load-started', campaignId, requestId: 1 },
    { type: 'load-succeeded', campaignId, requestId: 1, page: page(messages, extra) },
  )
}

function pendingOf(text: string): PendingSend {
  return { payload: buildNarrativePayload({ role: 'player', kind: 'action', text, authorName: '', replyToId: null }), sinceSequence: 0 }
}

describe('carregamento e estados', () => {
  it('campanha sem mensagens: pronta e vazia, sem conversa inventada', () => {
    const state = ready('camp-a', [])
    assert.equal(state.load, 'ready')
    assert.equal(state.messages.length, 0)
    assert.equal(state.latestSequence, 0)
  })

  it('mensagens chegam em ordem de sequência, mesmo que a resposta venha fora de ordem', () => {
    const state = ready('camp-a', [msg({ sequence: 3 }), msg({ sequence: 1 }), msg({ sequence: 2 })])
    assert.deepEqual(state.messages.map((m) => m.sequence), [1, 2, 3])
    assert.equal(state.latestSequence, 3)
  })

  it('migração pendente vira estado indisponível; outros erros viram erro recuperável', () => {
    const base = run(initialNarrativeState('camp-a'), { type: 'load-started', campaignId: 'camp-a', requestId: 1 })
    const unavailable = narrativeReducer(base, { type: 'load-failed', campaignId: 'camp-a', requestId: 1, kind: 'migration_pending', message: 'pendente' })
    assert.equal(unavailable.load, 'unavailable')
    const recoverable = narrativeReducer(base, { type: 'load-failed', campaignId: 'camp-a', requestId: 1, kind: 'network', message: 'sem conexão' })
    assert.equal(recoverable.load, 'error')
    assert.equal(recoverable.loadMessage, 'sem conexão')
  })

  it('resposta de carregamento antigo é descartada quando outro carregamento já começou', () => {
    const state = run(
      initialNarrativeState('camp-a'),
      { type: 'load-started', campaignId: 'camp-a', requestId: 1 },
      { type: 'load-started', campaignId: 'camp-a', requestId: 2 },
      { type: 'load-succeeded', campaignId: 'camp-a', requestId: 1, page: page([msg({ sequence: 1 })]) },
    )
    assert.equal(state.load, 'loading')
    assert.equal(state.messages.length, 0)
  })
})

describe('isolamento entre campanhas e respostas atrasadas', () => {
  it('resposta atrasada da campanha A não aparece na campanha B', () => {
    const b = run(initialNarrativeState('camp-b'), { type: 'load-started', campaignId: 'camp-b', requestId: 2 })
    const late = narrativeReducer(b, { type: 'load-succeeded', campaignId: 'camp-a', requestId: 1, page: page([msg({ sequence: 1, campaignId: 'camp-a', content: 'segredo da A' })]) })
    assert.equal(late.campaignId, 'camp-b')
    assert.equal(late.messages.length, 0)
  })

  it('paginação atrasada da campanha A é descartada na campanha B', () => {
    const b = ready('camp-b', [msg({ sequence: 5, campaignId: 'camp-b' })], { hasMoreBefore: true, nextBeforeSequence: 5 })
    const started = narrativeReducer(b, { type: 'older-started', campaignId: 'camp-b', requestId: 9 })
    const late = narrativeReducer(started, { type: 'older-succeeded', campaignId: 'camp-a', requestId: 3, page: page([msg({ sequence: 4, campaignId: 'camp-a' })]) })
    assert.deepEqual(late.messages.map((m) => m.sequence), [5])
  })

  it('confirmação de envio da campanha A não altera a campanha B nem o rascunho dela', () => {
    const a = ready('camp-a', [msg({ sequence: 1 })])
    const sending = run(a, { type: 'draft-changed', patch: { text: 'ação da A' } }, { type: 'send-started', campaignId: 'camp-a', requestId: 5, pending: pendingOf('ação da A') })
    const movedToB = run(sending, { type: 'campaign-entered', campaignId: 'camp-b', storedDraft: 'rascunho da B', storedPending: null })
    const late = narrativeReducer(movedToB, { type: 'send-succeeded', campaignId: 'camp-a', requestId: 5, message: msg({ sequence: 2, campaignId: 'camp-a', content: 'ação da A' }), sentText: 'ação da A' })
    assert.equal(late.campaignId, 'camp-b')
    assert.equal(late.draft.text, 'rascunho da B')
    assert.equal(late.messages.length, 0)
  })

  it('trocar de campanha começa do zero: o rascunho da A não aparece na B', () => {
    const a = run(ready('camp-a', [msg({ sequence: 1 })]), { type: 'draft-changed', patch: { text: 'não salvo da A' } })
    const b = run(a, { type: 'campaign-entered', campaignId: 'camp-b', storedDraft: '', storedPending: null })
    assert.equal(b.draft.text, '')
    assert.equal(b.messages.length, 0)
  })

  it('erro de carregamento de histórico da campanha A não afeta a B', () => {
    const b = run(initialNarrativeState('camp-b'), { type: 'load-started', campaignId: 'camp-b', requestId: 4 })
    const late = narrativeReducer(b, { type: 'load-failed', campaignId: 'camp-a', requestId: 1, kind: 'network', message: 'erro antigo' })
    assert.equal(late.load, 'loading')
  })
})

describe('paginação', () => {
  it('carregar anteriores mescla no começo, sem duplicatas, e atualiza os cursores', () => {
    const state = ready('camp-a', [msg({ sequence: 11 }), msg({ sequence: 12 })], { hasMoreBefore: true, nextBeforeSequence: 11 })
    const older = run(
      state,
      { type: 'older-started', campaignId: 'camp-a', requestId: 2 },
      { type: 'older-succeeded', campaignId: 'camp-a', requestId: 2, page: page([msg({ sequence: 9 }), msg({ sequence: 10 }), msg({ sequence: 11 })], { hasMoreBefore: false, nextBeforeSequence: null }) },
    )
    assert.deepEqual(older.messages.map((m) => m.sequence), [9, 10, 11, 12])
    assert.equal(older.hasMoreBefore, false)
    assert.equal(older.nextBeforeSequence, null)
  })

  it('novidades buscadas são anexadas ao fim e atualizam a maior sequência', () => {
    const state = ready('camp-a', [msg({ sequence: 1 })])
    const newer = run(
      state,
      { type: 'newer-started', campaignId: 'camp-a', requestId: 3 },
      { type: 'newer-succeeded', campaignId: 'camp-a', requestId: 3, page: page([msg({ sequence: 2 }), msg({ sequence: 3 })]) },
    )
    assert.deepEqual(newer.messages.map((m) => m.sequence), [1, 2, 3])
    assert.equal(newer.latestSequence, 3)
  })

  it('falha ao carregar anteriores mantém as mensagens já exibidas', () => {
    const state = ready('camp-a', [msg({ sequence: 5 })], { hasMoreBefore: true, nextBeforeSequence: 5 })
    const failed = run(state, { type: 'older-started', campaignId: 'camp-a', requestId: 2 }, { type: 'older-failed', campaignId: 'camp-a', requestId: 2, message: 'falhou' })
    assert.equal(failed.messages.length, 1)
    assert.equal(failed.older.status, 'error')
    assert.equal(failed.hasMoreBefore, true)
  })
})

describe('envio: duplicidade, falhas e texto preservado', () => {
  it('um segundo envio enquanto o primeiro está em andamento é ignorado', () => {
    const state = run(
      ready('camp-a', []),
      { type: 'draft-changed', patch: { text: 'uma vez' } },
      { type: 'send-started', campaignId: 'camp-a', requestId: 2, pending: pendingOf('uma vez') },
    )
    const again = narrativeReducer(state, { type: 'send-started', campaignId: 'camp-a', requestId: 3, pending: pendingOf('uma vez') })
    assert.equal(again, state)
    assert.equal(again.requests.send, 2)
  })

  it('confirmação do servidor limpa o texto e adiciona a mensagem', () => {
    const state = run(
      ready('camp-a', []),
      { type: 'draft-changed', patch: { text: 'ação' } },
      { type: 'send-started', campaignId: 'camp-a', requestId: 2, pending: pendingOf('ação') },
      { type: 'send-succeeded', campaignId: 'camp-a', requestId: 2, message: msg({ sequence: 1, content: 'ação' }), sentText: 'ação' },
    )
    assert.equal(state.draft.text, '')
    assert.deepEqual(state.messages.map((m) => m.content), ['ação'])
    assert.equal(state.send.status, 'idle')
  })

  it('se o texto mudou durante o envio, o texto novo é preservado', () => {
    const state = run(
      ready('camp-a', []),
      { type: 'draft-changed', patch: { text: 'primeiro' } },
      { type: 'send-started', campaignId: 'camp-a', requestId: 2, pending: pendingOf('primeiro') },
      { type: 'draft-changed', patch: { text: 'primeiro e mais' } },
      { type: 'send-succeeded', campaignId: 'camp-a', requestId: 2, message: msg({ sequence: 1, content: 'primeiro' }), sentText: 'primeiro' },
    )
    assert.equal(state.draft.text, 'primeiro e mais')
    assert.equal(state.messages.length, 1)
  })

  it('erro definitivo do servidor mantém o texto e informa o motivo', () => {
    const state = run(
      ready('camp-a', [msg({ sequence: 1 })]),
      { type: 'draft-changed', patch: { text: 'texto importante' } },
      { type: 'send-started', campaignId: 'camp-a', requestId: 2, pending: pendingOf('texto importante') },
      { type: 'send-rejected', campaignId: 'camp-a', requestId: 2, message: 'Dados inválidos', conflictActiveId: null },
    )
    assert.equal(state.draft.text, 'texto importante')
    assert.equal(state.send.status, 'error')
    assert.equal(state.send.message, 'Dados inválidos')
    assert.equal(sendBlockReason(state), null, 'após erro definitivo, o envio pode ser tentado de novo')
  })

  it('resultado incerto (rede): texto preservado e envio bloqueado até verificar', () => {
    const state = run(
      ready('camp-a', []),
      { type: 'draft-changed', patch: { text: 'pode ter sido gravada' } },
      { type: 'send-started', campaignId: 'camp-a', requestId: 2, pending: pendingOf('pode ter sido gravada') },
      { type: 'send-uncertain', campaignId: 'camp-a', requestId: 2, message: 'Não sabemos se foi gravada.' },
    )
    assert.equal(state.send.status, 'uncertain')
    assert.equal(state.draft.text, 'pode ter sido gravada')
    assert.notEqual(sendBlockReason(state), null, 'não reenviar sem verificação')
  })

  it('verificação encontra a mensagem: não duplica, limpa o rascunho e libera o chat', () => {
    const pending = pendingOf('pode ter sido gravada')
    const uncertain = run(
      ready('camp-a', []),
      { type: 'draft-changed', patch: { text: 'pode ter sido gravada' } },
      { type: 'send-started', campaignId: 'camp-a', requestId: 2, pending },
      { type: 'send-uncertain', campaignId: 'camp-a', requestId: 2, message: 'incerto' },
      { type: 'verify-started', campaignId: 'camp-a', requestId: 3 },
    )
    const written = msg({ sequence: 1, content: 'pode ter sido gravada', authorName: null })
    const verified = narrativeReducer(uncertain, { type: 'verify-finished', campaignId: 'camp-a', requestId: 3, scanned: [written], match: written, failure: null })
    assert.equal(verified.send.status, 'idle')
    assert.equal(verified.draft.text, '')
    assert.equal(verified.messages.length, 1)
  })

  it('verificação não encontra: nada gravado, rascunho mantido e envio liberado', () => {
    const uncertain = run(
      ready('camp-a', []),
      { type: 'draft-changed', patch: { text: 'rascunho' } },
      { type: 'send-started', campaignId: 'camp-a', requestId: 2, pending: pendingOf('rascunho') },
      { type: 'send-uncertain', campaignId: 'camp-a', requestId: 2, message: 'incerto' },
      { type: 'verify-started', campaignId: 'camp-a', requestId: 3 },
    )
    const notFound = narrativeReducer(uncertain, { type: 'verify-finished', campaignId: 'camp-a', requestId: 3, scanned: [], match: null, failure: null })
    assert.equal(notFound.send.status, 'error')
    assert.equal(notFound.draft.text, 'rascunho')
    assert.equal(sendBlockReason(notFound), null)
  })

  it('falha na verificação mantém o estado incerto', () => {
    const uncertain = run(
      ready('camp-a', []),
      { type: 'draft-changed', patch: { text: 'x' } },
      { type: 'send-started', campaignId: 'camp-a', requestId: 2, pending: pendingOf('x') },
      { type: 'send-uncertain', campaignId: 'camp-a', requestId: 2, message: 'incerto' },
      { type: 'verify-started', campaignId: 'camp-a', requestId: 3 },
    )
    const failed = narrativeReducer(uncertain, { type: 'verify-finished', campaignId: 'camp-a', requestId: 3, scanned: [], match: null, failure: 'sem conexão' })
    assert.equal(failed.send.status, 'uncertain')
    assert.equal(failed.send.message, 'sem conexão')
  })

  it('envio pendente guardado de uma visita anterior bloqueia novo envio até a verificação', () => {
    const state = initialNarrativeState('camp-a', 'texto', { payload: pendingOf('texto').payload, sinceSequence: 2 })
    const ready2 = run(state, { type: 'load-started', campaignId: 'camp-a', requestId: 1 }, { type: 'load-succeeded', campaignId: 'camp-a', requestId: 1, page: page([]) })
    assert.equal(ready2.send.status, 'uncertain')
    assert.notEqual(sendBlockReason(ready2), null)
  })
})

describe('modo narrador de teste e vínculos', () => {
  it('escolher uma mensagem do jogador marca o vínculo e muda o papel para narrador', () => {
    const player = msg({ sequence: 1, id: 'p1' })
    const state = run(ready('camp-a', [player]), { type: 'reply-target-set', target: { id: 'p1', sequence: 1, excerpt: 'texto 1' } })
    assert.equal(state.draft.role, 'gm')
    assert.equal(state.draft.replyTo?.id, 'p1')
    const payload = payloadFromDraft(state)
    assert.equal(payload.replyToId, 'p1')
    assert.equal(payload.authorName, MANUAL_GM_AUTHOR)
  })

  it('voltar para jogador remove o vínculo', () => {
    const state = run(
      ready('camp-a', [msg({ sequence: 1, id: 'p1' })]),
      { type: 'reply-target-set', target: { id: 'p1', sequence: 1, excerpt: 'x' } },
      { type: 'draft-changed', patch: { role: 'player' } },
    )
    assert.equal(state.draft.replyTo, null)
    assert.equal(payloadFromDraft(state).replyToId, null)
  })

  it('não permite responder a uma mensagem que já tem resposta ativa', () => {
    const player = msg({ sequence: 1, id: 'p1' })
    const reply = msg({ sequence: 2, id: 'g1', role: 'gm', replyToId: 'p1', kind: 'narration' })
    const state = run(
      ready('camp-a', [player, reply]),
      { type: 'reply-target-set', target: { id: 'p1', sequence: 1, excerpt: 'x' } },
      { type: 'draft-changed', patch: { text: 'outra resposta' } },
    )
    assert.match(sendBlockReason(state) ?? '', /já tem resposta ativa/)
  })

  it('texto acima do limite de transporte é bloqueado antes do envio', () => {
    const state = run(ready('camp-a', []), { type: 'draft-changed', patch: { text: 'a'.repeat(8 * 1024 * 1024) } })
    assert.match(sendBlockReason(state) ?? '', /grande demais/)
  })
})

describe('contagem de rodadas', () => {
  it('falha ao atualizar a contagem mantém o último valor conhecido', () => {
    const base = run(ready('camp-a', []), { type: 'rounds-started', campaignId: 'camp-a', requestId: 2 }, { type: 'rounds-succeeded', campaignId: 'camp-a', requestId: 2, completed: 4 })
    const failed = run(base, { type: 'rounds-started', campaignId: 'camp-a', requestId: 3 }, { type: 'rounds-failed', campaignId: 'camp-a', requestId: 3, message: 'falhou' })
    assert.equal(failed.rounds.completed, 4)
    assert.equal(failed.rounds.status, 'error')
  })
})

describe('tipo padrão do narrador de teste', () => {
  const target = { id: 'A-m1', sequence: 1, excerpt: 'Abro a porta.' }

  it('trocar o papel para narrador de teste seleciona Narração', () => {
    const state = ready('A', [msg({ sequence: 1 })])
    const next = run(state, { type: 'draft-changed', patch: { role: 'gm' } })
    assert.equal(next.draft.role, 'gm')
    assert.equal(next.draft.kind, 'narration')
  })

  it('voltar para jogador seleciona Ação e remove o vínculo', () => {
    const state = ready('A', [msg({ sequence: 1 })])
    const next = run(state, { type: 'reply-target-set', target }, { type: 'draft-changed', patch: { role: 'player' } })
    assert.equal(next.draft.role, 'player')
    assert.equal(next.draft.kind, 'action')
    assert.equal(next.draft.replyTo, null)
  })

  it('escolher a mensagem a responder, vindo do jogador, seleciona Narração e grava o vínculo', () => {
    const state = ready('A', [msg({ sequence: 1 })])
    const next = run(state, { type: 'reply-target-set', target })
    assert.equal(next.draft.role, 'gm')
    assert.equal(next.draft.kind, 'narration')
    assert.deepEqual(next.draft.replyTo, target)
  })

  it('quem já estava como narrador mantém o tipo escolhido ao escolher a mensagem', () => {
    const state = ready('A', [msg({ sequence: 1 })])
    const next = run(
      state,
      { type: 'draft-changed', patch: { role: 'gm' } },
      { type: 'draft-changed', patch: { kind: 'dialogue' } },
      { type: 'reply-target-set', target },
    )
    assert.equal(next.draft.kind, 'dialogue')
  })

  it('tipo informado no mesmo patch da troca de papel é respeitado', () => {
    const state = ready('A', [msg({ sequence: 1 })])
    const next = run(state, { type: 'draft-changed', patch: { role: 'gm', kind: 'note' } })
    assert.equal(next.draft.kind, 'note')
  })

  it('tipo escolhido depois da troca de papel é preservado', () => {
    const state = ready('A', [msg({ sequence: 1 })])
    const next = run(state, { type: 'draft-changed', patch: { role: 'gm' } }, { type: 'draft-changed', patch: { kind: 'roll' } })
    assert.equal(next.draft.kind, 'roll')
  })

  it('alterar só o texto não muda o tipo', () => {
    const state = ready('A', [msg({ sequence: 1 })])
    const next = run(state, { type: 'draft-changed', patch: { role: 'gm' } }, { type: 'draft-changed', patch: { text: 'A dobradiça range.' } })
    assert.equal(next.draft.kind, 'narration')
  })
})

describe('paginação com mensagens novas durante a busca de anteriores', () => {
  it('mensagens novas chegam durante a busca de anteriores: nenhuma se perde, nenhuma se repete e o cursor segue o histórico', () => {
    const campaign = 'camp-a'
    const latest = Array.from({ length: 100 }, (_, i) => msg({ sequence: 163 + i }))
    const start = ready(campaign, latest, { hasMoreBefore: true, nextBeforeSequence: 163, latestSequence: 262 })
    // Anteriores: 63 a 163. A mensagem 163 volta repetida (sobreposição de cursor), e não pode duplicar.
    const older = Array.from({ length: 101 }, (_, i) => msg({ sequence: 63 + i }))
    const newMessage = msg({ sequence: 263, content: 'chegou durante a paginação' })
    const state = run(
      start,
      { type: 'older-started', campaignId: campaign, requestId: 10 },
      { type: 'newer-started', campaignId: campaign, requestId: 11 },
      { type: 'newer-succeeded', campaignId: campaign, requestId: 11, page: page([newMessage], { latestSequence: 263 }) },
      { type: 'older-succeeded', campaignId: campaign, requestId: 10, page: page(older, { hasMoreBefore: true, nextBeforeSequence: 63 }) },
    )
    assert.deepEqual(
      state.messages.map((m) => m.sequence),
      Array.from({ length: 201 }, (_, i) => 63 + i),
    )
    assert.equal(state.hasMoreBefore, true)
    assert.equal(state.nextBeforeSequence, 63)
    assert.equal(state.latestSequence, 263)
  })
})