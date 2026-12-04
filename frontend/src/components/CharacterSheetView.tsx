import type { CharacterSheetField, CharacterSheetSection } from '../api/characterSheetApi'

interface CharacterSheetViewProps {
  sections: CharacterSheetSection[]
  // Título acessível da lista (ex.: "Ficha atual" ou "Versão 3").
  label: string
}

// Valor exibido em modo de leitura. Texto puro: nada é interpretado como HTML ou Markdown.
function displayValue(field: CharacterSheetField) {
  if (field.fieldType === 'boolean') {
    if (field.value === 'true') return 'Sim'
    if (field.value === 'false') return 'Não'
    return <span className="sheet-empty">Sem resposta</span>
  }
  if (field.value === '') return <span className="sheet-empty">Sem valor</span>
  if (field.fieldType === 'longText') return <p className="sheet-long-text">{field.value}</p>
  return field.value
}

// Visualização organizada, somente leitura. Mostra apenas seções e campos que o jogador criou.
export function CharacterSheetView({ sections, label }: CharacterSheetViewProps) {
  if (sections.length === 0) {
    return (
      <p className="sheet-empty-state" role="status">
        Esta ficha ainda não tem seções. Use “Editar ficha” para criar a estrutura que quiser.
      </p>
    )
  }
  return (
    <div className="sheet-view" aria-label={label}>
      {sections.map((section) => (
        <article key={section.id} className="sheet-view-section" aria-labelledby={`sheet-view-${section.id}`}>
          <h4 id={`sheet-view-${section.id}`} className="sheet-view-title">
            {section.title}
          </h4>
          {section.fields.length === 0 ? (
            <p className="sheet-empty">Esta seção ainda não tem campos.</p>
          ) : (
            <dl className="sheet-view-fields">
              {section.fields.map((field) => (
                <div key={field.id} className={`sheet-view-field sheet-view-field-${field.fieldType}`}>
                  <dt>{field.label}</dt>
                  <dd>{displayValue(field)}</dd>
                </div>
              ))}
            </dl>
          )}
        </article>
      ))}
    </div>
  )
}
