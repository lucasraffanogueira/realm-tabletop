// Estado do rascunho da Character Sheet (COMANDO 075). Funções puras: nada de React, de rede ou de banco.
// O rascunho é uma cópia editável da ficha salva. Cada item recebe uma chave local (estável durante a edição) e,
// quando já existe no servidor, o identificador dele. Alterações ficam só no rascunho até a gravação.
import type {
  CharacterSheet,
  CharacterSheetFieldType,
  CharacterSheetLimits,
  CharacterSheetSaveInput,
  CharacterSheetSection,
} from '../api/characterSheetApi'

export interface DraftField {
  key: string
  id?: string
  label: string
  fieldType: CharacterSheetFieldType
  value: string
}

export interface DraftSection {
  key: string
  id?: string
  title: string
  fields: DraftField[]
}

export interface SheetDraft {
  sections: DraftSection[]
}

export const NEW_FIELD_LABEL = 'Novo campo'
// Aviso da confirmação de descarte quando a ficha tem alterações não salvas.
export const SHEET_WARNING = 'Você tem alterações não salvas na ficha. Se continuar, elas serão perdidas.'
const NUMBER_PATTERN = /^-?\d+(\.\d+)?$/

// Data de uma versão ou alteração, no formato brasileiro. Texto original quando a data não é válida.
export function formatRevisionDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })
}

let keySequence = 0
function nextKey(prefix: string): string {
  keySequence += 1
  return `${prefix}${keySequence}`
}

function countCharacters(text: string): number {
  return Array.from(text).length
}

export function emptyDraft(): SheetDraft {
  return { sections: [] }
}

// Copia a ficha salva para o rascunho. Os identificadores do servidor são mantidos.
export function draftFromSheet(sheet: CharacterSheet): SheetDraft {
  return {
    sections: sheet.sections.map((section) => ({
      key: nextKey('s'),
      id: section.id,
      title: section.title,
      fields: section.fields.map((field) => ({
        key: nextKey('f'),
        id: field.id,
        label: field.label,
        fieldType: field.fieldType,
        value: field.value,
      })),
    })),
  }
}

// Converte uma seção salva (usada na leitura de revisões) em seção de rascunho, sem identificadores de edição.
export function draftFromSections(sections: CharacterSheetSection[]): SheetDraft {
  return draftFromSheet({ campaignId: '', version: 0, updatedAt: null, sections })
}

function indexOfSection(draft: SheetDraft, sectionKey: string): number {
  return draft.sections.findIndex((section) => section.key === sectionKey)
}

function swap<T>(list: T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta
  if (index < 0 || target < 0 || target >= list.length) return list
  const copy = [...list]
  ;[copy[index], copy[target]] = [copy[target], copy[index]]
  return copy
}

export function addSection(draft: SheetDraft, title: string): { draft: SheetDraft; sectionKey: string } {
  const key = nextKey('s')
  return { draft: { sections: [...draft.sections, { key, title, fields: [] }] }, sectionKey: key }
}

export function renameSection(draft: SheetDraft, sectionKey: string, title: string): SheetDraft {
  return { sections: draft.sections.map((section) => (section.key === sectionKey ? { ...section, title } : section)) }
}

export function moveSection(draft: SheetDraft, sectionKey: string, delta: -1 | 1): SheetDraft {
  return { sections: swap(draft.sections, indexOfSection(draft, sectionKey), delta) }
}

export function removeSection(draft: SheetDraft, sectionKey: string): SheetDraft {
  return { sections: draft.sections.filter((section) => section.key !== sectionKey) }
}

export function addField(
  draft: SheetDraft,
  sectionKey: string,
  label: string = NEW_FIELD_LABEL,
  fieldType: CharacterSheetFieldType = 'text',
): { draft: SheetDraft; fieldKey: string } {
  const fieldKey = nextKey('f')
  const sections = draft.sections.map((section) =>
    section.key === sectionKey ? { ...section, fields: [...section.fields, { key: fieldKey, label, fieldType, value: '' }] } : section,
  )
  return { draft: { sections }, fieldKey }
}

// Converte o valor para o novo tipo. Preserva o conteúdo quando ele cabe no tipo; caso contrário, limpa o valor.
export function coerceValue(value: string, fieldType: CharacterSheetFieldType): string {
  if (fieldType === 'longText') return value
  if (fieldType === 'text') return value.replace(/[\r\n]+/g, ' ')
  if (fieldType === 'number') return value !== '' && NUMBER_PATTERN.test(value) ? value : ''
  return value === 'true' || value === 'false' ? value : ''
}

export function updateField(
  draft: SheetDraft,
  sectionKey: string,
  fieldKey: string,
  patch: Partial<Pick<DraftField, 'label' | 'fieldType' | 'value'>>,
): SheetDraft {
  return {
    sections: draft.sections.map((section) => {
      if (section.key !== sectionKey) return section
      return {
        ...section,
        fields: section.fields.map((field) => {
          if (field.key !== fieldKey) return field
          const fieldType = patch.fieldType ?? field.fieldType
          const raw = patch.value ?? field.value
          const typeChanged = patch.fieldType !== undefined && patch.fieldType !== field.fieldType
          const value = typeChanged ? coerceValue(raw, fieldType) : raw
          return { ...field, label: patch.label ?? field.label, fieldType, value }
        }),
      }
    }),
  }
}

