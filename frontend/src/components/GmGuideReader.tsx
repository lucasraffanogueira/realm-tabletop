import { useState } from 'react'
import type { GmGuide } from '../api/gmGuidesApi'
import { countChars, formatCharacters, STATUS_LABEL, statusOf } from '../utils/gmGuideState'
import { RichText } from './RichText'

interface GmGuideReaderProps {
  guide: GmGuide
  onEdit: () => void
}

// Leitura integral do guia salvo, na área larga do painel. Somente leitura: alterar o texto é feito em "Editar este guia".
// "Formatado" mostra a mesma renderização segura que o chat usa; "Texto original" mostra exatamente o que foi gravado.
export function GmGuideReader({ guide, onEdit }: GmGuideReaderProps) {
  const [view, setView] = useState<'formatted' | 'original'>('formatted')
  const status = statusOf(guide)
  const empty = guide.content.trim().length === 0

  return (
    <section className="gm-reader" aria-label={`Leitura de ${guide.title}`}>
      <header className="gm-reader-head">
        <div className="gm-reader-title">
          <h4>{guide.title}</h4>
          <div className="gm-editor-badges">
            <span className={`gm-status is-${status}`}>{STATUS_LABEL[status]}</span>
            <span className="badge">Versão {guide.version}</span>
            <span className="hint">{formatCharacters(countChars(guide.content))} caracteres</span>
          </div>
        </div>
        <div className="gm-reader-actions">
          <div className="gm-mode" role="group" aria-label="Forma de leitura">
            <button type="button" className="btn btn-small" aria-pressed={view === 'formatted'} onClick={() => setView('formatted')}>
              Formatado
            </button>
            <button type="button" className="btn btn-small" aria-pressed={view === 'original'} onClick={() => setView('original')}>
              Texto original
            </button>
          </div>
          <button type="button" className="btn btn-small btn-primary" onClick={onEdit}>
            Editar este guia
          </button>
        </div>
      </header>

      {empty ? (
        <p className="cd-no-content">Este guia está vazio.</p>
      ) : view === 'formatted' ? (
        <RichText source={guide.content} className="gm-rich gm-reader-body" />
      ) : (
        <pre className="gm-reader-text" aria-label="Texto original do guia">
          {guide.content}
        </pre>
      )}
      <p className="hint">Leitura do texto salvo. Para alterar, use Editar este guia.</p>
    </section>
  )
}
