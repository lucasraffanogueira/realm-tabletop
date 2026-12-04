import { useId, useState } from 'react'
import { VisualPromptsPanel } from './ImageAiPanels'

interface TabletopPreferencesDialogProps {
  campaignId: string
  campaignName: string
  onClose: () => void
}

// Preferências visuais da campanha para o Tabletop: estilo de mapas e arquitetura, tokens e snapshots.
// Fica fora da visualização do mapa: o jogador não precisa abrir isto para jogar. Os prompts mestres e os
// limites são os mesmos de antes (VisualPromptsPanel); nada é gerado aqui.
export function TabletopPreferencesDialog({ campaignId, campaignName, onClose }: TabletopPreferencesDialogProps) {
  const titleId = useId()
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  return (
    <div className="modal-backdrop">
      <div
        className="form-dialog tabletop-preferences"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose()
        }}
      >
        <header className="tt-drawer-head">
          <h2 id={titleId}>Preferências do Tabletop</h2>
          <button type="button" className="btn btn-ghost btn-small" onClick={onClose} aria-label="Fechar preferências do Tabletop">
            ×
          </button>
        </header>
        <p className="hint">
          {campaignName}: estilo visual dos mapas, dos tokens e dos snapshots. Ao aprovar um cenário, a geração de imagem usa estas preferências.
        </p>
        {notice && (
          <p className={`tt-message is-${notice.tone}`} role={notice.tone === 'error' ? 'alert' : 'status'}>
            {notice.text}
          </p>
        )}
        <VisualPromptsPanel campaignId={campaignId} onNotice={(tone, text) => setNotice({ tone, text })} />
        <p className="hint">Modelo de imagem: configurado em Configurações do Narrador (usa a mesma chave). Nada é gerado sem a sua confirmação.</p>
      </div>
    </div>
  )
}
