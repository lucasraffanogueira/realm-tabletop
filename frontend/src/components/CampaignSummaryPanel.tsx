import { useEffect, useId, useState } from 'react'
import type { RevisionInfo, SummaryOrigin } from '../api/campaignSummaryApi'
import { fetchMemoryStatus, type MemoryStatus } from '../api/memoryApi'
import { useCampaignSummary } from '../hooks/useCampaignSummary'
import { formatDateTime } from '../utils/format'
import { countCharacters, summaryDraftError, SUMMARY_MAX_CHARACTERS } from '../utils/summaryState'
import { RichText } from './RichText'

// Modo de exibição do editor: texto puro para editar, ou a pré-visualização renderizada do que está digitado.
type SummaryMode = 'edit' | 'preview'

interface CampaignSummaryPanelProps {
  campaignId: string
  // Informa a janela de notas se há alterações não salvas (ESC, X e troca de aba pedem confirmação antes).
  onUnsavedChange: (dirty: boolean) => void
  // Informa se há gravação ou restauração em andamento (a janela não fecha nesse intervalo).
  onBusyChange: (busy: boolean) => void
}

const ORIGIN_LABEL: Record<SummaryOrigin, string> = {
  manual: 'Edição manual',
  automatic: 'Automática',
  restore: 'Restauração',
}

const LIMIT_LABEL = SUMMARY_MAX_CHARACTERS.toLocaleString('pt-BR')

// Recarregar substitui o texto digitado: com alterações não salvas, pede confirmação antes.
function ReloadAction({ dirty, disabled, onReload }: { dirty: boolean; disabled: boolean; onReload: () => void }) {
  const [confirming, setConfirming] = useState(false)

  if (confirming) {
    return (
      <>
        <p>Recarregar substitui o texto digitado pela versão atual salva. Deseja continuar?</p>
        <div className="form-actions">
          <button type="button" className="btn" onClick={() => setConfirming(false)}>
            Voltar
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => {
              setConfirming(false)
              onReload()
            }}
          >
            Sim, substituir pela versão atual
          </button>
        </div>
      </>
    )
  }

  return (
    <div className="form-actions">
      <button type="button" className="btn" disabled={disabled} onClick={dirty ? () => setConfirming(true) : onReload}>
        Recarregar versão atual
      </button>
    </div>
  )
}

interface RevisionRowProps {
  revision: RevisionInfo
  isCurrent: boolean
  busy: boolean
  onOpen: (version: number) => void
  onRestore: (version: number) => void
}

function RevisionRow({ revision, isCurrent, busy, onOpen, onRestore }: RevisionRowProps) {
  return (
    <li className={`summary-revision${isCurrent ? ' is-current' : ''}`}>
      <div className="summary-revision-info">
        <strong>Versão {revision.version}</strong>
        <span className="cd-date">
          {ORIGIN_LABEL[revision.origin] ?? revision.origin} · {formatDateTime(revision.createdAt)}
        </span>
      </div>
      <div className="summary-revision-actions">
        {isCurrent && <span className="badge">Atual</span>}
        <button
          type="button"
          className="btn btn-ghost btn-small"
          aria-label={`Ver a versão ${revision.version}`}
          onClick={() => onOpen(revision.version)}
          disabled={busy}
        >
          Ver
        </button>
        {!isCurrent && (
          <button
            type="button"
            className="btn btn-ghost btn-small"
            aria-label={`Restaurar a versão ${revision.version}`}
            onClick={() => onRestore(revision.version)}
            disabled={busy}
          >
            Restaurar
          </button>
        )}
      </div>
    </li>
  )
}

