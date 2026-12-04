// Testes das regras puras de validação do histórico narrativo (sem banco e sem HTTP).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  NARRATIVE_BODY_LIMIT_BYTES,
  narrativeTextError,
  parseAfterSequence,
  parseCreateNarrativeMessage,
  parseNarrativeEdit,
  parseNarrativeMessageId,
  parseBeforeSequence,
  parseLatestFlag,
  parseNarrativePageLimit,
  type ParseResult,
} from './narrativeInput.js'

const PLAYER_ID = '11111111-1111-4111-8111-111111111111'

function valueOf<T>(result: ParseResult<T>): T {
  if (!result.ok) throw new Error(`esperado ok, veio erro: ${result.error}`)
  return result.value
}

function errorOf<T>(result: ParseResult<T>): string {
  if (result.ok) throw new Error('esperado erro, veio ok')
  return result.error
}

describe('parseCreateNarrativeMessage', () => {
  it('aceita mensagem de jogador e de narrador, com texto Unicode e quebras preservadas', () => {
    const text = 'Linha um\r\n\tAção 🌙 “citação” ç ã õ\n'
    const player = valueOf(parseCreateNarrativeMessage({ role: 'player', kind: 'action', content: text }))
    assert.equal(player.content, text)
    assert.equal(player.replyToId, null)
    const gm = valueOf(parseCreateNarrativeMessage({ role: 'gm', kind: 'narration', content: 'Narração.', replyToId: PLAYER_ID.toUpperCase() }))
    assert.equal(gm.replyToId, PLAYER_ID)
  })

  it('remove espaços do nome do autor e recusa nome vazio ou longo demais', () => {
    assert.equal(valueOf(parseCreateNarrativeMessage({ role: 'player', kind: 'dialogue', authorName: '  Brenna  ', content: 'oi' })).authorName, 'Brenna')
    assert.match(errorOf(parseCreateNarrativeMessage({ role: 'player', kind: 'dialogue', authorName: '   ', content: 'oi' })), /authorName/)
    assert.match(errorOf(parseCreateNarrativeMessage({ role: 'player', kind: 'dialogue', authorName: 'x'.repeat(151), content: 'oi' })), /authorName/)
  })

  it('recusa papel, tipo, conteúdo e campos inválidos ou desconhecidos', () => {
    assert.match(errorOf(parseCreateNarrativeMessage({ role: 'mestre', kind: 'action', content: 'x' })), /role/)
    assert.match(errorOf(parseCreateNarrativeMessage({ role: 'player', kind: 'magia', content: 'x' })), /kind/)
    assert.match(errorOf(parseCreateNarrativeMessage({ role: 'player', kind: 'action', content: 7 })), /texto/)
    assert.match(errorOf(parseCreateNarrativeMessage({ role: 'player', kind: 'action', content: '   \n\t ' })), /vazio/)
    assert.match(errorOf(parseCreateNarrativeMessage({ role: 'player', kind: 'action', content: 'x', extra: 1 })), /extra/)
    assert.match(errorOf(parseCreateNarrativeMessage(['lista'])), /objeto JSON/)
  })

  it('recusa caracteres de controle e surrogates isolados', () => {
    assert.match(errorOf(parseCreateNarrativeMessage({ role: 'player', kind: 'action', content: 'a\u0000b' })), /controle/)
    assert.match(errorOf(parseCreateNarrativeMessage({ role: 'player', kind: 'action', content: 'a\u0007b' })), /controle/)
    assert.match(errorOf(parseCreateNarrativeMessage({ role: 'player', kind: 'action', content: 'x\uD800' })), /Unicode/)
  })

  it('resposta só pode apontar para jogador; regeneração exige a resposta original', () => {
    assert.match(errorOf(parseCreateNarrativeMessage({ role: 'player', kind: 'action', content: 'x', replyToId: PLAYER_ID })), /narrador/)
    assert.match(errorOf(parseCreateNarrativeMessage({ role: 'gm', kind: 'narration', content: 'x', regeneratesId: PLAYER_ID })), /replyToId/)
    assert.match(errorOf(parseCreateNarrativeMessage({ role: 'gm', kind: 'narration', content: 'x', replyToId: 'não-é-uuid' })), /replyToId/)
    const regen = valueOf(parseCreateNarrativeMessage({ role: 'gm', kind: 'narration', content: 'nova', replyToId: PLAYER_ID, regeneratesId: PLAYER_ID }))
    assert.equal(regen.regeneratesId, PLAYER_ID)
  })

  it('não impõe limite de caracteres ao texto narrativo (1,2 milhão de caracteres é aceito)', () => {
    const huge = 'a'.repeat(1_200_000)
    assert.equal(valueOf(parseCreateNarrativeMessage({ role: 'player', kind: 'action', content: huge })).content.length, 1_200_000)
  })

  it('o limite de transporte é 8 MiB (recusa explícita, nunca truncamento)', () => {
    assert.equal(NARRATIVE_BODY_LIMIT_BYTES, 8 * 1024 * 1024)
  })
})

