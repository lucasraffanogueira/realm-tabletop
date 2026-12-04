// Testes das regras puras de validação do Campaign Summary (sem banco e sem HTTP).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  countCharacters,
  parseRestoreSummaryBody,
  parseSaveSummaryBody,
  parseVersionParam,
  SUMMARY_BODY_LIMIT_BYTES,
  SUMMARY_MAX_CHARACTERS,
  type ParseResult,
} from './campaignSummaryInput.js'

function valueOf<T>(result: ParseResult<T>): T {
  if (!result.ok) throw new Error(`esperado ok, veio erro: ${result.error}`)
  return result.value
}

function errorOf<T>(result: ParseResult<T>): string {
  if (result.ok) throw new Error('esperado erro, veio ok')
  return result.error
}

describe('parseSaveSummaryBody', () => {
  it('aceita conteúdo vazio, Markdown e Unicode com expectedVersion 0', () => {
    for (const content of ['', '# Título\n\n- item\n', 'Ação “citada” 🌙 𝒜𝔅ℂ']) {
      assert.equal(valueOf(parseSaveSummaryBody({ content, expectedVersion: 0 })).content, content)
    }
  })

  it('preserva espaços, tabulações e quebras de linha exatamente como enviados', () => {
    const content = '  recuo\tcom tab\r\nlinha seguinte\n\n'
    assert.equal(valueOf(parseSaveSummaryBody({ content, expectedVersion: 2 })).content, content)
  })

  it('rejeita corpo que não é objeto', () => {
    const message = 'Corpo da requisição inválido: envie um objeto JSON.'
    assert.equal(errorOf(parseSaveSummaryBody(null)), message)
    assert.equal(errorOf(parseSaveSummaryBody([])), message)
    assert.equal(errorOf(parseSaveSummaryBody('texto')), message)
  })

  it('rejeita campos que não pertencem à rota', () => {
    assert.equal(errorOf(parseSaveSummaryBody({ content: 'x', expectedVersion: 0, title: 'x' })), 'Campo não permitido: title.')
  })

  it('rejeita conteúdo ausente ou que não é texto', () => {
    assert.equal(errorOf(parseSaveSummaryBody({ expectedVersion: 0 })), 'O conteúdo deve ser um texto.')
    assert.equal(errorOf(parseSaveSummaryBody({ content: 1, expectedVersion: 0 })), 'O conteúdo deve ser um texto.')
  })

  it('rejeita expectedVersion ausente, negativo, fracionário ou em texto', () => {
    const message = 'expectedVersion deve ser um número inteiro igual ou maior que 0.'
    assert.equal(errorOf(parseSaveSummaryBody({ content: 'x' })), message)
    assert.equal(errorOf(parseSaveSummaryBody({ content: 'x', expectedVersion: -1 })), message)
    assert.equal(errorOf(parseSaveSummaryBody({ content: 'x', expectedVersion: 1.5 })), message)
    assert.equal(errorOf(parseSaveSummaryBody({ content: 'x', expectedVersion: '1' })), message)
    assert.equal(errorOf(parseSaveSummaryBody({ content: 'x', expectedVersion: null })), message)
  })

  it('rejeita NUL e controles C0, mas aceita tabulação, quebra de linha e retorno de carro', () => {
    assert.equal(
      errorOf(parseSaveSummaryBody({ content: 'a\u0000b', expectedVersion: 0 })),
      'O conteúdo contém caracteres de controle não permitidos.',
    )
    assert.equal(
      errorOf(parseSaveSummaryBody({ content: 'a\u0007b', expectedVersion: 0 })),
      'O conteúdo contém caracteres de controle não permitidos.',
    )
    assert.equal(valueOf(parseSaveSummaryBody({ content: 'a\tb\nc\rd', expectedVersion: 0 })).content, 'a\tb\nc\rd')
  })

  it('rejeita surrogates isolados, mas aceita pares válidos', () => {
    const message = 'O conteúdo contém caracteres Unicode inválidos.'
    assert.equal(errorOf(parseSaveSummaryBody({ content: '\uD800', expectedVersion: 0 })), message)
    assert.equal(errorOf(parseSaveSummaryBody({ content: 'x\uDC00y', expectedVersion: 0 })), message)
    assert.equal(errorOf(parseSaveSummaryBody({ content: '\uD83C', expectedVersion: 0 })), message)
    assert.equal(valueOf(parseSaveSummaryBody({ content: '🌙', expectedVersion: 0 })).content, '🌙')
  })

  it('aceita exatamente o limite de caracteres e rejeita um a mais', () => {
    const atLimit = 'a'.repeat(SUMMARY_MAX_CHARACTERS)
    assert.equal(valueOf(parseSaveSummaryBody({ content: atLimit, expectedVersion: 0 })).content.length, SUMMARY_MAX_CHARACTERS)
    const error = errorOf(parseSaveSummaryBody({ content: atLimit + 'a', expectedVersion: 0 }))
    assert.equal(error, `O conteúdo passa do limite de ${SUMMARY_MAX_CHARACTERS} caracteres.`)
  })

  it('conta caracteres Unicode, não unidades UTF-16: emojis fora do BMP contam uma vez', () => {
    assert.equal(countCharacters('a🌙b'), 3)
    assert.equal(valueOf(parseSaveSummaryBody({ content: '🌙'.repeat(SUMMARY_MAX_CHARACTERS), expectedVersion: 0 })).content.length, SUMMARY_MAX_CHARACTERS * 2)
    assert.equal(errorOf(parseSaveSummaryBody({ content: '🌙'.repeat(SUMMARY_MAX_CHARACTERS + 1), expectedVersion: 0 })).includes('limite'), true)
  })
})

