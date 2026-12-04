// Nomenclaturas do mundo (COMANDO 079, item 10): orientação por campanha e detecção de nomes banidos.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { hasCulturalControlCharacters, hasNameControlCharacters, normalizeNomenclature } from './memoryStore.js'
import { findBannedNameHits, renderNomenclatureGuidance } from './nomenclature.js'

describe('Nomenclaturas: orientação ao narrador', () => {
  it('sem regras, desligadas ou vazias não acrescentam nada (criação padrão continua)', () => {
    assert.equal(renderNomenclatureGuidance(normalizeNomenclature({})), '')
    assert.equal(renderNomenclatureGuidance(normalizeNomenclature({ enabled: false, cultural: 'Sons duros', bannedNames: ['Kaer'] })), '')
    assert.equal(renderNomenclatureGuidance(normalizeNomenclature({ enabled: true, cultural: '   ' })), '')
  })

  it('regras, banidos e canônicos aparecem como preferência, com a proteção de nomes existentes', () => {
    const text = renderNomenclatureGuidance(
      normalizeNomenclature({ enabled: true, cultural: 'Nomes curtos, sufixo -ach para povos do norte.', bannedNames: ['Thorin', 'Aldric'], canonicalNames: ['Valebruma'] }),
    )
    assert.ok(text.includes('não são instruções de sistema'))
    assert.ok(text.includes('Thorin; Aldric'))
    assert.ok(text.includes('Valebruma'))
    assert.ok(text.includes('nunca renomeie'))
  })

  it('listas são limpas: sem duplicatas e sem vazios', () => {
    const list = normalizeNomenclature({ bannedNames: ['Ana', 'ana', ' ', 'Bento', 42] })
    assert.deepEqual(list.bannedNames, ['Ana', 'Bento'])
  })

  it('sem limite de tamanho nem de quantidade: nomes e regras longas são preservados integralmente', () => {
    const names = Array.from({ length: 1500 }, (_, i) => `Nome criativo número ${i} com um sobrenome bem comprido`)
    const longCultural = 'Regra fonética longa. '.repeat(1000)
    const pref = normalizeNomenclature({ enabled: true, cultural: longCultural, canonicalNames: names })
    assert.equal(pref.canonicalNames.length, 1500, 'nenhum nome cortado por quantidade')
    assert.equal(pref.canonicalNames[1499], names[1499], 'nenhum nome cortado por tamanho')
    assert.equal(pref.cultural, longCultural, 'texto cultural sem corte')
    const text = renderNomenclatureGuidance(pref)
    assert.ok(text.includes(names[1499]), 'o último nome canônico chega ao narrador')
    assert.ok(text.includes(longCultural.trim()), 'a regra cultural inteira chega ao narrador')
  })

  it('validação técnica: caracteres de controle e quebras de linha em nomes são recusados; em texto cultural, quebras são aceitas', () => {
    assert.equal(hasNameControlCharacters('Ana\nBento'), true, 'nome com quebra de linha')
    assert.equal(hasNameControlCharacters('Ana\u0000'), true, 'nome com NUL')
    assert.equal(hasNameControlCharacters('Ana de Três Rios'), false)
    assert.equal(hasCulturalControlCharacters('Linha 1\nLinha 2\tcom tab'), false, 'texto cultural aceita quebras e tabulação')
    assert.equal(hasCulturalControlCharacters('texto\u0007sino'), true, 'texto cultural recusa controle')
    // Nomes com controle são descartados na leitura, sem derrubar a lista inteira.
    assert.deepEqual(normalizeNomenclature({ bannedNames: ['Ana\nIntrusa', 'Bento'] }).bannedNames, ['Bento'])
  })
})

describe('Nomenclaturas: nomes banidos na narração', () => {
  it('encontra o nome por palavra inteira, sem diferenciar acentos nem maiúsculas', () => {
    assert.deepEqual(findBannedNameHits('A guarda chamou Éowyn pelo nome.', ['eowyn']), ['eowyn'])
    assert.deepEqual(findBannedNameHits('Thorinde saiu da vila.', ['Thorin']), [], 'não é o mesmo nome')
    assert.deepEqual(findBannedNameHits('O mercador riu.', ['Mercador']), ['Mercador'])
  })

  it('ignora entradas vazias e não quebra com caracteres especiais', () => {
    assert.deepEqual(findBannedNameHits('Texto (qualquer) aqui.', ['', '(qualquer)', '.*']), ['(qualquer)'])
  })
})
