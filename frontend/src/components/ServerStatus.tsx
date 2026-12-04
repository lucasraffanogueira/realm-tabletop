import type { ServerState } from '../hooks/useServerStatus'

const LABELS: Record<ServerState, string> = {
  checking: 'Verificando servidor...',
  connected: 'Servidor local conectado',
  unavailable: 'Servidor local indisponível',
}

// Indicador discreto do backend local. Não bloqueia nenhuma outra parte da interface.
export function ServerStatus({ state }: { state: ServerState }) {
  return (
    <p className={`server-status is-${state}`} role="status">
      <span className="server-dot" aria-hidden="true" />
      {LABELS[state]}
    </p>
  )
}