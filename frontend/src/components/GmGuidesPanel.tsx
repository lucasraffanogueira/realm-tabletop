import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { getGmGuide, importGmGuide, type GmGuideSummary } from '../api/gmGuidesApi'
import {
  assignGuideFolder,
  createGuideFolder,
  deleteGuideFolder,
  fetchGuideFolders,
  FOLDER_NAME_LIMIT,
  setGuideFolderCollapsed,
  type GuideFolder,
  type GuideFolderState,
} from '../api/gmGuideFoldersApi'
import { useGmGuides } from '../hooks/useGmGuides'
import { activeGuides, formatCharacters, hasUnsavedGuide, STATUS_LABEL, statusOf } from '../utils/gmGuideState'
import { readGuideFile } from '../utils/gmGuideImport'
import { DiscardChangesDialog } from './DiscardChangesDialog'
import { GmGuideEditor } from './GmGuideEditor'
import { GmGuideReader } from './GmGuideReader'

interface GmGuidesPanelProps {
  campaignId: string
  // Informa a janela de notas se há um guia com alterações não salvas (troca de aba, ESC e X pedem confirmação).
  onUnsavedChange: (dirty: boolean) => void
  onBusyChange: (busy: boolean) => void
}

const GUIDE_WARNING = 'Você tem alterações não salvas neste guia. Se continuar, elas serão perdidas.'

// Ação adiada até a confirmação do descarte.
interface PendingAction {
  run: () => void
  warning: string
}

interface ImportLine {
  fileName: string
  ok: boolean
  message: string
}

