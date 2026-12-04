// Testes unitários dos GM Guides (frontend, sem React e sem rede): rascunho e alterações não salvas, validação
// com os mesmos limites do servidor, ordem e prioridade, reducer de estado (respostas, conflito, remoção) e
// leitura de arquivos (.txt/.md, BOM, UTF-8, binário, limites). Executar, dentro de frontend/: npm test
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { GmGuide, GmGuideSummary } from '../../src/api/gmGuidesApi.ts'
import { GM_GUIDE_CONTENT_LIMIT, GM_GUIDE_TITLE_LIMIT } from '../../src/api/gmGuidesApi.ts'
import {
  activeGuides,
  draftFromGuide,
  gmGuidesReducer,
  hasUnsavedGuide,
  initialGmGuidesState,
  isDraftDirty,
  moveId,
  parseTagsText,
  patchFromDraft,
  statusOf,
  validateDraft,
  type GmGuidesState,
} from '../../src/utils/gmGuideState.ts'
import { formatOf, readGuideFile, suggestedTitleOf } from '../../src/utils/gmGuideImport.ts'

const CAMPAIGN = 'bb8d3ade-5a8d-46c0-9f72-e07d685c867e'

function guide(overrides: Partial<GmGuide> & { id: string }): GmGuide {
  return {
    campaignId: CAMPAIGN,
    title: `Guia ${overrides.id}`,
    description: '',
    tags: [],
    enabled: true,
    archived: false,
    archivedAt: null,
    sortOrder: 0,
    origin: 'manual',
    sourceFileName: null,
    version: 1,
    contentCharacters: 5,
    createdAt: '2026-11-21T12:00:00.000Z',
    updatedAt: '2026-11-21T12:00:00.000Z',
    content: 'texto',
    ...overrides,
  }
}

function summaryOf(g: GmGuide): GmGuideSummary {
  const copy: Partial<GmGuide> = { ...g }
  delete copy.content
  return copy as GmGuideSummary
}

describe('rascunho e alterações não salvas', () => {
  it('um rascunho igual ao guia salvo não está alterado; uma letra a mais está', () => {
    const g = guide({ id: 'a', title: 'Regras' })
    const draft = draftFromGuide(g)
    assert.equal(isDraftDirty(draft, g), false)
    assert.equal(isDraftDirty({ ...draft, title: 'Regras2' }, g), true)
  })

  it('o envio contém só os campos alterados (campo igual não entra)', () => {
    const g = guide({ id: 'a', title: 'T', description: 'D', tags: ['x'], content: 'C' })
    assert.deepEqual(patchFromDraft({ ...draftFromGuide(g), content: 'C2' }, g), { content: 'C2' })
    assert.deepEqual(patchFromDraft({ ...draftFromGuide(g), tags: 'x, y' }, g), { tags: ['x', 'y'] })
  })

  it('etiquetas: separadas por vírgula, sem vazias e sem repetição; a ordem da primeira aparição', () => {
    assert.deepEqual(parseTagsText(' mundo , , regras,mundo ,  '), ['mundo', 'regras'])
    assert.deepEqual(parseTagsText(''), [])
  })

  it('hasUnsavedGuide acompanha o rascunho do guia aberto', () => {
    const g = guide({ id: 'a' })
    const state: GmGuidesState = { ...initialGmGuidesState(CAMPAIGN), detail: { status: 'ready', guide: g, message: null }, draft: draftFromGuide(g) }
    assert.equal(hasUnsavedGuide(state), false)
    assert.equal(hasUnsavedGuide({ ...state, draft: { ...draftFromGuide(g), content: 'mudou' } }), true)
    assert.equal(hasUnsavedGuide(initialGmGuidesState(CAMPAIGN)), false)
  })
})

