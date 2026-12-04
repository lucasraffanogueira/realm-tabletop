// Testes do estado da tela do Campaign Summary (regras puras, sem React e sem rede).
// Executar, dentro de frontend/:  node --test tests/unit/summaryState.test.ts
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  canSaveSummary,
  countCharacters,
  initialSummaryState,
  isSummaryDirty,
  SUMMARY_MAX_CHARACTERS,
  summaryDraftError,
  summaryReducer,
  type SummaryAction,
  type SummarySnapshot,
  type SummaryState,
} from '../../src/utils/summaryState.ts'

const CAMPAIGN = 'campanha-a'
const OTHER = 'campanha-b'

function snap(version: number, content: string): SummarySnapshot {
  return { version, content, updatedAt: '2026-11-21T12:00:00.000Z' }
}

function run(state: SummaryState, ...actions: SummaryAction[]): SummaryState {
  return actions.reduce(summaryReducer, state)
}

// Campanha carregada, com o Summary informado (ou sem Summary, quando null).
function loaded(summary: SummarySnapshot | null, campaignId = CAMPAIGN): SummaryState {
  return run(
    initialSummaryState(campaignId),
    { type: 'load-started', campaignId, requestId: 1 },
    { type: 'load-succeeded', campaignId, requestId: 1, summary },
  )
}

describe('carregamento', () => {
  it('campanha sem Summary: pronta, rascunho vazio e nada a salvar', () => {
    const state = loaded(null)
    assert.equal(state.load, 'ready')
    assert.equal(state.saved, null)
    assert.equal(state.draft, '')
    assert.equal(isSummaryDirty(state), false)
    assert.equal(canSaveSummary(state), false)
  })

  it('campanha com Summary: o rascunho começa com o texto salvo, sem alterações', () => {
    const state = loaded(snap(3, 'Texto salvo'))
    assert.equal(state.draft, 'Texto salvo')
    assert.equal(state.saved?.version, 3)
    assert.equal(isSummaryDirty(state), false)
  })

  it('falha ao carregar mostra o erro e não permite salvar', () => {
    const state = run(
      initialSummaryState(CAMPAIGN),
      { type: 'load-started', campaignId: CAMPAIGN, requestId: 1 },
      { type: 'load-failed', campaignId: CAMPAIGN, requestId: 1, message: 'Não foi possível carregar.' },
    )
    assert.equal(state.load, 'error')
    assert.equal(state.loadError, 'Não foi possível carregar.')
    assert.equal(canSaveSummary(state), false)
  })

  it('resposta de um carregamento antigo é descartada quando outro já começou', () => {
    const started = run(
      initialSummaryState(CAMPAIGN),
      { type: 'load-started', campaignId: CAMPAIGN, requestId: 1 },
      { type: 'load-started', campaignId: CAMPAIGN, requestId: 2 },
    )
    const late = summaryReducer(started, { type: 'load-succeeded', campaignId: CAMPAIGN, requestId: 1, summary: snap(1, 'Antigo') })
    assert.equal(late.load, 'loading')
    assert.equal(late.saved, null)
  })
})

