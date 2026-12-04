// Testes unitários da validação dos GM Guides: limites (recusa, nunca corte), etiquetas, BOM, binário,
// nomes de arquivo como rótulo e títulos sugeridos. Funções puras, sem banco.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { GM_GUIDE_CONTENT_MAX, GM_GUIDE_TITLE_MAX } from './db/gmGuideRepository.js'
import {
  parseContent,
  parseCreateGmGuide,
  parseDeleteConfirmation,
  parseGmGuideOrder,
  parseGmGuideState,
  parseGuideId,
  parseImportGmGuide,
  parsePatchGmGuide,
  parseRevisionVersion,
  parseTags,
  sanitizeFileName,
  suggestTitleFromFileName,
} from './gmGuideInput.js'

const valueOf = <T>(result: { ok: true; value: T } | { ok: false; error: string }): T => {
  assert.equal(result.ok, true, result.ok ? '' : result.error)
  return (result as { ok: true; value: T }).value
}

describe('limites: recusar, nunca cortar', () => {
  it('título no limite é aceito; um caractere a mais é recusado com a contagem', () => {
    assert.equal(valueOf(parseCreateGmGuide({ title: 'a'.repeat(GM_GUIDE_TITLE_MAX), content: 'x' })).title.length, GM_GUIDE_TITLE_MAX)
    const over = parseCreateGmGuide({ title: 'a'.repeat(GM_GUIDE_TITLE_MAX + 1), content: 'x' })
    assert.equal(over.ok, false)
    if (!over.ok) assert.match(over.error, new RegExp(`${GM_GUIDE_TITLE_MAX + 1} caracteres`))
  })

  it('conteúdo: o limite conta caracteres (não bytes) e nunca altera o texto aceito', () => {
    const exact = 'é'.repeat(GM_GUIDE_CONTENT_MAX)
    assert.equal(valueOf(parseContent(exact)), exact)
    const over = parseContent('é'.repeat(GM_GUIDE_CONTENT_MAX + 1))
    assert.equal(over.ok, false)
    if (!over.ok) assert.match(over.error, /não é cortado/)
  })

  it('emoji conta como um caractere (ponto de código), igual ao banco', () => {
    const emoji = '🌙'.repeat(GM_GUIDE_CONTENT_MAX)
    assert.equal(valueOf(parseContent(emoji)).length, GM_GUIDE_CONTENT_MAX * 2)
  })

  it('texto vazio, só espaços ou não-texto é recusado', () => {
    assert.equal(parseContent('').ok, false)
    assert.equal(parseContent('   \n\t ').ok, false)
    assert.equal(parseContent(42).ok, false)
  })

  it('controles binários são recusados; tabulação, LF e CR são permitidos', () => {
    assert.equal(parseContent('a\u0000b').ok, false)
    assert.equal(parseContent('a\u0007b').ok, false)
    assert.equal(parseContent('a\u001Bb').ok, false)
    assert.equal(valueOf(parseContent('a\tb\r\nc\nd')), 'a\tb\r\nc\nd')
  })
})

describe('etiquetas', () => {
  it('normaliza espaços, remove vazias e repetidas; mantém a ordem da primeira ocorrência', () => {
    assert.deepEqual(valueOf(parseTags([' mundo ', '', 'regras', 'mundo', '  '])), ['mundo', 'regras'])
  })

  it('recusa mais de 10 etiquetas, etiqueta longa e quebra de linha (nunca descarta em silêncio)', () => {
    assert.equal(parseTags(Array.from({ length: 11 }, (_, i) => `t${i}`)).ok, false)
    assert.equal(parseTags(['x'.repeat(41)]).ok, false)
    assert.equal(parseTags(['a\nb']).ok, false)
    assert.equal(parseTags('mundo').ok, false)
  })
})

describe('campos e formas do corpo', () => {
  it('criação exige título e conteúdo; descrição é opcional e vai vazia por padrão', () => {
    const created = valueOf(parseCreateGmGuide({ title: 'T', content: 'x' }))
    assert.equal(created.description, '')
    assert.deepEqual(created.tags, [])
    assert.equal(created.enabled, true)
    assert.equal(parseCreateGmGuide({ content: 'x' }).ok, false)
    assert.equal(parseCreateGmGuide({ title: 'T' }).ok, false)
    assert.equal(parseCreateGmGuide(null).ok, false)
  })

  it('PATCH exige expectedVersion inteiro positivo e ao menos um campo', () => {
    assert.equal(parsePatchGmGuide({ title: 'x' }).ok, false, 'sem expectedVersion')
    assert.equal(parsePatchGmGuide({ expectedVersion: 0, title: 'x' }).ok, false)
    assert.equal(parsePatchGmGuide({ expectedVersion: 1.5, title: 'x' }).ok, false)
    assert.equal(parsePatchGmGuide({ expectedVersion: 1 }).ok, false)
    assert.deepEqual(valueOf(parsePatchGmGuide({ expectedVersion: 3, description: '' })).patch, { description: '' })
  })

  it('estado exige enabled ou archived; identificadores de guia precisam ser UUID', () => {
    assert.equal(parseGmGuideState({}).ok, false)
    assert.deepEqual(valueOf(parseGmGuideState({ archived: true })), { enabled: undefined, archived: true })
    assert.equal(parseGuideId('não é id').ok, false)
    assert.equal(parseGuideId('ABCDEF01-2345-4678-89AB-CDEF01234567').ok, true)
  })

  it('ordem: lista de UUIDs sem repetição', () => {
    const id = '11111111-1111-4111-8111-111111111111'
    assert.equal(parseGmGuideOrder({ orderedIds: [id, id] }).ok, false)
    assert.equal(parseGmGuideOrder({ orderedIds: ['nao'] }).ok, false)
    assert.deepEqual(valueOf(parseGmGuideOrder({ orderedIds: [id] })), [id])
  })

  it('exclusão definitiva exige confirmTitle; versão de revisão precisa ser inteiro positivo', () => {
    assert.equal(parseDeleteConfirmation({}).ok, false)
    assert.equal(parseRevisionVersion('0').ok, false)
    assert.equal(parseRevisionVersion('abc').ok, false)
    assert.equal(valueOf(parseRevisionVersion('12')), 12)
  })
})

