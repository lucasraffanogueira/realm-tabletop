import type { ReactNode, RefObject } from 'react'
import type { CampaignListStatus, RealCampaign } from '../hooks/useCampaigns'
import type { ServerState } from '../hooks/useServerStatus'
import { formatCampaignDate } from '../utils/format'
import { ServerStatus } from './ServerStatus'

import { DiceTray } from './DiceTray'

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="side-section">
      <h2 className="side-title">{title}</h2>
      {children}
    </section>
  )
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
      <path
        d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

interface SidebarProps {
  realCampaigns: RealCampaign[]
  realStatus: CampaignListStatus
  selectedKey: string
  onSelectReal: (campaign: RealCampaign) => void
  onRequestDelete: (campaign: RealCampaign) => void
  onRetryList: () => void
  onNewCampaign: () => void
  newCampaignRef: RefObject<HTMLButtonElement | null>
  canCreate: boolean
  notice: string | null
  serverState: ServerState
  // Rótulo do estado do narrador (COMANDO 077) e ação que abre as Configurações do Narrador.
  narratorStateLabel: string
  onOpenNarratorSettings: () => void
  // Preferências de memória (COMANDO 079).
  onOpenPreferences: () => void
  // Campanha real aberta, para os dados (null: nenhuma).
  diceCampaignId?: string | null
  // Barra lateral recolhível (COMANDO 078): recolhida, vira um trilho estreito e a conversa ocupa o espaço.
  collapsed?: boolean
  onToggleCollapsed?: () => void
}

function PanelIcon({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
      <rect x="3" y="4" width="18" height="16" rx="2" fill="none" stroke="currentColor" strokeWidth="1.7" />
      <path d="M9 4v16" stroke="currentColor" strokeWidth="1.7" />
      <path d={open ? 'M15 10l-2 2 2 2' : 'M13 10l2 2-2 2'} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

// Ferramentas e configurações continuam desabilitadas: ainda não existem nesta fase.
export function Sidebar({
  realCampaigns,
  realStatus,
  selectedKey,
  onSelectReal,
  onRequestDelete,
  onRetryList,
  onNewCampaign,
  newCampaignRef,
  canCreate,
  notice,
  serverState,
  narratorStateLabel,
  onOpenNarratorSettings,
  onOpenPreferences,
  diceCampaignId = null,
  collapsed = false,
  onToggleCollapsed,
}: SidebarProps) {
  const toggle = onToggleCollapsed ? (
    <button
      type="button"
      className="sidebar-toggle"
      onClick={onToggleCollapsed}
      aria-expanded={!collapsed}
      aria-label={collapsed ? 'Expandir menu lateral' : 'Recolher menu lateral'}
      title={collapsed ? 'Expandir menu lateral' : 'Recolher menu lateral'}
    >
      <PanelIcon open={!collapsed} />
    </button>
  ) : null
  if (collapsed) {
    return (
      <aside className="sidebar is-collapsed" aria-label="Navegação principal">
        {toggle}
        <span className="brand-mark" aria-hidden="true" />
      </aside>
    )
  }
  return (
    <aside className="sidebar" aria-label="Navegação principal">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true" />
        <div>
          <p className="brand-name">Realm</p>
          <p className="brand-sub">Tabletop</p>
        </div>
        {toggle}
      </div>

      <Section title="Suas campanhas">
        {realStatus === 'error' && (
          <div className="list-state" role="alert">
            <p className="hint">Não foi possível carregar suas campanhas. Verifique o servidor local.</p>
            <button type="button" className="btn btn-ghost btn-block btn-small" onClick={onRetryList}>
              Tentar novamente
            </button>
          </div>
        )}

        {realStatus === 'loading' && realCampaigns.length === 0 && (
          <p className="hint" role="status">
            Carregando campanhas...
          </p>
        )}

        {realStatus === 'ready' && realCampaigns.length === 0 && (
          <p className="hint">Você ainda não criou campanhas.</p>
        )}

        {realCampaigns.length > 0 && (
          <ul className="campaign-list">
            {realCampaigns.map((campaign) => {
              const key = `real:${campaign.id}`
              const isActive = key === selectedKey
              return (
                <li key={key} className="campaign-row">
                  <button
                    type="button"
                    className={`campaign-item${isActive ? ' is-active' : ''}`}
                    aria-current={isActive ? 'true' : undefined}
                    onClick={() => onSelectReal(campaign)}
                  >
                    <span className="campaign-name">{campaign.name}</span>
                    <span className="campaign-detail">Criada em {formatCampaignDate(campaign.createdAt)}</span>
                  </button>
                  {/* Botão separado da seleção: clicar na lixeira abre a confirmação, sem selecionar a campanha. */}
                  <button
                    type="button"
                    className="campaign-delete"
                    aria-label={`Excluir campanha ${campaign.name}`}
                    title="Excluir campanha"
                    onClick={() => onRequestDelete(campaign)}
                  >
                    <TrashIcon />
                  </button>
                </li>
              )
            })}
          </ul>
        )}

        <button
          ref={newCampaignRef}
          type="button"
          className="btn btn-ghost btn-block"
          onClick={onNewCampaign}
          disabled={!canCreate}
          title={canCreate ? undefined : 'Indisponível sem conexão com o servidor local'}
        >
          + Nova campanha
        </button>
        {serverState === 'unavailable' && (
          <p className="hint">Criação indisponível enquanto o servidor local estiver fora do ar.</p>
        )}
        {notice && (
          <p className="hint notice" role="status">
            {notice}
          </p>
        )}
      </Section>

      <Section title="Dados">
        <DiceTray key={diceCampaignId ?? 'sem-campanha'} campaignId={diceCampaignId} />
      </Section>

      <Section title="Configurações">
        <ul className="setting-list">
          <li className="setting-row">
            <button type="button" className="setting-button" onClick={onOpenNarratorSettings} aria-haspopup="dialog">
              <span>Provedor de IA</span>
              <span className="tag">{narratorStateLabel}</span>
            </button>
          </li>
          <li className="setting-row">
            <button type="button" className="setting-button" onClick={onOpenPreferences} aria-haspopup="dialog">
              <span>Preferências</span>
              <span className="tag">Auto-Summary</span>
            </button>
          </li>
        </ul>
      </Section>

      <div className="sidebar-footer">
        <ServerStatus state={serverState} />
      </div>
    </aside>
  )
}