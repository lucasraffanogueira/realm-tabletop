import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { CharacterImageSlots } from './CharacterImageSlots'
import { saveCharacterSheet, type CharacterSheet, type CharacterSheetFieldType } from '../api/characterSheetApi'
import { useCharacterSheet } from '../hooks/useCharacterSheet'
import {
  addField,
  addSection,
  draftFromSheet,
  formatRevisionDate,
  hasDraftErrors,
  isDraftDirty,
  moveField,
  moveSection,
  removeField,
  removeSection,
  renameSection,
  SHEET_WARNING,
  saveInputFromDraft,
  updateField,
  validateDraft,
  type SheetDraft,
} from '../utils/characterSheetState'
import { CharacterSheetEditor } from './CharacterSheetEditor'
import { CharacterSheetHistory } from './CharacterSheetHistory'
import { CharacterSheetView } from './CharacterSheetView'
import { DiscardChangesDialog } from './DiscardChangesDialog'

type Mode = 'view' | 'edit' | 'history'

interface Notice {
  tone: 'success' | 'error'
  text: string
}

interface PendingDiscard {
  run: () => void
}

export interface CharacterSheetPanelProps {
  campaignId: string
  onUnsavedChange: (dirty: boolean) => void
  onBusyChange: (busy: boolean) => void
  onNestedOpenChange?: (open: boolean) => void
}

