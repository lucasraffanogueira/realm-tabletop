import DOMPurify from 'dompurify'
import MarkdownIt from 'markdown-it'

// Renderização segura do texto narrativo (mensagens do chat e Campaign Summary).
//
// Fluxo: markdown-it converte Markdown (aceitando HTML bruto) e o DOMPurify remove tudo o que não estiver na
// lista de permissões abaixo. O texto original nunca é alterado: a renderização só gera a exibição.
//
// Regras de segurança (o HTML do Gemini e dos GM Guides será tratado como conteúdo não confiável):
// - Só as tags da lista ALLOWED_TAGS. Sem scripts, iframes, objetos, formulários, SVG, MathML, estilos de página,
//   imagens externas, identificadores (id), classes e atributos de evento (on*).
// - Links só com http, https ou mailto. Links externos abrem em nova aba com rel="noopener noreferrer".
// - Atributo style: validado propriedade por propriedade (ver STYLE_RULES). Qualquer outra coisa é removida.
// - Componentes narrativos: data-rt com um nome fixo (ver RT_COMPONENTS), que vira uma classe interna rt-*.
//   Nenhum CSS vem do texto.
// - Sem sanitizador disponível (ambiente sem DOM), o texto é mostrado escapado, nunca como HTML.

export type RichTextRenderer = (source: string) => string

// Componentes narrativos opcionais: cada nome aceita só as tags listadas. A classe interna é rt-<nome>.
export const RT_COMPONENTS = {
  hud: { tags: ['div'] },
  system: { tags: ['div'] },
  world: { tags: ['div'] },
  phone: { tags: ['div'] },
  document: { tags: ['div'] },
  tracker: { tags: ['details'] },
} as const
export type RtComponent = keyof typeof RT_COMPONENTS
export const RT_COMPONENT_NAMES = Object.keys(RT_COMPONENTS) as RtComponent[]

const ALLOWED_TAGS = [
  'p', 'br', 'hr', 'div', 'span',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins', 'mark', 'small', 'sub', 'sup',
  'code', 'pre', 'blockquote',
  'ul', 'ol', 'li',
  'a',
  'details', 'summary',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
]

const ALLOWED_ATTR = ['href', 'title', 'style', 'align', 'colspan', 'rowspan', 'open', 'data-rt']

const ALLOWED_URI = /^(?:https?:|mailto:)/i

// Tags cujo conteúdo é descartado junto com a tag (código, estilo ou marcação de outra linguagem).
const FORBID_CONTENTS = [
  'script', 'style', 'template', 'noscript', 'svg', 'math', 'xmp', 'plaintext', 'title', 'head',
  'annotation-xml', 'foreignobject', 'desc',
]

const COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const LENGTH = /^(\d{1,2}(?:\.\d{1,2})?)(px|em|rem)$/i
const TEXT_ALIGN = new Set(['left', 'center', 'right', 'justify'])

// Tamanho de fonte controlado: px entre 10 e 28, em/rem entre 0,7 e 2.
function validFontSize(value: string): boolean {
  const match = LENGTH.exec(value)
  if (!match) return false
  const amount = Number(match[1])
  return match[2].toLowerCase() === 'px' ? amount >= 10 && amount <= 28 : amount >= 0.7 && amount <= 2
}

// Propriedades de estilo permitidas e o validador de cada uma. Qualquer outra propriedade é descartada.
const STYLE_RULES = new Map<string, (value: string) => boolean>([
  ['color', (value) => COLOR.test(value)],
  ['background-color', (value) => COLOR.test(value)],
  ['font-size', validFontSize],
  ['text-align', (value) => TEXT_ALIGN.has(value.toLowerCase())],
])

// Mantém só as declarações válidas, na forma "prop: valor". Sem nenhuma, devolve texto vazio (o atributo é removido).
export function sanitizeStyle(raw: string): string {
  const kept: string[] = []
  for (const declaration of raw.split(';')) {
    const colon = declaration.indexOf(':')
    if (colon < 0) continue
    const property = declaration.slice(0, colon).trim().toLowerCase()
    const value = declaration.slice(colon + 1).trim()
    const rule = STYLE_RULES.get(property)
    if (rule && rule(value)) kept.push(`${property}: ${value}`)
  }
  return kept.join('; ')
}

