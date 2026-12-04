// Testes das regras puras do chat narrativo: validação, mesclagem, resposta ativa, verificação e rascunhos.
// Executar, dentro de frontend/: node --test tests/unit/narrativeChat.test.ts
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { NarrativeMessage } from '../../src/api/narrativeApi.ts'
import {
  activeReplyFor,
  buildNarrativePayload,
  excerptOf,
  findMatchingMessage,
  mergeMessages,
  MANUAL_GM_AUTHOR,
  narrativeAuthorError,
  narrativeTextError,
  payloadTooLarge,
  readStoredDraft,
  readStoredPending,
  writeStoredDraft,
  writeStoredPending,
} from '../../src/utils/narrativeChat.ts'

export function msg(partial: Partial<NarrativeMessage> & { sequence: number }): NarrativeMessage {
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

describe('validação do texto e do nome', () => {
  it('recusa texto vazio, só espaços e caracteres de controle; aceita quebras, tabulações e Unicode', () => {
    assert.notEqual(narrativeTextError(''), null)
    assert.notEqual(narrativeTextError('  \n\t '), null)
    assert.notEqual(narrativeTextError('a\u0007b'), null)
    assert.notEqual(narrativeTextError('x\uD800'), null)
    assert.equal(narrativeTextError('linha 1\r\n\tlinha 2 🌙 ação “citada” ç ã'), null)
  })

  it('nome do autor: opcional, até 150 caracteres', () => {
    assert.equal(narrativeAuthorError(''), null)
    assert.equal(narrativeAuthorError('  Aldric  '), null)
    assert.equal(narrativeAuthorError('a'.repeat(150)), null)
    assert.notEqual(narrativeAuthorError('a'.repeat(151)), null)
  })

  it('o limite de transporte é reconhecido antes do envio (8 MiB)', () => {
    const small = buildNarrativePayload({ role: 'player', kind: 'action', text: 'oi', authorName: '', replyToId: null })
    assert.equal(payloadTooLarge(small), false)
    const huge = buildNarrativePayload({ role: 'player', kind: 'action', text: 'a'.repeat(8 * 1024 * 1024), authorName: '', replyToId: null })
    assert.equal(payloadTooLarge(huge), true)
  })
})

describe('montagem do envio', () => {
  it('jogador: sem vínculo; nome vazio vira null', () => {
    const payload = buildNarrativePayload({ role: 'player', kind: 'dialogue', text: 'Olá', authorName: '  ', replyToId: 'x' })
    assert.deepEqual(payload, { role: 'player', kind: 'dialogue', content: 'Olá', authorName: null, replyToId: null })
  })

  it('narrador de teste: nome padrão identificado e vínculo mantido', () => {
    const payload = buildNarrativePayload({ role: 'gm', kind: 'narration', text: 'A porta range.', authorName: '', replyToId: 'p1' })
    assert.equal(payload.authorName, MANUAL_GM_AUTHOR)
    assert.equal(payload.replyToId, 'p1')
  })
})

describe('mesclagem, resposta ativa e trecho', () => {
  it('mescla por sequência, sem duplicatas e em ordem crescente', () => {
    const merged = mergeMessages([msg({ sequence: 3 }), msg({ sequence: 4 })], [msg({ sequence: 2 }), msg({ sequence: 4 })])
    assert.deepEqual(merged.map((m) => m.sequence), [2, 3, 4])
  })

  it('resposta ativa ignora respostas substituídas por regeneração', () => {
    const player = msg({ sequence: 1, id: 'p' })
    const r1 = msg({ sequence: 2, id: 'r1', role: 'gm', replyToId: 'p' })
    const r2 = msg({ sequence: 3, id: 'r2', role: 'gm', replyToId: 'p', regeneratesId: 'r1' })
    assert.equal(activeReplyFor([player, r1], 'p')?.id, 'r1')
    assert.equal(activeReplyFor([player, r1, r2], 'p')?.id, 'r2')
    assert.equal(activeReplyFor([player], 'p'), null)
  })

  it('trecho curto é só para identificação; o texto completo não é alterado', () => {
    const long = 'a'.repeat(300)
    assert.equal(excerptOf(long).length, 91)
    assert.equal(long.length, 300)
    assert.equal(excerptOf('primeira linha\nsegunda'), 'primeira linha')
  })

  it('verificação de envio incerto encontra a mensagem gravada pelo conteúdo exato e pelo vínculo', () => {
    const payload = buildNarrativePayload({ role: 'gm', kind: 'narration', text: 'Resposta', authorName: '', replyToId: 'p' })
    const sent = msg({ sequence: 9, role: 'gm', kind: 'narration', content: 'Resposta', authorName: MANUAL_GM_AUTHOR, replyToId: 'p' })
    const other = msg({ sequence: 10, role: 'gm', kind: 'narration', content: 'Resposta diferente', authorName: MANUAL_GM_AUTHOR, replyToId: 'p' })
    assert.equal(findMatchingMessage([other, sent], payload)?.sequence, 9)
    assert.equal(findMatchingMessage([other], payload), null)
  })
})

describe('rascunhos e envio pendente guardados por campanha', () => {
  const memory = new Map<string, string>()
  const fakeWindow = {
    localStorage: {
      getItem: (k: string) => (memory.has(k) ? (memory.get(k) as string) : null),
      setItem: (k: string, v: string) => void memory.set(k, v),
      removeItem: (k: string) => void memory.delete(k),
    },
  }
  ;(globalThis as unknown as { window: unknown }).window = fakeWindow

  it('cada campanha tem seu próprio rascunho; apagar o texto remove a chave', () => {
    writeStoredDraft('camp-a', 'texto da A')
    writeStoredDraft('camp-b', 'texto da B')
    assert.equal(readStoredDraft('camp-a'), 'texto da A')
    assert.equal(readStoredDraft('camp-b'), 'texto da B')
    writeStoredDraft('camp-a', '')
    assert.equal(readStoredDraft('camp-a'), '')
  })

  it('envio pendente sobrevive ao recarregamento e pode ser removido', () => {
    const payload = buildNarrativePayload({ role: 'player', kind: 'action', text: 'ação', authorName: '', replyToId: null })
    writeStoredPending('camp-a', { payload, sinceSequence: 4 })
    assert.deepEqual(readStoredPending('camp-a'), { payload, sinceSequence: 4 })
    assert.equal(readStoredPending('camp-b'), null)
    writeStoredPending('camp-a', null)
    assert.equal(readStoredPending('camp-a'), null)
  })

  it('pendência corrompida é ignorada sem quebrar a tela', () => {
    memory.set('realm-tabletop:narrative-pending:camp-x', '{não é json')
    assert.equal(readStoredPending('camp-x'), null)
  })
})
