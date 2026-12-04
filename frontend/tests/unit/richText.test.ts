// Testes da renderização segura do texto narrativo (Markdown + HTML permitido, sem scripts nem recursos externos).
// Usa jsdom para dar ao DOMPurify uma janela real. Executar, dentro de frontend/: node --test tests/unit/richText.test.ts
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { createRichTextRenderer, type PurifyWindow } from '../../src/utils/richText.ts'

function renderer() {
  const window = new JSDOM('<!doctype html><html><body></body></html>').window
  return createRichTextRenderer(window as unknown as PurifyWindow)
}

const render = renderer()

function assertNo(html: string, fragment: string) {
  assert.equal(html.includes(fragment), false, `não deveria conter ${JSON.stringify(fragment)} em: ${html}`)
}

function assertHas(html: string, fragment: string) {
  assert.equal(html.includes(fragment), true, `deveria conter ${JSON.stringify(fragment)} em: ${html}`)
}

describe('Markdown', () => {
  it('renderiza títulos, negrito, itálico, listas e parágrafos', () => {
    const html = render('# Capítulo 1\n\nA **porta** rangeu e *ninguém* respondeu.\n\n- primeiro\n- segundo')
    assertHas(html, '<h1>Capítulo 1</h1>')
    assertHas(html, '<strong>porta</strong>')
    assertHas(html, '<em>ninguém</em>')
    assertHas(html, '<ul>')
    assertHas(html, '<li>primeiro</li>')
    assertHas(html, '<p>A <strong>porta</strong>')
  })

  it('mantém quebras de linha simples como quebra visível (o chat preserva linhas)', () => {
    const html = render('primeira linha\nsegunda linha')
    assertHas(html, 'primeira linha<br>')
    assertHas(html, 'segunda linha')
  })

  it('código em bloco mostra o texto como texto, sem executar', () => {
    const html = render('`<script>alert(1)</script>`')
    assertHas(html, '&lt;script&gt;')
    assertNo(html, '<script')
  })

  it('entidades digitadas pelo jogador continuam como texto', () => {
    const html = render('vale &lt;b&gt; como texto')
    assertNo(html, '<b>')
  })
})

describe('HTML permitido', () => {
  it('mantém formatação básica em HTML bruto', () => {
    const html = render('<b>forte</b> e <i>leve</i> e <u>sublinhado</u>')
    assertHas(html, '<b>forte</b>')
    assertHas(html, '<i>leve</i>')
    assertHas(html, '<u>sublinhado</u>')
  })

  it('mantém seções expansíveis (details e summary)', () => {
    const html = render('<details><summary>Ver o diário</summary>Conteúdo escondido</details>')
    assertHas(html, '<details>')
    assertHas(html, '<summary>Ver o diário</summary>')
    assertHas(html, 'Conteúdo escondido')
  })

  it('mantém cor em linha quando é hexadecimal', () => {
    const html = render('<span style="color: #c9a45c">Brenna</span>')
    assertHas(html, 'style="color: #c9a45c"')
    assertHas(html, '>Brenna</span>')
  })

  it('remove estilo em linha que não seja cor hexadecimal', () => {
    const html = render('<span style="color: red">a</span><span style="background: url(javascript:alert(1))">b</span>')
    assertNo(html, 'style=')
    assertHas(html, '>a</span>')
    assertHas(html, '>b</span>')
  })

  it('remove atributos de classe, identificador e evento', () => {
    const html = render('<div class="x" id="y" onmouseover="alert(1)">texto</div>')
    assertNo(html, 'class=')
    assertNo(html, 'id=')
    assertNo(html, 'onmouseover')
    assertHas(html, 'texto')
  })
})

describe('bloqueios de segurança', () => {
  it('remove script e o conteúdo dele', () => {
    const html = render('antes<script>alert("x")</script>depois')
    assertNo(html, '<script')
    assertNo(html, 'alert')
    assertHas(html, 'antes')
    assertHas(html, 'depois')
  })

  it('remove imagem externa e atributos de evento', () => {
    const html = render('<img src="https://exemplo.com/a.png" onerror="alert(1)"> ![alt](https://exemplo.com/b.png)')
    assertNo(html, '<img')
    assertNo(html, 'onerror')
    assertNo(html, 'exemplo.com')
  })

  it('remove iframe, svg, form, style e objetos', () => {
    const html = render(
      '<iframe src="https://exemplo.com"></iframe><svg onload="alert(1)"><text>s</text></svg>' +
        '<form action="https://exemplo.com"><input name="senha"></form><style>body{display:none}</style><object data="x"></object>',
    )
    for (const tag of ['<iframe', '<svg', '<form', '<input', '<style', '<object']) assertNo(html, tag)
    assertNo(html, 'onload')
    assertNo(html, 'display:none')
  })

  it('link javascript: não vira link, em Markdown nem em HTML (o texto continua visível)', () => {
    // O markdown-it recusa o destino e deixa o trecho como texto comum; o HTML bruto perde o href na limpeza.
    const markdown = render('[clique](javascript:alert(1))')
    assertNo(markdown, '<a')
    assertNo(markdown, 'href')
    assertHas(markdown, 'clique')

    const raw = render('<a href="javascript:alert(1)">aqui</a>')
    assertNo(raw, 'href')
    assertNo(raw, 'javascript:')
    assertHas(raw, 'aqui')
  })

  it('link externo https recebe nova aba e rel seguro', () => {
    const html = render('[site](https://exemplo.com/pagina)')
    assertHas(html, 'href="https://exemplo.com/pagina"')
    assertHas(html, 'target="_blank"')
    assertHas(html, 'rel="noopener noreferrer"')
  })

  it('link relativo ao aplicativo perde o destino', () => {
    const html = render('[config](/api/campaigns)')
    assertNo(html, 'href=')
    assertHas(html, 'config')
  })

  it('link mailto é permitido, data: não', () => {
    assertHas(render('[mail](mailto:a@exemplo.com)'), 'href="mailto:a@exemplo.com"')
    const data = render('[dados](data:text/html,<script>alert(1)</script>)')
    assertNo(data, '<a')
    assertNo(data, 'href')
    assertNo(data, '<script')
  })
})

describe('sem sanitizador disponível', () => {
  it('mostra o texto escapado, nunca como HTML', () => {
    const fallback = createRichTextRenderer(undefined)
    const html = fallback('<script>alert(1)</script>\n**negrito**')
    assertNo(html, '<script')
    assertHas(html, '&lt;script&gt;')
    assertHas(html, '**negrito**')
    assertHas(html, '<br>')
  })
})