describe('parseNarrativeEdit', () => {
  it('aceita texto e contagem esperada inteira; recusa contagem inválida', () => {
    assert.deepEqual(valueOf(parseNarrativeEdit({ content: 'editado', expectedEditCount: 0 })), { content: 'editado', expectedEditCount: 0 })
    assert.match(errorOf(parseNarrativeEdit({ content: 'x', expectedEditCount: -1 })), /expectedEditCount/)
    assert.match(errorOf(parseNarrativeEdit({ content: 'x', expectedEditCount: '1' })), /expectedEditCount/)
    assert.match(errorOf(parseNarrativeEdit({ content: '', expectedEditCount: 0 })), /vazio/)
  })
})

describe('parâmetros de paginação e identificadores', () => {
  it('afterSequence e limit aceitam somente inteiros nos limites', () => {
    assert.equal(valueOf(parseAfterSequence(undefined)), 0)
    assert.equal(valueOf(parseAfterSequence('42')), 42)
    assert.equal(parseAfterSequence('-1').ok, false)
    assert.equal(parseAfterSequence('1.5').ok, false)
    assert.equal(valueOf(parseNarrativePageLimit(undefined)), 100)
    assert.equal(valueOf(parseNarrativePageLimit('500')), 500)
    assert.equal(parseNarrativePageLimit('0').ok, false)
    assert.equal(parseNarrativePageLimit('501').ok, false)
    assert.equal(parseNarrativePageLimit('abc').ok, false)
  })

  it('identificador de mensagem precisa ser UUID', () => {
    assert.equal(valueOf(parseNarrativeMessageId(PLAYER_ID.toUpperCase())), PLAYER_ID)
    assert.equal(parseNarrativeMessageId('abc').ok, false)
  })

  it('texto vazio e texto válido são diferenciados', () => {
    assert.notEqual(narrativeTextError('   '), null)
    assert.equal(narrativeTextError('ok\tfim\n'), null)
  })
})

describe('posições da lista narrativa: beforeSequence e latest', () => {
  it('beforeSequence aceita inteiros maiores que 0 e recusa zero, negativos, decimais e texto', () => {
    assert.equal(valueOf(parseBeforeSequence('7')), 7)
    for (const bad of ['0', '-1', '1.5', 'abc', '', '01']) {
      assert.equal(parseBeforeSequence(bad).ok, false, `deveria recusar "${bad}"`)
    }
  })

  it('latest aceita somente "true"', () => {
    assert.equal(valueOf(parseLatestFlag('true')), true)
    for (const bad of ['false', '1', 'TRUE', '']) {
      assert.equal(parseLatestFlag(bad).ok, false, `deveria recusar "${bad}"`)
    }
  })
})
