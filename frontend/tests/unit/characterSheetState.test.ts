// Estado puro do rascunho da Character Sheet (COMANDO 075): criação, reordenação, troca de tipo, alteração, envio e validação.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { CharacterSheet, CharacterSheetLimits } from '../../src/api/characterSheetApi.ts'
import {
  addField,
  addSection,
  coerceValue,
  draftFromSheet,
  formatRevisionDate,
  hasDraftErrors,
  isDraftDirty,
  moveField,
  moveSection,
  removeField,
  removeSection,
  renameSection,
  saveInputFromDraft,
  SHEET_WARNING,
  updateField,
  validateDraft,
} from '../../src/utils/characterSheetState.ts'

const LIMITS: CharacterSheetLimits = {
  maxSections: 200,
  maxFieldsPerSection: 200,
  maxFieldsTotal: 2000,
  sectionTitleMax: 200,
  fieldLabelMax: 200,
  textValueMax: 2000,
  longTextValueMax: 20000,
  numberValueMax: 40,
  bodyLimitBytes: 2 * 1024 * 1024,
}

const SAVED: CharacterSheet = {
  campaignId: 'c1',
  version: 3,
  updatedAt: '2026-11-21T12:00:00.000Z',
  sections: [
    {
      id: 'sec-1',
      title: 'Identidade',
      sortOrder: 0,
      fields: [
        { id: 'f-1', label: 'Nome', fieldType: 'text', value: 'Ilyra', sortOrder: 0 },
        { id: 'f-2', label: 'Histórico', fieldType: 'longText', value: 'Linha 1\nLinha 2', sortOrder: 1 },
      ],
    },
    {
      id: 'sec-2',
      title: 'Recursos',
      sortOrder: 1,
      fields: [{ id: 'f-3', label: 'Pontos', fieldType: 'number', value: '12', sortOrder: 0 }],
    },
  ],
}

function keyOfSection(draft: ReturnType<typeof draftFromSheet>, index: number): string {
  return draft.sections[index].key
}

function keyOfField(draft: ReturnType<typeof draftFromSheet>, sectionIndex: number, fieldIndex: number): string {
  return draft.sections[sectionIndex].fields[fieldIndex].key
}

describe('rascunho a partir da ficha salva', () => {
  it('copia seções, campos e valores, mantendo os identificadores do servidor', () => {
    const draft = draftFromSheet(SAVED)
    assert.equal(draft.sections.length, 2)
    assert.equal(draft.sections[0].id, 'sec-1')
    assert.equal(draft.sections[0].fields[1].value, 'Linha 1\nLinha 2')
    assert.equal(isDraftDirty(draft, SAVED), false, 'rascunho recém-copiado não tem alteração')
  })

  it('chaves locais são únicas entre seções e campos', () => {
    const draft = draftFromSheet(SAVED)
    const keys = [draft.sections[0].key, draft.sections[1].key, ...draft.sections.flatMap((s) => s.fields.map((f) => f.key))]
    assert.equal(new Set(keys).size, keys.length)
  })
})

describe('criar, renomear, reordenar e remover', () => {
  it('cria uma seção nova sem identificador do servidor e a torna alterada', () => {
    const draft = draftFromSheet(SAVED)
    const result = addSection(draft, 'Aparência')
    assert.equal(result.draft.sections.length, 3)
    assert.equal(result.draft.sections[2].title, 'Aparência')
    assert.equal(result.draft.sections[2].id, undefined)
    assert.equal(result.draft.sections[2].key, result.sectionKey)
    assert.equal(isDraftDirty(result.draft, SAVED), true)
  })

  it('adiciona um campo com nome padrão e tipo texto curto, e devolve a chave dele', () => {
    const draft = draftFromSheet(SAVED)
    const result = addField(draft, keyOfSection(draft, 1))
    const field = result.draft.sections[1].fields[1]
    assert.equal(field.label, 'Novo campo')
    assert.equal(field.fieldType, 'text')
    assert.equal(field.value, '')
    assert.equal(field.key, result.fieldKey)
  })

  it('renomear e voltar ao nome original deixa o rascunho sem alteração', () => {
    const draft = draftFromSheet(SAVED)
    const renamed = renameSection(draft, keyOfSection(draft, 0), 'Outro nome')
    assert.equal(isDraftDirty(renamed, SAVED), true)
    const back = renameSection(renamed, keyOfSection(draft, 0), 'Identidade')
    assert.equal(isDraftDirty(back, SAVED), false)
  })

  it('reordena seções e campos; nos limites, nada muda', () => {
    const draft = draftFromSheet(SAVED)
    const first = keyOfSection(draft, 0)
    const second = keyOfSection(draft, 1)
    const swapped = moveSection(draft, first, 1)
    assert.deepEqual(
      swapped.sections.map((s) => s.title),
      ['Recursos', 'Identidade'],
    )
    assert.deepEqual(moveSection(draft, first, -1), draft, 'não sai do começo da lista')
    assert.deepEqual(moveSection(draft, second, 1), draft, 'não sai do fim da lista')

    const fieldsSwapped = moveField(draft, first, keyOfField(draft, 0, 0), 1)
    assert.deepEqual(
      fieldsSwapped.sections[0].fields.map((f) => f.label),
      ['Histórico', 'Nome'],
    )
    assert.equal(isDraftDirty(fieldsSwapped, SAVED), true, 'reordenar é uma alteração')
  })

  it('remove seção (com os campos dela) e remove campo', () => {
    const draft = draftFromSheet(SAVED)
    const without = removeSection(draft, keyOfSection(draft, 0))
    assert.deepEqual(
      without.sections.map((s) => s.title),
      ['Recursos'],
    )
    const withoutField = removeField(draft, keyOfSection(draft, 0), keyOfField(draft, 0, 0))
    assert.deepEqual(
      withoutField.sections[0].fields.map((f) => f.label),
      ['Histórico'],
    )
  })
})

