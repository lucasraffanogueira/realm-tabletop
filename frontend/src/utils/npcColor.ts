// Cores das NPC Cards (COMANDO 074): formato hexadecimal, contraste e paleta de sugestão.
// A paleta é uma CÓPIA de backend/src/npcCardColors.ts (o servidor é a fonte da verdade). O teste de unidade confere
// que a cópia tem o mesmo conteúdo, lendo o arquivo do servidor, e que todas as cores passam no contraste mínimo.

// Mesma lista e mesma ordem do servidor.
export const NPC_COLOR_PALETTE = ['#E0B25A', '#6FCF97', '#56CCF2', '#BB86FC', '#F2994A', '#F28B82', '#7FD1C7', '#F2C94C'] as const

// Fundo mais claro onde uma fala colorida aparece (--surface-raised). Se a cor é legível aqui, é legível nos fundos mais escuros.
export const NPC_TEXT_BACKGROUND = '#1b2130'
// WCAG 2.x: texto normal precisa de 4,5:1.
export const MIN_READABLE_CONTRAST = 4.5

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i

// #RGB ou #RRGGBB (qualquer caixa) -> #RRGGBB em maiúsculas. Qualquer outro texto devolve null.
export function normalizeHexColor(value: string): string | null {
  const text = value.trim()
  if (!HEX.test(text)) return null
  const digits = text.slice(1)
  const full = digits.length === 3 ? digits.split('').map((char) => char + char).join('') : digits
  return `#${full.toUpperCase()}`
}

function channel(hex: string, start: number): number {
  const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

// Luminância relativa (WCAG). Entrada: #RRGGBB normalizado.
export function relativeLuminance(hex: string): number {
  return 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5)
}

// Razão de contraste entre duas cores normalizadas (de 1 a 21).
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  const [light, dark] = la >= lb ? [la, lb] : [lb, la]
  return (light + 0.05) / (dark + 0.05)
}

export function isReadableOnText(hex: string): boolean {
  return contrastRatio(hex, NPC_TEXT_BACKGROUND) >= MIN_READABLE_CONTRAST
}

// Razão no formato brasileiro, com uma casa decimal (ex.: "7,2:1").
export function formatContrast(ratio: number): string {
  return `${ratio.toFixed(1).replace('.', ',')}:1`
}

// Mesmo critério do servidor: primeira cor da paleta que ainda não está em uso; com a paleta esgotada, repete em ordem.
export function suggestNpcColor(usedColors: readonly string[]): string {
  const used = new Set(usedColors.map((color) => color.toUpperCase()))
  const free = NPC_COLOR_PALETTE.find((color) => !used.has(color))
  if (free) return free
  return NPC_COLOR_PALETTE[usedColors.length % NPC_COLOR_PALETTE.length]
}
