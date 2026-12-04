// Falas coloridas: cor da ficha do NPC, alias entre parênteses, os dois marcadores e a paleta de reserva.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildSpeakerColorMap, renderNarrationHtml } from '../../src/utils/speakerColors.ts'

// Renderizador de teste: só envolve em <p> e <strong> para as marcações.
const render = (text: string) =>
  text
    .split(/\n{2,}/)
    .map((p) => `<p>${p.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')}</p>`)
    .join('')

describe('falas coloridas', () => {
  it('a fala de um NPC usa a cor da ficha dele', () => {
    const colors = buildSpeakerColorMap([{ name: 'Garp', color: '#1E3A5F' }])
    const html = renderNarrationHtml('**Garp:** "Venha aqui."', render, colors)
    assert.match(html, /<strong class="speaker-tag" style="color:#1E3A5F">Garp:<\/strong>/)
  })

  it('nome com parênteses casa com a ficha pelo nome antes do parêntese', () => {
    const colors = buildSpeakerColorMap([{ name: 'Agente Vane', color: '#BB86FC' }])
    const html = renderNarrationHtml('**Agente Vane (Cipher Pol):** "Meus agentes escoltarão."', render, colors)
    assert.match(html, /style="color:#BB86FC"/)
  })

  it('aceita o marcador com dois-pontos fora do negrito: **Nome**:', () => {
    const colors = buildSpeakerColorMap([{ name: 'Krag', color: '#F28B82' }])
    const html = renderNarrationHtml('**Krag**: "Tá na hora."', render, colors)
    assert.match(html, /style="color:#F28B82"/)
  })

  it('sem ficha, a fala cai na paleta de reserva (classe speaker-cN e cor da paleta)', () => {
    const html = renderNarrationHtml('**Guarda:** "Parem!"', render, new Map())
    assert.match(html, /<p class="speaker-line speaker-c\d" style="color:#[0-9A-F]{6}">/i)
  })

  it('a frase inteira da fala recebe a cor, não só o nome (NPC com ficha e genérico)', () => {
    const colors = buildSpeakerColorMap([{ name: 'Garp', color: '#1E3A5F' }])
    const html = renderNarrationHtml('**Garp:** "Venha aqui, agora mesmo."\n\nO vento para.\n\n**Guarda:** "Parem!"', render, colors)
    assert.match(html, /<p class="speaker-line" style="color:#1E3A5F"><strong[^>]*>Garp:<\/strong> "Venha aqui, agora mesmo\."<\/p>/)
    assert.match(html, /<p>O vento para\.<\/p>/, 'narração sem marcador fica sem cor')
    assert.match(html, /<p class="speaker-line speaker-c\d" style="color:#[0-9A-F]{6}"><strong[^>]*>Guarda:<\/strong> "Parem!"<\/p>/i)
  })

  it('a mesma fala mantém a mesma cor em parágrafos seguintes', () => {
    const colors = buildSpeakerColorMap([{ name: 'Garp', color: '#1E3A5F' }])
    const html = renderNarrationHtml('**Garp:** um\n\nTexto de narração.\n\n**Garp:** dois', render, colors)
    assert.equal(html.match(/<p class="speaker-line" style="color:#1E3A5F">/g)?.length, 2)
  })

  it('negrito que não é fala não ganha cor; fichas arquivadas e cores inválidas são ignoradas', () => {
    const colors = buildSpeakerColorMap([
      { name: 'Garp', color: '#1E3A5F', archived: true },
      { name: 'Nami', color: 'javascript:alert(1)' },
    ])
    assert.equal(colors.size, 0)
    const html = renderNarrationHtml('**Atenção importante.** Algo acontece.', render, colors)
    assert.doesNotMatch(html, /speaker-tag/)
  })
})
