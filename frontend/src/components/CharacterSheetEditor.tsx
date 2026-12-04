import { useEffect, useRef, useState, type FormEvent } from 'react'
import { CHARACTER_SHEET_FIELD_TYPE_LABELS, type CharacterSheetFieldType } from '../api/characterSheetApi'
import type { DraftField, DraftSection, DraftValidation, SheetDraft } from '../utils/characterSheetState'

export interface CharacterSheetEditorProps {
  draft: SheetDraft
  validation: DraftValidation
  // Item criado agora: recebe o foco ao aparecer.
  freshKey: string | null
  onAddSection: (title: string) => void
  onRenameSection: (sectionKey: string, title: string) => void
  onMoveSection: (sectionKey: string, delta: -1 | 1) => void
  onRemoveSection: (sectionKey: string) => void
  onAddField: (sectionKey: string) => void
  onUpdateField: (sectionKey: string, fieldKey: string, patch: { label?: string; fieldType?: CharacterSheetFieldType; value?: string }) => void
  onMoveField: (sectionKey: string, fieldKey: string, delta: -1 | 1) => void
  onRemoveField: (sectionKey: string, fieldKey: string) => void
}

// Remoção em duas etapas quando há conteúdo a perder: o primeiro clique só arma a confirmação.
function RemoveButton({ idleLabel, needsConfirm, onConfirm }: { idleLabel: string; needsConfirm: boolean; onConfirm: () => void }) {
  const [armed, setArmed] = useState(false)
  if (!needsConfirm) {
    return (
      <button type="button" className="sheet-btn sheet-btn-danger" onClick={onConfirm}>
        {idleLabel}
      </button>
    )
  }
  if (armed) {
    return (
      <button type="button" className="sheet-btn sheet-btn-danger is-armed" onClick={onConfirm} onBlur={() => setArmed(false)}>
        Confirmar remoção
      </button>
    )
  }
  return (
    <button type="button" className="sheet-btn sheet-btn-danger" onClick={() => setArmed(true)}>
      {idleLabel}
    </button>
  )
}

function hasContent(section: DraftSection): boolean {
  return section.fields.length > 0
}

function FieldRow({
  sectionKey,
  field,
  index,
  total,
  freshKey,
  errorText,
  onUpdateField,
  onMoveField,
  onRemoveField,
}: {
  sectionKey: string
  field: DraftField
  index: number
  total: number
  freshKey: string | null
  errorText: string | undefined
  onUpdateField: CharacterSheetEditorProps['onUpdateField']
  onMoveField: CharacterSheetEditorProps['onMoveField']
  onRemoveField: CharacterSheetEditorProps['onRemoveField']
}) {
  const labelRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (freshKey === field.key) labelRef.current?.focus()
  }, [freshKey, field.key])

  const errorId = `sheet-field-error-${field.key}`
  const name = field.label.trim() || `campo ${index + 1}`
  const valueLabel = `Valor de ${name}`
  const hasValue = field.value !== ''

  return (
    <li className="sheet-editor-field">
      <div className="sheet-field-grid">
        <input
          ref={labelRef}
          type="text"
          className="sheet-input sheet-field-label"
          aria-label={`Nome do campo ${index + 1}`}
          value={field.label}
          onChange={(event) => onUpdateField(sectionKey, field.key, { label: event.target.value })}
          aria-invalid={errorText !== undefined}
          aria-describedby={errorText !== undefined ? errorId : undefined}
        />
        <select
          className="sheet-input sheet-field-type"
          aria-label={`Tipo de ${name}`}
          value={field.fieldType}
          onChange={(event) => onUpdateField(sectionKey, field.key, { fieldType: event.target.value as CharacterSheetFieldType })}
        >
          {(Object.keys(CHARACTER_SHEET_FIELD_TYPE_LABELS) as CharacterSheetFieldType[]).map((type) => (
            <option key={type} value={type}>
              {CHARACTER_SHEET_FIELD_TYPE_LABELS[type]}
            </option>
          ))}
        </select>
        <div className="sheet-field-value">
          {field.fieldType === 'longText' ? (
            <textarea
              className="sheet-input sheet-textarea"
              aria-label={valueLabel}
              rows={4}
              value={field.value}
              onChange={(event) => onUpdateField(sectionKey, field.key, { value: event.target.value })}
            />
          ) : field.fieldType === 'boolean' ? (
            <select
              className="sheet-input"
              aria-label={valueLabel}
              value={field.value}
              onChange={(event) => onUpdateField(sectionKey, field.key, { value: event.target.value })}
            >
              <option value="">Sem resposta</option>
              <option value="true">Sim</option>
              <option value="false">Não</option>
            </select>
          ) : (
            <input
              type={field.fieldType === 'number' ? 'number' : 'text'}
              step={field.fieldType === 'number' ? 'any' : undefined}
              className="sheet-input"
              aria-label={valueLabel}
              value={field.value}
              onChange={(event) => onUpdateField(sectionKey, field.key, { value: event.target.value })}
            />
          )}
        </div>
      </div>
      <div className="sheet-field-actions">
        <button
          type="button"
          className="sheet-btn"
          aria-label={`Mover ${name} para cima`}
          onClick={() => onMoveField(sectionKey, field.key, -1)}
          disabled={index === 0}
        >
          ↑
        </button>
        <button
          type="button"
          className="sheet-btn"
          aria-label={`Mover ${name} para baixo`}
          onClick={() => onMoveField(sectionKey, field.key, 1)}
          disabled={index === total - 1}
        >
          ↓
        </button>
        <RemoveButton idleLabel="Remover campo" needsConfirm={hasValue} onConfirm={() => onRemoveField(sectionKey, field.key)} />
      </div>
      {errorText !== undefined && (
        <p id={errorId} className="sheet-error" role="alert">
          {errorText}
        </p>
      )}
    </li>
  )
}