export function GmGuidesPanel({ campaignId, onUnsavedChange, onBusyChange }: GmGuidesPanelProps) {
  const { state, actions } = useGmGuides(campaignId)
  const dirty = hasUnsavedGuide(state)
  const [pending, setPending] = useState<PendingAction | null>(null)
  const [creating, setCreating] = useState(false)
  const [showActive, setShowActive] = useState(false)
  // Guia selecionado aberto para leitura integral (true) ou para edição (false). Ler não altera nada.
  const [readMode, setReadMode] = useState(true)
  const [importing, setImporting] = useState(false)
  const [importReport, setImportReport] = useState<ImportLine[] | null>(null)
  // Pastas (COMANDO 079): só organização. Não altera conteúdo, ativação nem o contexto do narrador.
  const [folders, setFolders] = useState<GuideFolderState>({ folders: [], assignments: {} })
  const [folderName, setFolderName] = useState('')
  const [folderNotice, setFolderNotice] = useState<string | null>(null)
  const reloadFolders = useCallback(async () => {
    const result = await fetchGuideFolders(campaignId)
    if (result.ok) setFolders(result.value)
  }, [campaignId])
  useEffect(() => {
    void reloadFolders()
  }, [reloadFolders, state.list.guides.length])

  async function createFolder() {
    const name = folderName.trim()
    const result = await createGuideFolder(campaignId, name)
    if (result.ok) {
      setFolderName('')
      setFolderNotice(`Pasta "${name}" criada.`)
      await reloadFolders()
    } else {
      setFolderNotice(result.message)
    }
  }

  async function toggleFolder(folder: GuideFolder) {
    const result = await setGuideFolderCollapsed(campaignId, folder.id, !folder.collapsed)
    if (result.ok) await reloadFolders()
    else setFolderNotice(result.message)
  }

  async function removeFolder(folder: GuideFolder) {
    const result = await deleteGuideFolder(campaignId, folder.id)
    if (result.ok) {
      setFolders(result.value.state)
      setFolderNotice(`Pasta "${folder.name}" excluída. ${result.value.movedGuides} guia(s) voltaram para a raiz; nenhum guia foi apagado.`)
    } else {
      setFolderNotice(result.message)
    }
  }

  async function moveGuide(guideId: string, folderId: string | null) {
    const result = await assignGuideFolder(campaignId, guideId, folderId)
    if (result.ok) setFolders(result.value)
    else setFolderNotice(result.message)
  }

  const folderOfGuide = (guideId: string): string | null => {
    const assigned = folders.assignments[guideId]
    return assigned !== undefined && folders.folders.some((folder) => folder.id === assigned) ? assigned : null
  }
  const rootGuides = state.list.guides.filter((guide) => folderOfGuide(guide.id) === null)
  const fileInput = useRef<HTMLInputElement>(null)
  const discardReturn = useRef<HTMLElement | null>(null)
  const baseId = useId()
  const headingId = `${baseId}-heading`

  useEffect(() => {
    onUnsavedChange(dirty)
  }, [dirty, onUnsavedChange])
  useEffect(() => () => onUnsavedChange(false), [onUnsavedChange])

  const busy = state.save.status === 'saving' || importing
  useEffect(() => {
    onBusyChange(busy)
  }, [busy, onBusyChange])
  useEffect(() => () => onBusyChange(false), [onBusyChange])

  // Qualquer ação que descartaria o texto aberto passa por aqui.
  function guard(run: () => void) {
    if (!dirty) {
      run()
      return
    }
    discardReturn.current = document.activeElement as HTMLElement | null
    setPending({ run, warning: GUIDE_WARNING })
  }

  function openGuide(id: string, mode: 'read' | 'edit') {
    if (id === state.selectedId) {
      setReadMode(mode === 'read')
      return
    }
    guard(() => {
      setCreating(false)
      setReadMode(mode === 'read')
      actions.open(id)
    })
  }

  function startCreating() {
    guard(() => {
      actions.discardDraft()
      setReadMode(false)
      setCreating(true)
    })
  }

  async function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) return
    setImporting(true)
    const report: ImportLine[] = []
    let lastCreated: string | null = null
    for (const file of Array.from(files)) {
      const read = await readGuideFile(file)
      if (!read.ok) {
        report.push({ fileName: read.fileName, ok: false, message: read.error })
        continue
      }
      const result = await importGmGuide(campaignId, {
        fileName: read.fileName,
        format: read.format,
        content: read.content,
        title: read.suggestedTitle,
        bomRemoved: read.bomRemoved,
      })
      if (result.ok) {
        lastCreated = result.value.guide.id
        const bom = result.value.bomRemoved ? ' BOM UTF-8 retirado (marca de codificação, não é texto).' : ''
        report.push({ fileName: read.fileName, ok: true, message: `Importado como "${result.value.guide.title}" (${formatCharacters(read.characters)} caracteres).${bom}` })
      } else {
        report.push({ fileName: read.fileName, ok: false, message: result.message })
      }
    }
    setImporting(false)
    setImportReport(report)
    if (fileInput.current) fileInput.current.value = ''
    actions.reload()
    if (lastCreated && !dirty) {
      setCreating(false)
      setReadMode(false)
      actions.open(lastCreated)
    }
  }

  const unavailable = state.list.status === 'unavailable'
  const active = activeGuides(state.list.guides)
  const activeCharacters = active.reduce((sum, guide) => sum + guide.contentCharacters, 0)

  return (
    <div className="gm-panel" aria-labelledby={headingId}>
      <header className="gm-toolbar">
        <div>
          <h3 id={headingId} className="gm-title">
            GM Guides
          </h3>
          <p className="gm-intro">
            Instruções escritas por você para o mestre. Você decide quais guias ficam ativos e em que ordem. Nenhum guia é obrigatório.
          </p>
        </div>
        <div className="gm-toolbar-actions">
          <button type="button" className="btn btn-small" onClick={startCreating} disabled={unavailable || busy}>
            Novo guia
          </button>
          <button
            type="button"
            className="btn btn-small"
            onClick={() => fileInput.current?.click()}
            disabled={unavailable || busy}
          >
            Importar arquivos (.txt, .md)
          </button>
          <button type="button" className="btn btn-small btn-ghost" aria-pressed={showActive} onClick={() => setShowActive((v) => !v)}>
            Conjunto ativo ({active.length})
          </button>
          <input
            ref={fileInput}
            type="file"
            accept=".txt,.md,text/plain,text/markdown"
            multiple
            className="sr-only"
            tabIndex={-1}
            aria-label="Arquivos .txt ou .md para importar"
            onChange={(event) => void handleFiles(event.target.files)}
          />
        </div>
      </header>

      {unavailable && (
        <section className="placeholder gm-unavailable" role="status">
          <span className="placeholder-mark" aria-hidden="true" />
          <h4>GM Guides indisponíveis neste banco</h4>
          <p>{state.list.message}</p>
          <p>Nenhum guia foi criado ou alterado. Quando a migração for aplicada, esta aba volta a funcionar.</p>
          <span className="badge">Migração pendente</span>
        </section>
      )}

      {state.notice && (
        <p className="hint notice gm-notice" role="status">
          {state.notice}
        </p>
      )}

      {importReport && (
        <section className="gm-import-report" aria-label="Resultado da importação">
          <div className="gm-import-head">
            <strong>Importação</strong>
            <button type="button" className="btn btn-small btn-ghost" onClick={() => setImportReport(null)}>
              Fechar resultado
            </button>
          </div>
          <ul>
            {importReport.map((line, index) => (
              <li key={`${line.fileName}-${index}`} className={line.ok ? 'is-ok' : 'is-error'}>
                <span className="gm-import-name">{line.fileName}</span>
                <span>{line.message}</span>
              </li>
            ))}
          </ul>
          <p className="hint">Importar cria guias novos. Nenhum guia existente é substituído.</p>
        </section>
      )}

      {showActive && (
        <section className="gm-active" aria-label="Guias ativos na ordem de prioridade">
          <h4>Conjunto ativo</h4>
          {active.length === 0 ? (
            <p className="hint">Nenhum guia ativo. Ative um guia para que ele faça parte do conjunto.</p>
          ) : (
            <ol>
              {active.map((guide) => (
                <li key={guide.id}>
                  {guide.title} <span className="hint">· {formatCharacters(guide.contentCharacters)} caracteres · id {guide.id.slice(0, 8)}</span>
                </li>
              ))}
            </ol>
          )}
          <p className="hint">
            Total: {formatCharacters(activeCharacters)} caracteres. A ordem acima é a prioridade configurada. Esta visão só lê os guias: nenhuma IA é chamada.
          </p>
        </section>
      )}

      {!unavailable && (
        <div className="gm-body">
          <aside className="gm-list-col" aria-label="Lista de guias">
            {state.list.status === 'loading' && (
              <p className="hint" role="status">
                Carregando guias...
              </p>
            )}
            {state.list.status === 'error' && (
              <div className="list-state" role="alert">
                <p className="form-error">{state.list.message}</p>
                <button type="button" className="btn btn-ghost btn-small" onClick={actions.reload}>
                  Tentar novamente
                </button>
              </div>
            )}
            {state.list.status === 'ready' && state.list.guides.length === 0 && (
              <p className="hint gm-empty">Nenhum guia ainda. Crie um guia manual ou importe um arquivo .txt ou .md.</p>
            )}
            {!unavailable && (
              <div className="gm-folder-tools">
                <label className="gm-folder-name">
                  <span className="hint">Nova pasta</span>
                  <input value={folderName} maxLength={FOLDER_NAME_LIMIT} onChange={(event) => setFolderName(event.target.value)} disabled={busy} aria-label="Nome da nova pasta" />
                </label>
                <button type="button" className="btn btn-ghost btn-small" disabled={busy || folderName.trim().length === 0} onClick={() => void createFolder()}>
                  Criar pasta
                </button>
              </div>
            )}
            {folderNotice && (
              <p className="hint" role="status">
                {folderNotice}
              </p>
            )}
            {state.list.guides.length > 0 && (
              <>
                {rootGuides.length > 0 && (
                  <ol className="gm-list" aria-label="Guias na raiz">
                    {rootGuides.map((guide) => (
                      <GuideRow
                        campaignId={campaignId}
                        key={guide.id}
                        guide={guide}
                        selected={guide.id === state.selectedId}
                        first={state.list.guides.indexOf(guide) === 0}
                        last={state.list.guides.indexOf(guide) === state.list.guides.length - 1}
                        busy={busy}
                        folders={folders.folders}
                        folderId={null}
                        onRead={() => openGuide(guide.id, 'read')}
                        onEdit={() => openGuide(guide.id, 'edit')}
                        onMove={(delta) => actions.move(guide.id, delta)}
                        onToggleActive={(enabled) => actions.setActive(guide.id, enabled)}
                        onChangeFolder={(folderId) => void moveGuide(guide.id, folderId)}
                      />
                    ))}
                  </ol>
                )}
                {folders.folders.map((folder) => {
                  const members = state.list.guides.filter((guide) => folderOfGuide(guide.id) === folder.id)
                  return (
                    <section key={folder.id} className="gm-folder" aria-label={`Pasta ${folder.name}`}>
                      <div className="gm-folder-head">
                        <button type="button" className="gm-folder-toggle" aria-expanded={!folder.collapsed} onClick={() => void toggleFolder(folder)}>
                          {folder.collapsed ? '▸' : '▾'} {folder.name} <span className="hint">({members.length})</span>
                        </button>
                        <button type="button" className="btn btn-ghost btn-small" disabled={busy} aria-label={`Excluir pasta ${folder.name}`} onClick={() => void removeFolder(folder)}>
                          Excluir pasta
                        </button>
                      </div>
                      {!folder.collapsed && members.length > 0 && (
                        <ol className="gm-list">
                          {members.map((guide) => (
                            <GuideRow
                              campaignId={campaignId}
                              key={guide.id}
                              guide={guide}
                              selected={guide.id === state.selectedId}
                              first={state.list.guides.indexOf(guide) === 0}
                              last={state.list.guides.indexOf(guide) === state.list.guides.length - 1}
                              busy={busy}
                              folders={folders.folders}
                              folderId={folder.id}
                              onRead={() => openGuide(guide.id, 'read')}
                              onEdit={() => openGuide(guide.id, 'edit')}
                              onMove={(delta) => actions.move(guide.id, delta)}
                              onToggleActive={(enabled) => actions.setActive(guide.id, enabled)}
                              onChangeFolder={(folderId) => void moveGuide(guide.id, folderId)}
                            />
                          ))}
                        </ol>
                      )}
                      {!folder.collapsed && members.length === 0 && <p className="hint">Pasta vazia. Use o seletor “Pasta” de um guia para movê-lo para cá.</p>}
                    </section>
                  )
                })}
              </>
            )}
          </aside>

          <section className="gm-editor-col" aria-label="Editor do guia">
            {creating ? (
              <CreateGuideForm
                busy={busy}
                onCancel={() => setCreating(false)}
                onCreate={async (input) => {
                  const created = await actions.create(input)
                  if (created) setCreating(false)
                }}
              />
            ) : state.detail.status === 'loading' ? (
              <p className="hint" role="status">
                Carregando o guia...
              </p>
            ) : state.detail.status === 'error' ? (
              <div className="list-state" role="alert">
                <p className="form-error">{state.detail.message}</p>
                <button type="button" className="btn btn-ghost btn-small" onClick={() => state.selectedId && actions.open(state.selectedId)}>
                  Tentar novamente
                </button>
              </div>
            ) : state.detail.guide && readMode ? (
              <GmGuideReader guide={state.detail.guide} onEdit={() => setReadMode(false)} />
            ) : state.detail.guide && state.draft ? (
              <GmGuideEditor
                key={state.detail.guide.id}
                campaignId={campaignId}
                guide={state.detail.guide}
                draft={state.draft}
                save={state.save}
                onChange={actions.changeDraft}
                onSave={actions.save}
                onDiscard={() => guard(() => actions.discardDraft())}
                onReload={() => guard(() => state.selectedId && actions.open(state.selectedId))}
                onArchive={(archived) => actions.setArchived(state.detail.guide!.id, archived)}
                onDelete={(confirmTitle) => actions.remove(state.detail.guide!.id, confirmTitle)}
                onRestore={actions.restore}
                onNotice={actions.notify}
                dirty={dirty}
              />
            ) : (
              <section className="placeholder gm-empty-editor">
                <span className="placeholder-mark" aria-hidden="true" />
                <h4>Selecione um guia</h4>
                <p>Escolha um guia na lista para ler e editar o texto integral. Ou crie um guia novo.</p>
              </section>
            )}
          </section>
        </div>
      )}

      {pending && (
        <DiscardChangesDialog
          onKeepEditing={() => setPending(null)}
          onDiscard={() => {
            const next = pending
            setPending(null)
            actions.discardDraft()
            next.run()
          }}
          returnFocusRef={discardReturn}
          warning={pending.warning}
        />
      )}
    </div>
  )
}

