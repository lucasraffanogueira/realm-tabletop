import { useEffect, useId, useState, type KeyboardEvent } from 'react'
import {
  GM_GUIDE_CONTENT_LIMIT,
  getGmGuideRevision,
  listGmGuideRevisions,
  type GmGuide,
  type GmGuideRevision,
  type GmGuideRevisionInfo,
} from '../api/gmGuidesApi'
import { formatDateTime } from '../utils/format'
import { countChars, formatCharacters, validateDraft, type GmGuideDraft, type GmGuidesState } from '../utils/gmGuideState'
import { RichText } from './RichText'

interface GmGuideEditorProps {
  campaignId: string
  guide: GmGuide
  draft: GmGuideDraft
  save: GmGuidesState['save']
  dirty: boolean
  onChange: (change: Partial<GmGuideDraft>) => void
  onSave: () => void
  onDiscard: () => void
  onReload: () => void
  onArchive: (archived: boolean) => void
  onDelete: (confirmTitle: string) => Promise<boolean>
  onRestore: (version: number) => void
  onNotice: (message: string | null) => void
}

const ORIGIN_LABEL: Record<GmGuide['origin'], string> = {
  manual: 'Criado manualmente',
  import_txt: 'Importado de .txt',
  import_md: 'Importado de .md',
}

const REVISION_ORIGIN: Record<GmGuideRevisionInfo['origin'], string> = {
  create: 'Criação',
  update: 'Edição',
  restore: 'Restauração',
  import: 'Importação',
}

