import { useEffect, useState } from 'react'
import {
  fetchCharacterSheetRevision,
  fetchCharacterSheetRevisions,
  restoreCharacterSheetRevision,
  type CharacterSheet,
  type CharacterSheetRevision,
  type CharacterSheetRevisionSummary,
} from '../api/characterSheetApi'
import { CharacterSheetView } from './CharacterSheetView'
import { formatRevisionDate } from '../utils/characterSheetState'

interface CharacterSheetHistoryProps {
  campaignId: string
  // Versão atual da ficha: a restauração é enviada com ela, e a alteração concorrente responde conflito.
  currentVersion: number
  onRestored: (sheet: CharacterSheet, restoredFromVersion: number) => void
  onBack: () => void
}

type ListState = { status: 'loading' } | { status: 'ready'; revisions: CharacterSheetRevisionSummary[] } | { status: 'error'; message: string }
type ViewState = { status: 'loading' } | { status: 'ready'; revision: CharacterSheetRevision } | { status: 'error'; message: string }

const ORIGIN_LABEL: Record<CharacterSheetRevisionSummary['origin'], string> = {
  save: 'Salva',
  restore: 'Restaurada de uma versão anterior',
}

// Histórico de versões: lista, leitura de uma versão antiga e restauração como nova versão. O histórico nunca é apagado.
export function CharacterSheetHistory({ campaignId, currentVersion, onRestored, onBack }: CharacterSheetHistoryProps) {
  const [list, setList] = useState<ListState>({ status: 'loading' })
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null)
  const [view, setView] = useState<ViewState | null>(null)
  const [armed, setArmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    fetchCharacterSheetRevisions(campaignId).then((result) => {
      if (!active) return
      setList(result.ok ? { status: 'ready', revisions: result.value } : { status: 'error', message: result.message })
    })
    return () => {
      active = false
    }
  }, [campaignId])

  function openVersion(version: number) {
    setSelectedVersion(version)
    setView({ status: 'loading' })
    setArmed(false)
    setMessage(null)
    fetchCharacterSheetRevision(campaignId, version).then((result) => {
      setView(result.ok ? { status: 'ready', revision: result.value } : { status: 'error', message: result.message })
    })
  }

  async function restore() {
    if (selectedVersion === null || busy) return
    setBusy(true)
    const result = await restoreCharacterSheetRevision(campaignId, selectedVersion, currentVersion)
    setBusy(false)
    if (result.ok) {
      onRestored(result.value.sheet, result.value.restoredFromVersion)
      return
    }
    setArmed(false)
    setMessage(
      result.conflict
        ? 'A ficha mudou depois que você abriu o histórico. Volte à ficha, recarregue e tente de novo. Nada foi alterado.'
        : result.message,
    )
  }

  return (
    <div className="sheet-history">
      <div className="sheet-history-head">
        <h4 className="sheet-subtitle">Histórico de versões</h4>
        <button type="button" className="sheet-btn" onClick={onBack}>
          Voltar à ficha
        </button>
      </div>
      <p className="sheet-muted">Cada alteração salva cria uma versão. Restaurar uma versão cria uma nova versão com o mesmo conteúdo; nada do histórico é apagado.</p>

      {list.status === 'loading' && <p role="status">Carregando histórico...</p>}
      {list.status === 'error' && (
        <p className="sheet-error" role="alert">
          {list.message}
        </p>
      )}
      {list.status === 'ready' && list.revisions.length === 0 && <p className="sheet-empty-state">Ainda não há versões salvas.</p>}
      {list.status === 'ready' && list.revisions.length > 0 && (
        <ol className="sheet-history-list" aria-label="Versões salvas">
          {list.revisions.map((revision) => {
            const isCurrent = revision.version === currentVersion
            const selected = revision.version === selectedVersion
            return (
              <li key={revision.version}>
                <button
                  type="button"
                  className={`sheet-history-item${selected ? ' is-selected' : ''}`}
                  aria-pressed={selected}
                  onClick={() => openVersion(revision.version)}
                >
                  <span className="sheet-history-version">
                    Versão {revision.version}
                    {isCurrent ? ' (atual)' : ''}
                  </span>
                  <span className="sheet-muted">
                    {ORIGIN_LABEL[revision.origin]} em {formatRevisionDate(revision.createdAt)} · {revision.sectionCount}{' '}
                    {revision.sectionCount === 1 ? 'seção' : 'seções'} · {revision.fieldCount} {revision.fieldCount === 1 ? 'campo' : 'campos'}
                  </span>
                </button>
              </li>
            )
          })}
        </ol>
      )}

      {selectedVersion !== null && view !== null && (
        <section className="sheet-history-detail" aria-label={`Conteúdo da versão ${selectedVersion}`}>
          <h5 className="sheet-subtitle">Versão {selectedVersion} (somente leitura)</h5>
          {view.status === 'loading' && <p role="status">Carregando versão...</p>}
          {view.status === 'error' && (
            <p className="sheet-error" role="alert">
              {view.message}
            </p>
          )}
          {view.status === 'ready' && (
            <>
              <CharacterSheetView sections={view.revision.sections} label={`Conteúdo da versão ${selectedVersion}`} />
              {selectedVersion === currentVersion ? (
                <p className="sheet-muted">Esta é a versão atual. Não há o que restaurar.</p>
              ) : (
                <div className="sheet-restore">
                  <p className="sheet-muted">Restaurar esta versão substitui a ficha atual por este conteúdo, como uma nova versão.</p>
                  {armed ? (
                    <button type="button" className="sheet-btn sheet-btn-danger is-armed" onClick={restore} disabled={busy} onBlur={() => setArmed(false)}>
                      {busy ? 'Restaurando...' : 'Confirmar restauração'}
                    </button>
                  ) : (
                    <button type="button" className="sheet-btn sheet-btn-primary" onClick={() => setArmed(true)} disabled={busy}>
                      Restaurar esta versão
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      )}
      {message !== null && (
        <p className="sheet-error" role="alert">
          {message}
        </p>
      )}
    </div>
  )
}
