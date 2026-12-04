import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { NOTES_TABS } from '../data/notesTabs'
import { CampaignSummaryPanel } from './CampaignSummaryPanel'
import { GmGuidesPanel } from './GmGuidesPanel'
import { NpcCardsPanel } from './NpcCardsPanel'
import { CharacterSheetPanel } from './CharacterSheetPanel'
import { SHEET_WARNING } from '../utils/characterSheetState'
import { CharacterDataPanel, type NotesCampaign, type SectionFormState } from './CharacterDataPanel'
import { DiscardChangesDialog } from './DiscardChangesDialog'

export type { NotesCampaign }

interface CampaignNotesDialogProps {
  campaign: NotesCampaign
  onClose: () => void
  returnFocusRef: RefObject<HTMLElement | null>
}

// Formulário aberto, com a campanha a que pertence. Ele só vale enquanto a campanha for a mesma.
interface OpenForm {
  campaignId: string
  state: SectionFormState
}

// Avisos da confirmação de descarte, conforme o que tem alterações não salvas.
const FORM_WARNING = 'Você tem alterações não salvas nesta seção. Se continuar, elas serão perdidas.'
const SUMMARY_WARNING = 'Você tem alterações não salvas no resumo. Se continuar, elas serão perdidas.'
const GUIDE_WARNING = 'Você tem alterações não salvas em um GM Guide. Se continuar, elas serão perdidas.'
const NPC_WARNING = 'Você tem alterações não salvas em uma NPC Card. Se continuar, elas serão perdidas.'

// Confirmação pendente de descarte, com a campanha em que foi pedida.
interface PendingDiscard {
  campaignId: string | null
  run: () => void
  warning: string
}