// Regras que o DOMPurify não cobre sozinho: links, estilo, alinhamento, medidas de tabela, detalhes e componentes.
function hardenElement(node: Element): void {
  const tag = node.tagName.toUpperCase()

  if (tag === 'A') {
    // Só links absolutos http, https ou mailto. Relativos ao aplicativo e qualquer outro esquema perdem o destino.
    // (Não se usa ALLOWED_URI_REGEXP do DOMPurify: ele passaria a valer para todos os atributos, inclusive align e colspan.)
    // oxlint-disable-next-line no-control-regex -- remover controles e espaços antes de validar o esquema é a finalidade deste padrão.
    const href = (node.getAttribute('href') ?? '').replace(/[\u0000- \u007f]/g, '')
    if (href && ALLOWED_URI.test(href)) {
      node.setAttribute('target', '_blank')
      node.setAttribute('rel', 'noopener noreferrer')
    } else {
      node.removeAttribute('href')
    }
  }

  if (node.hasAttribute('style')) {
    const cleaned = sanitizeStyle(node.getAttribute('style') ?? '')
    if (cleaned) node.setAttribute('style', cleaned)
    else node.removeAttribute('style')
  }

  if (node.hasAttribute('align')) {
    const value = (node.getAttribute('align') ?? '').toLowerCase()
    if (TEXT_ALIGN.has(value)) node.setAttribute('align', value)
    else node.removeAttribute('align')
  }

  for (const name of ['colspan', 'rowspan']) {
    if (!node.hasAttribute(name)) continue
    const value = node.getAttribute(name) ?? ''
    if (/^[1-9]\d?$/.test(value)) node.setAttribute(name, value)
    else node.removeAttribute(name)
  }

  if (node.hasAttribute('open') && tag !== 'DETAILS') node.removeAttribute('open')

  if (node.hasAttribute('data-rt')) {
    const name = node.getAttribute('data-rt') ?? ''
    const definition = Object.prototype.hasOwnProperty.call(RT_COMPONENTS, name)
      ? RT_COMPONENTS[name as RtComponent]
      : null
    if (definition && (definition.tags as readonly string[]).includes(tag.toLowerCase())) {
      node.setAttribute('data-rt', name)
      node.setAttribute('class', `rt-${name}`)
    } else {
      node.removeAttribute('data-rt')
    }
  }
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// Sem sanitizador: texto escapado com quebras de linha, nunca HTML.
function plainFallback(source: string): string {
  return `<p>${escapeHtml(source).replace(/\r\n|\r|\n/g, '<br>')}</p>`
}

// Janela aceita pelo DOMPurify (o tipo é o declarado pela própria biblioteca).
export type PurifyWindow = Parameters<typeof DOMPurify>[0]

// Cria um renderizador ligado a uma janela (DOM). Em testes, recebe a janela do jsdom.
export function createRichTextRenderer(win: PurifyWindow | undefined): RichTextRenderer {
  const purify = win ? DOMPurify(win) : null
  // Sem "isSupported", o DOMPurify devolveria o texto sem limpar: nesse caso, o fallback seguro é obrigatório.
  if (!purify || !purify.isSupported) return plainFallback

  purify.addHook('afterSanitizeAttributes', hardenElement)

  const markdown = new MarkdownIt({
    html: true,
    linkify: false,
    typographer: false,
    breaks: true,
  })

  const config = {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    // Conteúdo de tags removidas: some só o que não deve aparecer como texto. O texto de iframe ou object
    // (fallback) continua visível, para a narrativa seguir legível.
    FORBID_CONTENTS: FORBID_CONTENTS,
  }

  return (source: string) => {
    const rendered = markdown.render(source)
    // O markdown-it deixa uma quebra de linha depois do último bloco: removida para o texto exibido não terminar em branco.
    return purify.sanitize(rendered, config).trim()
  }
}

// Renderizador da aplicação, criado uma vez a partir da janela do navegador.
const appRenderer = createRichTextRenderer(typeof window === 'undefined' ? undefined : window)

export function renderRichText(source: string): string {
  return appRenderer(source)
}
