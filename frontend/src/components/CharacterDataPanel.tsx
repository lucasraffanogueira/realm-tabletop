import { useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from 'react'
import {
  createCharacterDataFolder,
  deleteCharacterDataFolder,
  saveCharacterDataOrder,
  updateCharacterDataFolder,
  updateCharacterDataSection,
  type CharacterDataFolder,
  type CharacterDataSection,
} from '../api/characterDataApi'
import { useCharacterDataSections } from '../hooks/useCharacterDataSections'
import {
  buildLayout,
  countSections,
  filterLayout,
  layoutToOrder,
  locateSection,
  moveFolderBefore,
  moveSection,
  shiftFolder,
  shiftSection,
  type FolderNode,
  type Layout,
} from '../utils/characterDataTree'
import { formatDateTime, shortId } from '../utils/format'
import { CharacterDataForm, type SectionSavedMode } from './CharacterDataForm'
import { AssistantDialog } from './AssistantDialog'
import { DeleteSectionDialog } from './DeleteSectionDialog'
import { RichText } from './RichText'

export type NotesCampaign = { kind: 'real'; id: string; name: string } | { kind: 'example'; name: string }

// Formulário aberto na aba: nova seção (solta ou dentro de uma pasta), ou edição de uma seção existente.
export type SectionFormState = { mode: 'create'; folderId?: string | null } | { mode: 'edit'; section: CharacterDataSection }

interface CharacterDataPanelProps {
  campaign: NotesCampaign
  form: SectionFormState | null
  onOpenCreate: (folderId?: string | null) => void
  onOpenEdit: (section: CharacterDataSection) => void
  // Pedido de fechar o formulário pelo usuário (Cancelar): a janela pode pedir confirmação antes.
  onRequestCloseForm: () => void
  // Fechamento direto, depois de salvar.
  onCloseForm: () => void
  onUnsavedChange: (dirty: boolean) => void
  onBusyChange: (busy: boolean) => void
  onNestedOpenChange: (open: boolean) => void
}

function Icon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
const PENCIL = 'M4 20l1-4L16 5l3 3L8 19l-4 1zM14 7l3 3'
const TRASH = 'M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3'
const UP = 'M6 15l6-6 6 6'
const DOWN = 'M6 9l6 6 6-6'
const CHEVRON_RIGHT = 'M9 6l6 6-6 6'

// Estado de recolhimento por campanha, só na tela (localStorage): não é dado da campanha.
function readCollapsed(campaignId: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(`realm.cd.collapsed.${campaignId}`)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [])
  } catch {
    return new Set()
  }
}
function writeCollapsed(campaignId: string, value: Set<string>) {
  try {
    window.localStorage.setItem(`realm.cd.collapsed.${campaignId}`, JSON.stringify([...value]))
  } catch {
    /* sem armazenamento: o recolhimento vale só nesta sessão */
  }
}

type DragItem = { type: 'section' | 'folder'; id: string }