export function CampaignNotesDialog({ campaign, onClose, returnFocusRef }: CampaignNotesDialogProps) {
  const [activeIndex, setActiveIndex] = useState(0)
  const [openForm, setOpenForm] = useState<OpenForm | null>(null)
  const [formDirty, setFormDirty] = useState(false)
  // Ação que descartaria o formulário (Cancelar, ESC, X ou troca de aba), aguardando a confirmação do usuário.
  const [discardPending, setDiscardPending] = useState<PendingDiscard | null>(null)
  const [busy, setBusy] = useState(false)
  const [panelNestedOpen, setPanelNestedOpen] = useState(false)
  // Há alterações não salvas no resumo (aba Campaign Summary). Informado pelo próprio painel.
  const [summaryDirty, setSummaryDirty] = useState(false)
  // Há alterações não salvas no guia aberto (aba GM Guides). Informado pelo próprio painel.
  // Há alterações não salvas no guia aberto (aba GM Guides). A guarda de fechamento lê esta referência, que é
  // atualizada no mesmo instante em que o painel informa a mudança: não depende do momento de um efeito.
  const guideDirtyRef = useRef(false)
  function reportGuideDirty(dirty: boolean) {
    guideDirtyRef.current = dirty
  }
  // Há alterações não salvas numa NPC Card (aba NPC Cards). Mesmo mecanismo da aba GM Guides.
  const npcDirtyRef = useRef(false)
  function reportNpcDirty(dirty: boolean) {
    npcDirtyRef.current = dirty
  }
  // Há alterações não salvas na Character Sheet (COMANDO 075). Mesmo mecanismo das NPC Cards.
  const sheetDirtyRef = useRef(false)
  function reportSheetDirty(dirty: boolean) {
    sheetDirtyRef.current = dirty
  }
  const dialogRef = useRef<HTMLDivElement>(null)
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const discardReturnRef = useRef<HTMLElement | null>(null)
  const baseId = useId()
  const titleId = `${baseId}-title`
  const panelId = `${baseId}-panel`
  const activeTab = NOTES_TABS[activeIndex]

  const campaignId = campaign.kind === 'real' ? campaign.id : null
  // Se a campanha mudar, o formulário e a confirmação pendentes da campanha anterior deixam de valer.
  const form = openForm !== null && openForm.campaignId === campaignId ? openForm.state : null
  const pendingDiscard = discardPending !== null && discardPending.campaignId === campaignId ? discardPending : null
  const nestedOpen = panelNestedOpen || pendingDiscard !== null

  function openFormWith(state: SectionFormState) {
    if (campaignId === null) return
    setFormDirty(false)
    setOpenForm({ campaignId, state })
  }

  function closeForm() {
    setOpenForm(null)
    setFormDirty(false)
  }

  // Toda ação que descartaria alterações (formulário de seção ou resumo) passa por aqui. Com alterações não salvas, pede confirmação antes.
  function guardDiscard(action: () => void) {
    const formChanged = form !== null && formDirty
    if (!formChanged && !summaryDirty && !guideDirtyRef.current && !npcDirtyRef.current && !sheetDirtyRef.current) {
      action()
      return
    }
    discardReturnRef.current = document.activeElement as HTMLElement | null
    const warning = formChanged
      ? FORM_WARNING
      : summaryDirty
        ? SUMMARY_WARNING
        : npcDirtyRef.current
          ? NPC_WARNING
          : sheetDirtyRef.current
            ? SHEET_WARNING
            : GUIDE_WARNING
    setDiscardPending({ campaignId, run: action, warning })
  }

  function requestCloseForm() {
    guardDiscard(closeForm)
  }

  // X e ESC: com o formulário aberto, fecham só o formulário (com confirmação, se houver alterações).
  // Caso contrário, fecham a janela. Durante uma gravação ou uma confirmação, nada é fechado.
  function handleCloseRequest() {
    if (busy || nestedOpen) return
    if (form !== null) {
      requestCloseForm()
      return
    }
    guardDiscard(onClose)
  }

  // Valores atuais para o atalho ESC, sem reinscrever o ouvinte a cada renderização.
  const closeRequestRef = useRef(handleCloseRequest)
  useEffect(() => {
    closeRequestRef.current = handleCloseRequest
  })

  // Ao abrir, o foco vai para o diálogo; ao fechar, volta ao botão que o abriu.
  useEffect(() => {
    dialogRef.current?.focus()
  }, [])

  useEffect(() => {
    const target = returnFocusRef
    return () => {
      target.current?.focus()
    }
  }, [returnFocusRef])

  useEffect(() => {
    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      closeRequestRef.current()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  function selectTab(index: number) {
    if (busy || index === activeIndex) return
    guardDiscard(() => {
      closeForm()
      setActiveIndex(index)
    })
  }

  // Mantém o Tab dentro do diálogo enquanto ele estiver aberto.
  function handleDialogKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    // Com uma confirmação aberta, o Tab é controlado por ela.
    if (nestedOpen) return
    if (event.key !== 'Tab' || !dialogRef.current) return

    const focusable = Array.from(
      dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), textarea:not([disabled])'),
    ).filter((el) => el.tabIndex >= 0)
    if (focusable.length === 0) return

    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    const active = document.activeElement

    if (event.shiftKey && (active === first || active === dialogRef.current)) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && active === last) {
      event.preventDefault()
      first.focus()
    }
  }

  // Navegação por teclado nas abas: setas, Home e End.
  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number
    if (event.key === 'ArrowRight') next = (index + 1) % NOTES_TABS.length
    else if (event.key === 'ArrowLeft') next = (index - 1 + NOTES_TABS.length) % NOTES_TABS.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = NOTES_TABS.length - 1
    else return

    event.preventDefault()
    selectTab(next)
    tabRefs.current[next]?.focus()
  }

  return (
    <div className="modal-backdrop">
      <div
        ref={dialogRef}
        className={`notes-dialog${activeTab.id === 'guides' || activeTab.id === 'npcs' || activeTab.id === 'sheet' ? ' is-wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={handleDialogKeyDown}
      >
        <header className="notes-header">
          <div>
            <h2 id={titleId} className="notes-title">
              Notas da campanha
            </h2>
            <p className="notes-campaign">
              {campaign.name}
              {campaign.kind === 'example' && <span className="tag notes-tag">Exemplo</span>}
            </p>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={handleCloseRequest}
            disabled={busy}
            aria-label="Fechar notas da campanha"
          >
            ×
          </button>
        </header>

        <div className="notes-tabs" role="tablist" aria-label="Seções das notas da campanha">
          {NOTES_TABS.map((tab, index) => {
            const selected = index === activeIndex
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabRefs.current[index] = el
                }}
                id={`${baseId}-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={panelId}
                tabIndex={selected ? 0 : -1}
                className={`notes-tab${selected ? ' is-active' : ''}`}
                onClick={() => selectTab(index)}
                onKeyDown={(event) => handleTabKeyDown(event, index)}
              >
                {tab.label}
              </button>
            )
          })}
        </div>

        <div
          id={panelId}
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-${activeTab.id}`}
          tabIndex={0}
          className="notes-panel"
        >
          {activeTab.id === 'data' ? (
            <CharacterDataPanel
              campaign={campaign}
              form={form}
              onOpenCreate={(folderId) => openFormWith({ mode: 'create', folderId })}
              onOpenEdit={(section) => openFormWith({ mode: 'edit', section })}
              onRequestCloseForm={requestCloseForm}
              onCloseForm={closeForm}
              onUnsavedChange={setFormDirty}
              onBusyChange={setBusy}
              onNestedOpenChange={setPanelNestedOpen}
            />
          ) : activeTab.id === 'sheet' && campaign.kind === 'real' ? (
            <CharacterSheetPanel
              key={campaign.id}
              campaignId={campaign.id}
              onUnsavedChange={reportSheetDirty}
              onBusyChange={setBusy}
              onNestedOpenChange={setPanelNestedOpen}
            />
          ) : activeTab.id === 'sheet' ? (
            <section className="placeholder">
              <span className="placeholder-mark" aria-hidden="true" />
              <h3>{activeTab.title}</h3>
              <p>{activeTab.description}</p>
              <p className="placeholder-note">Campanhas de exemplo não gravam fichas. Use uma campanha real para criar a Character Sheet.</p>
              <span className="badge">Exemplo</span>
            </section>
          ) : activeTab.id === 'guides' && campaign.kind === 'real' ? (
            <GmGuidesPanel campaignId={campaign.id} onUnsavedChange={reportGuideDirty} onBusyChange={setBusy} />
          ) : activeTab.id === 'npcs' && campaign.kind === 'real' ? (
            <NpcCardsPanel campaignId={campaign.id} onUnsavedChange={reportNpcDirty} onBusyChange={setBusy} onNestedOpenChange={setPanelNestedOpen} />
          ) : activeTab.id === 'npcs' ? (
            <section className="placeholder">
              <span className="placeholder-mark" aria-hidden="true" />
              <h3>{activeTab.title}</h3>
              <p>{activeTab.description}</p>
              <p className="placeholder-note">Campanhas de exemplo não gravam fichas. Use uma campanha real para criar NPC Cards.</p>
              <span className="badge">Exemplo</span>
            </section>
          ) : activeTab.id === 'summary' && campaign.kind === 'real' ? (
            <CampaignSummaryPanel campaignId={campaign.id} onUnsavedChange={setSummaryDirty} onBusyChange={setBusy} />
          ) : activeTab.id === 'summary' ? (
            <section className="placeholder">
              <span className="placeholder-mark" aria-hidden="true" />
              <h3>{activeTab.title}</h3>
              <p>{activeTab.description}</p>
              <p className="placeholder-note">Campanhas de exemplo não gravam resumos. Use uma campanha real para editar o resumo.</p>
              <span className="badge">Exemplo</span>
            </section>
          ) : (
            <section className="placeholder">
              <span className="placeholder-mark" aria-hidden="true" />
              <h3>{activeTab.title}</h3>
              <p>{activeTab.description}</p>
              <p className="placeholder-note">Nenhum dado é exibido nesta versão.</p>
              <span className="badge">Disponível em fase futura</span>
            </section>
          )}
        </div>
      </div>

      {pendingDiscard && (
        <DiscardChangesDialog
          onKeepEditing={() => setDiscardPending(null)}
          onDiscard={() => {
            setDiscardPending(null)
            pendingDiscard.run()
          }}
          returnFocusRef={discardReturnRef}
          warning={pendingDiscard.warning}
        />
      )}
    </div>
  )
}
