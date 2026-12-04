// Testes do COMANDO 072-F: validação de estilo por propriedade, atributos validados, componentes narrativos,
// matriz de segurança (HTML não confiável) e preservação do texto exibido. Usa jsdom como janela do DOMPurify.
// Executar, dentro de frontend/: node --test tests/unit/richTextSecurity.test.ts
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { createRichTextRenderer, RT_COMPONENT_NAMES, sanitizeStyle, type PurifyWindow } from '../../src/utils/richText.ts'

const dom = new JSDOM('<!doctype html><html><body></body></html>')
const win = dom.window as unknown as Window
const render = createRichTextRenderer(win as unknown as PurifyWindow)

// Texto que o leitor vê (sem tags), para comparar conteúdo sem depender da marcação.
function visibleText(html: string): string {
  const holder = win.document.createElement('div')
  holder.innerHTML = html
  return holder.textContent ?? ''
}

function normalizeSpaces(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

describe('estilo em linha: validado por propriedade e valor', () => {
  it('mantém cor hexadecimal e descarta o resto da declaração perigosa', () => {
    assert.equal(sanitizeStyle('color:#F8DD5C'), 'color: #F8DD5C')
    assert.equal(sanitizeStyle('color:#F8DD5C;position:fixed;top:0;z-index:99999'), 'color: #F8DD5C')
    assert.equal(sanitizeStyle('color: red'), '')
    assert.equal(sanitizeStyle('color: rgb(1,2,3)'), '')
  })

  it('tamanho de fonte só dentro da faixa controlada', () => {
    assert.equal(sanitizeStyle('font-size: 1.5em'), 'font-size: 1.5em')
    assert.equal(sanitizeStyle('font-size: 18px'), 'font-size: 18px')
    assert.equal(sanitizeStyle('font-size: 300px'), '')
    assert.equal(sanitizeStyle('font-size: 5px'), '')
    assert.equal(sanitizeStyle('font-size: 9em'), '')
    assert.equal(sanitizeStyle('font-size: expression(alert(1))'), '')
    assert.equal(sanitizeStyle('font-size: 1e3px'), '')
  })

  it('alinhamento e fundo: só valores conhecidos', () => {
    assert.equal(sanitizeStyle('text-align: center'), 'text-align: center')
    assert.equal(sanitizeStyle('text-align: start'), '')
    assert.equal(sanitizeStyle('background-color: #112233'), 'background-color: #112233')
    assert.equal(sanitizeStyle('background: url(https://exemplo.invalido/x.png)'), '')
    assert.equal(sanitizeStyle('background-color: url(javascript:alert(1))'), '')
  })

  it('propriedades fora da lista (largura, posição, cursor, animação) são descartadas', () => {
    assert.equal(sanitizeStyle('width: 9999px; position: fixed; cursor: none; animation: x 1s'), '')
    assert.equal(sanitizeStyle('__proto__: x; constructor: y'), '')
  })

  it('o exemplo do COMANDO 072-F: diálogo colorido com negrito', () => {
    const html = render('<span style="color:#F8DD5C"><b>"Diálogo do NPC"</b></span>')
    assert.ok(html.includes('style="color: #F8DD5C"'), html)
    assert.ok(html.includes('<b>'), html)
    assert.equal(visibleText(html), '"Diálogo do NPC"')
  })
})

describe('atributos validados', () => {
  it('align aceita só valores conhecidos', () => {
    assert.ok(render('<p align="center">centro</p>').includes('align="center"'))
    assert.equal(render('<p align="evil">x</p>').includes('align='), false)
    assert.ok(render('<div align="RIGHT">direita</div>').includes('align="right"'))
  })

  it('colspan e rowspan só com número pequeno e positivo', () => {
    const ok = render('<table><tr><td colspan="2" rowspan="3">a</td></tr></table>')
    assert.ok(ok.includes('colspan="2"') && ok.includes('rowspan="3"'), ok)
    const bad = render('<table><tr><td colspan="2x" rowspan="999">a</td></tr></table>')
    assert.equal(bad.includes('colspan='), false)
    assert.equal(bad.includes('rowspan='), false)
  })

  it('details aceita open; open em outra tag é removido', () => {
    assert.ok(render('<details open><summary>Ver</summary>texto</details>').includes('<details open=""'))
    assert.equal(render('<div open>texto</div>').includes('open'), false)
  })

  it('links: http, https e mailto mantidos; relativos e javascript: removidos', () => {
    assert.ok(render('<a href="https://exemplo.invalido/a">a</a>').includes('href="https://exemplo.invalido/a"'))
    assert.ok(render('<a href="mailto:a@exemplo.invalido">a</a>').includes('href="mailto:a@exemplo.invalido"'))
    assert.equal(render('<a href="/api/campaigns">a</a>').includes('href='), false)
    assert.equal(render('<a href="javascript:alert(1)">a</a>').includes('href='), false)
  })
})

describe('componentes narrativos (data-rt)', () => {
  it('cada componente vira a classe interna rt-<nome>, na tag correta', () => {
    assert.deepEqual(RT_COMPONENT_NAMES, ['hud', 'system', 'world', 'phone', 'document', 'tracker'])
    for (const name of RT_COMPONENT_NAMES) {
      const tag = name === 'tracker' ? 'details' : 'div'
      const body = name === 'tracker' ? `<summary>${name}</summary>conteúdo` : 'conteúdo'
      const html = render(`<${tag} data-rt="${name}">${body}</${tag}>`)
      assert.ok(html.includes(`class="rt-${name}"`), `${name}: ${html}`)
      assert.ok(html.includes(`data-rt="${name}"`), `${name}: ${html}`)
    }
  })

  it('nome desconhecido, tag errada e classe escrita pelo texto não viram estilo', () => {
    assert.equal(render('<div data-rt="inventado">x</div>').includes('class='), false)
    assert.equal(render('<p data-rt="hud">x</p>').includes('class='), false)
    assert.equal(render('<div data-rt="tracker">x</div>').includes('class='), false)
    assert.equal(render('<div class="rt-hud" id="x">x</div>').includes('class='), false)
    assert.equal(render('<div class="rt-hud" id="x">x</div>').includes('id='), false)
  })

  it('o componente continua legível mesmo com conteúdo misto', () => {
    const html = render('<div data-rt="phone">\n\n**Olá** <span style="color:#6fcf7a">verde</span>\n\n</div>')
    assert.ok(html.includes('<strong>Olá</strong>'), html)
    assert.equal(visibleText(html).includes('verde'), true)
  })
})

describe('matriz de segurança: HTML não confiável', () => {
  const forbidden = [
    '<script', '<iframe', '<svg', '<math', '<form', '<input', '<object', '<embed', '<base', '<meta', '<link', '<style',
    '<body', '<button', 'javascript:', 'data:', 'url(', 'expression(', 'http-equiv', ' id=', ' name=', 'alert(',
    'evil.invalido', 'onerror', 'onload', 'onclick', 'onfocus', 'ontoggle', 'formaction',
  ]

  const payloads = [
    '<img src=x onerror=alert(1)>',
    '<img src="https://evil.invalido/x.png">',
    '<script>alert(1)</script>',
    '<iframe src="https://evil.invalido"></iframe>',
    '<iframe src=javascript:alert(1)></iframe>',
    '<svg onload=alert(1)><script>alert(2)</script></svg>',
    '<math><mtext><script>alert(1)</script></mtext></math>',
    '<form action="https://evil.invalido"><button formaction="javascript:alert(1)">x</button></form>',
    '<input onfocus=alert(1) autofocus>',
    '<object data="javascript:alert(1)"></object>',
    '<embed src="https://evil.invalido/x.swf">',
    '<base href="https://evil.invalido/">',
    '<meta http-equiv="refresh" content="0;url=javascript:alert(1)">',
    '<link rel="stylesheet" href="https://evil.invalido/x.css">',
    '<style>@import url(https://evil.invalido/x.css); body{display:none}</style>',
    '<body onload=alert(1)>',
    '<div id="app" name="x" onclick="alert(1)">texto</div>',
    '<a name="top" id="x" href="javascript:alert(1)">link</a>',
    '<a href="JaVaScRiPt:alert(1)">x</a>',
    '<a href=" javascript:alert(1)">x</a>',
    '<a href="&#106;avascript:alert(1)">x</a>',
    '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">x</a>',
    '<span style="background:url(https://evil.invalido/x.png)">x</span>',
    '<span style="position:fixed;top:0;left:0;z-index:99999;width:100vw;height:100vh">x</span>',
    '<details ontoggle=alert(1) open><summary onclick=alert(1)>Ver</summary>x</details>',
    '<div data-rt="hud" onmouseover="alert(1)" style="color:red;background:url(x)">x</div>',
  ]

  for (const payload of payloads) {
    it(`bloqueado: ${payload.slice(0, 60)}`, () => {
      const html = render(payload).toLowerCase()
      for (const fragment of forbidden) {
        assert.equal(html.includes(fragment.toLowerCase()), false, `contém ${fragment} em: ${html}`)
      }
      assert.equal(/\son[a-z]+\s*=/i.test(html), false, `atributo de evento em: ${html}`)
    })
  }

  it('a narrativa continua legível quando a marcação é removida', () => {
    assert.equal(visibleText(render('<iframe src="https://evil.invalido">Texto preservado</iframe>')).includes('Texto preservado'), true)
    const script = visibleText(render('antes<script>alert("x")</script>depois'))
    assert.equal(script.includes('antes'), true)
    assert.equal(script.includes('depois'), true)
    assert.equal(script.includes('alert'), false)
  })
})

describe('preservação do texto exibido (sem perda de conteúdo)', () => {
  const samples = [
    'Ação  com   espaços\tentre  palavras',
    'linha um\nlinha dois\n\nparágrafo novo',
    'a < b e c > d & e "aspas" \'simples\' 🌙 çãõ',
    'Diálogo: “olá”, disse ela — e foi embora…',
  ]

  for (const sample of samples) {
    it(`texto sem marcação não perde nenhum caractere: ${JSON.stringify(sample.slice(0, 30))}`, () => {
      assert.equal(normalizeSpaces(visibleText(render(sample))), normalizeSpaces(sample))
    })
  }

  it('a mesma entrada produz sempre a mesma saída (determinística)', () => {
    const source = '# Título\n\n<span style="color:#F8DD5C">fala</span>'
    assert.equal(render(source), render(source))
  })
})
