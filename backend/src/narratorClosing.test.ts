// Encerramento exigido pelo GM Guide 06 ("**O que você faz?**" como última linha). Diagnóstico puro, sem chamadas.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { endsWithClosing, guideRequiresClosing } from './narratorClosing.js'

describe('encerramento: exigência vinda dos guias ativos', () => {
  it('um guia que contém a pergunta de encerramento torna o encerramento exigido', () => {
    assert.equal(guideRequiresClosing(['Regra qualquer.', 'Termine com **O que você faz?**']), true)
  })

  it('sem nenhum guia com a pergunta, o encerramento não é exigido (nada é cobrado do modelo por engano)', () => {
    assert.equal(guideRequiresClosing(['Regra de cena.', 'Formatação em Markdown.']), false)
    assert.equal(guideRequiresClosing([]), false)
  })
})

describe('encerramento: a resposta termina com a pergunta', () => {
  it('reconhece o negrito do guia, com e sem espaços ao redor', () => {
    assert.equal(endsWithClosing('Mara Venn: "Feche a porta."\n\n**O que você faz?**'), true)
    assert.equal(endsWithClosing('Narração.\n\n**O que você faz?**   \n\n'), true)
  })

  it('aceita o mesmo texto sem negrito e com sublinhado', () => {
    assert.equal(endsWithClosing('Narração.\n\nO que você faz?'), true)
    assert.equal(endsWithClosing('Narração.\n\n__O que você faz?__'), true)
  })

  it('aceita a pergunta no fim da última linha, depois de uma frase da cena', () => {
    assert.equal(endsWithClosing('O sino silencia. **O que você faz?**'), true)
  })

  it('recusa quando há texto depois da pergunta (ela não é mais o encerramento)', () => {
    assert.equal(endsWithClosing('Narração.\n\n**O que você faz?**\n\nO vento muda.'), false)
  })

  it('recusa quando a pergunta aparece só no meio, ou quando a resposta não a tem', () => {
    assert.equal(endsWithClosing('Antes **O que você faz?** e depois mais uma frase.'), false)
    assert.equal(endsWithClosing('Narração sem pergunta.'), false)
    assert.equal(endsWithClosing(''), false)
  })

  it('não confunde uma frase comum com a pergunta: "o que você faz?" no meio da fala não conta', () => {
    assert.equal(endsWithClosing('Narração.\n\nEle sabe o que você faz?'), false)
  })
})