export function CharacterDataPanel(props: CharacterDataPanelProps) {
  const { campaign, form, onOpenCreate, onOpenEdit, onRequestCloseForm, onCloseForm, onUnsavedChange, onBusyChange, onNestedOpenChange } = props
  const realId = campaign.kind === 'real' ? campaign.id : null
  const { status, sections, folders, message, reload } = useCharacterDataSections(realId)
  const [highlightId, setHighlightId] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<CharacterDataSection | null>(null)
  const [folderDelete, setFolderDelete] = useState<{ node: FolderNode; mode: 'keep' | 'delete' } | null>(null)
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<Set<string>>(() => (realId ? readCollapsed(realId) : new Set()))
  const [newFolderOpen, setNewFolderOpen] = useState(false)
  const [newFolderTitle, setNewFolderTitle] = useState('')
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null)
  const [working, setWorking] = useState(false)
  const [assistantOpen, setAssistantOpen] = useState(false)
  const assistantReturnRef = useRef<HTMLElement | null>(null)
  const [drag, setDrag] = useState<DragItem | null>(null)
  const newButtonRef = useRef<HTMLButtonElement>(null)
  const deleteOpenerRef = useRef<HTMLElement | null>(null)
  const formOpen = form !== null
  const wasFormOpen = useRef(formOpen)

  const layout = useMemo(() => buildLayout(folders, sections), [folders, sections])
  const searching = query.trim() !== ''
  const visible = useMemo(() => filterLayout(layout, query), [layout, query])
  const locked = formOpen || deleteTarget !== null || working

  // Ao fechar o formulário (salvar, Cancelar, ESC ou X), o foco volta ao botão "+ Nova seção".
  useEffect(() => {
    if (wasFormOpen.current && !formOpen) newButtonRef.current?.focus()
    wasFormOpen.current = formOpen
  }, [formOpen])

  // Informa a janela de Campaign Notes que há uma confirmação aberta (ESC e Tab passam a ser dela).
  useEffect(() => {
    onNestedOpenChange(deleteTarget !== null || assistantOpen)
  }, [deleteTarget, assistantOpen, onNestedOpenChange])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 4000)
    return () => window.clearTimeout(timer)
  }, [notice])

  if (campaign.kind === 'example') {
    return (
      <div className="cd-panel">
        <div className="cd-toolbar">
          <p className="cd-intro">Seções de Character Data desta campanha de exemplo.</p>
          <button type="button" className="btn btn-primary" disabled title="Campanhas de exemplo não gravam dados">
            + Nova seção
          </button>
        </div>
        <section className="placeholder">
          <span className="placeholder-mark" aria-hidden="true" />
          <h3>Campanha de exemplo</h3>
          <p>
            Campanhas de exemplo são apenas para visualização e não gravam dados. Para criar seções de Character Data,
            use uma campanha real.
          </p>
          <span className="badge">Exemplo</span>
        </section>
      </div>
    )
  }

  const campaignId = campaign.id

  function toggleCollapsed(key: string) {
    const next = new Set(collapsed)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    setCollapsed(next)
    writeCollapsed(campaignId, next)
  }

  function handleSaved(section: CharacterDataSection, mode: SectionSavedMode) {
    setHighlightId(section.id)
    setNotice({ text: mode === 'edit' ? 'Seção atualizada com sucesso.' : 'Seção criada com sucesso.' })
    onCloseForm()
    reload()
  }

  function openDelete(section: CharacterDataSection) {
    deleteOpenerRef.current = document.activeElement as HTMLElement | null
    setDeleteTarget(section)
  }

  function handleDeleted() {
    setHighlightId(null)
    deleteOpenerRef.current = newButtonRef.current
    setDeleteTarget(null)
    setNotice({ text: 'Seção excluída.' })
    reload()
  }

  // Executa uma operação de escrita: bloqueia a tela durante o envio, mostra o resultado e recarrega do servidor.
  async function run(work: () => Promise<{ ok: boolean; message?: string }>, success: string) {
    setWorking(true)
    onBusyChange(true)
    const result = await work()
    setWorking(false)
    onBusyChange(false)
    setNotice(result.ok ? { text: success } : { text: result.message ?? 'Não foi possível concluir a operação. Nada foi alterado.', error: true })
    reload()
  }

  function applyLayout(next: Layout, success: string) {
    if (next === layout || searching) return
    void run(() => saveCharacterDataOrder(campaignId, layoutToOrder(next)), success)
  }

  function createFolder(event: FormEvent) {
    event.preventDefault()
    const title = newFolderTitle.trim()
    if (title === '') return
    setNewFolderTitle('')
    setNewFolderOpen(false)
    void run(() => createCharacterDataFolder(campaignId, title), 'Pasta criada.')
  }

  function submitRename(event: FormEvent, folder: CharacterDataFolder) {
    event.preventDefault()
    const title = renaming?.title.trim() ?? ''
    setRenaming(null)
    if (title === '' || title === folder.title) return
    void run(() => updateCharacterDataFolder(campaignId, folder.id, { version: folder.version, title }), 'Pasta renomeada.')
  }

  function toggleFolder(folder: CharacterDataFolder) {
    void run(
      () => updateCharacterDataFolder(campaignId, folder.id, { version: folder.version, enabled: !folder.enabled }),
      folder.enabled ? 'Pasta desativada: fica guardada, mas fora do contexto do narrador.' : 'Pasta ativada.',
    )
  }

  function toggleSection(section: CharacterDataSection) {
    void run(
      () => updateCharacterDataSection(campaignId, section.id, { version: section.version, enabled: !section.enabled }),
      section.enabled ? 'Seção desativada: fica guardada, mas fora do contexto do narrador.' : 'Seção ativada.',
    )
  }

  function confirmFolderDelete() {
    if (!folderDelete) return
    const { node, mode } = folderDelete
    setFolderDelete(null)
    void run(() => deleteCharacterDataFolder(campaignId, node.folder.id, mode), mode === 'delete' ? 'Pasta e seções excluídas.' : 'Pasta excluída; as seções ficaram soltas.')
  }

  // ---- arrastar e soltar (as mesmas operações dos botões e do seletor "Pasta") ----
  function onDragStart(event: DragEvent, item: DragItem) {
    if (locked || searching) {
      event.preventDefault()
      return
    }
    event.stopPropagation()
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', item.id)
    setDrag(item)
  }
  const allowDrop = (event: DragEvent) => {
    if (drag) event.preventDefault()
  }
  function dropOnSection(event: DragEvent, target: CharacterDataSection) {
    event.preventDefault()
    event.stopPropagation()
    if (!drag || drag.type !== 'section' || drag.id === target.id) return setDrag(null)
    const group = locateSection(layout, target.id)
    if (!group) return setDrag(null)
    const withoutDragged = group.list.filter((item) => item.id !== drag.id)
    applyLayout(moveSection(layout, drag.id, group.folderId, withoutDragged.findIndex((item) => item.id === target.id)), 'Seção reposicionada.')
    setDrag(null)
  }
  function dropOnFolder(event: DragEvent, node: FolderNode) {
    event.preventDefault()
    event.stopPropagation()
    if (!drag) return
    if (drag.type === 'section') applyLayout(moveSection(layout, drag.id, node.folder.id, node.sections.length), 'Seção movida para a pasta.')
    else applyLayout(moveFolderBefore(layout, drag.id, node.folder.id), 'Pasta reposicionada.')
    setDrag(null)
  }
  function dropOnLoose(event: DragEvent) {
    event.preventDefault()
    if (drag?.type === 'section') applyLayout(moveSection(layout, drag.id, null, layout.loose.length), 'Seção movida para fora da pasta.')
    else if (drag?.type === 'folder') applyLayout(moveFolderBefore(layout, drag.id, null), 'Pasta reposicionada.')
    setDrag(null)
  }

  // Funções de renderização (não componentes): o React mantém os elementos entre renderizações, sem remontar durante o arrasto.
  function renderSection(section: CharacterDataSection, group: CharacterDataSection[], index: number) {
    const inheritedOff = section.folderEnabled === false
    const open = !collapsed.has(`s:${section.id}`)
    return (
      <li
        key={section.id}
        className={`cd-item${section.enabled ? '' : ' is-disabled'}${inheritedOff ? ' is-folder-off' : ''}${section.id === highlightId ? ' is-new' : ''}${drag?.id === section.id ? ' is-dragging' : ''}`}
        draggable={!locked && !searching}
        onDragStart={(event) => onDragStart(event, { type: 'section', id: section.id })}
        onDragEnd={() => setDrag(null)}
        onDragOver={allowDrop}
        onDrop={(event) => dropOnSection(event, section)}
      >
        <header className="cd-item-head">
          <div className="cd-heading">
            <button type="button" className="cd-fold" aria-expanded={open} aria-label={`${open ? 'Recolher' : 'Expandir'} seção ${section.title}`} onClick={() => toggleCollapsed(`s:${section.id}`)}>
              <span className={`cd-chevron${open ? ' is-open' : ''}`}>
                <Icon d={CHEVRON_RIGHT} />
              </span>
            </button>
            <h4 className="cd-title">{section.title}</h4>
            <span className="cd-code">Código {shortId(section.id)}</span>
          </div>
          <div className="cd-meta">
            <span className={`cd-state ${section.enabled && !inheritedOff ? 'is-on' : 'is-off'}`}>
              {section.enabled ? (inheritedOff ? 'Ativa (pasta desligada)' : 'Ativa') : 'Inativa'}
            </span>
            <span className="cd-order">Ordem {section.sortOrder}</span>
            <div className="cd-actions">
              <button type="button" className="cd-edit" aria-label={`Subir seção ${section.title}`} title="Subir" disabled={locked || searching || index === 0} onClick={() => applyLayout(shiftSection(layout, section.id, -1), 'Seção reposicionada.')}>
                <Icon d={UP} />
              </button>
              <button type="button" className="cd-edit" aria-label={`Descer seção ${section.title}`} title="Descer" disabled={locked || searching || index === group.length - 1} onClick={() => applyLayout(shiftSection(layout, section.id, 1), 'Seção reposicionada.')}>
                <Icon d={DOWN} />
              </button>
              <button type="button" className="cd-toggle" aria-pressed={section.enabled} aria-label={`${section.enabled ? 'Desativar' : 'Ativar'} seção ${section.title}`} disabled={locked} onClick={() => toggleSection(section)}>
                {section.enabled ? 'Desativar' : 'Ativar'}
              </button>
              <button type="button" className="cd-edit" aria-label={`Editar seção ${section.title}, ordem ${section.sortOrder}, código ${shortId(section.id)}`} title="Editar seção" onClick={() => onOpenEdit(section)} disabled={locked}>
                <Icon d={PENCIL} />
              </button>
              <button type="button" className="cd-delete" aria-label={`Excluir seção ${section.title}, ordem ${section.sortOrder}, código ${shortId(section.id)}`} title="Excluir seção" onClick={() => openDelete(section)} disabled={locked}>
                <Icon d={TRASH} />
              </button>
            </div>
          </div>
        </header>
        <div className="cd-subline">
          <p className="cd-date">Criada em {formatDateTime(section.createdAt)}</p>
          {layout.folders.length > 0 && (
            <label className="cd-move">
              <span>Pasta</span>
              <select
                aria-label={`Mover seção ${section.title} para`}
                value={section.folderId ?? ''}
                disabled={locked || searching}
                onChange={(event) => {
                  const target = event.target.value === '' ? null : event.target.value
                  const targetNode = target === null ? null : layout.folders.find((node) => node.folder.id === target)
                  applyLayout(moveSection(layout, section.id, target, target === null ? layout.loose.length : (targetNode?.sections.length ?? 0)), target === null ? 'Seção tirada da pasta.' : 'Seção movida para a pasta.')
                }}
              >
                <option value="">Sem pasta</option>
                {layout.folders.map((node) => (
                  <option key={node.folder.id} value={node.folder.id}>
                    {node.folder.title}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {open && (section.content.length > 0 ? <RichText source={section.content} className="cd-content" /> : <p className="cd-no-content">Sem conteúdo.</p>)}
      </li>
    )
  }

  function renderFolder(node: FolderNode, index: number) {
    const { folder } = node
    const full = layout.folders.find((item) => item.folder.id === folder.id) ?? node
    const open = searching || !collapsed.has(`f:${folder.id}`)
    const total = full.sections.length
    return (
      <li key={folder.id} className={`cd-folder${folder.enabled ? '' : ' is-disabled'}${drag?.id === folder.id ? ' is-dragging' : ''}`} onDragOver={allowDrop} onDrop={(event) => dropOnFolder(event, node)}>
        <header className="cd-folder-head" draggable={!locked && !searching} onDragStart={(event) => onDragStart(event, { type: 'folder', id: folder.id })} onDragEnd={() => setDrag(null)}>
          <button type="button" className="cd-fold" aria-expanded={open} aria-label={`${open ? 'Recolher' : 'Expandir'} pasta ${folder.title}`} onClick={() => toggleCollapsed(`f:${folder.id}`)}>
            <span className={`cd-chevron${open ? ' is-open' : ''}`}>
              <Icon d={CHEVRON_RIGHT} />
            </span>
          </button>
          {renaming?.id === folder.id ? (
            <form className="cd-rename" onSubmit={(event) => submitRename(event, folder)}>
              <input aria-label="Novo nome da pasta" autoFocus value={renaming.title} onChange={(event) => setRenaming({ id: folder.id, title: event.target.value })} onKeyDown={(event) => event.key === 'Escape' && (event.stopPropagation(), setRenaming(null))} />
              <button type="submit" className="btn btn-primary btn-small">
                Salvar
              </button>
              <button type="button" className="btn btn-ghost btn-small" onClick={() => setRenaming(null)}>
                Cancelar
              </button>
            </form>
          ) : (
            <h3 className="cd-folder-title">{folder.title}</h3>
          )}
          <span className="badge">
            {total} {total === 1 ? 'seção' : 'seções'}
          </span>
          <span className={`cd-state ${folder.enabled ? 'is-on' : 'is-off'}`}>{folder.enabled ? 'Ativa' : 'Inativa'}</span>
          <div className="cd-actions">
            <button type="button" className="cd-edit" aria-label={`Subir pasta ${folder.title}`} title="Subir pasta" disabled={locked || searching || index === 0} onClick={() => applyLayout(shiftFolder(layout, folder.id, -1), 'Pasta reposicionada.')}>
              <Icon d={UP} />
            </button>
            <button type="button" className="cd-edit" aria-label={`Descer pasta ${folder.title}`} title="Descer pasta" disabled={locked || searching || index === layout.folders.length - 1} onClick={() => applyLayout(shiftFolder(layout, folder.id, 1), 'Pasta reposicionada.')}>
              <Icon d={DOWN} />
            </button>
            <button type="button" className="cd-toggle" aria-pressed={folder.enabled} aria-label={`${folder.enabled ? 'Desativar' : 'Ativar'} pasta ${folder.title}`} disabled={locked} onClick={() => toggleFolder(folder)}>
              {folder.enabled ? 'Desativar' : 'Ativar'}
            </button>
            <button type="button" className="btn btn-ghost btn-small" aria-label={`Nova seção na pasta ${folder.title}`} disabled={locked} onClick={() => onOpenCreate(folder.id)}>
              + Seção
            </button>
            <button type="button" className="cd-edit" aria-label={`Renomear pasta ${folder.title}`} title="Renomear pasta" disabled={locked} onClick={() => setRenaming({ id: folder.id, title: folder.title })}>
              <Icon d={PENCIL} />
            </button>
            <button type="button" className="cd-delete" aria-label={`Excluir pasta ${folder.title}`} title="Excluir pasta" disabled={locked} onClick={() => setFolderDelete({ node: full, mode: 'keep' })}>
              <Icon d={TRASH} />
            </button>
          </div>
        </header>
        {folderDelete?.node.folder.id === folder.id && (
          <div className="cd-confirm" role="group" aria-label={`Confirmar exclusão da pasta ${folder.title}`}>
            <p>
              Excluir a pasta <strong>{folder.title}</strong>? Ela tem {folderDelete.node.sections.length} {folderDelete.node.sections.length === 1 ? 'seção' : 'seções'}.
            </p>
            <label>
              <input type="radio" name={`del-${folder.id}`} checked={folderDelete.mode === 'keep'} onChange={() => setFolderDelete({ node: folderDelete.node, mode: 'keep' })} /> Manter as seções (ficam soltas)
            </label>
            <label>
              <input type="radio" name={`del-${folder.id}`} checked={folderDelete.mode === 'delete'} onChange={() => setFolderDelete({ node: folderDelete.node, mode: 'delete' })} /> Excluir também as {folderDelete.node.sections.length} seções (não pode ser desfeito)
            </label>
            <div className="form-actions">
              <button type="button" className="btn" onClick={() => setFolderDelete(null)}>
                Cancelar
              </button>
              <button type="button" className="btn btn-danger" onClick={confirmFolderDelete}>
                {folderDelete.mode === 'delete' ? 'Excluir pasta e seções' : 'Excluir pasta'}
              </button>
            </div>
          </div>
        )}
        {open && (
          <ol className="cd-list cd-folder-body">
            {node.sections.length === 0 && <li className="cd-empty-folder hint">Pasta vazia. Arraste uma seção para cá ou use “+ Seção”.</li>}
            {node.sections.map((section, i) => renderSection(section, node.sections, i))}
          </ol>
        )}
      </li>
    )
  }

  // Props comuns aos dois modos do formulário (criação e edição).
  const sharedFormProps = { campaignId, onRequestClose: onRequestCloseForm, onSaved: handleSaved, onUnsavedChange, onBusyChange }
  const hasAnything = layout.folders.length > 0 || layout.loose.length > 0
  const shown = countSections(visible)

  return (
    <div className="cd-panel">
      <div className="cd-toolbar">
        <p className="cd-intro">Pastas e seções desta campanha. Desativar não apaga: o conteúdo fica guardado, só sai do contexto do narrador.</p>
        <div className="cd-toolbar-actions">
          <button
            type="button"
            className="btn"
            disabled={formOpen || working}
            aria-haspopup="dialog"
            onClick={() => {
              assistantReturnRef.current = document.activeElement as HTMLElement | null
              setAssistantOpen(true)
            }}
          >
            Assistente de IA
          </button>
          <button type="button" className="btn" onClick={() => setNewFolderOpen((value) => !value)} disabled={formOpen} aria-expanded={newFolderOpen}>
            + Nova pasta
          </button>
          <button ref={newButtonRef} type="button" className="btn btn-primary" onClick={() => onOpenCreate()} disabled={formOpen}>
            + Nova seção
          </button>
        </div>
      </div>

      {newFolderOpen && !formOpen && (
        <form className="cd-newfolder" onSubmit={createFolder}>
          <label>
            <span>Nome da pasta</span>
            <input autoFocus value={newFolderTitle} maxLength={300} onChange={(event) => setNewFolderTitle(event.target.value)} />
          </label>
          <button type="submit" className="btn btn-primary btn-small" disabled={newFolderTitle.trim() === '' || working}>
            Criar pasta
          </button>
          <button type="button" className="btn btn-ghost btn-small" onClick={() => setNewFolderOpen(false)}>
            Cancelar
          </button>
        </form>
      )}

      {hasAnything && !formOpen && (
        <div className="cd-search">
          <input type="search" aria-label="Buscar na Character Data" placeholder="Buscar por título ou conteúdo" value={query} onChange={(event) => setQuery(event.target.value)} />
          {searching && (
            <span className="hint" role="status">
              {shown} {shown === 1 ? 'seção encontrada' : 'seções encontradas'}. Reordenar fica desligado durante a busca.
            </span>
          )}
        </div>
      )}

      {notice && (
        <p className={notice.error ? 'form-error' : 'hint notice'} role={notice.error ? 'alert' : 'status'}>
          {notice.text}
        </p>
      )}

      {form ? (
        form.mode === 'edit' ? (
          <CharacterDataForm key={`${campaignId}:edit:${form.section.id}`} {...sharedFormProps} mode="edit" section={form.section} />
        ) : (
          <CharacterDataForm key={`${campaignId}:create:${form.folderId ?? ''}`} {...sharedFormProps} mode="create" folderId={form.folderId ?? null} />
        )
      ) : status === 'loading' ? (
        <p className="hint" role="status">
          Carregando seções...
        </p>
      ) : status === 'error' ? (
        <div className="list-state" role="alert">
          <p className="form-error">{message}</p>
          <button type="button" className="btn btn-ghost btn-small" onClick={reload}>
            Tentar novamente
          </button>
        </div>
      ) : !hasAnything ? (
        <section className="placeholder">
          <span className="placeholder-mark" aria-hidden="true" />
          <h3>Nenhuma seção ainda</h3>
          <p>
            Esta campanha ainda não tem seções de Character Data. Crie as que fizerem sentido para ela, com os nomes e
            conteúdos que você quiser.
          </p>
          <span className="badge">Vazio</span>
        </section>
      ) : searching && visible.folders.length === 0 && visible.loose.length === 0 ? (
        <p className="hint" role="status">
          Nada encontrado para “{query.trim()}”.
        </p>
      ) : (
        <>
          {visible.folders.length > 0 && <ul className="cd-folders">{visible.folders.map((node, index) => renderFolder(node, index))}</ul>}
          {(visible.loose.length > 0 || (layout.folders.length > 0 && !searching)) && (
            <section className="cd-loose" onDragOver={allowDrop} onDrop={dropOnLoose} aria-label="Seções sem pasta">
              {layout.folders.length > 0 && <h3 className="cd-loose-title">Sem pasta</h3>}
              <ol className="cd-list">
                {visible.loose.length === 0 && <li className="cd-empty-folder hint">Nenhuma seção solta. Arraste uma seção para cá para tirá-la da pasta.</li>}
                {visible.loose.map((section, i) => renderSection(section, visible.loose, i))}
              </ol>
            </section>
          )}
        </>
      )}

      {assistantOpen && (
        <AssistantDialog
          campaignId={campaignId}
          kind="character-data"
          returnFocusRef={assistantReturnRef}
          onClose={() => setAssistantOpen(false)}
          onApplied={() => {
            setNotice({ text: 'Plano do assistente aplicado.' })
            reload()
          }}
        />
      )}

      {deleteTarget && (
        <DeleteSectionDialog campaignId={campaignId} section={deleteTarget} onClose={() => setDeleteTarget(null)} onDeleted={handleDeleted} onBusyChange={onBusyChange} returnFocusRef={deleteOpenerRef} />
      )}
    </div>
  )
}
