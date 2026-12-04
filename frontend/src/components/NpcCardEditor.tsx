import { useId, useState, type KeyboardEvent } from 'react'
import type { NpcCard } from '../api/npcCardsApi'
import { NPC_NAME_LIMIT, NPC_TEXT_LIMITS } from '../api/npcCardsApi'
import { countChars, formatCharacters, NPC_FIELD_LABEL, NPC_TEXT_FIELDS, type NpcCardsState, type NpcDraft, validateDraft } from '../utils/npcCardState'
import { NpcCardHistory } from './NpcCardHistory'
import { NpcColorField } from './NpcColorField'
import { NpcPortraitEditor } from './NpcPortraitEditor'
import { NpcTokenSlot } from './CharacterImageSlots'

interface NpcCardEditorProps {
  campaignId: string
  card: NpcCard
  draft: NpcDraft
  save: NpcCardsState['save']
  dirty: boolean
  onChange: (change: Partial<NpcDraft>) => void
  onSave: () => void
  onDiscard: () => void
  onReload: () => void
  onDone: () => void
  onArchive: (archived: boolean) => void
  onDelete: (confirmName: string) => Promise<boolean>
  onRestore: (version: number) => void
  onNotice: (message: string | null) => void
  // A imagem mudou (a grade precisa recarregar).
  onPortraitChanged?: () => void
}

const TEXTAREA_ROWS: Record<(typeof NPC_TEXT_FIELDS)[number], number> = {
  description: 3,
  role: 3,
  appearance: 4,
  personality: 4,
  relations: 4,
  notes: 8,
}

// Edição da ficha. Ctrl+S salva. Os campos seguem os limites do servidor e nunca cortam o texto.
export function NpcCardEditor({
  campaignId,
  card,
  draft,
  save,
  dirty,
  onChange,
  onSave,
  onDiscard,
  onReload,
  onDone,
  onArchive,
  onDelete,
  onRestore,
  onNotice,
  onPortraitChanged,
}: NpcCardEditorProps) {
  const baseId = useId()
  const [confirmArchive, setConfirmArchive] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleteName, setDeleteName] = useState('')

  const problem = validateDraft(draft)
  const canSave = dirty && problem === null && save.status !== 'saving'

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      if (canSave) onSave()
    }
  }

  return (
    <div className="npc-editor" onKeyDown={handleKeyDown}>
      <header className="npc-editor-head">
        <div className="npc-editor-badges">
          <span className={`gm-status is-${card.archived ? 'archived' : card.enabled ? 'active' : 'inactive'}`}>
            {card.archived ? 'Arquivada' : card.enabled ? 'Ativa' : 'Inativa'}
          </span>
          <span className="badge">Versão {card.version}</span>
        </div>
        <button type="button" className="btn btn-small" onClick={onDone} disabled={save.status === 'saving'}>
          Concluir edição
        </button>
      </header>

      <NpcPortraitEditor campaignId={campaignId} cardId={card.id} name={card.name} color={card.color} portrait={card.portrait} onChanged={() => onPortraitChanged?.()} />
      <NpcTokenSlot campaignId={campaignId} cardId={card.id} />

      <div className="npc-row-2">
        <div className="field">
          <label htmlFor={`${baseId}-name`}>Nome</label>
          <input
            id={`${baseId}-name`}
            type="text"
            value={draft.name}
            maxLength={NPC_NAME_LIMIT + 20}
            aria-invalid={draft.name.trim().length === 0}
            onChange={(event) => onChange({ name: event.target.value })}
          />
          <div className="field-meta">
            <span>Nomes podem se repetir: cada ficha é identificada pelo código interno.</span>
            <span>
              {countChars(draft.name)}/{NPC_NAME_LIMIT}
            </span>
          </div>
        </div>
        <div className="field">
          <label htmlFor={`${baseId}-tags`}>Etiquetas (separadas por vírgula)</label>
          <input id={`${baseId}-tags`} type="text" value={draft.tags} onChange={(event) => onChange({ tags: event.target.value })} />
        </div>
      </div>

      <fieldset className="npc-color-fieldset">
        <legend>Cor da identificação narrativa</legend>
        <NpcColorField value={draft.color} name={draft.name} onChange={(color) => onChange({ color })} />
      </fieldset>

      {NPC_TEXT_FIELDS.map((key) => {
        const size = countChars(draft[key])
        const over = size > NPC_TEXT_LIMITS[key]
        return (
          <div className="field" key={key}>
            <label htmlFor={`${baseId}-${key}`}>{NPC_FIELD_LABEL[key]}</label>
            <textarea
              id={`${baseId}-${key}`}
              className="npc-textarea"
              rows={TEXTAREA_ROWS[key]}
              value={draft[key]}
              spellCheck
              aria-invalid={over}
              onChange={(event) => onChange({ [key]: event.target.value })}
            />
            <div className="field-meta">
              <span className={over ? 'field-error' : undefined}>
                {over ? `Passou do limite: o texto não é cortado; reduza-o.` : key === 'notes' ? 'Anotações livres para você.' : ''}
              </span>
              <span>
                {formatCharacters(size)}/{formatCharacters(NPC_TEXT_LIMITS[key])}
              </span>
            </div>
          </div>
        )
      })}

      <div className="npc-savebar">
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
      {problem && dirty && (
        <p className="form-error" role="alert">
          {problem}
        </p>
      )}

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

      <section className="npc-danger" aria-label="Arquivar e excluir">
        <h4>Arquivamento e exclusão</h4>
        {!card.archived && !confirmArchive && (
          <button type="button" className="btn btn-small" onClick={() => setConfirmArchive(true)} disabled={dirty}>
            Arquivar ficha
          </button>
        )}
        {!card.archived && confirmArchive && (
          <div className="cd-conflict" role="group" aria-label="Confirmar arquivamento">
            <p>Arquivar guarda a ficha e a tira do conjunto narrativo. Nada é apagado. Confirmar?</p>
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
        {card.archived && (
          <>
            <p className="hint">Esta ficha está arquivada: não entra no conjunto narrativo. Os dados continuam guardados e podem ser recuperados.</p>
            <div className="form-actions">
              <button type="button" className="btn btn-small" onClick={() => onArchive(false)}>
                Recuperar ficha
              </button>
            </div>
            {!confirmDelete ? (
              <button type="button" className="btn btn-small btn-danger" onClick={() => setConfirmDelete(true)}>
                Excluir definitivamente…
              </button>
            ) : (
              <div className="cd-conflict" role="group" aria-label="Confirmar exclusão definitiva">
                <p>
                  Exclusão definitiva apaga a ficha e todo o histórico de versões. Não há como desfazer. Para confirmar, digite o nome exato:
                  <strong> {card.name}</strong>
                </p>
                <div className="field">
                  <label htmlFor={`${baseId}-delete`}>Nome da ficha</label>
                  <input id={`${baseId}-delete`} type="text" value={deleteName} onChange={(event) => setDeleteName(event.target.value)} />
                </div>
                <div className="form-actions">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setConfirmDelete(false)
                      setDeleteName('')
                    }}
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={deleteName !== card.name}
                    onClick={async () => {
                      const removed = await onDelete(deleteName)
                      if (!removed) onNotice('Não foi possível excluir a ficha. Nada foi apagado.')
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

      <NpcCardHistory
        campaignId={campaignId}
        cardId={card.id}
        currentVersion={card.version}
        disabled={dirty}
        onRestore={onRestore}
      />
    </div>
  )
}
