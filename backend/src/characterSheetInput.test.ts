// Validação pura da Character Sheet (COMANDO 075): nomes livres, tipos de campo, limites e forma canônica.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  canonicalSheetContent,
  CHARACTER_SHEET_LIMITS,
  parseCharacterSheetRestore,
  parseCharacterSheetRevisionVersion,
  parseSaveCharacterSheet,
} from './characterSheetInput.js'

const SECTION_ID = '7b9e3c2a-1f4d-4a8b-9c3e-0d2f1a5b6c7d'
const FIELD_ID = '8c0f4d3b-2a5e-4b9c-8d4f-1e3a2b6c7d8e'

function body(sections: unknown[], expectedVersion = 0): Record<string, unknown> {
  return { expectedVersion, sections }
}

function field(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { label: 'Campo', fieldType: 'text', value: '', ...overrides }
}

function sectionWith(fields: Record<string, unknown>[] = [], overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { title: 'Seção', fields, ...overrides }
}

function errorOf(input: unknown): string {
  const parsed = parseSaveCharacterSheet(input)
  assert.equal(parsed.ok, false, 'a entrada deveria ser recusada')
  return parsed.ok ? '' : parsed.error
}

describe('parseSaveCharacterSheet: aceita a estrutura definida pelo usuário', () => {
  it('aceita ficha vazia com expectedVersion 0', () => {
    const parsed = parseSaveCharacterSheet(body([]))
    assert.deepEqual(parsed, { ok: true, value: { expectedVersion: 0, sections: [] } })
  })

  it('aceita nomes livres e os quatro tipos de campo, sem nenhum nome obrigatório', () => {
    const parsed = parseSaveCharacterSheet(
      body([
        sectionWith(
          [
            field({ label: 'Qualquer coisa', fieldType: 'text', value: 'algo' }),
            field({ label: 'Histórico longo', fieldType: 'longText', value: '# Título\n\n- item' }),
            field({ label: 'Quantidade', fieldType: 'number', value: '2.5' }),
            field({ label: 'Possui?', fieldType: 'boolean', value: 'true' }),
          ],
          { title: 'Uma seção com o nome que eu quiser' },
        ),
      ]),
    )
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.value.sections[0].title, 'Uma seção com o nome que eu quiser')
    assert.deepEqual(
      parsed.value.sections[0].fields.map((f) => f.fieldType),
      ['text', 'longText', 'number', 'boolean'],
    )
  })

  it('preserva valores longos sem trim e com quebras de linha', () => {
    const value = '  primeira linha\n\nsegunda linha com espaços   '
    const parsed = parseSaveCharacterSheet(body([sectionWith([field({ fieldType: 'longText', value })])]))
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.value.sections[0].fields[0].value, value)
  })

  it('remove espaços apenas de títulos e rótulos', () => {
    const parsed = parseSaveCharacterSheet(body([sectionWith([field({ label: '  Força  ' })], { title: '  Corpo  ' })]))
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.value.sections[0].title, 'Corpo')
    assert.equal(parsed.value.sections[0].fields[0].label, 'Força')
  })

  it('normaliza identificadores em maiúsculas para minúsculas', () => {
    const parsed = parseSaveCharacterSheet(body([sectionWith([field({ id: FIELD_ID.toUpperCase() })], { id: SECTION_ID.toUpperCase() })]))
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.value.sections[0].id, SECTION_ID)
    assert.equal(parsed.value.sections[0].fields[0].id, FIELD_ID)
  })
})