describe('edição e gravação', () => {
  it('editar o texto deixa a tela com alterações e pronta para salvar', () => {
    const state = summaryReducer(loaded(snap(1, 'A')), { type: 'draft-changed', text: 'B' })
    assert.equal(isSummaryDirty(state), true)
    assert.equal(canSaveSummary(state), true)
  })

  it('texto acima do limite não pode ser salvo', () => {
    const state = summaryReducer(loaded(snap(1, 'A')), { type: 'draft-changed', text: 'a'.repeat(SUMMARY_MAX_CHARACTERS + 1) })
    assert.notEqual(summaryDraftError(state.draft), null)
    assert.equal(canSaveSummary(state), false)
  })

  it('caractere de controle e surrogate isolado bloqueiam o salvamento; quebras e tabulações não', () => {
    const base = loaded(snap(1, 'A'))
    assert.equal(canSaveSummary(summaryReducer(base, { type: 'draft-changed', text: 'a\u0007' })), false)
    assert.equal(canSaveSummary(summaryReducer(base, { type: 'draft-changed', text: 'x\uD800' })), false)
    assert.equal(canSaveSummary(summaryReducer(base, { type: 'draft-changed', text: 'ok\n\tfim' })), true)
  })

  it('salvar cria a nova versão e limpa as alterações', () => {
    const state = run(
      loaded(snap(1, 'A')),
      { type: 'draft-changed', text: 'B' },
      { type: 'save-started', campaignId: CAMPAIGN, requestId: 2 },
      { type: 'save-succeeded', campaignId: CAMPAIGN, requestId: 2, summary: snap(2, 'B'), changed: true },
    )
    assert.equal(state.saved?.version, 2)
    assert.equal(isSummaryDirty(state), false)
    assert.equal(state.save, 'saved')
    assert.equal(state.saveMessage, 'Resumo salvo na versão 2.')
  })

  it('salvar o mesmo texto informa que nada mudou e não cria versão', () => {
    const state = run(
      loaded(snap(1, 'A')),
      { type: 'save-started', campaignId: CAMPAIGN, requestId: 2 },
      { type: 'save-succeeded', campaignId: CAMPAIGN, requestId: 2, summary: snap(1, 'A'), changed: false },
    )
    assert.equal(state.saved?.version, 1)
    assert.match(state.saveMessage ?? '', /Nenhuma alteração/)
  })

  it('erro de rede mantém o rascunho, as alterações e permite tentar de novo', () => {
    const state = run(
      loaded(snap(1, 'A')),
      { type: 'draft-changed', text: 'B' },
      { type: 'save-started', campaignId: CAMPAIGN, requestId: 2 },
      { type: 'save-failed', campaignId: CAMPAIGN, requestId: 2, message: 'Seu texto continua aqui.' },
    )
    assert.equal(state.draft, 'B')
    assert.equal(state.saved?.content, 'A')
    assert.equal(isSummaryDirty(state), true)
    assert.equal(state.save, 'error')
    assert.equal(canSaveSummary(state), true)
  })

  it('texto digitado durante a gravação continua não salvo depois dela', () => {
    const state = run(
      loaded(snap(1, 'A')),
      { type: 'draft-changed', text: 'B' },
      { type: 'save-started', campaignId: CAMPAIGN, requestId: 2 },
      { type: 'draft-changed', text: 'BC' },
      { type: 'save-succeeded', campaignId: CAMPAIGN, requestId: 2, summary: snap(2, 'B'), changed: true },
    )
    assert.equal(state.draft, 'BC')
    assert.equal(isSummaryDirty(state), true)
  })

  it('o primeiro salvamento, sem Summary, cria a versão 1', () => {
    const state = run(
      loaded(null),
      { type: 'draft-changed', text: 'Primeiro' },
      { type: 'save-started', campaignId: CAMPAIGN, requestId: 2 },
      { type: 'save-succeeded', campaignId: CAMPAIGN, requestId: 2, summary: snap(1, 'Primeiro'), changed: true },
    )
    assert.equal(state.saved?.version, 1)
    assert.equal(isSummaryDirty(state), false)
  })
})

describe('conflito de versão', () => {
  it('versão desatualizada: não sobrescreve, mantém o texto digitado e bloqueia novo envio', () => {
    const state = run(
      loaded(snap(1, 'A')),
      { type: 'draft-changed', text: 'Minha versão' },
      { type: 'save-started', campaignId: CAMPAIGN, requestId: 2 },
      { type: 'save-conflicted', campaignId: CAMPAIGN, requestId: 2, currentVersion: 2, message: 'Conflito.' },
    )
    assert.equal(state.save, 'conflict')
    assert.equal(state.conflictVersion, 2)
    assert.equal(state.draft, 'Minha versão')
    assert.equal(canSaveSummary(state), false)
  })

  it('digitar durante o conflito mantém o estado de conflito', () => {
    const state = run(
      loaded(snap(1, 'A')),
      { type: 'draft-changed', text: 'B' },
      { type: 'save-started', campaignId: CAMPAIGN, requestId: 2 },
      { type: 'save-conflicted', campaignId: CAMPAIGN, requestId: 2, currentVersion: 2, message: 'Conflito.' },
      { type: 'draft-changed', text: 'B2' },
    )
    assert.equal(state.save, 'conflict')
    assert.equal(canSaveSummary(state), false)
  })

  it('recarregar a versão atual substitui o rascunho e libera o salvamento', () => {
    const state = run(
      loaded(snap(1, 'A')),
      { type: 'draft-changed', text: 'B' },
      { type: 'save-started', campaignId: CAMPAIGN, requestId: 2 },
      { type: 'save-conflicted', campaignId: CAMPAIGN, requestId: 2, currentVersion: 2, message: 'Conflito.' },
      { type: 'load-started', campaignId: CAMPAIGN, requestId: 3 },
      { type: 'load-succeeded', campaignId: CAMPAIGN, requestId: 3, summary: snap(2, 'Outra') },
    )
    assert.equal(state.draft, 'Outra')
    assert.equal(state.save, 'idle')
    assert.equal(state.conflictVersion, null)
    assert.equal(canSaveSummary(state), false)
    assert.equal(canSaveSummary(summaryReducer(state, { type: 'draft-changed', text: 'Outra 2' })), true)
  })
})

