// Representação somente leitura da Character Sheet para um narrador futuro (COMANDO 075). Não chama nenhuma IA.
// Usa apenas os nomes e valores que o próprio jogador definiu. Não cria atributos, classes nem fórmulas.
import type { CharacterSheetRecord, SheetFieldRecord } from './db/characterSheetRepository.js'

function displayValue(field: SheetFieldRecord): string {
  if (field.fieldType === 'boolean') {
    if (field.value === 'true') return 'sim'
    if (field.value === 'false') return 'não'
    return '(sem resposta)'
  }
  return field.value === '' ? '(sem valor)' : field.value
}

export function renderCharacterSheetContextText(sheet: CharacterSheetRecord): string {
  if (sheet.sections.length === 0) return ''
  const lines: string[] = [`Ficha do protagonista (versão ${sheet.version}). Os nomes e valores são os definidos pelo jogador.`]
  for (const section of sheet.sections) {
    lines.push('', `## ${section.title}`)
    if (section.fields.length === 0) lines.push('(sem campos)')
    for (const field of section.fields) {
      lines.push(`- ${field.label}: ${displayValue(field)}`)
    }
  }
  return lines.join('\n')
}
