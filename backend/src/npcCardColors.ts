// Cores das NPC Cards (COMANDO 074). Formato canônico salvo no banco: #RRGGBB em maiúsculas.
// A paleta é só uma sugestão para NPCs novos que não recebem cor. O servidor é a fonte da verdade; a interface tem
// uma cópia da mesma lista, e um teste verifica que as duas são iguais.
export const NPC_COLOR_PALETTE = ['#E0B25A', '#6FCF97', '#56CCF2', '#BB86FC', '#F2994A', '#F28B82', '#7FD1C7', '#F2C94C'] as const

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i

// Aceita #RGB ou #RRGGBB (em qualquer caixa) e devolve #RRGGBB em maiúsculas. Qualquer outro texto é recusado (null).
export function normalizeNpcColor(value: string): string | null {
  if (!HEX_COLOR.test(value)) return null
  const digits = value.slice(1)
  const full = digits.length === 3 ? digits.split('').map((char) => char + char).join('') : digits
  return `#${full.toUpperCase()}`
}

// Primeira cor da paleta que ainda não está em uso na campanha. Se todas estiverem em uso, repete a paleta em ordem.
export function pickDefaultNpcColor(usedColors: readonly string[]): string {
  const used = new Set(usedColors.map((color) => color.toUpperCase()))
  const free = NPC_COLOR_PALETTE.find((color) => !used.has(color))
  if (free) return free
  return NPC_COLOR_PALETTE[usedColors.length % NPC_COLOR_PALETTE.length]
}