describe('validação com os limites do servidor', () => {
  const base = draftFromGuide(guide({ id: 'a' }))

  it('título vazio, título no limite e acima do limite', () => {
    assert.match(validateDraft({ ...base, title: '   ' }) ?? '', /não pode ficar vazio/)
    assert.equal(validateDraft({ ...base, title: 'a'.repeat(GM_GUIDE_TITLE_LIMIT) }), null)
    assert.match(validateDraft({ ...base, title: 'a'.repeat(GM_GUIDE_TITLE_LIMIT + 1) }) ?? '', /limite é 300/)
  })

  it('conteúdo: vazio, exatamente no limite (aceito) e acima (recusado sem cortar)', () => {
    assert.match(validateDraft({ ...base, content: '  ' }) ?? '', /conteúdo do guia não pode ficar vazio/)
    assert.equal(validateDraft({ ...base, content: 'x'.repeat(GM_GUIDE_CONTENT_LIMIT) }), null)
    assert.match(validateDraft({ ...base, content: 'x'.repeat(GM_GUIDE_CONTENT_LIMIT + 1) }) ?? '', /não é cortado/)
  })

  it('etiquetas: mais de 10 ou etiqueta com mais de 40 caracteres são recusadas', () => {
    assert.match(validateDraft({ ...base, tags: Array.from({ length: 11 }, (_, i) => `t${i}`).join(',') }) ?? '', /no máximo 10/)
    assert.match(validateDraft({ ...base, tags: 'y'.repeat(41) }) ?? '', /40 caracteres/)
    assert.equal(validateDraft({ ...base, tags: 'um, dois' }), null)
  })
})

describe('ordem, prioridade e estado', () => {
  it('ativo = habilitado e não arquivado; arquivado vence o estado de habilitado', () => {
    assert.equal(statusOf({ enabled: true, archived: false }), 'active')
    assert.equal(statusOf({ enabled: false, archived: false }), 'inactive')
    assert.equal(statusOf({ enabled: true, archived: true }), 'archived')
  })

  it('o conjunto ativo mantém a ordem da lista e deixa de fora inativos e arquivados', () => {
    const list = [
      summaryOf(guide({ id: 'a' })),
      summaryOf(guide({ id: 'b', enabled: false })),
      summaryOf(guide({ id: 'c', archived: true })),
      summaryOf(guide({ id: 'd' })),
    ]
    assert.deepEqual(
      activeGuides(list).map((g) => g.id),
      ['a', 'd'],
    )
  })

  it('moveId troca com o vizinho e não sai dos limites', () => {
    assert.deepEqual(moveId(['a', 'b', 'c'], 'b', -1), ['b', 'a', 'c'])
    assert.deepEqual(moveId(['a', 'b', 'c'], 'b', 1), ['a', 'c', 'b'])
    assert.deepEqual(moveId(['a', 'b', 'c'], 'a', -1), ['a', 'b', 'c'])
    assert.deepEqual(moveId(['a', 'b', 'c'], 'c', 1), ['a', 'b', 'c'])
  })
})

describe('reducer da tela', () => {
  const g1 = guide({ id: 'g1', title: 'Um' })
  const g2 = guide({ id: 'g2', title: 'Dois' })

  function loaded(): GmGuidesState {
    let s = initialGmGuidesState(CAMPAIGN)
    s = gmGuidesReducer(s, { type: 'list-ok', guides: [summaryOf(g1), summaryOf(g2)] })
    s = gmGuidesReducer(s, { type: 'select', id: 'g1' })
    return gmGuidesReducer(s, { type: 'detail-ok', guide: g1 })
  }

  it('abrir um guia preenche o rascunho com o texto salvo', () => {
    const s = loaded()
    assert.equal(s.draft?.content, 'texto')
    assert.equal(hasUnsavedGuide(s), false)
  })

  it('salvar com sucesso atualiza versão, rascunho e a linha da lista, sem o texto integral', () => {
    let s = gmGuidesReducer(loaded(), { type: 'draft', change: { title: 'Novo' } })
    assert.equal(hasUnsavedGuide(s), true)
    s = gmGuidesReducer(s, { type: 'save-start' })
    const saved = { ...g1, title: 'Novo', version: 2 }
    s = gmGuidesReducer(s, { type: 'save-ok', guide: saved, changed: true })
    assert.equal(s.save.status, 'saved')
    assert.match(s.save.message ?? '', /Versão 2/)
    assert.equal(hasUnsavedGuide(s), false)
    const row = s.list.guides.find((x) => x.id === 'g1') as GmGuideSummary & { content?: string }
    assert.equal(row.title, 'Novo')
    assert.equal(row.content, undefined)
  })

  it('conflito (409) mantém o texto digitado e informa a versão atual', () => {
    let s = gmGuidesReducer(loaded(), { type: 'draft', change: { content: 'meu texto' } })
    s = gmGuidesReducer(s, { type: 'save-conflict', message: 'Alterado em outra operação.', currentVersion: 4 })
    assert.equal(s.save.status, 'conflict')
    assert.equal(s.save.currentVersion, 4)
    assert.equal(s.draft?.content, 'meu texto', 'o texto digitado não pode ser apagado pelo conflito')
  })

  it('descartar volta o rascunho ao texto salvo', () => {
    const s = gmGuidesReducer(gmGuidesReducer(loaded(), { type: 'draft', change: { content: 'x' } }), { type: 'discard' })
    assert.equal(hasUnsavedGuide(s), false)
  })

  it('excluir o guia aberto limpa a seleção e o rascunho; os outros continuam na lista', () => {
    const s = gmGuidesReducer(loaded(), { type: 'guide-removed', id: 'g1' })
    assert.equal(s.selectedId, null)
    assert.equal(s.draft, null)
    assert.deepEqual(
      s.list.guides.map((x) => x.id),
      ['g2'],
    )
  })

  it('trocar de campanha zera a tela: nada da campanha anterior sobra', () => {
    const s = gmGuidesReducer(loaded(), { type: 'campaign', campaignId: 'outra' })
    assert.equal(s.campaignId, 'outra')
    assert.equal(s.list.guides.length, 0)
    assert.equal(s.draft, null)
  })

  it('falha de lista com migração pendente vira estado próprio "unavailable"', () => {
    const s = gmGuidesReducer(initialGmGuidesState(CAMPAIGN), { type: 'list-error', message: 'Indisponível.', unavailable: true })
    assert.equal(s.list.status, 'unavailable')
  })

  it('reordenação: substitui a lista pela ordem confirmada pelo servidor', () => {
    const s = gmGuidesReducer(loaded(), { type: 'list-replace', guides: [summaryOf(g2), summaryOf(g1)] })
    assert.deepEqual(
      s.list.guides.map((x) => x.id),
      ['g2', 'g1'],
    )
  })
})