describe('troca de tipo de campo preserva o que cabe no novo tipo', () => {
  it('coerceValue: número aceita só números; sim/não aceita só true e false; texto curto remove quebras', () => {
    assert.equal(coerceValue('12', 'number'), '12')
    assert.equal(coerceValue('doze', 'number'), '')
    assert.equal(coerceValue('-2.5', 'number'), '-2.5')
    assert.equal(coerceValue('true', 'boolean'), 'true')
    assert.equal(coerceValue('sim', 'boolean'), '')
    assert.equal(coerceValue('linha 1\nlinha 2', 'text'), 'linha 1 linha 2')
    assert.equal(coerceValue('a\nb', 'longText'), 'a\nb', 'texto longo mantém as quebras')
  })

  it('updateField aplica a coerção só quando o tipo muda', () => {
    const draft = draftFromSheet(SAVED)
    const toNumber = updateField(draft, keyOfSection(draft, 0), keyOfField(draft, 0, 0), { fieldType: 'number' })
    assert.equal(toNumber.sections[0].fields[0].value, '', '"Ilyra" não é número e foi limpo')
    const sameType = updateField(draft, keyOfSection(draft, 0), keyOfField(draft, 0, 0), { value: 'Outra' })
    assert.equal(sameType.sections[0].fields[0].value, 'Outra')
    assert.equal(sameType.sections[0].fields[0].fieldType, 'text')
  })
})

describe('alteração, envio e validação', () => {
  it('remover espaços das bordas não conta como alteração (o servidor também os remove)', () => {
    const draft = draftFromSheet(SAVED)
    const padded = renameSection(draft, keyOfSection(draft, 0), '  Identidade  ')
    assert.equal(isDraftDirty(padded, SAVED), false)
  })

  it('o corpo de envio leva só identificadores do servidor e remove espaços de títulos e rótulos', () => {
    const draft = draftFromSheet(SAVED)
    const added = addSection(draft, '  Aparência  ').draft
    const input = saveInputFromDraft(added, SAVED.version)
    assert.equal(input.expectedVersion, 3)
    assert.equal(input.sections[0].id, 'sec-1')
    assert.equal(input.sections[2].id, undefined, 'seção nova não envia identificador')
    assert.equal(input.sections[2].title, 'Aparência')
    assert.equal(input.sections[0].fields[1].value, 'Linha 1\nLinha 2', 'valor longo é enviado sem alteração')
    assert.equal(JSON.stringify(input).includes('"key"'), false, 'chaves locais não são enviadas')
  })

  it('validação: título vazio, nome de campo vazio, número inválido e texto com quebra de linha', () => {
    const draft = draftFromSheet(SAVED)
    const blankTitle = renameSection(draft, keyOfSection(draft, 0), '   ')
    assert.match(validateDraft(blankTitle, LIMITS).errors[`s:${keyOfSection(draft, 0)}`], /título/)

    const blankLabel = updateField(draft, keyOfSection(draft, 0), keyOfField(draft, 0, 0), { label: ' ' })
    assert.match(validateDraft(blankLabel, LIMITS).errors[`f:${keyOfField(draft, 0, 0)}`], /nome/)

    const badNumber = updateField(draft, keyOfSection(draft, 1), keyOfField(draft, 1, 0), { value: '1e5' })
    assert.match(validateDraft(badNumber, LIMITS).errors[`f:${keyOfField(draft, 1, 0)}`], /número/)

    const multiline = updateField(draft, keyOfSection(draft, 0), keyOfField(draft, 0, 0), { value: 'a\nb' })
    assert.match(validateDraft(multiline, LIMITS).errors[`f:${keyOfField(draft, 0, 0)}`], /quebra de linha/)
  })

  it('validação: limites de texto e de quantidade geram mensagens gerais ou por item', () => {
    const draft = draftFromSheet(SAVED)
    const longText = updateField(draft, keyOfSection(draft, 0), keyOfField(draft, 0, 0), { value: 'x'.repeat(2001) })
    assert.match(validateDraft(longText, LIMITS).errors[`f:${keyOfField(draft, 0, 0)}`], /2000/)

    const tight = { ...LIMITS, maxSections: 1 }
    const general = validateDraft(draft, tight).general
    assert.deepEqual(general, ['A ficha pode ter no máximo 1 seções.'])
    assert.equal(hasDraftErrors(validateDraft(draft, tight)), true)
    assert.equal(hasDraftErrors(validateDraft(draft, LIMITS)), false)
  })
})

describe('textos de apoio', () => {
  it('formatRevisionDate devolve o texto original quando a data não é válida', () => {
    assert.equal(formatRevisionDate('isso não é data'), 'isso não é data')
    assert.notEqual(formatRevisionDate('2026-11-21T12:00:00.000Z'), '2026-11-21T12:00:00.000Z')
  })

  it('o aviso de descarte da ficha é o texto esperado', () => {
    assert.equal(SHEET_WARNING, 'Você tem alterações não salvas na ficha. Se continuar, elas serão perdidas.')
  })
})
