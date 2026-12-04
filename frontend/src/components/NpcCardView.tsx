import { formatDateTime } from '../utils/format'
import { formatCharacters, NPC_FIELD_LABEL, NPC_TEXT_FIELDS, statusOf, NPC_STATUS_LABEL } from '../utils/npcCardState'
import type { NpcCard } from '../api/npcCardsApi'
import { NpcColorPreview } from './NpcColorField'
import { NpcPortrait } from './NpcPortrait'
import { RichText } from './RichText'

interface NpcCardViewProps {
  campaignId?: string
  card: NpcCard
  onEdit: () => void
  disabled: boolean
}

// Ficha organizada para leitura. Os textos aparecem em Markdown renderizado (HTML perigoso é removido pelo RichText).
export function NpcCardView({ campaignId, card, onEdit, disabled }: NpcCardViewProps) {
  const status = statusOf(card)
  const filled = NPC_TEXT_FIELDS.filter((key) => card[key].trim().length > 0)
  return (
    <article className="npc-view" aria-label={`Ficha de ${card.name}`}>
      <header className="npc-view-head" style={{ borderTopColor: card.color }}>
        {campaignId && <NpcPortrait campaignId={campaignId} cardId={card.id} name={card.name} portrait={card.portrait} size="full" color={card.color} />}
        <div>
          <h4 className="npc-view-name">{card.name}</h4>
          <p className="hint">
            <span className={`gm-status is-${status}`}>{NPC_STATUS_LABEL[status]}</span> <span className="badge">Versão {card.version}</span>
          </p>
        </div>
        <button type="button" className="btn btn-primary" onClick={onEdit} disabled={disabled}>
          Editar ficha
        </button>
      </header>

      <dl className="npc-view-meta">
        <div>
          <dt>Cor</dt>
          <dd>
            <span className="npc-chip" style={{ background: card.color }} aria-hidden="true" />
            <span className="npc-chip-text">{card.color}</span>
          </dd>
        </div>
        <div>
          <dt>Etiquetas</dt>
          <dd>{card.tags.length > 0 ? card.tags.join(', ') : 'Nenhuma'}</dd>
        </div>
        <div>
          <dt>No conjunto narrativo</dt>
          <dd>{card.enabled && !card.archived ? 'Sim' : 'Não'}</dd>
        </div>
      </dl>

      <NpcColorPreview color={card.color} name={card.name} />

      {filled.length === 0 && <p className="hint npc-view-empty">Esta ficha ainda não tem informações além do nome e da cor. Use Editar ficha para completar.</p>}

      {NPC_TEXT_FIELDS.map((key) => (
        <section key={key} className="npc-view-section" aria-label={NPC_FIELD_LABEL[key]}>
          <h5>{NPC_FIELD_LABEL[key]}</h5>
          {card[key].trim().length > 0 ? (
            <RichText source={card[key]} className="npc-view-text" />
          ) : (
            <p className="hint">Não preenchido.</p>
          )}
        </section>
      ))}

      <footer className="npc-view-foot hint">
        Criada em {formatDateTime(card.createdAt)} · atualizada em {formatDateTime(card.updatedAt)} · {formatCharacters(
          NPC_TEXT_FIELDS.reduce((sum, key) => sum + Array.from(card[key]).length, 0),
        )}{' '}
        caracteres de texto
      </footer>
    </article>
  )
}