describe('leitura de arquivos .txt e .md', () => {
  const file = (name: string, bytes: number[] | string) =>
    new File([typeof bytes === 'string' ? bytes : new Uint8Array(bytes)], name)

  it('aceita só .txt e .md (extensão sem diferenciar maiúsculas)', () => {
    assert.equal(formatOf('notas.TXT'), 'txt')
    assert.equal(formatOf('regras.md'), 'md')
    assert.equal(formatOf('planilha.xlsx'), null)
  })

  it('UTF-8 com acentos e emoji é lido integralmente; CRLF é preservado', async () => {
    const result = await readGuideFile(file('cenário.txt', 'Olá, mundo 🌙\r\nLinha dois'))
    assert.equal(result.ok, true)
    if (result.ok) {
      assert.equal(result.content, 'Olá, mundo 🌙\r\nLinha dois')
      assert.equal(result.bomRemoved, false)
      assert.equal(result.suggestedTitle, 'cenário')
    }
  })

  it('BOM UTF-8 é retirado e informado; o texto volta sem a marca', async () => {
    const bytes = [0xef, 0xbb, 0xbf, ...new TextEncoder().encode('Capítulo 1')]
    const result = await readGuideFile(file('c.md', bytes))
    assert.equal(result.ok, true)
    if (result.ok) {
      assert.equal(result.bomRemoved, true)
      assert.equal(result.content, 'Capítulo 1')
    }
  })

  it('UTF-8 inválido é recusado com explicação, sem trocar caracteres', async () => {
    const result = await readGuideFile(file('ruim.txt', [0x61, 0xff, 0xfe, 0x62]))
    assert.equal(result.ok, false)
    if (!result.ok) assert.match(result.error, /UTF-8 válido/)
  })

  it('binário (bytes de controle) e vazio são recusados', async () => {
    const binary = await readGuideFile(file('bin.txt', [0x50, 0x4b, 0x03, 0x04, 0x00, 0x01]))
    assert.equal(binary.ok, false)
    if (!binary.ok) assert.match(binary.error, /binário/)
    const empty = await readGuideFile(file('vazio.md', ''))
    assert.equal(empty.ok, false)
  })

  it('texto acima do limite é recusado, nunca cortado', async () => {
    const result = await readGuideFile(file('grande.txt', 'x'.repeat(GM_GUIDE_CONTENT_LIMIT + 1)))
    assert.equal(result.ok, false)
    if (!result.ok) assert.match(result.error, /não é cortado/)
  })

  it('título sugerido: sem extensão; sem nome vira "Guia importado"', () => {
    assert.equal(suggestedTitleOf('Cenário - Torre.md'), 'Cenário - Torre')
    assert.equal(suggestedTitleOf('.txt'), '.txt')
    assert.equal(suggestedTitleOf(' '), 'Guia importado')
  })
})
