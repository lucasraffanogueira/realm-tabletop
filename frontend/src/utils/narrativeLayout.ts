// Apresentação da narração (COMANDO 078). Funções puras, sem React.

// Linha de HUD da cena (ex.: "[ILWR] 📍 Praça das Lanternas | 🕰️ Noite | 🌫️ Névoa" ou "| 23h29 | Domingo | ... |").
// Quando a primeira linha da narração tem esse formato, ela é exibida à parte, como faixa compacta e em texto puro
// (o React escapa o conteúdo: nenhum HTML é interpretado). Nada do texto é perdido: hud + body = conteúdo original
// sem a quebra de linha que os separava.
const HUD_MAX_CHARACTERS = 400

export function isHudLine(line: string): boolean {
  const trimmed = line.trim()
  if (trimmed.length === 0 || trimmed.length > HUD_MAX_CHARACTERS) return false
  if (/^\[ILWR\]/i.test(trimmed)) return true
  if (trimmed.startsWith('|') && trimmed.endsWith('|') && (trimmed.match(/\|/g) ?? []).length >= 3) return true
  return false
}

export function splitHudLine(content: string): { hud: string | null; body: string } {
  const newline = content.indexOf('\n')
  const first = newline === -1 ? content : content.slice(0, newline)
  if (!isHudLine(first)) return { hud: null, body: content }
  const rest = newline === -1 ? '' : content.slice(newline + 1)
  // Sem corpo depois da linha de HUD, a mensagem é mostrada como sempre (não fica vazia).
  if (rest.trim().length === 0) return { hud: null, body: content }
  return { hud: first.trim(), body: rest.replace(/^\s*\n/, '') }
}
