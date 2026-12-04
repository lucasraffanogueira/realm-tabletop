interface CampaignHeaderProps {
  name: string
  meta: string
  // false quando nenhuma campanha está selecionada: sem selo e com "Notas" desabilitado.
  isReal: boolean
  onOpenNotes: () => void
  // Tabletop (Fase 1): botão que abre/fecha o mapa ao lado do chat.
  tabletopOpen?: boolean
  onToggleTabletop?: () => void
  // Preferências visuais do Tabletop (estilo de mapas, tokens e snapshots), fora da visualização do mapa.
  onOpenTabletopPreferences?: () => void
}

// Cabeçalho compacto (COMANDO 078): uma linha com nome, selo e data; ações secundárias à direita.
// A altura antiga (eyebrow + título grande + data) roubava espaço da conversa.
export function CampaignHeader({ name, meta, isReal, onOpenNotes, tabletopOpen = false, onToggleTabletop, onOpenTabletopPreferences }: CampaignHeaderProps) {
  return (
    <header className="campaign-header">
      <div className="campaign-title">
        <h1>{name}</h1>
        {isReal && <span className="badge">Campanha real</span>}
        <p className="campaign-meta">{meta}</p>
      </div>
      <div className="header-actions">
        <button type="button" className="btn btn-small" onClick={onOpenNotes} aria-haspopup="dialog" disabled={!isReal}>
          Notas da campanha
        </button>
        <button type="button" className="btn btn-small" onClick={onOpenTabletopPreferences} aria-haspopup="dialog" disabled={!isReal || !onOpenTabletopPreferences}>
          Preferências do Tabletop
        </button>
        <button type="button" className={`btn btn-small${tabletopOpen ? ' is-active' : ''}`} onClick={onToggleTabletop} aria-pressed={tabletopOpen} disabled={!isReal || !onToggleTabletop}>
          Tabletop
        </button>
      </div>
    </header>
  )
}
