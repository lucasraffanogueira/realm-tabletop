// Falas coloridas. Um parágrafo que começa com o nome do falante em negrito recebe cor:
//   - se existir uma ficha de NPC com esse nome, a cor é a cor da própria ficha (mesma cor da identificação narrativa);
//   - caso contrário, uma cor estável da paleta de 8 (hash do nome; falantes diferentes na mesma resposta recebem cores diferentes).
// Marcadores aceitos: **Nome:** e **Nome**: (o nome pode ter parênteses, ex.: **Agente Vane (Cipher Pol):**).
// Nenhum HTML novo é montado a partir do texto do modelo: a cor da ficha só entra se for um hex válido.
// Parágrafos sem marcador seguem exatamente o renderizador de sempre.
// Módulo sem dependências: o renderizador Markdown entra por parâmetro (o app passa renderRichText).

const SPEAKER_PATTERN = /^\s*\*\*([^*\n]{1,40}?)(?::\*\*|\*\*:)/
// Quantidade de cores da paleta de falas (classes speaker-c0…c7 em chat-layout.css).
const SLOTS = 8
const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i

export function normalizeSpeakerName(name: string): string {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
}

// "Agente Vane (Cipher Pol)" também casa com a ficha "Agente Vane": a parte entre parênteses é descartada.
function nameKeys(name: string): string[] {
  const key = normalizeSpeakerName(name)
  const withoutParentheses = normalizeSpeakerName(name.replace(/\s*\([^)]*\)\s*/g, ' '))
  return withoutParentheses && withoutParentheses !== key ? [key, withoutParentheses] : [key]
}

// Mapa nome normalizado -> cor da ficha. Ignora fichas arquivadas e cores que não são hex.
export function buildSpeakerColorMap(cards: ReadonlyArray<{ name: string; color: string; archived?: boolean }>): Map<string, string> {
  const map = new Map<string, string>()
  for (const card of cards) {
    if (card.archived || !HEX_COLOR.test(card.color)) continue
    map.set(normalizeSpeakerName(card.name), card.color)
  }
  return map
}

// Índice de cor estável para o nome; se já estiver ocupado nesta resposta, avança para o próximo livre.
export function speakerSlot(name: string, taken: ReadonlySet<number>): number {
  let hash = 0
  for (const character of normalizeSpeakerName(name)) hash = (hash * 31 + (character.codePointAt(0) ?? 0)) >>> 0
  let slot = hash % SLOTS
  for (let step = 0; step < SLOTS && taken.has(slot); step += 1) slot = (slot + 1) % SLOTS
  return slot
}

type Tone = { kind: 'slot'; slot: number } | { kind: 'color'; color: string }

// Mesmas cores de speaker-c0…c7 em chat-layout.css (usadas inline, para não depender de especificidade de CSS).
const SLOT_COLORS = ['#E0B25A', '#6FCF97', '#56CCF2', '#BB86FC', '#F2994A', '#F28B82', '#7FD1C7', '#F2C94C'] as const

// Pinta a fala INTEIRA (o parágrafo todo, não só o nome) com a cor do falante. O nome segue em negrito, na mesma cor.
// Sem o marcador no início do parágrafo, nada muda.
function tagSpeakerParagraph(html: string, tone: Tone): string {
  const opening = '<p><strong>'
  if (!html.startsWith(opening)) return html
  const color = tone.kind === 'color' ? tone.color : SLOT_COLORS[tone.slot]
  const classes = tone.kind === 'slot' ? `speaker-line speaker-c${tone.slot}` : 'speaker-line'
  return `<p class="${classes}" style="color:${color}"><strong class="speaker-tag" style="color:${color}">${html.slice(opening.length)}`
}

// Renderiza a narração com cor nas falas. O renderizador Markdown é injetado (o app passa o real).
// colorByName: cores das fichas de NPC (ver buildSpeakerColorMap).
export function renderNarrationHtml(source: string, render: (text: string) => string, colorByName?: ReadonlyMap<string, string>): string {
  const paragraphs = source.split(/\n{2,}/)
  const toneByName = new Map<string, Tone>()
  const taken = new Set<number>()
  const out: string[] = []
  let plain: string[] = []
  const flush = () => {
    if (plain.length > 0) {
      out.push(render(plain.join('\n\n')))
      plain = []
    }
  }
  for (const paragraph of paragraphs) {
    const match = SPEAKER_PATTERN.exec(paragraph)
    if (match === null) {
      plain.push(paragraph)
      continue
    }
    flush()
    const name = match[1].trim()
    const key = normalizeSpeakerName(name)
    let tone = toneByName.get(key)
    if (tone === undefined) {
      const npcColor = colorByName ? nameKeys(name).map((candidate) => colorByName.get(candidate)).find((color) => color !== undefined) : undefined
      if (npcColor !== undefined) {
        tone = { kind: 'color', color: npcColor }
      } else {
        const slot = speakerSlot(name, taken)
        taken.add(slot)
        tone = { kind: 'slot', slot }
      }
      toneByName.set(key, tone)
    }
    out.push(tagSpeakerParagraph(render(paragraph), tone))
  }
  flush()
  return out.join('')
}