describe('respostas atrasadas e troca de campanha', () => {
  it('resposta de gravação de outra campanha não altera a campanha atual', () => {
    const state = run(
      loaded(snap(1, 'A')),
      { type: 'draft-changed', text: 'B' },
      { type: 'save-started', campaignId: CAMPAIGN, requestId: 2 },
      { type: 'load-started', campaignId: OTHER, requestId: 3 },
      { type: 'save-succeeded', campaignId: CAMPAIGN, requestId: 2, summary: snap(2, 'B'), changed: true },
    )
    assert.equal(state.campaignId, OTHER)
    assert.equal(state.saved, null)
    assert.equal(state.draft, '')
    assert.equal(isSummaryDirty(state), false)
  })

  it('trocar de campanha com alterações não leva o rascunho para a nova campanha', () => {
    const state = run(
      loaded(snap(1, 'A')),
      { type: 'draft-changed', text: 'Não salvo' },
      { type: 'load-started', campaignId: OTHER, requestId: 2 },
      { type: 'load-succeeded', campaignId: OTHER, requestId: 2, summary: snap(4, 'Da outra') },
    )
    assert.equal(state.draft, 'Da outra')
    assert.equal(state.saved?.version, 4)
  })

  it('resposta de gravação antiga é descartada quando outra gravação já começou', () => {
    const state = run(
      loaded(snap(1, 'A')),
      { type: 'draft-changed', text: 'X' },
      { type: 'save-started', campaignId: CAMPAIGN, requestId: 2 },
      { type: 'draft-changed', text: 'Y' },
      { type: 'save-started', campaignId: CAMPAIGN, requestId: 3 },
      { type: 'save-succeeded', campaignId: CAMPAIGN, requestId: 2, summary: snap(2, 'X'), changed: true },
    )
    assert.equal(state.save, 'saving')
    assert.equal(state.saved?.content, 'A')
    const finished = summaryReducer(state, { type: 'save-succeeded', campaignId: CAMPAIGN, requestId: 3, summary: snap(2, 'Y'), changed: true })
    assert.equal(finished.saved?.content, 'Y')
  })
})

describe('histórico', () => {
  it('o histórico carrega os itens e mantém os anteriores quando uma nova consulta falha', () => {
    const items = [
      { id: 'r2', campaignId: CAMPAIGN, version: 2, origin: 'manual' as const, createdAt: '2026-11-21T12:00:00.000Z' },
      { id: 'r1', campaignId: CAMPAIGN, version: 1, origin: 'manual' as const, createdAt: '2026-11-21T11:00:00.000Z' },
    ]
    const ready = run(
      loaded(snap(2, 'B')),
      { type: 'history-started', campaignId: CAMPAIGN, requestId: 1 },
      { type: 'history-succeeded', campaignId: CAMPAIGN, requestId: 1, items },
    )
    assert.equal(ready.history.status, 'ready')
    assert.deepEqual(
      ready.history.items.map((i) => i.version),
      [2, 1],
    )
    const failed = run(ready, { type: 'history-started', campaignId: CAMPAIGN, requestId: 2 }, { type: 'history-failed', campaignId: CAMPAIGN, requestId: 2, message: 'Falhou.' })
    assert.equal(failed.history.status, 'error')
    assert.equal(failed.history.items.length, 2)
  })
})

describe('visualizar versão antiga', () => {
  it('ver uma versão é somente leitura: não muda o rascunho nem o Summary atual', () => {
    const state = run(
      loaded(snap(2, 'Atual')),
      { type: 'draft-changed', text: 'Editando' },
      { type: 'view-started', campaignId: CAMPAIGN, requestId: 1, version: 1 },
      {
        type: 'view-succeeded',
        campaignId: CAMPAIGN,
        requestId: 1,
        revision: { id: 'r1', campaignId: CAMPAIGN, version: 1, origin: 'manual', createdAt: 'x', content: 'Antigo' },
      },
    )
    assert.equal(state.viewing?.status, 'ready')
    assert.equal(state.viewing?.content, 'Antigo')
    assert.equal(state.draft, 'Editando')
    assert.equal(state.saved?.content, 'Atual')
    assert.equal(state.saved?.version, 2)
  })

  it('fechar a visualização descarta a resposta que ainda estava a caminho', () => {
    const state = run(
      loaded(snap(2, 'Atual')),
      { type: 'view-started', campaignId: CAMPAIGN, requestId: 1, version: 1 },
      { type: 'view-closed' },
      {
        type: 'view-succeeded',
        campaignId: CAMPAIGN,
        requestId: 1,
        revision: { id: 'r1', campaignId: CAMPAIGN, version: 1, origin: 'manual', createdAt: 'x', content: 'Antigo' },
      },
    )
    assert.equal(state.viewing, null)
  })

  it('resposta de outra versão visualizada é ignorada', () => {
    const state = run(
      loaded(snap(2, 'Atual')),
      { type: 'view-started', campaignId: CAMPAIGN, requestId: 1, version: 1 },
      { type: 'view-started', campaignId: CAMPAIGN, requestId: 2, version: 2 },
      {
        type: 'view-succeeded',
        campaignId: CAMPAIGN,
        requestId: 1,
        revision: { id: 'r1', campaignId: CAMPAIGN, version: 1, origin: 'manual', createdAt: 'x', content: 'Antigo' },
      },
    )
    assert.equal(state.viewing?.version, 2)
    assert.equal(state.viewing?.status, 'loading')
  })
})

