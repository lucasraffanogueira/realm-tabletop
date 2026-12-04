// Formato do GM Guide 06 (ILWR · formatação, HUD e diálogos) na renderização segura.
// Os exemplos são os do próprio guia: cabeçalho [ILWR], fala identificada, cor de fala, bloco de dados e encerramento.
// Executar, dentro de frontend/: node --test tests/unit/richTextGuideFormat.test.ts
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { createRichTextRenderer, type PurifyWindow } from '../../src/utils/richText.ts'

const render = createRichTextRenderer(new JSDOM('<!doctype html><html><body></body></html>').window as unknown as PurifyWindow)

function doc(html: string): HTMLElement {
  const window = new JSDOM(`<!doctype html><body>${html}</body>`).window as unknown as { document: Document }
  return window.document.body
}

describe('GM Guide 06: cabeçalho de HUD', () => {
  it('a linha [ILWR] com emojis e barras fica como um parágrafo próprio, sem virar tabela nem perder o conteúdo', () => {
    const html = render('[ILWR] 📍 Praça das Lanternas | 🕰️ 23h40 | 🌦️ Garoa fina\n[Narração em segunda pessoa, presente.]')
    const body = doc(html)
    assert.equal(body.querySelector('table'), null, 'não vira tabela')
    const first = body.querySelector('p')
    assert.ok(first, 'há um parágrafo para o cabeçalho')
    assert.ok(first?.textContent?.includes('📍 Praça das Lanternas | 🕰️ 23h40 | 🌦️ Garoa fina'), 'o cabeçalho inteiro é mantido')
    assert.ok(first?.textContent?.includes('[Narração em segunda pessoa, presente.]'), 'a linha seguinte não é engolida')
    assert.ok(first?.querySelector('br'), 'a quebra de linha entre cabeçalho e narração é visível')
  })
})

describe('GM Guide 06: falas identificadas e cor opcional', () => {
  it('**Nome:** "Fala." vira negrito seguido da fala, sem asteriscos', () => {
    const html = render('**Mara Venn:** "Feche a porta. Não gosto de quem anda perto da torre depois de escurecer."')
    const body = doc(html)
    const strong = body.querySelector('strong')
    assert.equal(strong?.textContent, 'Mara Venn:')
    assert.equal(body.textContent?.includes('**'), false)
  })

  it('cor de fala válida é mantida no estilo; cor inválida é removida e o texto continua legível', () => {
    const ok = doc(render('<span style="color:#E0B25A"><strong>Mara Venn:</strong> "Feche a porta."</span>'))
    const span = ok.querySelector('span')
    assert.equal(span?.getAttribute('style'), 'color: #E0B25A')
    assert.equal(ok.querySelector('strong')?.textContent, 'Mara Venn:')

    const bad = doc(render('<span style="color:javascript:alert(1)"><strong>Mara Venn:</strong> "Feche a porta."</span>'))
    assert.equal(bad.querySelector('span')?.getAttribute('style'), null, 'cor fora da regra é descartada')
    assert.ok(bad.textContent?.includes('Feche a porta.'), 'o texto da fala continua visível')
  })
})

describe('GM Guide 06: blocos de dados e combate', () => {
  it('bloco [D&D 5e] mantém as duas linhas separadas (pedido de rolagem visível)', () => {
    const html = render('[D&D 5e] Teste: Destreza (Furtividade) | CD 15 | Bônus +5\nRole 1d20 e informe o resultado.')
    const p = doc(html).querySelector('p')
    assert.ok(p?.textContent?.includes('[D&D 5e] Teste: Destreza (Furtividade) | CD 15 | Bônus +5'))
    assert.ok(p?.textContent?.includes('Role 1d20 e informe o resultado.'))
    assert.ok(p?.querySelector('br'), 'a segunda linha não se funde com a primeira')
  })

  it('bloco de combate com várias linhas preserva cada linha', () => {
    const html = render('[D&D 5e | Rodada 2]\nKael: PV 11/11 | CA 14 | Iniciativa 17\nGuarda: PV conhecidos apenas se explicitamente revelados\nTurno: Kael | Condições: nenhuma registrada')
    const p = doc(html).querySelector('p')
    assert.equal(p?.querySelectorAll('br').length, 3, 'uma quebra por linha')
    assert.ok(p?.textContent?.includes('Turno: Kael | Condições: nenhuma registrada'))
  })
})

describe('GM Guide 06: encerramento **O que você faz?**', () => {
  it('a pergunta final vira o último bloco, em negrito, com o texto exato', () => {
    const html = render('**Mara Venn:** "Feche a porta."\n\nO relógio da torre marca o quarto de hora.\n\n**O que você faz?**')
    const body = doc(html)
    const last = body.lastElementChild
    assert.equal(last?.tagName, 'P', 'o encerramento é o último parágrafo')
    assert.equal(last?.querySelector('strong')?.textContent, 'O que você faz?')
    assert.equal(last?.textContent?.trim(), 'O que você faz?')
  })
})

describe('GM Guide 06: HTML fora da regra não passa', () => {
  it('script e evento inline são removidos mesmo dentro de texto de guia', () => {
    const html = render('Texto <img src=x onerror="alert(1)"> e <script>alert(2)</script> fim.')
    const body = doc(html)
    assert.equal(body.querySelector('script'), null)
    assert.equal(body.querySelector('img'), null)
    assert.equal(body.innerHTML.includes('onerror'), false)
    assert.ok(body.textContent?.includes('fim.'))
  })
})