// Painel da Character Sheet: ver, editar a estrutura e os valores, salvar com versão e consultar o histórico.
// Alterações ficam no rascunho até "Salvar ficha". "Cancelar" volta à ficha salva, com confirmação se houver alterações.
export function CharacterSheetPanel({ campaignId, onUnsavedChange, onBusyChange, onNestedOpenChange }: CharacterSheetPanelProps) {
  const baseId = useId()
  const headingId = `${baseId}-heading`
  const sheetState = useCharacterSheet(campaignId)
  const { state, sheet, limits, ready, applySheet, reload } = sheetState

  const [mode, setMode] = useState<Mode>('view')
  const [draft, setDraft] = useState<SheetDraft | null>(null)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [conflictVersion, setConflictVersion] = useState<number | null>(null)
  const [freshKey, setFreshKey] = useState<string | null>(null)
  const [pendingDiscard, setPendingDiscard] = useState<PendingDiscard | null>(null)
  const discardReturnRef = useRef<HTMLElement | null>(null)

  const dirty = mode === 'edit' && draft !== null && sheet !== null && isDraftDirty(draft, sheet)
  const validation = mode === 'edit' && draft !== null && limits !== null ? validateDraft(draft, limits) : null
  const hasErrors = validation !== null && hasDraftErrors(validation)

  // Callbacks do pai guardados em referência: os efeitos dependem só dos valores, não da identidade das funções.
  const unsavedRef = useRef(onUnsavedChange)
  const busyRef = useRef(onBusyChange)
  const nestedRef = useRef(onNestedOpenChange)
  useEffect(() => {
    unsavedRef.current = onUnsavedChange
    busyRef.current = onBusyChange
    nestedRef.current = onNestedOpenChange
  })

  useEffect(() => {
    unsavedRef.current(dirty)
  }, [dirty])

  useEffect(() => {
    busyRef.current(saving)
  }, [saving])

  useEffect(() => {
    nestedRef.current?.(pendingDiscard !== null)
  }, [pendingDiscard])

  // Ao sair do painel (troca de aba, de campanha ou fechamento), nenhuma alteração continua marcada como pendente.
  useEffect(() => {
    return () => {
      unsavedRef.current(false)
      busyRef.current(false)
      nestedRef.current?.(false)
    }
  }, [])

  // Sai do modo de edição descartando o rascunho, mas só depois da confirmação, se houver alterações.
  function leave(next: () => void) {
    if (dirty) {
      discardReturnRef.current = document.activeElement as HTMLElement | null
      setPendingDiscard({
        run: () => {
          setDraft(null)
          setFreshKey(null)
          next()
        },
      })
      return
    }
    setDraft(null)
    setFreshKey(null)
    next()
  }

  function startEdit() {
    if (!sheet) return
    setDraft(draftFromSheet(sheet))
    setMode('edit')
    setNotice(null)
    setConflictVersion(null)
    setFreshKey(null)
  }

  function cancelEdit() {
    leave(() => {
      setMode('view')
      setNotice(null)
      setConflictVersion(null)
    })
  }

  function openHistory() {
    leave(() => {
      setMode('history')
      setNotice(null)
    })
  }

  async function save() {
    if (!draft || !sheet || !limits || saving || mode !== 'edit') return
    if (hasDraftErrors(validateDraft(draft, limits))) {
      setNotice({ tone: 'error', text: 'Corrija os itens destacados antes de salvar. Nada foi gravado.' })
      return
    }
    setSaving(true)
    setNotice(null)
    const result = await saveCharacterSheet(campaignId, saveInputFromDraft(draft, sheet.version))
    setSaving(false)
    if (result.ok) {
      applySheet(result.value.sheet)
      setDraft(null)
      setFreshKey(null)
      setMode('view')
      setConflictVersion(null)
      setNotice({
        tone: 'success',
        text: result.value.changed ? `Ficha salva na versão ${result.value.sheet.version}.` : 'Nenhuma alteração para salvar.',
      })
      return
    }
    if (result.conflict) {
      setConflictVersion(result.currentVersion ?? null)
      setNotice({ tone: 'error', text: result.message })
      return
    }
    if (result.unavailable) {
      setDraft(null)
      setMode('view')
      setNotice({ tone: 'error', text: result.message })
      reload()
      return
    }
    setNotice({ tone: 'error', text: `${result.message} Suas alterações continuam na tela.` })
  }

  function reloadAfterConflict() {
    leave(() => {
      setMode('view')
      setConflictVersion(null)
      setNotice(null)
      reload()
    })
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (mode === 'edit' && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      void save()
    }
  }

  // Edição do rascunho. Cada ação devolve um rascunho novo; nada é gravado aqui.
  function editDraft(next: SheetDraft) {
    setDraft(next)
    setNotice(null)
  }

  function onAddSection(title: string) {
    if (!draft) return
    const result = addSection(draft, title)
    setFreshKey(result.sectionKey)
    editDraft(result.draft)
  }

  function onAddField(sectionKey: string) {
    if (!draft) return
    const result = addField(draft, sectionKey)
    setFreshKey(result.fieldKey)
    editDraft(result.draft)
  }

  let statusLine = ''
  if (mode === 'edit') statusLine = dirty ? 'Alterações não salvas' : 'Editando. Nenhuma alteração ainda.'
  else if (ready && sheet) {
    statusLine =
      sheet.version === 0
        ? 'A ficha ainda não foi criada. Use “Editar ficha” para começar.'
        : `Versão ${sheet.version} salva em ${sheet.updatedAt ? formatRevisionDate(sheet.updatedAt) : '—'}`
  }

  function renderBody(current: CharacterSheet | null) {
    if (state.status === 'unavailable') {
      return (
        <section className="placeholder sheet-placeholder" aria-label="Character Sheet indisponível">
          <span className="placeholder-mark" aria-hidden="true" />
          <h4>Indisponível neste banco</h4>
          <p>A Character Sheet ainda não está disponível neste banco (migração 0008 pendente). Nada foi alterado.</p>
        </section>
      )
    }
    if (state.status === 'error' && current === null) {
      return (
        <div className="sheet-error-block">
          <p className="sheet-error" role="alert">
            {state.message}
          </p>
          <button type="button" className="sheet-btn sheet-btn-primary" onClick={reload}>
            Tentar de novo
          </button>
        </div>
      )
    }
    if (current === null || limits === null) {
      return (
        <p className="sheet-muted" role="status">
          Carregando ficha...
        </p>
      )
    }
    if (mode === 'history') {
      return (
        <CharacterSheetHistory
          campaignId={campaignId}
          currentVersion={current.version}
          onBack={() => setMode('view')}
          onRestored={(restored, from) => {
            applySheet(restored)
            setMode('view')
            setNotice({ tone: 'success', text: `Versão ${from} restaurada. A ficha agora está na versão ${restored.version}.` })
          }}
        />
      )
    }
    if (mode === 'edit' && draft !== null && validation !== null) {
      return (
        <CharacterSheetEditor
          draft={draft}
          validation={validation}
          freshKey={freshKey}
          onAddSection={onAddSection}
          onRenameSection={(key, title) => editDraft(renameSection(draft, key, title))}
          onMoveSection={(key, delta) => editDraft(moveSection(draft, key, delta))}
          onRemoveSection={(key) => editDraft(removeSection(draft, key))}
          onAddField={onAddField}
          onUpdateField={(sectionKey, fieldKey, patch) =>
            editDraft(updateField(draft, sectionKey, fieldKey, patch as { label?: string; fieldType?: CharacterSheetFieldType; value?: string }))
          }
          onMoveField={(sectionKey, fieldKey, delta) => editDraft(moveField(draft, sectionKey, fieldKey, delta))}
          onRemoveField={(sectionKey, fieldKey) => editDraft(removeField(draft, sectionKey, fieldKey))}
        />
      )
    }
    return <CharacterSheetView sections={current.sections} label="Ficha atual" />
  }

  return (
    <section className="sheet-panel" aria-labelledby={headingId} onKeyDown={handleKeyDown}>
      <header className="sheet-header">
        <div>
          <h3 id={headingId} className="sheet-heading">
            Ficha do protagonista
          </h3>
          {statusLine !== '' && <p className="sheet-status">{statusLine}</p>}
        </div>
        {ready && sheet && (
          <div className="sheet-actions">
            {mode === 'view' && (
              <>
                <button type="button" className="sheet-btn sheet-btn-primary" onClick={startEdit}>
                  Editar ficha
                </button>
                <button type="button" className="sheet-btn" onClick={openHistory}>
                  Histórico
                </button>
              </>
            )}
            {mode === 'edit' && (
              <>
                <button type="button" className="sheet-btn sheet-btn-primary" onClick={() => void save()} disabled={saving || !dirty || hasErrors}>
                  {saving ? 'Salvando...' : 'Salvar ficha'}
                </button>
                <button type="button" className="sheet-btn" onClick={cancelEdit} disabled={saving}>
                  Cancelar alterações
                </button>
              </>
            )}
          </div>
        )}
      </header>

      <CharacterImageSlots campaignId={campaignId} />

      {conflictVersion !== null && (
        <div className="sheet-conflict" role="alert">
          <p>
            A ficha foi alterada em outra janela (versão atual {conflictVersion}). Suas alterações continuam aqui. Para ver a versão salva, recarregue a
            ficha; isso descarta o rascunho.
          </p>
          <button type="button" className="sheet-btn" onClick={reloadAfterConflict}>
            Recarregar ficha
          </button>
        </div>
      )}
      {notice !== null && (
        <p className={`sheet-notice is-${notice.tone}`} role={notice.tone === 'error' ? 'alert' : 'status'}>
          {notice.text}
        </p>
      )}

      {renderBody(sheet)}

      {pendingDiscard && (
        <DiscardChangesDialog
          onKeepEditing={() => setPendingDiscard(null)}
          onDiscard={() => {
            const run = pendingDiscard.run
            setPendingDiscard(null)
            run()
          }}
          returnFocusRef={discardReturnRef}
          warning={SHEET_WARNING}
        />
      )}
    </section>
  )
}