describe('restauração', () => {
  it('confirmar a restauração cria nova versão e a versão anterior continua no histórico', () => {
    const state = run(
      loaded(snap(2, 'Atual')),
      { type: 'restore-ask', version: 1 },
      { type: 'restore-started', campaignId: CAMPAIGN, requestId: 2 },
    )
    assert.equal(state.restore.status, 'restoring')
    assert.equal(canSaveSummary(state), false)
    const done = summaryReducer(state, {
      type: 'restore-succeeded',
      campaignId: CAMPAIGN,
      requestId: 2,
      summary: snap(3, 'Antigo'),
      changed: true,
      restoredFromVersion: 1,
    })
    assert.equal(done.saved?.version, 3)
    assert.equal(done.draft, 'Antigo')
    assert.equal(done.viewing, null)
    assert.equal(done.restore.status, 'idle')
    assert.equal(done.restore.message, 'Versão 3 criada a partir da versão 1.')
  })

  it('cancelar a confirmação não restaura nada', () => {
    const state = run(loaded(snap(2, 'Atual')), { type: 'restore-ask', version: 1 }, { type: 'restore-cancel' })
    assert.equal(state.restore.confirmVersion, null)
    assert.equal(state.saved?.version, 2)
  })

  it('restaurar o texto que já está atual não cria versão e informa isso', () => {
    const state = run(
      loaded(snap(2, 'Atual')),
      { type: 'restore-started', campaignId: CAMPAIGN, requestId: 1 },
      { type: 'restore-succeeded', campaignId: CAMPAIGN, requestId: 1, summary: snap(2, 'Atual'), changed: false, restoredFromVersion: 2 },
    )
    assert.equal(state.saved?.version, 2)
    assert.match(state.restore.message ?? '', /Nenhuma versão foi criada/)
  })

  it('conflito na restauração mantém o rascunho e pede atualização', () => {
    const state = run(
      loaded(snap(2, 'Atual')),
      { type: 'draft-changed', text: 'Meu texto' },
      { type: 'restore-started', campaignId: CAMPAIGN, requestId: 1 },
      { type: 'restore-conflicted', campaignId: CAMPAIGN, requestId: 1, currentVersion: 3, message: 'Mudou.' },
    )
    assert.equal(state.restore.status, 'conflict')
    assert.equal(state.draft, 'Meu texto')
    assert.equal(state.saved?.version, 2)
  })

  it('falha ao restaurar mostra a mensagem e não altera o Summary', () => {
    const state = run(
      loaded(snap(2, 'Atual')),
      { type: 'restore-started', campaignId: CAMPAIGN, requestId: 1 },
      { type: 'restore-failed', campaignId: CAMPAIGN, requestId: 1, message: 'Versão não encontrada.' },
    )
    assert.equal(state.restore.status, 'error')
    assert.equal(state.restore.message, 'Versão não encontrada.')
    assert.equal(state.saved?.content, 'Atual')
  })
})

describe('regras do rascunho', () => {
  it('a contagem usa caracteres Unicode, não unidades UTF-16', () => {
    assert.equal(countCharacters('🌙a'), 2)
    assert.equal(countCharacters('ação'), 4)
  })

  it('exatamente o limite é aceito; um caractere a mais é recusado', () => {
    assert.equal(summaryDraftError('a'.repeat(SUMMARY_MAX_CHARACTERS)), null)
    assert.notEqual(summaryDraftError('a'.repeat(SUMMARY_MAX_CHARACTERS + 1)), null)
  })

  it('sem Summary, um rascunho vazio não é alteração', () => {
    assert.equal(isSummaryDirty(initialSummaryState(CAMPAIGN)), false)
  })
})