export function CampaignSummaryPanel({ campaignId, onUnsavedChange, onBusyChange }: CampaignSummaryPanelProps) {
  const view = useCampaignSummary(campaignId)
  const { state } = view
  const baseId = useId()
  const editorId = `${baseId}-editor`
  const metaId = `${baseId}-meta`
  const historyId = `${baseId}-history`
  const confirmId = `${baseId}-confirm`

  const dirty = view.dirty
  const saving = state.save === 'saving'
  const restoring = state.restore.status === 'restoring'
  const busy = saving || restoring
  const currentVersion = state.saved?.version ?? 0
  const draftError = summaryDraftError(state.draft)
  const viewing = state.viewing
  const [mode, setMode] = useState<SummaryMode>('edit')
  const [status, setStatus] = useState<MemoryStatus | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const savedVersion = state.saved?.version ?? 0

  // Status real do Auto-Summary: lido do servidor ao abrir e sempre que a versão do resumo muda.
  useEffect(() => {
    let cancelled = false
    void fetchMemoryStatus(campaignId).then((result) => {
      if (cancelled) return
      if (result.ok) {
        setStatus(result.value)
        setStatusError(null)
      } else {
        setStatusError(result.message)
      }
    })
    return () => {
      cancelled = true
    }
  }, [campaignId, savedVersion])

  useEffect(() => {
    onUnsavedChange(dirty)
  }, [dirty, onUnsavedChange])

  useEffect(() => () => onUnsavedChange(false), [onUnsavedChange])

  useEffect(() => {
    onBusyChange(busy)
  }, [busy, onBusyChange])

  useEffect(() => () => onBusyChange(false), [onBusyChange])

  return (
    <div className="cd-panel summary-panel">
      <div className="cd-toolbar">
        <p className="cd-intro">
          Resumo da campanha que evolui com o jogo. Você pode editar manualmente; o Auto-Summary consolida a cada {status?.interval ?? 15} mensagens suas.
        </p>
        <span className="badge">{state.saved ? `Versão ${state.saved.version}` : 'Sem resumo'}</span>
      </div>
      <div className="summary-auto-status" data-testid="auto-summary-status" role="status">
        {status === null && !statusError && <span className="hint">Verificando o Auto-Summary...</span>}
        {statusError && <span className="hint">Status do Auto-Summary indisponível: {statusError}</span>}
        {status !== null && (
          <dl className="summary-auto-grid">
            <div><dt>Auto-Summary</dt><dd>{status.enabled ? (status.providerAvailable ? 'Ligado' : 'Ligado, mas sem provedor de IA ativo') : 'Desligado'}</dd></div>
            <div><dt>Mensagens contadas</dt><dd>{status.playerMessages}</dd></div>
            <div><dt>Consolidado até</dt><dd>{status.processedThrough}</dd></div>
            <div><dt>Próximo disparo</dt><dd>{status.pending ? 'pendente agora' : `na mensagem ${status.nextCheckpoint} (faltam ${Math.max(0, status.nextCheckpoint - status.playerMessages)})`}</dd></div>
            <div><dt>Última atividade</dt><dd>{status.lastEntry ? `${status.lastEntry.type} · ${formatDateTime(status.lastEntry.at)}` : 'nenhuma ainda'}</dd></div>
            <div><dt>Versão do resumo</dt><dd>{status.summaryVersion}</dd></div>
          </dl>
        )}
      </div>

      {state.load === 'loading' && (
        <p className="hint" role="status">
          Carregando resumo...
        </p>
      )}

      {state.load === 'error' && (
        <div className="list-state" role="alert">
          <p className="form-error">{state.loadError}</p>
          <button type="button" className="btn btn-ghost btn-small" onClick={view.reload} disabled={busy}>
            Tentar novamente
          </button>
        </div>
      )}

      {state.load === 'ready' && (
        <>
          {state.saved === null && (
            <p className="hint">
              Esta campanha ainda não tem resumo. Escreva o primeiro texto e salve: ele vira a versão 1 do histórico.
            </p>
          )}

          <div className="summary-mode" role="group" aria-label="Modo de exibição do resumo">
            <button
              type="button"
              className="btn btn-small"
              aria-pressed={mode === 'edit'}
              onClick={() => setMode('edit')}
            >
              Editar
            </button>
            <button
              type="button"
              className="btn btn-small"
              aria-pressed={mode === 'preview'}
              onClick={() => setMode('preview')}
            >
              Pré-visualizar
            </button>
          </div>

          {mode === 'edit' && (
          <div className="field">
            <label htmlFor={editorId}>
              Resumo (Markdown) <span className="field-tag">opcional</span>
            </label>
            <textarea
              id={editorId}
              className="cd-textarea summary-textarea"
              rows={16}
              value={state.draft}
              onChange={(event) => view.setDraft(event.target.value)}
              disabled={busy}
              spellCheck={false}
              aria-invalid={draftError !== null}
              aria-describedby={metaId}
            />
            <div className="field-meta" id={metaId}>
              <span className={draftError !== null ? 'field-error' : undefined} role={draftError !== null ? 'alert' : undefined}>
                {draftError ?? 'Você pode usar Markdown. O texto é salvo exatamente como foi digitado.'}
              </span>
              <span>
                {countCharacters(state.draft).toLocaleString('pt-BR')}/{LIMIT_LABEL}
              </span>
            </div>
          </div>
          )}

          {mode === 'preview' && (
            <section className="summary-preview" aria-label="Pré-visualização do resumo">
              {state.draft.trim().length > 0 ? (
                <RichText source={state.draft} className="cd-content summary-rich" />
              ) : (
                <p className="cd-no-content">Nada para mostrar: o resumo está vazio.</p>
              )}
            </section>
          )}

          <div className="summary-actions">
            <span className={dirty ? 'summary-dirty' : 'hint'}>{dirty ? 'Alterações não salvas' : 'Nenhuma alteração pendente'}</span>
            <button type="button" className="btn btn-primary" onClick={view.save} disabled={!view.canSave}>
              {saving ? 'Salvando...' : state.saved ? 'Salvar nova versão' : 'Criar resumo'}
            </button>
          </div>

          {state.save === 'saved' && state.saveMessage && (
            <p className="hint notice" role="status">
              {state.saveMessage}
            </p>
          )}

          {state.save === 'error' && (
            <p className="form-error" role="alert">
              {state.saveMessage}
            </p>
          )}

          {state.save === 'conflict' && (
            <div className="cd-conflict" role="alert">
              <p>{state.saveMessage}</p>
              {state.conflictVersion !== null && <p>A versão atual salva é a {state.conflictVersion}.</p>}
              <p>Copie o texto se quiser guardá-lo. Para continuar, recarregue a versão atual salva.</p>
              <ReloadAction dirty={dirty} disabled={busy} onReload={view.reload} />
            </div>
          )}

          {state.restore.confirmVersion !== null && (
            <div className="cd-conflict summary-confirm" role="group" aria-labelledby={confirmId}>
              <p id={confirmId}>
                Restaurar a versão {state.restore.confirmVersion} cria uma nova versão com esse texto. O texto atual e todo o
                histórico continuam guardados.
              </p>
              {dirty && <p>As alterações não salvas no editor serão descartadas.</p>}
              <div className="form-actions">
                <button type="button" className="btn" onClick={view.cancelRestore}>
                  Voltar
                </button>
                <button type="button" className="btn btn-primary" onClick={view.confirmRestore} disabled={busy}>
                  Sim, restaurar
                </button>
              </div>
            </div>
          )}

          {state.restore.status === 'restoring' && (
            <p className="hint" role="status">
              Restaurando versão...
            </p>
          )}

          {state.restore.status === 'error' && (
            <p className="form-error" role="alert">
              {state.restore.message}
            </p>
          )}

          {state.restore.status === 'conflict' && (
            <div className="cd-conflict" role="alert">
              <p>{state.restore.message}</p>
              <ReloadAction dirty={dirty} disabled={busy} onReload={view.reload} />
            </div>
          )}

          {state.restore.status === 'idle' && state.restore.message && (
            <p className="hint notice" role="status">
              {state.restore.message}
            </p>
          )}

          {viewing && (
            <section className="summary-viewer" aria-live="polite" aria-label={`Versão ${viewing.version}, somente leitura`}>
              <h3>Versão {viewing.version} (somente leitura)</h3>
              {viewing.status === 'loading' && (
                <p className="hint" role="status">
                  Carregando versão...
                </p>
              )}
              {viewing.status === 'error' && (
                <p className="form-error" role="alert">
                  {viewing.message}
                </p>
              )}
              {viewing.status === 'ready' &&
                (viewing.content ? (
                  <RichText source={viewing.content} className="cd-content summary-content summary-rich" />
                ) : (
                  <p className="cd-no-content">Sem conteúdo.</p>
                ))}
              <div className="form-actions">
                <button type="button" className="btn" onClick={view.closeRevision}>
                  Fechar versão
                </button>
                {viewing.status === 'ready' && viewing.version !== currentVersion && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => view.askRestore(viewing.version)}
                    disabled={busy}
                  >
                    Restaurar esta versão
                  </button>
                )}
              </div>
            </section>
          )}

          <section className="summary-history" aria-labelledby={historyId}>
            <h3 id={historyId}>Histórico de versões</h3>
            {state.history.status === 'loading' && (
              <p className="hint" role="status">
                Carregando histórico...
              </p>
            )}
            {state.history.status === 'error' && (
              <div className="list-state" role="alert">
                <p className="form-error">{state.history.message}</p>
                <button type="button" className="btn btn-ghost btn-small" onClick={view.loadHistory} disabled={busy}>
                  Tentar novamente
                </button>
              </div>
            )}
            {state.history.status === 'ready' && state.history.items.length === 0 && (
              <p className="hint">Nenhuma versão salva ainda.</p>
            )}
            {state.history.items.length > 0 && (
              <ol className="summary-revisions">
                {state.history.items.map((revision) => (
                  <RevisionRow
                    key={revision.id}
                    revision={revision}
                    isCurrent={revision.version === currentVersion}
                    busy={busy}
                    onOpen={view.openRevision}
                    onRestore={view.askRestore}
                  />
                ))}
              </ol>
            )}
          </section>
        </>
      )}
    </div>
  )
}