interface GuideRowProps {
  campaignId: string
  guide: GmGuideSummary
  selected: boolean
  first: boolean
  last: boolean
  busy: boolean
  folders: GuideFolder[]
  folderId: string | null
  onRead: () => void
  onEdit: () => void
  onMove: (delta: -1 | 1) => void
  onToggleActive: (enabled: boolean) => void
  onChangeFolder: (folderId: string | null) => void
}

// Texto integral lido direto na lista (carregado sob demanda, somente leitura; editar abre o editor).
type ReadState = { status: 'idle' } | { status: 'loading' } | { status: 'ready'; content: string } | { status: 'error'; message: string }

function GuideRow({ campaignId, guide, selected, first, last, busy, folders, folderId, onRead, onEdit, onMove, onToggleActive, onChangeFolder }: GuideRowProps) {
  const status = statusOf(guide)
  const [expanded, setExpanded] = useState(false)
  const [read, setRead] = useState<ReadState>({ status: 'idle' })
  const contentId = useId()

  async function toggleExpanded() {
    const next = !expanded
    setExpanded(next)
    if (!next || read.status === 'ready' || read.status === 'loading') return
    setRead({ status: 'loading' })
    const result = await getGmGuide(campaignId, guide.id)
    setRead(result.ok ? { status: 'ready', content: result.value.content } : { status: 'error', message: result.message })
  }

  return (
    <li className={`gm-row${selected ? ' is-selected' : ''}${status === 'archived' ? ' is-archived' : ''}${expanded ? ' is-expanded' : ''}`}>
      <button
        type="button"
        className="gm-row-open"
        onClick={onEdit}
        aria-current={selected ? 'true' : undefined}
        aria-label={`${guide.title}. ${STATUS_LABEL[status]}. Versão ${guide.version}. ${formatCharacters(guide.contentCharacters)} caracteres.`}
      >
        <span className="gm-row-title">{guide.title}</span>
        <span className="gm-row-meta">
          <span className={`gm-status is-${status}`}>{STATUS_LABEL[status]}</span>
          <span>v{guide.version}</span>
          <span>{formatCharacters(guide.contentCharacters)} caracteres</span>
        </span>
      </button>
      <div className="gm-row-tools">
        <button
          type="button"
          className="btn btn-ghost btn-small"
          aria-expanded={expanded}
          aria-controls={contentId}
          aria-label={`${expanded ? 'Recolher' : 'Expandir'} prévia de ${guide.title}`}
          onClick={() => void toggleExpanded()}
        >
          {expanded ? 'Recolher' : 'Expandir'}
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={onRead} aria-label={`Ler integral ${guide.title}`}>
          Ler integral
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={onEdit} aria-label={`Editar ${guide.title}`}>
          Editar
        </button>
        {folders.length > 0 && (
          <select
            className="gm-folder-select"
            value={folderId ?? ''}
            onChange={(event) => onChangeFolder(event.target.value === '' ? null : event.target.value)}
            disabled={busy}
            aria-label={`Pasta de ${guide.title}`}
          >
            <option value="">Raiz</option>
            {folders.map((folder) => (
              <option key={folder.id} value={folder.id}>
                {folder.name}
              </option>
            ))}
          </select>
        )}
        <button type="button" className="icon-btn" onClick={() => onMove(-1)} disabled={first || busy} aria-label={`Subir prioridade de ${guide.title}`}>
          ↑
        </button>
        <button type="button" className="icon-btn" onClick={() => onMove(1)} disabled={last || busy} aria-label={`Descer prioridade de ${guide.title}`}>
          ↓
        </button>
        <label className="gm-switch">
          <input
            type="checkbox"
            checked={guide.enabled}
            disabled={busy || guide.archived}
            onChange={(event) => onToggleActive(event.target.checked)}
            aria-label={`Ativar ${guide.title} no conjunto`}
          />
          <span>{guide.enabled ? 'Ativo' : 'Inativo'}</span>
        </label>
      </div>
      {expanded && (
        <div id={contentId} className="gm-row-content" role="region" aria-label={`Texto de ${guide.title}`}>
          {read.status === 'loading' && <p className="hint" role="status">Carregando o texto...</p>}
          {read.status === 'error' && (
            <p className="form-error" role="alert">
              {read.message}
            </p>
          )}
          {read.status === 'ready' && (
            <>
              <pre className="gm-row-text is-clamped">{read.content}</pre>
              <p className="hint">Prévia do texto salvo. Para ler tudo, use Ler integral.</p>
            </>
          )}
        </div>
      )}
    </li>
  )
}

