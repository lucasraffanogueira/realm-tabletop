import { useEffect, useRef, useState } from 'react'
import { CampaignHeader } from './components/CampaignHeader'
import { CampaignNotesDialog } from './components/CampaignNotesDialog'
import { CreateCampaignDialog } from './components/CreateCampaignDialog'
import { DeleteCampaignDialog } from './components/DeleteCampaignDialog'
import { NarrativeChat } from './components/NarrativeChat'
import { TabletopPanel } from './components/TabletopPanel'
import { TabletopWindow } from './components/TabletopWindow'
import { TabletopPreferencesDialog } from './components/TabletopPreferencesDialog'
import { NarratorSettingsDialog } from './components/NarratorSettingsDialog'
import { MemoryPreferencesDialog } from './components/MemoryPreferencesDialog'
import { useNarratorSummary } from './hooks/useNarratorSummary'
import { Sidebar } from './components/Sidebar'
import { useCampaigns, type RealCampaign } from './hooks/useCampaigns'
import { useServerStatus, type ServerState } from './hooks/useServerStatus'
import { formatCampaignDate } from './utils/format'
import './App.css'
import './npc-cards.css'
import './character-sheet.css'
import './narrator.css'
import './narrator-settings.css'
import './chat-layout.css'
import './tabletop.css'
import './realm-visual.css'

// Seleção atual: nenhuma (estado vazio) ou uma campanha real (dados do backend). Exemplos fictícios foram removidos.
type Selection = { kind: 'none' } | { kind: 'real'; campaign: RealCampaign }

// Preferência local de interface (COMANDO 078): barra lateral recolhida. Só conveniência deste navegador; falhas de
// armazenamento são ignoradas e a tela funciona sem ele. Em telas estreitas começa recolhida.
const SIDEBAR_KEY = 'realm-tabletop:sidebar-collapsed'
function initialSidebarCollapsed(): boolean {
  try {
    const stored = window.localStorage.getItem(SIDEBAR_KEY)
    if (stored === '1' || stored === '0') return stored === '1'
  } catch {
    // armazenamento indisponível
  }
  return typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 860px)').matches
}

type View =
  | { kind: 'none'; key: string; name: string; meta: string }
  | { kind: 'real'; key: string; name: string; meta: string; campaignId: string }

function buildView(selection: Selection): View {
  if (selection.kind === 'real') {
    const { campaign } = selection
    return {
      kind: 'real',
      key: `real:${campaign.id}`,
      name: campaign.name,
      meta: `Criada em ${formatCampaignDate(campaign.createdAt)}`,
      campaignId: campaign.id,
    }
  }
  return { kind: 'none', key: 'none', name: 'Nenhuma campanha selecionada', meta: 'Crie uma campanha para começar.' }
}

