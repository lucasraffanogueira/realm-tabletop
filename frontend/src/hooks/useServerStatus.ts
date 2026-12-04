import { useEffect, useState } from 'react'

export type ServerState = 'checking' | 'connected' | 'unavailable'

const HEALTH_URL = '/api/health'
const TIMEOUT_MS = 4000

// Uma única verificação por carregamento da página. O resultado é compartilhado,
// inclusive quando o React executa os efeitos duas vezes em desenvolvimento.
let pendingCheck: Promise<ServerState> | null = null

function isValidHealth(data: unknown): boolean {
  if (typeof data !== 'object' || data === null) return false
  const body = data as { status?: unknown; name?: unknown }
  return body.status === 'ok' && body.name === 'realm-tabletop'
}

async function checkServer(): Promise<ServerState> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const response = await fetch(HEALTH_URL, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    })
    if (!response.ok) return 'unavailable'
    const data: unknown = await response.json()
    return isValidHealth(data) ? 'connected' : 'unavailable'
  } catch {
    // Erros técnicos ficam fora da interface: o estado vira apenas "indisponível".
    return 'unavailable'
  } finally {
    clearTimeout(timer)
  }
}

export function useServerStatus(): ServerState {
  const [state, setState] = useState<ServerState>('checking')

  useEffect(() => {
    let active = true
    if (!pendingCheck) pendingCheck = checkServer()
    pendingCheck.then((result) => {
      if (active) setState(result)
    })
    return () => {
      active = false
    }
  }, [])

  return state
}