export function moveField(draft: SheetDraft, sectionKey: string, fieldKey: string, delta: -1 | 1): SheetDraft {
  return {
    sections: draft.sections.map((section) => {
      if (section.key !== sectionKey) return section
      const index = section.fields.findIndex((field) => field.key === fieldKey)
      return { ...section, fields: swap(section.fields, index, delta) }
    }),
  }
}

export function removeField(draft: SheetDraft, sectionKey: string, fieldKey: string): SheetDraft {
  return {
    sections: draft.sections.map((section) =>
      section.key === sectionKey ? { ...section, fields: section.fields.filter((field) => field.key !== fieldKey) } : section,
    ),
  }
}

export function draftCounts(draft: SheetDraft): { sections: number; fields: number } {
  return {
    sections: draft.sections.length,
    fields: draft.sections.reduce((total, section) => total + section.fields.length, 0),
  }
}

// Forma comparável do conteúdo, sem chaves nem identificadores. Espaços das bordas não contam (o servidor os remove).
function canonical(sections: Array<{ title: string; fields: Array<{ label: string; fieldType: string; value: string }> }>): string {
  return JSON.stringify(
    sections.map((section) => ({
      title: section.title.trim(),
      fields: section.fields.map((field) => ({ label: field.label.trim(), fieldType: field.fieldType, value: field.value })),
    })),
  )
}

// Verdadeiro quando o rascunho difere da ficha salva. É o que a proteção de alterações não salvas usa.
export function isDraftDirty(draft: SheetDraft, saved: CharacterSheet): boolean {
  return canonical(draft.sections) !== canonical(saved.sections)
}

// Corpo da gravação. Sem chaves locais: só identificadores que já existem no servidor.
export function saveInputFromDraft(draft: SheetDraft, expectedVersion: number): CharacterSheetSaveInput {
  return {
    expectedVersion,
    sections: draft.sections.map((section) => ({
      ...(section.id ? { id: section.id } : {}),
      title: section.title.trim(),
      fields: section.fields.map((field) => ({
        ...(field.id ? { id: field.id } : {}),
        label: field.label.trim(),
        fieldType: field.fieldType,
        value: field.value,
      })),
    })),
  }
}

export interface DraftValidation {
  // Mensagens por chave ("s:<chave>" para seções, "f:<chave>" para campos).
  errors: Record<string, string>
  // Mensagens gerais (limites da ficha inteira).
  general: string[]
}

// Validação para orientar o usuário antes do envio. O servidor valida de novo, com as mesmas regras.
export function validateDraft(draft: SheetDraft, limits: CharacterSheetLimits): DraftValidation {
  const errors: Record<string, string> = {}
  const general: string[] = []
  const counts = draftCounts(draft)
  if (counts.sections > limits.maxSections) general.push(`A ficha pode ter no máximo ${limits.maxSections} seções.`)
  if (counts.fields > limits.maxFieldsTotal) general.push(`A ficha pode ter no máximo ${limits.maxFieldsTotal} campos.`)

  for (const section of draft.sections) {
    const title = section.title.trim()
    if (title === '') errors[`s:${section.key}`] = 'Informe um título para a seção.'
    else if (countCharacters(title) > limits.sectionTitleMax) {
      errors[`s:${section.key}`] = `O título deve ter no máximo ${limits.sectionTitleMax} caracteres.`
    }
    if (section.fields.length > limits.maxFieldsPerSection) {
      general.push(`Uma seção pode ter no máximo ${limits.maxFieldsPerSection} campos.`)
    }
    for (const field of section.fields) {
      const label = field.label.trim()
      const key = `f:${field.key}`
      if (label === '') errors[key] = 'Informe um nome para o campo.'
      else if (countCharacters(label) > limits.fieldLabelMax) errors[key] = `O nome deve ter no máximo ${limits.fieldLabelMax} caracteres.`
      else if (field.fieldType === 'number') {
        if (field.value !== '' && (!NUMBER_PATTERN.test(field.value) || field.value.length > limits.numberValueMax)) {
          errors[key] = 'Use um número, por exemplo 12 ou 2.5.'
        }
      } else if (field.fieldType === 'text') {
        if (/[\r\n]/.test(field.value)) errors[key] = 'Texto curto não aceita quebra de linha. Use Texto longo.'
        else if (countCharacters(field.value) > limits.textValueMax) {
          errors[key] = `O texto curto deve ter no máximo ${limits.textValueMax} caracteres.`
        }
      } else if (field.fieldType === 'longText' && countCharacters(field.value) > limits.longTextValueMax) {
        errors[key] = `O texto longo deve ter no máximo ${limits.longTextValueMax} caracteres.`
      }
    }
  }
  return { errors, general }
}

export function hasDraftErrors(validation: DraftValidation): boolean {
  return Object.keys(validation.errors).length > 0 || validation.general.length > 0
}