function App() {
  const serverState = useServerStatus()
  const campaignList = useCampaigns()
  const [chosen, setSelection] = useState<Selection>({ kind: 'none' })
  // Sem campanha escolhida, a primeira campanha real disponível é a exibida (ex.: após excluir a anterior). Derivado, sem efeito.
  const selection: Selection =
    chosen.kind === 'none' && campaignList.campaigns.length > 0 ? { kind: 'real', campaign: campaignList.campaigns[0] } : chosen
  const [notesOpen, setNotesOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  // Tabletop aberto para esta campanha (chave da campanha: trocar de campanha fecha o Tabletop).
  const [tabletopKey, setTabletopKey] = useState<string | null>(null)
  const [tabletopPrefsOpen, setTabletopPrefsOpen] = useState(false)
  const [narratorOpen, setNarratorOpen] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(initialSidebarCollapsed)
  // Ao estreitar a janela (celular, janela lateral, zoom alto), a barra lateral vira gaveta recolhida: nunca fica por cima
  // da conversa nem do composer.
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const query = window.matchMedia('(max-width: 860px)')
    const onChange = (event: MediaQueryListEvent) => {
      if (event.matches) {
        setSidebarCollapsed(true)
        return
      }
      // De volta à tela larga: vale a escolha guardada pelo jogador (padrão: expandida).
      let stored: string | null = null
      try {
        stored = window.localStorage.getItem(SIDEBAR_KEY)
      } catch {
        // armazenamento indisponível
      }
      setSidebarCollapsed(stored === '1')
    }
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])

  // No celular a barra lateral é uma gaveta: escolher uma campanha fecha a gaveta e mostra a conversa.
  function closeDrawerOnNarrow() {
    if (typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 860px)').matches) setSidebarCollapsed(true)
  }

  function toggleSidebar() {
    setSidebarCollapsed((value) => {
      try {
        window.localStorage.setItem(SIDEBAR_KEY, value ? '0' : '1')
      } catch {
        // armazenamento indisponível
      }
      return !value
    })
  }
  const narratorOpenerRef = useRef<HTMLElement | null>(null)
  const [preferencesOpen, setPreferencesOpen] = useState(false)
  const preferencesOpenerRef = useRef<HTMLElement | null>(null)
  const narratorSummary = useNarratorSummary()
  const [deleteTarget, setDeleteTarget] = useState<RealCampaign | null>(null)
  // Objeto novo a cada aviso: avisos iguais seguidos também reaparecem e reiniciam o tempo de exibição.
  const [notice, setNotice] = useState<{ text: string } | null>(null)
  const notesOpenerRef = useRef<HTMLElement | null>(null)
  const createOpenerRef = useRef<HTMLElement | null>(null)
  const deleteOpenerRef = useRef<HTMLElement | null>(null)
  const newCampaignRef = useRef<HTMLButtonElement>(null)

  const view = buildView(selection)
  const tabletopOpen = view.kind === 'real' && tabletopKey === view.key
  // A lista de campanhas também prova a conexão com o backend. Assim, ao tentar de novo após o servidor voltar, o estado se atualiza.
  const serverStatus: ServerState =
    campaignList.status === 'ready' ? 'connected' : campaignList.status === 'error' ? 'unavailable' : serverState
  const canCreate = serverStatus === 'connected'

  // A mensagem de sucesso some sozinha após alguns segundos.
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 4000)
    return () => window.clearTimeout(timer)
  }, [notice])

  function showNotice(text: string) {
    setNotice({ text })
  }

  function openNotes() {
    notesOpenerRef.current = document.activeElement as HTMLElement | null
    setNotesOpen(true)
  }

  function openCreate() {
    createOpenerRef.current = document.activeElement as HTMLElement | null
    setNotice(null)
    setCreateOpen(true)
  }

  function openDelete(campaign: RealCampaign) {
    deleteOpenerRef.current = document.activeElement as HTMLElement | null
    setDeleteTarget(campaign)
  }

  function handleCreated(campaign: RealCampaign) {
    setCreateOpen(false)
    setSelection({ kind: 'real', campaign })
    showNotice('Campanha criada com sucesso.')
    void campaignList.reload()
  }

  function handleDeleted(id: string) {
    const deletedWasSelected = selection.kind === 'real' && selection.campaign.id === id
    const remaining = campaignList.campaigns.filter((c) => c.id !== id)

    // Ao fechar, o foco volta ao botão "+ Nova campanha", pois a lixeira deixa de existir.
    deleteOpenerRef.current = newCampaignRef.current
    setDeleteTarget(null)
    campaignList.removeCampaign(id)

    if (deletedWasSelected) {
      // Sem campanha selecionada: a primeira campanha real restante é escolhida pelo efeito acima.
      setSelection(remaining.length > 0 ? { kind: 'real', campaign: remaining[0] } : { kind: 'none' })
    }
    showNotice('Campanha excluída.')
    void campaignList.reload()
  }

  return (
    <>
      {/* Com uma janela aberta, o restante da interface fica inerte e visível atrás do fundo escurecido. */}
      <div className={`app${sidebarCollapsed ? ' is-sidebar-collapsed' : ''}`} inert={notesOpen || createOpen || narratorOpen || preferencesOpen || deleteTarget !== null}>
        <Sidebar
          realCampaigns={campaignList.campaigns}
          realStatus={campaignList.status}
          selectedKey={view.key}
          onSelectReal={(campaign) => {
            setSelection({ kind: 'real', campaign })
            closeDrawerOnNarrow()
          }}
          onRequestDelete={openDelete}
          onRetryList={() => void campaignList.reload()}
          onNewCampaign={openCreate}
          newCampaignRef={newCampaignRef}
          canCreate={canCreate}
          notice={notice?.text ?? null}
          serverState={serverStatus}
          diceCampaignId={view.kind === 'real' ? view.campaignId : null}
          collapsed={sidebarCollapsed}
          onToggleCollapsed={toggleSidebar}
          narratorStateLabel={narratorSummary.label}
          onOpenPreferences={() => {
            preferencesOpenerRef.current = document.activeElement as HTMLElement | null
            setPreferencesOpen(true)
          }}
          onOpenNarratorSettings={() => {
            narratorOpenerRef.current = document.activeElement as HTMLElement | null
            setNarratorOpen(true)
          }}
        />
        <main className="main">
          <CampaignHeader name={view.name} meta={view.meta} isReal={view.kind === 'real'} onOpenNotes={openNotes} tabletopOpen={tabletopOpen} onToggleTabletop={() => setTabletopKey(tabletopOpen ? null : view.key)} onOpenTabletopPreferences={() => setTabletopPrefsOpen(true)} />
          {tabletopPrefsOpen && view.kind === 'real' && <TabletopPreferencesDialog campaignId={view.campaignId} campaignName={view.name} onClose={() => setTabletopPrefsOpen(false)} />}
          {view.kind === 'real' ? (
            // Campanha real: histórico persistente e envio pela API narrativa.
            <div className="main-body">
              <NarrativeChat key={view.key} campaignId={view.campaignId} campaignName={view.name} onOpenTabletop={() => setTabletopKey(view.key)} />
              {tabletopOpen && (
                <TabletopWindow key={view.key} title={`Tabletop · ${view.name}`} onClose={() => setTabletopKey(null)}>
                  <TabletopPanel key={view.key} campaignId={view.campaignId} campaignName={view.name} onClose={() => setTabletopKey(null)} showClose={false} />
                </TabletopWindow>
              )}
            </div>
          ) : (
            <section className="placeholder narrative-empty">
              <span className="placeholder-mark" aria-hidden="true" />
              <h3>{campaignList.status === 'ready' && campaignList.campaigns.length === 0 ? 'Nenhuma campanha ainda' : 'Escolha uma campanha'}</h3>
              <p>
                {campaignList.status === 'ready' && campaignList.campaigns.length === 0
                  ? 'Crie sua primeira campanha em "+ Nova campanha", na barra lateral. Nada é criado até você confirmar.'
                  : 'Selecione uma campanha na barra lateral para abrir o histórico.'}
              </p>
            </section>
          )}
        </main>
      </div>

      {notesOpen && selection.kind === 'real' && (
        <CampaignNotesDialog
          campaign={{ kind: 'real', id: selection.campaign.id, name: selection.campaign.name }}
          onClose={() => setNotesOpen(false)}
          returnFocusRef={notesOpenerRef}
        />
      )}

      {preferencesOpen && (
        <MemoryPreferencesDialog
          campaign={selection.kind === 'real' ? { id: selection.campaign.id, name: selection.campaign.name } : null}
          onClose={() => setPreferencesOpen(false)}
          returnFocusRef={preferencesOpenerRef}
        />
      )}

      {narratorOpen && (
        <NarratorSettingsDialog
          onClose={() => setNarratorOpen(false)}
          onChanged={narratorSummary.refresh}
          returnFocusRef={narratorOpenerRef}
        />
      )}

      {createOpen && (
        <CreateCampaignDialog
          onClose={() => setCreateOpen(false)}
          onCreated={handleCreated}
          returnFocusRef={createOpenerRef}
        />
      )}

      {deleteTarget && (
        <DeleteCampaignDialog
          campaign={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          onDeleted={handleDeleted}
          returnFocusRef={deleteOpenerRef}
        />
      )}
    </>
  )
}

export default App