function SectionBlock({
  section,
  index,
  total,
  freshKey,
  validation,
  onRenameSection,
  onMoveSection,
  onRemoveSection,
  onAddField,
  onUpdateField,
  onMoveField,
  onRemoveField,
}: { section: DraftSection; index: number; total: number; freshKey: string | null; validation: DraftValidation } & Pick<
  CharacterSheetEditorProps,
  'onRenameSection' | 'onMoveSection' | 'onRemoveSection' | 'onAddField' | 'onUpdateField' | 'onMoveField' | 'onRemoveField'
>) {
  const titleRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (freshKey === section.key) titleRef.current?.focus()
  }, [freshKey, section.key])

  const name = section.title.trim() || `seção ${index + 1}`
  const errorId = `sheet-section-error-${section.key}`
  const errorText = validation.errors[`s:${section.key}`]
  const hasValues = section.fields.some((field) => field.value !== '') || hasContent(section)

  return (
    <li className="sheet-editor-section">
      <div className="sheet-section-head">
        <input
          ref={titleRef}
          type="text"
          className="sheet-input sheet-section-title"
          aria-label={`Título da seção ${index + 1}`}
          value={section.title}
          onChange={(event) => onRenameSection(section.key, event.target.value)}
          aria-invalid={errorText !== undefined}
          aria-describedby={errorText !== undefined ? errorId : undefined}
        />
        <div className="sheet-section-actions">
          <button
            type="button"
            className="sheet-btn"
            aria-label={`Mover ${name} para cima`}
            onClick={() => onMoveSection(section.key, -1)}
            disabled={index === 0}
          >
            ↑
          </button>
          <button
            type="button"
            className="sheet-btn"
            aria-label={`Mover ${name} para baixo`}
            onClick={() => onMoveSection(section.key, 1)}
            disabled={index === total - 1}
          >
            ↓
          </button>
          <RemoveButton idleLabel="Remover seção" needsConfirm={hasValues} onConfirm={() => onRemoveSection(section.key)} />
        </div>
      </div>
      {errorText !== undefined && (
        <p id={errorId} className="sheet-error" role="alert">
          {errorText}
        </p>
      )}
      <ol className="sheet-editor-fields" aria-label={`Campos de ${name}`}>
        {section.fields.map((field, fieldIndex) => (
          <FieldRow
            key={field.key}
            sectionKey={section.key}
            field={field}
            index={fieldIndex}
            total={section.fields.length}
            freshKey={freshKey}
            errorText={validation.errors[`f:${field.key}`]}
            onUpdateField={onUpdateField}
            onMoveField={onMoveField}
            onRemoveField={onRemoveField}
          />
        ))}
      </ol>
      <button type="button" className="sheet-btn sheet-btn-add" onClick={() => onAddField(section.key)}>
        Adicionar campo em {name}
      </button>
    </li>
  )
}

// Editor da estrutura: seções e campos com nomes e tipos livres. Reordenar usa botões (funciona com teclado).
export function CharacterSheetEditor(props: CharacterSheetEditorProps) {
  const { draft, validation, freshKey } = props
  const [newTitle, setNewTitle] = useState('')

  function submitSection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const title = newTitle.trim()
    if (title === '') return
    props.onAddSection(title)
    setNewTitle('')
  }

  return (
    <div className="sheet-editor">
      {validation.general.map((message) => (
        <p key={message} className="sheet-error sheet-general-error" role="alert">
          {message}
        </p>
      ))}
      {draft.sections.length === 0 && (
        <p className="sheet-empty-state">Nenhuma seção ainda. Crie a primeira abaixo, com o nome que fizer sentido para você.</p>
      )}
      <ol className="sheet-editor-sections" aria-label="Seções da ficha">
        {draft.sections.map((section, index) => (
          <SectionBlock
            key={section.key}
            section={section}
            index={index}
            total={draft.sections.length}
            freshKey={freshKey}
            validation={validation}
            onRenameSection={props.onRenameSection}
            onMoveSection={props.onMoveSection}
            onRemoveSection={props.onRemoveSection}
            onAddField={props.onAddField}
            onUpdateField={props.onUpdateField}
            onMoveField={props.onMoveField}
            onRemoveField={props.onRemoveField}
          />
        ))}
      </ol>
      <form className="sheet-add-section" onSubmit={submitSection}>
        <label className="sheet-label" htmlFor="sheet-new-section">
          Nome da nova seção
        </label>
        <div className="sheet-add-row">
          <input
            id="sheet-new-section"
            type="text"
            className="sheet-input"
            value={newTitle}
            onChange={(event) => setNewTitle(event.target.value)}
            placeholder="Por exemplo: Aparência, Recursos, Anotações"
          />
          <button type="submit" className="sheet-btn sheet-btn-primary" disabled={newTitle.trim() === ''}>
            Adicionar seção
          </button>
        </div>
      </form>
    </div>
  )
}
