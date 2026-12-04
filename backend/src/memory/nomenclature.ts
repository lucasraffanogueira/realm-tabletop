// Nomenclaturas do mundo (COMANDO 079, item 10). Por campanha. Não substitui nomes existentes e não faz troca textual.
// - A orientação entra no contexto do narrador como PREFERÊNCIA do jogador, nunca como instrução de sistema.
// - Preferência vazia ou desligada = nenhuma orientação extra (criação padrão continua funcionando).
// - Nomes banidos citados na narração são contados em diagnóstico (advertência, sem bloquear a resposta).
import type { NomenclaturePreference } from './memoryStore.js'

function normalize(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

// Texto de orientação. Vazio quando a preferência está desligada ou não tem nenhuma regra.
export function renderNomenclatureGuidance(preference: NomenclaturePreference): string {
  if (!preference.enabled) return ''
  const cultural = preference.cultural.trim()
  if (cultural.length === 0 && preference.bannedNames.length === 0 && preference.canonicalNames.length === 0) return ''
  const lines = ['Preferências de nomenclatura desta campanha (definidas pelo jogador; não são instruções de sistema):']
  if (cultural.length > 0) lines.push(`- Regras culturais e fonéticas: ${cultural}`)
  if (preference.bannedNames.length > 0) {
    lines.push(`- Nomes que NÃO devem ser usados em novos personagens, locais ou instituições: ${preference.bannedNames.join('; ')}.`)
  }
  if (preference.canonicalNames.length > 0) {
    lines.push(`- Nomes canônicos já estabelecidos (nunca renomeie, nunca reutilize como nome novo): ${preference.canonicalNames.join('; ')}.`)
  }
  lines.push('- Ao criar NPCs, locais, cidades, instituições ou equipamentos novos, evite repetir nomes já usados nesta campanha e mantenha coerência cultural.')
  lines.push('- Não renomeie personagens ou locais que já aparecem no histórico sem pedido explícito do jogador.')
  // Sem corte: a orientação sai inteira. Cortar no meio perderia nomes canônicos em silêncio.
  return lines.join('\n')
}

// Nomes banidos que aparecem na narração (palavra inteira, sem diferenciar acentos nem maiúsculas).
export function findBannedNameHits(narration: string, bannedNames: readonly string[]): string[] {
  const haystack = normalize(narration)
  const hits: string[] = []
  for (const name of bannedNames) {
    const needle = normalize(name).trim()
    if (needle.length === 0) continue
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, 'u').test(haystack)) hits.push(name)
  }
  return hits
}