describe('importação de arquivo local', () => {
  it('remove BOM UTF-8 e informa; preserva CRLF e Unicode', () => {
    const imported = valueOf(parseImportGmGuide({ fileName: 'a.txt', format: 'txt', content: '\uFEFFOlá\r\nmundo ç 🌙' }))
    assert.equal(imported.bomRemoved, true)
    assert.equal(imported.content, 'Olá\r\nmundo ç 🌙')
  })

  it('sem BOM, bomRemoved é falso e o texto fica igual', () => {
    const imported = valueOf(parseImportGmGuide({ fileName: 'a.md', format: 'md', content: '# T\n\nx' }))
    assert.equal(imported.bomRemoved, false)
    assert.equal(imported.content, '# T\n\nx')
  })

  it('arquivo vazio, binário, formato desconhecido e conteúdo acima do limite são recusados', () => {
    assert.equal(parseImportGmGuide({ fileName: 'a.txt', format: 'txt', content: '' }).ok, false)
    assert.equal(parseImportGmGuide({ fileName: 'a.txt', format: 'txt', content: 'PK\u0003\u0004\u0000' }).ok, false)
    assert.equal(parseImportGmGuide({ fileName: 'a.doc', format: 'doc', content: 'x' }).ok, false)
    const big = parseImportGmGuide({ fileName: 'a.txt', format: 'txt', content: 'x'.repeat(GM_GUIDE_CONTENT_MAX + 1) })
    assert.equal(big.ok, false)
    if (!big.ok) assert.match(big.error, /Nada foi importado/)
  })

  it('título sugerido vem do nome do arquivo sem extensão; o usuário pode mudar depois', () => {
    assert.equal(suggestTitleFromFileName('Cenário - Torre.md'), 'Cenário - Torre')
    assert.equal(suggestTitleFromFileName('.oculto'), '.oculto')
    assert.equal(suggestTitleFromFileName(null), 'Guia importado')
    assert.equal(suggestTitleFromFileName('  .txt'), 'Guia importado')
  })

  it('nome de arquivo é só rótulo: caminhos saem, controles saem, nome vazio vira null', () => {
    assert.deepEqual(valueOf(sanitizeFileName('C:\\Users\\x\\notas.txt')), 'notas.txt')
    assert.deepEqual(valueOf(sanitizeFileName('../../etc/passwd')), 'passwd')
    assert.deepEqual(valueOf(sanitizeFileName('a\u0000b.txt')), 'ab.txt')
    assert.equal(valueOf(sanitizeFileName('pasta/')), null)
    assert.equal(sanitizeFileName('n'.repeat(256)).ok, false)
  })

  it('título informado explicitamente tem prioridade sobre o nome do arquivo', () => {
    const imported = valueOf(parseImportGmGuide({ fileName: 'x.txt', format: 'txt', content: 'x', title: 'Título escolhido' }))
    assert.equal(imported.title, 'Título escolhido')
  })

  it('título de arquivo com quebra de linha é recusado', () => {
    assert.equal(parseImportGmGuide({ fileName: 'x.txt', format: 'txt', content: 'x', title: 'a\nb' }).ok, false)
  })
})

describe('importação: BOM informado pelo navegador', () => {
  it('bomRemoved enviado pelo navegador é aceito e registrado mesmo sem BOM no texto', () => {
    const imported = valueOf(parseImportGmGuide({ fileName: 'a.txt', format: 'txt', content: 'Olá', bomRemoved: true }))
    assert.equal(imported.bomRemoved, true)
    assert.equal(imported.content, 'Olá')
  })

  it('sem bomRemoved e sem BOM no texto, o registro é falso', () => {
    assert.equal(valueOf(parseImportGmGuide({ fileName: 'a.txt', format: 'txt', content: 'Olá' })).bomRemoved, false)
  })

  it('bomRemoved que não é verdadeiro/falso é recusado', () => {
    assert.equal(parseImportGmGuide({ fileName: 'a.txt', format: 'txt', content: 'x', bomRemoved: 'sim' }).ok, false)
  })
})