export function GmGuideEditor({
  campaignId,
  guide,
  draft,
  save,
  dirty,
  onChange,
  onSave,
  onDiscard,
  onReload,
  onArchive,
  onDelete,
  onRestore,
  onNotice,
}: GmGuideEditorProps) {
  const baseId = useId()
  const [mode, setMode] = useState<'edit' | 'preview'>('edit')
  const [confirmArchive, setConfirmArchive] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleteTitle, setDeleteTitle] = useState('')
  const [showHistory, setShowHistory] = useState(false)

  const problem = validateDraft(draft)
  const contentSize = countChars(draft.content)
  const canSave = dirty && problem === null && save.status !== 'saving'

  // Atalho Ctrl+S (ou Cmd+S) salva o guia aberto.
  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      if (canSave) onSave()
    }
  }

  return (
    <div className="gm-editor" onKeyDown={handleKeyDown}>
      <header className="gm-editor-head">
        <div className="gm-editor-badges">
          <span className={`gm-status is-${guide.archived ? 'archived' : guide.enabled ? 'active' : 'inactive'}`}>
            {guide.archived ? 'Arquivado' : guide.enabled ? 'Ativo' : 'Inativo'}
          </span>
          <span className="badge">Versão {guide.version}</span>
          <span className="hint">{ORIGIN_LABEL[guide.origin]}{guide.sourceFileName ? `: ${guide.sourceFileName}` : ''}</span>
        </div>
        <p className="hint">Criado em {formatDateTime(guide.createdAt)} · atualizado em {formatDateTime(guide.updatedAt)}</p>
      </header>

      <div className="field">
        <label htmlFor={`${baseId}-title`}>Título</label>
        <input id={`${baseId}-title`} type="text" value={draft.title} onChange={(event) => onChange({ title: event.target.value })} />
        <div className="field-meta">
          <span>Títulos podem se repetir: cada guia é identificado pelo código interno.</span>
          <span>{countChars(draft.title)}/300</span>
        </div>
      </div>

      <div className="gm-row-2">
        <div className="field">
          <label htmlFor={`${baseId}-description`}>Descrição (opcional)</label>
          <input
            id={`${baseId}-description`}
            type="text"
            value={draft.description}
            onChange={(event) => onChange({ description: event.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor={`${baseId}-tags`}>Etiquetas (separadas por vírgula)</label>
          <input id={`${baseId}-tags`} type="text" value={draft.tags} onChange={(event) => onChange({ tags: event.target.value })} />
        </div>
      </div>

      <div className="gm-mode" role="group" aria-label="Modo de visualização do texto">
        <button type="button" className="btn btn-small" aria-pressed={mode === 'edit'} onClick={() => setMode('edit')}>
          Editar texto original
        </button>
        <button type="button" className="btn btn-small" aria-pressed={mode === 'preview'} onClick={() => setMode('preview')}>
          Pré-visualizar
        </button>
      </div>

      {mode === 'edit' ? (
        <div className="field">
          <label htmlFor={`${baseId}-content`} className="sr-only">
            Conteúdo integral do guia
          </label>
          <textarea
            id={`${baseId}-content`}
            className="gm-textarea gm-textarea-large"
            value={draft.content}
            onChange={(event) => onChange({ content: event.target.value })}
            spellCheck={false}
            aria-invalid={problem !== null}
            aria-describedby={`${baseId}-meta`}
          />
          <div className="field-meta" id={`${baseId}-meta`}>
            <span className={problem ? 'field-error' : undefined} role={problem ? 'alert' : undefined}>
              {problem ?? 'Texto original: é o que o mestre recebe. Ctrl+S salva.'}
            </span>
            <span>
              {formatCharacters(contentSize)}/{formatCharacters(GM_GUIDE_CONTENT_LIMIT)} caracteres
            </span>
          </div>
        </div>
      ) : (
        <section className="gm-preview" aria-label="Pré-visualização do guia">
          <p className="hint">
            Pré-visualização segura: scripts e recursos externos são bloqueados. O texto original não foi alterado; volte a Editar para modificá-lo.
          </p>
          {draft.content.trim().length > 0 ? (
            <RichText source={draft.content} className="gm-rich" />
          ) : (
            <p className="cd-no-content">Nada para mostrar: o texto está vazio.</p>
          )}
        </section>
      )}

      <div className="gm-savebar">
        <span className={dirty ? 'summary-dirty' : 'hint'} role="status">
          {dirty ? 'Alterações não salvas' : 'Nenhuma alteração pendente'}
        </span>
        <div className="form-actions">
          {dirty && (
            <button type="button" className="btn" onClick={onDiscard} disabled={save.status === 'saving'}>
              Descartar alterações
            </button>
          )}
          <button type="button" className="btn btn-primary" onClick={onSave} disabled={!canSave}>
            {save.status === 'saving' ? 'Salvando...' : 'Salvar alterações'}
          </button>
        </div>
      </div>

      {save.status === 'saved' && save.message && (
        <p className="hint notice" role="status">
          {save.message}
        </p>
      )}
      {save.status === 'error' && save.message && (
        <p className="form-error" role="alert">
          {save.message} Seu texto continua aqui.
        </p>
      )}
      {save.status === 'conflict' && (
        <div className="cd-conflict" role="alert">
          <p>{save.message}</p>
          <p>Seu texto continua aqui. Copie-o se quiser guardá-lo; depois, recarregue a versão atual salva.</p>
          <div className="form-actions">
            <button type="button" className="btn" onClick={onReload}>
              Recarregar versão atual
            </button>
          </div>
        </div>
      )}

      <section className="gm-danger" aria-label="Arquivar e excluir">
        <h4>Estado e arquivamento</h4>
        {!guide.archived && !confirmArchive && (
          <button type="button" className="btn btn-small" onClick={() => setConfirmArchive(true)} disabled={dirty}>
            Arquivar guia
          </button>
        )}
        {!guide.archived && confirmArchive && (
          <div className="cd-conflict" role="group" aria-label="Confirmar arquivamento">
            <p>Arquivar guarda o texto e tira o guia do conjunto ativo. Nada é apagado. Confirmar?</p>
            <div className="form-actions">
              <button type="button" className="btn" onClick={() => setConfirmArchive(false)}>
                Cancelar
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setConfirmArchive(false)
                  onArchive(true)
                }}
              >
                Sim, arquivar
              </button>
            </div>
          </div>
        )}
        {guide.archived && (
          <>
            <p className="hint">Este guia está arquivado: não entra no conjunto ativo. O texto continua guardado e pode ser restaurado.</p>
            <div className="form-actions">
              <button type="button" className="btn btn-small" onClick={() => onArchive(false)}>
                Desarquivar guia
              </button>
            </div>
            {!confirmDelete ? (
              <button type="button" className="btn btn-small btn-danger" onClick={() => setConfirmDelete(true)}>
                Excluir definitivamente…
              </button>
            ) : (
              <div className="cd-conflict" role="group" aria-label="Confirmar exclusão definitiva">
                <p>
                  Exclusão definitiva apaga o guia e todo o histórico de versões. Não há como desfazer. Para confirmar, digite o título exato:
                  <strong> {guide.title}</strong>
                </p>
                <div className="field">
                  <label htmlFor={`${baseId}-delete`}>Título do guia</label>
                  <input id={`${baseId}-delete`} type="text" value={deleteTitle} onChange={(event) => setDeleteTitle(event.target.value)} />
                </div>
                <div className="form-actions">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setConfirmDelete(false)
                      setDeleteTitle('')
                    }}
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={deleteTitle !== guide.title}
                    onClick={async () => {
                      const removed = await onDelete(deleteTitle)
                      if (!removed) onNotice('Não foi possível excluir o guia. Nada foi apagado.')
                    }}
                  >
                    Excluir definitivamente
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </section>

      <HistorySection
        campaignId={campaignId}
        guideId={guide.id}
        currentVersion={guide.version}
        open={showHistory}
        onToggle={() => setShowHistory((v) => !v)}
        onRestore={onRestore}
        disabled={dirty}
      />
    </div>
  )
}

interface HistorySectionProps {
  campaignId: string
  guideId: string
  currentVersion: number
  open: boolean
  disabled: boolean
  onToggle: () => void
  onRestore: (version: number) => void
}

// Histórico de versões: lista sem o texto; ver uma versão mostra o texto original (como texto puro); restaurar cria nova versão.
function HistorySection({ campaignId, guideId, currentVersion, open, disabled, onToggle, onRestore }: HistorySectionProps) {
  const [items, setItems] = useState<GmGuideRevisionInfo[] | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [viewing, setViewing] = useState<GmGuideRevision | null>(null)
  const [confirmVersion, setConfirmVersion] = useState<number | null>(null)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    void (async () => {
      const result = await listGmGuideRevisions(campaignId, guideId)
      if (cancelled) return
      if (result.ok) {
        setItems(result.value)
        setMessage(null)
      } else {
        setMessage(result.message)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [open, campaignId, guideId, currentVersion])

  async function view(version: number) {
    const result = await getGmGuideRevision(campaignId, guideId, version)
    if (result.ok) setViewing(result.value)
    else setMessage(result.message)
  }

  return (
    <section className="gm-history" aria-label="Histórico de versões">
      <div className="gm-history-head">
        <button type="button" className="btn btn-small btn-ghost" aria-expanded={open} onClick={onToggle}>
          {open ? 'Ocultar histórico de versões' : 'Histórico de versões'}
        </button>
        {disabled && open && <span className="hint">Salve ou descarte as alterações para restaurar uma versão.</span>}
      </div>
      {open && (
        <>
          {message && (
            <p className="form-error" role="alert">
              {message}
            </p>
          )}
          {items && items.length === 0 && <p className="hint">Nenhuma versão registrada.</p>}
          {items && items.length > 0 && (
            <ol className="gm-revisions">
              {items.map((item) => (
                <li key={item.id} className={item.version === currentVersion ? 'is-current' : undefined}>
                  <div>
                    <strong>Versão {item.version}</strong>{' '}
                    <span className="hint">
                      {REVISION_ORIGIN[item.origin]} · {formatDateTime(item.createdAt)} · {formatCharacters(item.contentCharacters)} caracteres
                    </span>
                    {item.version === currentVersion && <span className="badge"> Atual</span>}
                  </div>
                  <div className="form-actions">
                    <button type="button" className="btn btn-small btn-ghost" onClick={() => void view(item.version)}>
                      Ver
                    </button>
                    {item.version !== currentVersion && (
                      <button
                        type="button"
                        className="btn btn-small btn-ghost"
                        disabled={disabled}
                        onClick={() => setConfirmVersion(item.version)}
                      >
                        Restaurar
                      </button>
                    )}
                  </div>
                  {confirmVersion === item.version && (
                    <div className="cd-conflict" role="group" aria-label={`Confirmar restauração da versão ${item.version}`}>
                      <p>Restaurar cria uma nova versão com este texto. Nada do histórico é apagado. Confirmar?</p>
                      <div className="form-actions">
                        <button type="button" className="btn" onClick={() => setConfirmVersion(null)}>
                          Cancelar
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() => {
                            setConfirmVersion(null)
                            onRestore(item.version)
                          }}
                        >
                          Sim, restaurar como nova versão
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
          {viewing && (
            <section className="gm-revision-view" aria-label={`Texto da versão ${viewing.version}`}>
              <div className="gm-history-head">
                <strong>Versão {viewing.version} (somente leitura)</strong>
                <button type="button" className="btn btn-small btn-ghost" onClick={() => setViewing(null)}>
                  Fechar versão
                </button>
              </div>
              <pre className="gm-revision-text">{viewing.content}</pre>
            </section>
          )}
        </>
      )}
    </section>
  )
}
