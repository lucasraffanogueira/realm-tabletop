import { useEffect, useId, useRef, useState } from 'react'
import type { NpcCardSummary, NewNpcCardInput } from '../api/npcCardsApi'
import { useNpcCards } from '../hooks/useNpcCards'
import {
  countChars,
  emptyDraft,
  FILTER_LABEL,
  filterCards,
  formatCharacters,
  allTags,
  isFiltering,
  isReorderBlocked,
  NPC_STATUS_LABEL,
  SORT_LABEL,
  sortCards,
  type NpcSort,
  statusOf,
  type FilterStatus,
  validateDraft,
  type NpcDraft,
} from '../utils/npcCardState'
import { suggestNpcColor } from '../utils/npcColor'
import { AssistantDialog } from './AssistantDialog'
import { DiscardChangesDialog } from './DiscardChangesDialog'
import { NpcCardEditor } from './NpcCardEditor'
import { NpcCardView } from './NpcCardView'
import { NpcColorField } from './NpcColorField'
import { NpcPortrait } from './NpcPortrait'

interface NpcCardsPanelProps {
  campaignId: string
  // Informa a janela de notas se há alterações não salvas (troca de aba, ESC e X pedem confirmação).
  onUnsavedChange: (dirty: boolean) => void
  onBusyChange: (busy: boolean) => void
  // Há uma janela aberta por cima (o assistente): ESC e Tab passam a ser dela.
  onNestedOpenChange?: (open: boolean) => void
}

const CARD_WARNING = 'Você tem alterações não salvas nesta ficha. Se continuar, elas serão perdidas.'
const CREATE_WARNING = 'Você começou a criar uma ficha. Se continuar, os dados digitados serão perdidos.'

interface PendingAction {
  run: () => void
  warning: string
}

