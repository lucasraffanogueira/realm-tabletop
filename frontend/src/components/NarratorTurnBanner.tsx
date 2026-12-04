import type { NarratorStatus, TurnView } from '../api/narratorApi'
import { canRetryTurn, isTurnPending, narratorModeShortLabel, narratorModeText, turnStatusText } from '../utils/narratorTurnState'

interface NarratorTurnBannerProps {
  status: NarratorStatus | null
  statusError: string | null
  turn: TurnView | null
  busy: boolean
  notices: string[]
  error: string | null
  uncertain: boolean
  onRetry: () => void
  onCancel: () => void
  onResend: () => void
  // Consulta o estado real no servidor (somente leitura): nunca repete a ação.
  onRefresh?: () => void
}

// Faixa compacta do narrador, integrada ao composer (COMANDO 078): uma linha com o estado e, só quando necessário,
// as mensagens e as ações de recuperação. A espera em si aparece no fluxo da conversa, perto da última ação.
// Nunca mostra prompts, chaves ou detalhes técnicos.
export function NarratorTurnBanner(props: NarratorTurnBannerProps) {
  const { status, statusError, turn, busy, notices, error, uncertain } = props
  const pending = isTurnPending(turn)
  // Pendente sem envio em curso nesta tela e sem execução viva no servidor: a rodada ficou para trás (ex.: o servidor
  // foi reiniciado). Pode ser retomada. Pendente COM execução viva (outra aba): só aguardar.
  const runningElsewhere = pending && !busy && turn?.running === true
  const interrupted = pending && !busy && turn?.running !== true
  const retryable = canRetryTurn(turn) || interrupted
  const statusText = turnStatusText(turn)
  const ready = status?.availability.available === true

  return (
    <section className="narrator-banner" aria-label="Estado do narrador">
      <div className="narrator-mode">
        <span className={`narrator-badge${ready && (status?.provider.kind === 'gemini' || status?.provider.kind === 'compatible') ? ' is-real' : ''}${ready ? '' : ' is-off'}`}>{narratorModeShortLabel(status)}</span>
        {(!ready || statusError) && <span className="hint">{statusError ?? narratorModeText(status)}</span>}
      </div>

      {!busy && statusText !== null && (
        <p className="narrator-state" role={turn?.status === 'failed' ? 'alert' : 'status'}>
          {runningElsewhere
            ? 'Uma rodada desta campanha está em andamento no servidor. A tela se atualiza sozinha quando ela terminar.'
            : interrupted
              ? 'A resposta do narrador foi interrompida. Sua ação foi guardada; você pode retomar a resposta.'
              : statusText}
        </p>
      )}
      {uncertain && (
        <p className="narrator-state" role="alert">
          {error ?? 'Não foi possível confirmar o envio. Repita o envio: ele não cria uma segunda ação.'}
        </p>
      )}
      {!uncertain && error !== null && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {notices.length > 0 && (
        <ul className="narrator-notices" aria-label="Avisos de contexto">
          {notices.map((notice) => (
            <li key={notice}>{notice}</li>
          ))}
        </ul>
      )}

      <div className="narrator-actions">
        {uncertain && (
          <button type="button" className="btn btn-primary btn-small" onClick={props.onResend} disabled={busy}>
            Repetir envio
          </button>
        )}
        {retryable && !busy && (
          <button type="button" className="btn btn-primary btn-small" onClick={props.onRetry}>
            {interrupted ? 'Retomar resposta' : 'Repetir resposta'}
          </button>
        )}
        {(interrupted || runningElsewhere) && turn !== null && (
          <button type="button" className="btn btn-ghost btn-small" onClick={props.onCancel}>
            Cancelar resposta
          </button>
        )}
        {props.onRefresh && (pending || error !== null || uncertain) && !busy && (
          <button type="button" className="btn btn-ghost btn-small" onClick={props.onRefresh}>
            Atualizar estado
          </button>
        )}
      </div>
    </section>
  )
}
