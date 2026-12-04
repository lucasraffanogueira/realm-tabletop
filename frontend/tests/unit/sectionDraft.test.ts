// Testes das regras puras de edição e criação de seções de Character Data.
// Executar, dentro de frontend/:  node --test tests/unit/sectionDraft.test.ts
// Usa somente o test runner embutido no Node. Nenhuma biblioteca é instalada.

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildCreatePayload,
  diffDraft,
  draftFromValues,
  emptyDraft,
  hasUnsavedChanges,
  TITLE_MAX_LENGTH,
  validateDraft,
  type SectionDraft,
  type SectionValues,
} from '../../src/utils/sectionDraft.ts'

const base: SectionValues = {
  title: 'Histórico',
  content: '# Origem\n\nNasceu em Serrimar.\n',
  sortOrder: 3,
  enabled: true,
}

function draftWith(overrides: Partial<SectionDraft>): SectionDraft {
  return { ...draftFromValues(base), ...overrides }
}

describe('draftFromValues', () => {
  it('copia os valores atuais da seção para o rascunho', () => {
    const draft = draftFromValues(base)
    assert.deepEqual(draft, {
      title: 'Histórico',
      content: '# Origem\n\nNasceu em Serrimar.\n',
      sortOrderText: '3',
      enabled: true,
    })
  })
})

describe('diffDraft (edição)', () => {
  it('sem alterações devolve objeto vazio', () => {
    assert.deepEqual(diffDraft(draftFromValues(base), base), {})
  })

  it('altera somente o título', () => {
    assert.deepEqual(diffDraft(draftWith({ title: 'Novo título' }), base), { title: 'Novo título' })
  })

  it('altera somente o conteúdo Markdown, sem cortar espaços nem quebras', () => {
    const content = '  recuo mantido\n\n- item\n'
    assert.deepEqual(diffDraft(draftWith({ content }), base), { content })
  })

  it('altera somente a ordem', () => {
    assert.deepEqual(diffDraft(draftWith({ sortOrderText: '10' }), base), { sortOrder: 10 })
  })

  it('altera somente o estado ativo', () => {
    assert.deepEqual(diffDraft(draftWith({ enabled: false }), base), { enabled: false })
  })

  it('envia somente os campos alterados (os demais ficam fora do PATCH)', () => {
    const changes = diffDraft(draftWith({ title: 'Outro', enabled: false }), base)
    assert.deepEqual(Object.keys(changes).sort(), ['enabled', 'title'])
  })

  it('espaços só nas pontas do título não contam como alteração', () => {
    assert.deepEqual(diffDraft(draftWith({ title: '  Histórico  ' }), base), {})
  })

  it('o título enviado vem sem espaços nas pontas', () => {
    assert.deepEqual(diffDraft(draftWith({ title: '  Novo  ' }), base), { title: 'Novo' })
  })

  it('ordem com zeros à esquerda e o mesmo número não é alteração', () => {
    assert.deepEqual(diffDraft(draftWith({ sortOrderText: ' 003 ' }), base), {})
  })

  it('nunca inclui campos de controle do servidor', () => {
    const changes = diffDraft(draftWith({ title: 'X', content: 'Y', sortOrderText: '1', enabled: false }), base)
    for (const key of ['id', 'campaignId', 'createdAt', 'updatedAt', 'version']) {
      assert.equal(key in changes, false)
    }
  })
})

describe('hasUnsavedChanges', () => {
  it('edição sem alterações não é rascunho', () => {
    assert.equal(hasUnsavedChanges(draftFromValues(base), base), false)
  })

  it('edição com alteração de título é rascunho', () => {
    assert.equal(hasUnsavedChanges(draftWith({ title: 'X' }), base), true)
  })

  it('ordem apagada (vazia) é rascunho, para não fechar com um valor inválido digitado', () => {
    assert.equal(hasUnsavedChanges(draftWith({ sortOrderText: '' }), base), true)
  })

  it('criação vazia não é rascunho', () => {
    assert.equal(hasUnsavedChanges(emptyDraft(), null), false)
  })

  it('criação com qualquer texto é rascunho', () => {
    assert.equal(hasUnsavedChanges(draftWith({ title: 'A' }), null), true)
    assert.equal(hasUnsavedChanges(emptyDraft(), null), false)
    assert.equal(hasUnsavedChanges({ ...emptyDraft(), content: 'x' }, null), true)
    assert.equal(hasUnsavedChanges({ ...emptyDraft(), enabled: false }, null), true)
  })
})

describe('validateDraft', () => {
  it('título vazio ou só com espaços é recusado', () => {
    assert.ok(validateDraft(draftWith({ title: '   ' }), 'edit').title)
    assert.ok(validateDraft(draftWith({ title: '' }), 'create').title)
  })

  it('título com o limite exato é aceito e um caractere a mais é recusado', () => {
    const exact = 'a'.repeat(TITLE_MAX_LENGTH)
    assert.equal(validateDraft(draftWith({ title: exact }), 'edit').title, null)
    assert.ok(validateDraft(draftWith({ title: exact + 'a' }), 'edit').title)
  })

  it('conta emojis como um caractere cada', () => {
    const exact = '😀'.repeat(TITLE_MAX_LENGTH)
    assert.equal(validateDraft(draftWith({ title: exact }), 'edit').title, null)
    assert.ok(validateDraft(draftWith({ title: exact + '😀' }), 'edit').title)
  })

  it('na edição, ordem vazia é recusada', () => {
    assert.ok(validateDraft(draftWith({ sortOrderText: '' }), 'edit').sortOrder)
  })

  it('na criação, ordem vazia é aceita (o servidor usa 0)', () => {
    assert.equal(validateDraft(draftWith({ sortOrderText: '' }), 'create').sortOrder, null)
  })

  it('ordem precisa ser inteiro: decimal, texto e número inseguro são recusados', () => {
    assert.ok(validateDraft(draftWith({ sortOrderText: '1.5' }), 'edit').sortOrder)
    assert.ok(validateDraft(draftWith({ sortOrderText: 'abc' }), 'edit').sortOrder)
    assert.ok(validateDraft(draftWith({ sortOrderText: '9007199254740993' }), 'edit').sortOrder)
  })

  it('ordem negativa e zero são aceitas', () => {
    assert.equal(validateDraft(draftWith({ sortOrderText: '-2' }), 'edit').sortOrder, null)
    assert.equal(validateDraft(draftWith({ sortOrderText: '0' }), 'edit').sortOrder, null)
  })
})

describe('buildCreatePayload', () => {
  it('monta a criação com título sem espaços e Markdown exato', () => {
    const payload = buildCreatePayload({ title: '  Notas  ', content: '  texto\n', sortOrderText: '', enabled: false })
    assert.deepEqual(payload, { title: 'Notas', content: '  texto\n', enabled: false })
  })

  it('inclui a ordem somente quando foi digitada', () => {
    const payload = buildCreatePayload({ title: 'Notas', content: '', sortOrderText: ' 4 ', enabled: true })
    assert.deepEqual(payload, { title: 'Notas', content: '', enabled: true, sortOrder: 4 })
  })
})