export function NpcCardsPanel({ campaignId, onUnsavedChange, onBusyChange, onNestedOpenChange }: NpcCardsPanelProps) {
  const [assistantOpen, setAssistantOpen] = useState(false)
  const assistantReturnRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    onNestedOpenChange?.(assistantOpen)
    return () => onNestedOpenChange?.(false)
  }, [assistantOpen, onNestedOpenChange])
  const { state, actions, dirty: cardDirty } = useNpcCards(campaignId)
  const [createDirty, setCreateDirty] = useState(false)
  const [createBusy, setCreateBusy] = useState(false)
  const [pending, setPending] = useState<PendingAction | null>(null)
  const discardReturn = useRef<HTMLElement | null>(null)
  const baseId = useId()
  const headingId = `${baseId}-heading`
  const searchId = `${baseId}-search`
  const filterId = `${baseId}-filter`
  const tagId = `${baseId}-tag`
  const sortId = `${baseId}-sort`

  const dirty = cardDirty || (state.creating && createDirty)
  useEffect(() => {
    onUnsavedChange(dirty)
  }, [dirty, onUnsavedChange])
  useEffect(() => () => onUnsavedChange(false), [onUnsavedChange])

  const busy = state.save.status === 'saving' || createBusy
  useEffect(() => {
    onBusyChange(busy)
  }, [busy, onBusyChange])
  useEffect(() => () => onBusyChange(false), [onBusyChange])

  // Qualquer ação que descartaria o conteúdo aberto (ficha, edição ou criação) passa por aqui.
  function guard(run: () => void) {
    if (!dirty) {
      run()
      return
    }
    discardReturn.current = document.activeElement as HTMLElement | null
    setPending({ run, warning: state.creating && createDirty ? CREATE_WARNING : CARD_WARNING })
  }

  function openCard(id: string) {
    if (id === state.selectedId && !state.creating) return
    guard(() => {
      setCreateDirty(false)
      actions.open(id)
    })
  }

  function startCreating() {
    guard(() => {
      setCreateDirty(false)
      actions.startCreating()
    })
  }

  function cancelCreating() {
    guard(() => {
      setCreateDirty(false)
      actions.cancelCreating()
    })
  }

  const unavailable = state.list.status === 'unavailable'
  const filtering = isFiltering(state.filter)
  const visible = sortCards(filterCards(state.list.cards, state.filter), state.filter.sort)
  const tags = allTags(state.list.cards)
  const blockReorder = isReorderBlocked(state.filter)
  const hasDetail = state.creating || state.selectedId !== null
  const counts = {
    total: state.list.cards.length,
    active: state.list.cards.filter((card) => statusOf(card) === 'active').length,
  }

  return (
    <div className="npc-panel" aria-labelledby={headingId}>
      <header className="npc-toolbar">
        <div>
          <h3 id={headingId} className="npc-title">
            NPC Cards
          </h3>
          <p className="npc-intro">
            Fichas de personagens não jogáveis desta campanha. Cada ficha tem uma cor própria para identificar o NPC na narração.
          </p>
        </div>
        <div className="npc-toolbar-actions">
          <button
            type="button"
            className="btn btn-small"
            disabled={unavailable || busy || state.creating}
            aria-haspopup="dialog"
            onClick={() => {
              assistantReturnRef.current = document.activeElement as HTMLElement | null
              setAssistantOpen(true)
            }}
          >
            Assistente de IA
          </button>
          <button type="button" className="btn btn-small btn-primary" onClick={startCreating} disabled={unavailable || busy || state.creating}>
            Nova ficha
          </button>
        </div>
      </header>

      {unavailable && (
        <section className="placeholder npc-unavailable" role="status">
          <span className="placeholder-mark" aria-hidden="true" />
          <h4>NPC Cards indisponíveis neste banco</h4>
          <p>{state.list.message}</p>
          <p>Nenhuma ficha foi criada ou alterada. Quando a migração for aplicada, esta aba volta a funcionar.</p>
          <span className="badge">Migração pendente</span>
        </section>
      )}

      {state.notice && (
        <p className="hint notice npc-notice" role="status">
          {state.notice}
        </p>
      )}

      {!unavailable && (
        <div className={`npc-body${hasDetail ? ' has-detail' : ''}`}>
          <aside className="npc-list-col" aria-label="Lista de fichas">
            <div className="npc-filters">
              <div className="field">
                <label htmlFor={searchId}>Buscar por nome ou etiqueta</label>
                <input id={searchId} type="search" value={state.filter.query} onChange={(event) => actions.setFilter({ query: event.target.value })} />
              </div>
              <div className="field">
                <label htmlFor={filterId}>Mostrar</label>
                <select
                  id={filterId}
                  value={state.filter.status}
                  onChange={(event) => actions.setFilter({ status: event.target.value as FilterStatus })}
                >
                  {(Object.keys(FILTER_LABEL) as FilterStatus[]).map((status) => (
                    <option key={status} value={status}>
                      {FILTER_LABEL[status]}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="npc-filters">
              <div className="field">
                <label htmlFor={tagId}>Etiqueta</label>
                <select id={tagId} value={state.filter.tag} onChange={(event) => actions.setFilter({ tag: event.target.value })}>
                  <option value="">Todas</option>
                  {tags.map((tag) => (
                    <option key={tag} value={tag}>
                      {tag}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor={sortId}>Ordenar por</label>
                <select id={sortId} value={state.filter.sort} onChange={(event) => actions.setFilter({ sort: event.target.value as NpcSort })}>
                  {(Object.keys(SORT_LABEL) as NpcSort[]).map((sort) => (
                    <option key={sort} value={sort}>
                      {SORT_LABEL[sort]}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <p className="hint npc-counts" role="status">
              {counts.total === 0 ? 'Nenhuma ficha' : `${counts.total} ficha(s) · ${counts.active} ativa(s)`}
              {filtering && counts.total > 0 ? ` · ${visible.length} exibida(s)` : ''}
            </p>

            {state.list.status === 'loading' && (
              <p className="hint" role="status">
                Carregando fichas...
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
            {state.list.status === 'ready' && state.list.cards.length === 0 && (
              <p className="hint npc-empty">Nenhuma ficha ainda. Use Nova ficha para registrar o primeiro NPC desta campanha.</p>
            )}
            {state.list.status === 'ready' && state.list.cards.length > 0 && visible.length === 0 && (
              <p className="hint npc-empty">Nenhuma ficha corresponde à busca ou ao filtro escolhido.</p>
            )}
            {visible.length > 0 && (
              <ol className="npc-list npc-grid" aria-label="Fichas">
                {visible.map((card) => (
                  <NpcCardRow
                    key={card.id}
                    card={card}
                    campaignId={campaignId}
                    selected={card.id === state.selectedId && !state.creating}
                    first={state.list.cards[0]?.id === card.id}
                    last={state.list.cards[state.list.cards.length - 1]?.id === card.id}
                    reorderBlocked={blockReorder}
                    busy={busy}
                    onOpen={() => openCard(card.id)}
                    onMove={(delta) => actions.move(card.id, delta)}
                    onToggleActive={(enabled) => actions.setActive(card.id, enabled)}
                  />
                ))}
              </ol>
            )}
            {blockReorder && visible.length > 0 && (
              <p className="hint">A ordem só pode ser alterada sem busca, filtro ou ordenação: limpe-os para usar as setas.</p>
            )}
          </aside>

          <section className="npc-main-col" aria-label="Ficha do NPC">
            {state.creating ? (
              <NpcCreateForm
                suggestedColor={suggestNpcColor(state.list.cards.map((card) => card.color))}
                busy={createBusy}
                onDirtyChange={setCreateDirty}
                onBusyChange={setCreateBusy}
                onCancel={cancelCreating}
                onCreate={async (input) => {
                  const created = await actions.create(input)
                  if (created) setCreateDirty(false)
                  return created !== null
                }}
              />
            ) : state.detail.status === 'loading' ? (
              <p className="hint" role="status">
                Carregando a ficha...
              </p>
            ) : state.detail.status === 'error' ? (
              <div className="list-state" role="alert">
                <p className="form-error">{state.detail.message}</p>
                <button type="button" className="btn btn-ghost btn-small" onClick={() => state.selectedId && actions.open(state.selectedId)}>
                  Tentar novamente
                </button>
              </div>
            ) : state.detail.card && state.draft ? (
              state.mode === 'edit' ? (
                <NpcCardEditor
                  key={state.detail.card.id}
                  campaignId={campaignId}
                  card={{ ...state.detail.card, portrait: state.list.cards.find((item) => item.id === state.detail.card!.id)?.portrait ?? state.detail.card.portrait }}
                  draft={state.draft}
                  save={state.save}
                  dirty={dirty}
                  onChange={actions.changeDraft}
                  onSave={actions.save}
                  onDiscard={actions.discardDraft}
                  onReload={() => guard(() => state.selectedId && actions.open(state.selectedId))}
                  onDone={() => guard(() => actions.setMode('view'))}
                  onArchive={(archived) => actions.setArchived(state.detail.card!.id, archived)}
                  onDelete={(confirmName) => actions.remove(state.detail.card!.id, confirmName)}
                  onRestore={actions.restore}
                  onNotice={actions.notify}
                  onPortraitChanged={actions.reload}
                />
              ) : (
                <NpcCardView campaignId={campaignId} card={{ ...state.detail.card, portrait: state.list.cards.find((item) => item.id === state.detail.card!.id)?.portrait ?? state.detail.card.portrait }} onEdit={() => actions.setMode('edit')} disabled={busy} />
              )
            ) : (
              <section className="placeholder npc-empty-editor">
                <span className="placeholder-mark" aria-hidden="true" />
                <h4>Selecione uma ficha</h4>
                <p>Escolha uma ficha na lista para ver os detalhes, ou crie uma ficha nova.</p>
              </section>
            )}
          </section>
        </div>
      )}

      {assistantOpen && (
        <AssistantDialog
          campaignId={campaignId}
          kind="npc"
          returnFocusRef={assistantReturnRef}
          onClose={() => setAssistantOpen(false)}
          onApplied={() => {
            actions.notify('Plano do assistente aplicado.')
            actions.reload()
          }}
        />
      )}

      {pending && (
        <DiscardChangesDialog
          onKeepEditing={() => setPending(null)}
          onDiscard={() => {
            const next = pending
            setPending(null)
            setCreateDirty(false)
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

interface NpcCardRowProps {
  campaignId: string
  card: NpcCardSummary
  selected: boolean
  first: boolean
  last: boolean
  reorderBlocked: boolean
  busy: boolean
  onOpen: () => void
  onMove: (delta: -1 | 1) => void
  onToggleActive: (enabled: boolean) => void
}

function NpcCardRow({ campaignId, card, selected, first, last, reorderBlocked, busy, onOpen, onMove, onToggleActive }: NpcCardRowProps) {
  const status = statusOf(card)
  return (
    <li className={`npc-row${selected ? ' is-selected' : ''}${status === 'archived' ? ' is-archived' : ''}`}>
      <button
        type="button"
        className="npc-row-open"
        onClick={onOpen}
        aria-current={selected ? 'true' : undefined}
        aria-label={`${card.name}. ${NPC_STATUS_LABEL[status]}. Versão ${card.version}.`}
      >
        <NpcPortrait campaignId={campaignId} cardId={card.id} name={card.name} portrait={card.portrait} size="thumb" color={card.color} />
        <span className="npc-row-title">
          <span className="npc-dot" style={{ background: card.color }} aria-hidden="true" />
          {card.name}
        </span>
        {card.excerpt ? <span className="npc-row-excerpt">{card.excerpt}</span> : null}
        <span className="npc-row-meta">
          <span className={`gm-status is-${status}`}>{NPC_STATUS_LABEL[status]}</span>
          <span>v{card.version}</span>
          {card.tags.length > 0 && <span>{card.tags.join(', ')}</span>}
        </span>
      </button>
      <div className="npc-row-tools">
        <button
          type="button"
          className="icon-btn"
          onClick={() => onMove(-1)}
          disabled={first || busy || reorderBlocked}
          aria-label={`Subir prioridade de ${card.name}`}
        >
          ↑
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={() => onMove(1)}
          disabled={last || busy || reorderBlocked}
          aria-label={`Descer prioridade de ${card.name}`}
        >
          ↓
        </button>
        <label className="npc-switch">
          <input
            type="checkbox"
            checked={card.enabled}
            disabled={busy || card.archived}
            onChange={(event) => onToggleActive(event.target.checked)}
            aria-label={`Usar ${card.name} no conjunto narrativo`}
          />
          <span>{card.enabled ? 'Ativa' : 'Inativa'}</span>
        </label>
      </div>
    </li>
  )
}

interface NpcCreateFormProps {
  suggestedColor: string
  busy: boolean
  onDirtyChange: (dirty: boolean) => void
  onBusyChange: (busy: boolean) => void
  onCancel: () => void
  onCreate: (input: NewNpcCardInput) => Promise<boolean>
}

// Criação rápida: nome, cor, papel e descrição. Os demais campos são preenchidos na edição da ficha.
function NpcCreateForm({ suggestedColor, busy, onDirtyChange, onBusyChange, onCancel, onCreate }: NpcCreateFormProps) {
  const [draft, setDraft] = useState<NpcDraft>(() => emptyDraft(suggestedColor))
  const [enabled, setEnabled] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const baseId = useId()
  const problem = validateDraft(draft)
  const touched = draft.name.trim().length > 0 || draft.description.trim().length > 0 || draft.role.trim().length > 0

  useEffect(() => {
    onDirtyChange(touched)
  }, [touched, onDirtyChange])
  useEffect(() => {
    onBusyChange(submitting)
  }, [submitting, onBusyChange])
  // Ao sair do formulário (criação concluída ou cancelada), o painel deixa de estar ocupado e de ter alterações pendentes.
  // Sem isso, uma criação bem-sucedida deixava o painel ocupado e bloqueava a edição da ficha recém-criada.
  useEffect(
    () => () => {
      onDirtyChange(false)
      onBusyChange(false)
    },
    [onDirtyChange, onBusyChange],
  )

  async function submit() {
    if (problem || submitting) return
    setSubmitting(true)
    setError(null)
    const created = await onCreate({
      name: draft.name.trim(),
      color: draft.color,
      description: draft.description.trim(),
      role: draft.role.trim(),
      appearance: '',
      personality: '',
      relations: '',
      notes: '',
      tags: [],
      enabled,
    })
    setSubmitting(false)
    if (!created) setError('Não foi possível criar a ficha. Nada foi alterado; seus dados continuam aqui.')
  }

  return (
    <form
      className="npc-create"
      aria-label="Nova ficha"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <h4>Nova ficha</h4>
      <div className="field">
        <label htmlFor={`${baseId}-name`}>Nome</label>
        <input
          id={`${baseId}-name`}
          type="text"
          value={draft.name}
          autoFocus
          aria-invalid={draft.name.trim().length === 0}
          onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
        />
      </div>
      <fieldset className="npc-color-fieldset">
        <legend>Cor da identificação narrativa</legend>
        <NpcColorField value={draft.color} name={draft.name} disabled={submitting} onChange={(color) => setDraft((current) => ({ ...current, color }))} />
      </fieldset>
      <div className="field">
        <label htmlFor={`${baseId}-role`}>Papel na história (opcional)</label>
        <input
          id={`${baseId}-role`}
          type="text"
          value={draft.role}
          onChange={(event) => setDraft((current) => ({ ...current, role: event.target.value }))}
        />
      </div>
      <div className="field">
        <label htmlFor={`${baseId}-description`}>Descrição (opcional)</label>
        <textarea
          id={`${baseId}-description`}
          className="npc-textarea"
          rows={3}
          value={draft.description}
          onChange={(event) => setDraft((current) => ({ ...current, description: event.target.value }))}
        />
        <div className="field-meta">
          <span />
          <span>{formatCharacters(countChars(draft.description))}/2.000</span>
        </div>
      </div>
      <label className="npc-check">
        <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
        Ativa no conjunto narrativo ao criar
      </label>
      {problem && touched && (
        <p className="form-error" role="alert">
          {problem}
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="form-actions">
        <button type="button" className="btn" onClick={onCancel} disabled={busy || submitting}>
          Cancelar
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy || submitting || problem !== null}>
          {submitting ? 'Criando...' : 'Criar ficha'}
        </button>
      </div>
    </form>
  )
}
