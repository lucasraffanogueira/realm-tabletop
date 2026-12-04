import { useEffect, useId, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { applyPlan, planCharacterData, planNpc, planTabletop, type AssistantKind, type AssistantPlan, type PlanItem } from '../api/assistantApi'
import { useModal } from '../hooks/useModal'

interface AssistantDialogProps {
  campaignId: string
  kind: AssistantKind
  onClose: () => void
  // Depois de aplicar com sucesso: o painel recarrega os dados.
  onApplied: () => void
  returnFocusRef: RefObject<HTMLElement | null>
}

const TITLE: Record<AssistantKind, string> = { 'character-data': 'Assistente de IA — Character Data', npc: 'Assistente de IA — NPC Cards', tabletop: 'Assistente de IA — Tabletop' }

function ValueBlock({ label, value }: { label: string; value: unknown }) {
  const text = Array.isArray(value) ? value.join(', ') : String(value ?? '')
  const long = text.length > 400
  return (
    <div className="ai-value">
      <strong>{label}</strong>
      {long ? (
        <details>
          <summary>{text.slice(0, 160)}… (ver tudo)</summary>
          <pre>{text}</pre>
        </details>
      ) : (
        <pre>{text.length > 0 ? text : '(vazio)'}</pre>
      )}
    </div>
  )
}

function ItemView({ item }: { item: PlanItem }) {
  const keys = item.after ? Object.keys(item.after) : []
  return (
    <li className={`ai-item is-${item.status}`}>
      <div className="ai-item-head">
        <span className={`ai-badge is-${item.status}`}>{item.status === 'ok' ? 'Será aplicada' : 'Recusada'}</span>
        <strong>{item.summary}</strong>
      </div>
      {item.reason && <p className="form-error">Motivo: {item.reason}</p>}
      {item.status === 'ok' &&
        keys.map((key) => (
          <div key={key} className="ai-diff">
            {item.before && key in item.before && <ValueBlock label={`${key} — antes`} value={item.before[key]} />}
            <ValueBlock label={item.before && key in item.before ? `${key} — depois` : key} value={item.after?.[key]} />
          </div>
        ))}
      {item.inferences && item.inferences.length > 0 && (
        <div className="ai-inferences">
          <strong>Inferências do modelo (não estão na fonte; ficam nas notas, a confirmar):</strong>
          <ul>
            {item.inferences.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </div>
      )}
    </li>
  )
}

// Janela do assistente: instruções → prévia validada → confirmar e aplicar (ou cancelar sem escrever nada).
export function AssistantDialog({ campaignId, kind, onClose, onApplied, returnFocusRef }: AssistantDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const firstRef = useRef<HTMLTextAreaElement>(null)
  const baseId = useId()
  const [instruction, setInstruction] = useState('')
  const [mode, setMode] = useState<'create' | 'update'>('create')
  const [sourceText, setSourceText] = useState('')
  const [useContext, setUseContext] = useState(false)
  const [phase, setPhase] = useState<'edit' | 'planning' | 'preview' | 'confirming' | 'applying'>('edit')
  const [plan, setPlan] = useState<AssistantPlan | null>(null)
  const [error, setError] = useState<string | null>(null)

  const busy = phase === 'planning' || phase === 'applying'
  const { onDialogKeyDown } = useModal({ dialogRef, returnFocusRef, onClose, closeDisabled: busy })
  useEffect(() => {
    firstRef.current?.focus()
  }, [])

  const okCount = plan?.items.filter((item) => item.status === 'ok').length ?? 0
  const rejectedCount = (plan?.items.length ?? 0) - okCount
  const canPlan =
    kind === 'character-data'
      ? instruction.trim().length > 0
      : kind === 'tabletop'
        ? instruction.trim().length > 0 || useContext
        : instruction.trim().length > 0 || sourceText.trim().length > 0 || (mode === 'update' && useContext)

  async function generate() {
    setPhase('planning')
    setError(null)
    setPlan(null)
    const result =
      kind === 'character-data'
        ? await planCharacterData(campaignId, instruction)
        : kind === 'tabletop'
          ? await planTabletop(campaignId, { instruction, useCampaignContext: useContext })
          : await planNpc(campaignId, { mode, instruction, sourceText, useCampaignContext: mode === 'update' && useContext })
    if (!result.ok) {
      setError(result.message)
      setPhase('edit')
      return
    }
    setPlan(result.value)
    setPhase('preview')
  }

  async function confirmApply() {
    if (!plan) return
    setPhase('applying')
    setError(null)
    const result = await applyPlan(campaignId, kind, plan)
    if (!result.ok) {
      setError(result.message)
      // Plano velho ou inválido: a prévia não vale mais; volta para gerar de novo. Nada foi gravado.
      setPlan(null)
      setPhase('edit')
      return
    }
    onApplied()
    onClose()
  }

  return createPortal(
    <div className="modal-backdrop is-nested">
      <div ref={dialogRef} className="form-dialog ai-dialog" role="dialog" aria-modal="true" aria-labelledby={`${baseId}-title`} tabIndex={-1} onKeyDown={onDialogKeyDown}>
        <header className="notes-header">
          <h2 id={`${baseId}-title`} className="notes-title">
            {TITLE[kind]}
          </h2>
          <button type="button" className="icon-btn" onClick={onClose} disabled={busy} aria-label="Fechar o assistente sem aplicar nada">
            ×
          </button>
        </header>

        <div className="form-body ai-body">
          <p className="hint">
            O assistente só <strong>propõe</strong>. Nada é gravado até você confirmar a prévia. Ele nunca exclui nada, e cancelar não altera nada. Usa o modelo escolhido nas Configurações do Narrador (uma chamada ao gerar a prévia).
          </p>

          {kind === 'npc' && (
            <fieldset className="ai-modes" disabled={busy}>
              <legend>O que fazer</legend>
              <label>
                <input type="radio" name={`${baseId}-mode`} checked={mode === 'create'} onChange={() => setMode('create')} /> Criar NPC (de uma ficha colada ou de uma descrição)
              </label>
              <label>
                <input type="radio" name={`${baseId}-mode`} checked={mode === 'update'} onChange={() => setMode('update')} /> Atualizar NPC(s) existentes
              </label>
            </fieldset>
          )}

          <div className="field">
            <label htmlFor={`${baseId}-instruction`}>{kind === 'npc' ? 'Descrição ou instruções' : 'Instruções'}</label>
            <textarea
              id={`${baseId}-instruction`}
              ref={firstRef}
              className="npc-textarea"
              rows={4}
              value={instruction}
              disabled={busy}
              placeholder={
                kind === 'character-data'
                  ? 'Ex.: crie uma pasta "Aliados" e uma seção para o Zoro dentro dela; acrescente a idade 25 no Perfil.'
                  : kind === 'tabletop'
                    ? 'Ex.: coloque o Kael em C4 e três guardas em volta; mova o Guarda 2 cinco casas para o norte.'
                    : 'Ex.: crie o Garp como vice-almirante da Marinha.'
              }
              onChange={(event) => setInstruction(event.target.value)}
            />
          </div>

          {kind === 'npc' && (
            <>
              <div className="field">
                <label htmlFor={`${baseId}-source`}>Ficha colada ou texto-fonte (opcional)</label>
                <textarea id={`${baseId}-source`} className="npc-textarea" rows={5} value={sourceText} disabled={busy} onChange={(event) => setSourceText(event.target.value)} />
              </div>
              {mode === 'update' && (
                <label className="npc-check">
                  <input type="checkbox" checked={useContext} disabled={busy} onChange={(event) => setUseContext(event.target.checked)} />
                  Usar o contexto da campanha (resumo e últimas mensagens) como fonte
                </label>
              )}
            </>
          )}

          {kind === 'tabletop' && (
            <label className="npc-check">
              <input type="checkbox" checked={useContext} disabled={busy} onChange={(event) => setUseContext(event.target.checked)} />
              Usar a cena da campanha (resumo e últimas mensagens) como fonte
            </label>
          )}

          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}

          {phase === 'planning' && (
            <p className="hint" role="status">
              Consultando o modelo e validando o plano... (nada é gravado)
            </p>
          )}

          {plan && (phase === 'preview' || phase === 'confirming' || phase === 'applying') && (
            <section aria-label="Prévia do plano" className="ai-preview">
              <h3>
                Prévia: {okCount} {okCount === 1 ? 'operação válida' : 'operações válidas'}
                {rejectedCount > 0 ? `, ${rejectedCount} recusada(s)` : ''}
              </h3>
              <p className="hint">
                Modelo: {plan.provider} · {(plan.durationMs / 1000).toFixed(1)} s. As operações recusadas não serão aplicadas.
              </p>
              {plan.items.length === 0 && <p className="hint">O assistente não propôs nenhuma mudança.</p>}
              <ol className="ai-items">
                {plan.items.map((item) => (
                  <ItemView key={item.index} item={item} />
                ))}
              </ol>
            </section>
          )}

          {phase === 'confirming' && plan && (
            <div className="cd-confirm" role="group" aria-label="Confirmar aplicação">
              <p>
                Aplicar <strong>{okCount}</strong> {okCount === 1 ? 'operação' : 'operações'} agora? Tudo é gravado junto, ou nada.
              </p>
              <div className="form-actions">
                <button type="button" className="btn" onClick={() => setPhase('preview')}>
                  Voltar à prévia
                </button>
                <button type="button" className="btn btn-primary" onClick={() => void confirmApply()}>
                  Confirmar e aplicar
                </button>
              </div>
            </div>
          )}

          <div className="form-actions">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>
              Cancelar
            </button>
            {phase !== 'confirming' && (
              <button type="button" className="btn" onClick={() => void generate()} disabled={!canPlan || busy}>
                {plan ? 'Gerar de novo' : 'Gerar prévia'}
              </button>
            )}
            {plan && phase === 'preview' && (
              <button type="button" className="btn btn-primary" onClick={() => setPhase('confirming')} disabled={okCount === 0}>
                Aplicar {okCount} {okCount === 1 ? 'operação' : 'operações'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