interface CreateGuideFormProps {
  busy: boolean
  onCancel: () => void
  onCreate: (input: { title: string; description: string; content: string; tags: string[]; enabled: boolean }) => void | Promise<void>
}

function CreateGuideForm({ busy, onCancel, onCreate }: CreateGuideFormProps) {
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [enabled, setEnabled] = useState(true)
  const baseId = useId()
  return (
    <form
      className="gm-create"
      aria-label="Novo guia"
      onSubmit={(event) => {
        event.preventDefault()
        void onCreate({ title: title.trim(), description: '', content, tags: [], enabled })
      }}
    >
      <h4>Novo guia</h4>
      <div className="field">
        <label htmlFor={`${baseId}-title`}>Título</label>
        <input id={`${baseId}-title`} type="text" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={400} />
      </div>
      <div className="field">
        <label htmlFor={`${baseId}-content`}>Conteúdo integral</label>
        <textarea
          id={`${baseId}-content`}
          className="gm-textarea"
          rows={18}
          value={content}
          onChange={(event) => setContent(event.target.value)}
          spellCheck={false}
        />
        <div className="field-meta">
          <span>{formatCharacters(Array.from(content).length)} caracteres</span>
        </div>
      </div>
      <label className="gm-check">
        <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
        Ativo ao criar
      </label>
      <div className="form-actions">
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>
          Cancelar
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy || title.trim().length === 0 || content.trim().length === 0}>
          Criar guia
        </button>
      </div>
    </form>
  )
}