describe('parseRestoreSummaryBody', () => {
  it('aceita sourceVersion inteiro maior que 0 e expectedVersion 0 ou mais', () => {
    assert.deepEqual(valueOf(parseRestoreSummaryBody({ sourceVersion: 1, expectedVersion: 3 })), { sourceVersion: 1, expectedVersion: 3 })
    assert.deepEqual(valueOf(parseRestoreSummaryBody({ sourceVersion: 2, expectedVersion: 0 })), { sourceVersion: 2, expectedVersion: 0 })
  })

  it('rejeita sourceVersion 0, negativo ou texto, e campos extras', () => {
    assert.equal(errorOf(parseRestoreSummaryBody({ sourceVersion: 0, expectedVersion: 1 })), 'sourceVersion deve ser um número inteiro maior que 0.')
    assert.equal(errorOf(parseRestoreSummaryBody({ sourceVersion: '1', expectedVersion: 1 })), 'sourceVersion deve ser um número inteiro maior que 0.')
    assert.equal(errorOf(parseRestoreSummaryBody({ sourceVersion: 1, expectedVersion: 1, content: 'x' })), 'Campo não permitido: content.')
    assert.equal(errorOf(parseRestoreSummaryBody({ sourceVersion: 1 })), 'expectedVersion deve ser um número inteiro igual ou maior que 0.')
  })
})

describe('parseVersionParam', () => {
  it('aceita somente inteiros maiores que 0, escritos sem zeros à esquerda', () => {
    assert.equal(valueOf(parseVersionParam('1')), 1)
    assert.equal(valueOf(parseVersionParam('12')), 12)
    for (const bad of ['0', '01', '-1', '1.5', 'abc', '', '9007199254740993', '1e3', ' 2']) {
      assert.equal(parseVersionParam(bad).ok, false, `deveria recusar "${bad}"`)
    }
  })
})

describe('limites de tamanho', () => {
  it('o limite de corpo cobre o pior caso do limite de caracteres, com escape JSON de 12 bytes por caractere', () => {
    assert.ok(SUMMARY_BODY_LIMIT_BYTES >= SUMMARY_MAX_CHARACTERS * 12)
  })
})