describe('parseSaveCharacterSheet: recusa entradas inválidas com mensagem clara', () => {
  it('rejeita campos não permitidos no topo, na seção e no campo', () => {
    assert.match(errorOf({ ...body([]), campaignId: 'x' }), /não permitido/)
    assert.match(errorOf(body([{ title: 'S', fields: [], sortOrder: 1 }])), /não permitido/)
    assert.match(errorOf(body([sectionWith([field({ version: 3 })])])), /não permitido/)
  })

  it('rejeita expectedVersion ausente, negativo ou não inteiro', () => {
    assert.match(errorOf({ sections: [] }), /expectedVersion/)
    assert.match(errorOf(body([], -1)), /expectedVersion/)
    assert.match(errorOf(body([], 1.5)), /expectedVersion/)
    assert.match(errorOf(body([], '1' as unknown as number)), /expectedVersion/)
  })

  it('rejeita sections que não é lista e corpo que não é objeto', () => {
    assert.match(errorOf({ expectedVersion: 0, sections: {} }), /lista/)
    assert.match(errorOf(null), /objeto JSON/)
    assert.match(errorOf([]), /objeto JSON/)
  })

  it('rejeita título vazio e título com mais de 200 caracteres (200 é aceito)', () => {
    assert.match(errorOf(body([{ title: '   ', fields: [] }])), /não pode ser vazio/)
    assert.equal(parseSaveCharacterSheet(body([{ title: 'a'.repeat(200), fields: [] }])).ok, true)
    assert.match(errorOf(body([{ title: 'a'.repeat(201), fields: [] }])), /máximo 200/)
  })

  it('rejeita rótulo de campo vazio e tipo de campo desconhecido', () => {
    assert.match(errorOf(body([sectionWith([field({ label: ' ' })])])), /não pode ser vazio/)
    assert.match(errorOf(body([sectionWith([field({ fieldType: 'list' })])])), /tipo do campo é inválido/)
  })

  it('valida número: aceita vazio, negativo e decimal; recusa notação científica, vírgula e texto', () => {
    for (const value of ['', '-3', '2.5', '0', '10']) {
      assert.equal(parseSaveCharacterSheet(body([sectionWith([field({ fieldType: 'number', value })])])).ok, true, `aceito: ${value}`)
    }
    for (const value of ['1e5', '1,5', 'abc', '1.2.3', ' 1', '1'.repeat(41)]) {
      assert.match(errorOf(body([sectionWith([field({ fieldType: 'number', value })])])), /Número inválido/, `recusado: ${value}`)
    }
  })

  it('valida sim/não: aceita vazio, true e false; recusa outros textos', () => {
    for (const value of ['', 'true', 'false']) {
      assert.equal(parseSaveCharacterSheet(body([sectionWith([field({ fieldType: 'boolean', value })])])).ok, true)
    }
    assert.match(errorOf(body([sectionWith([field({ fieldType: 'boolean', value: 'sim' })])])), /Sim\/não/)
  })

  it('texto curto: sem quebra de linha e com até 2000 caracteres', () => {
    assert.match(errorOf(body([sectionWith([field({ value: 'linha\nnova' })])])), /quebra de linha/)
    assert.equal(parseSaveCharacterSheet(body([sectionWith([field({ value: 'x'.repeat(2000) })])])).ok, true)
    assert.match(errorOf(body([sectionWith([field({ value: 'x'.repeat(2001) })])])), /máximo 2000/)
  })

  it('texto longo: até 20000 caracteres', () => {
    assert.equal(parseSaveCharacterSheet(body([sectionWith([field({ fieldType: 'longText', value: 'x'.repeat(20000) })])])).ok, true)
    assert.match(errorOf(body([sectionWith([field({ fieldType: 'longText', value: 'x'.repeat(20001) })])])), /máximo 20000/)
  })

  it('rejeita identificador malformado e identificador repetido na mesma ficha', () => {
    assert.match(errorOf(body([{ id: 'nao-e-uuid', title: 'S', fields: [] }])), /identificador de seção é inválido/)
    assert.match(errorOf(body([sectionWith([field({ id: 'nope' })])])), /identificador de campo é inválido/)
    assert.match(errorOf(body([{ id: SECTION_ID, title: 'A', fields: [] }, { id: SECTION_ID, title: 'B', fields: [] }])), /mais de uma vez/)
  })

  it('rejeita surrogate isolado (o banco o trocaria em silêncio)', () => {
    assert.match(errorOf(body([{ title: 'ruim \uD800 aqui', fields: [] }])), /caracteres inválidos/)
  })

  it('respeita os limites de quantidade: seções, campos por seção e campos no total', () => {
    const tooManySections = Array.from({ length: CHARACTER_SHEET_LIMITS.maxSections + 1 }, (_, i) => ({ title: `S${i}`, fields: [] }))
    assert.match(errorOf(body(tooManySections)), /máximo 200 seções/)

    const tooManyFields = Array.from({ length: CHARACTER_SHEET_LIMITS.maxFieldsPerSection + 1 }, (_, i) => field({ label: `C${i}` }))
    assert.match(errorOf(body([sectionWith(tooManyFields)])), /máximo 200 campos/)

    const sectionsOfFields = Array.from({ length: 11 }, (_, s) =>
      sectionWith(Array.from({ length: 200 }, (_, f) => field({ label: `C${s}-${f}` }))),
    )
    assert.match(errorOf(body(sectionsOfFields)), /máximo 2000 campos/)
  })
})

describe('versão de revisão e restauração', () => {
  it('aceita somente inteiros positivos sem zeros à esquerda', () => {
    assert.deepEqual(parseCharacterSheetRevisionVersion('1'), { ok: true, value: 1 })
    assert.deepEqual(parseCharacterSheetRevisionVersion('12'), { ok: true, value: 12 })
    for (const raw of ['0', '01', '-1', 'x', '1.5', '']) {
      assert.equal(parseCharacterSheetRevisionVersion(raw).ok, false, `recusado: ${raw}`)
    }
  })

  it('a restauração aceita somente expectedVersion', () => {
    assert.deepEqual(parseCharacterSheetRestore({ expectedVersion: 2 }), { ok: true, value: { expectedVersion: 2 } })
    assert.equal(parseCharacterSheetRestore({ expectedVersion: 2, extra: true }).ok, false)
    assert.equal(parseCharacterSheetRestore({}).ok, false)
  })
})

describe('forma canônica do conteúdo', () => {
  it('ignora identificadores, mas diferencia ordem e valores', () => {
    const a = [{ title: 'S', fields: [{ label: 'L', fieldType: 'text', value: 'v' }] }]
    const sameWithIds = [{ id: 'x', title: 'S', fields: [{ id: 'y', label: 'L', fieldType: 'text', value: 'v' }] }]
    assert.equal(canonicalSheetContent(a), canonicalSheetContent(sameWithIds))

    const changedValue = [{ title: 'S', fields: [{ label: 'L', fieldType: 'text', value: 'w' }] }]
    assert.notEqual(canonicalSheetContent(a), canonicalSheetContent(changedValue))

    const reordered = [
      { title: 'A', fields: [] },
      { title: 'B', fields: [] },
    ]
    assert.notEqual(canonicalSheetContent(reordered), canonicalSheetContent([...reordered].reverse()))
  })
})
