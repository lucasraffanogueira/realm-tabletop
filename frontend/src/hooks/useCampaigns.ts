import { useCallback, useEffect, useRef, useState } from 'react'

// Campanha real, como devolvida por GET /api/campaigns (criada e persistida no backend).
export interface RealCampaign {
  id: string
  name: string
  description: string | null
  createdAt: string
  updatedAt: string
}

export type CampaignListStatus = 'loading' | 'ready' | 'error'

export interface CampaignListState {
  status: CampaignListStatus
  campaigns: RealCampaign[]
}

const CAMPAIGNS_URL = '/api/campaigns'
const TIMEOUT_MS = 5000

export function isRealCampaign(value: unknown): value is RealCampaign {
  if (typeof value !== 'object' || value === null) return false
  const c = value as Record<string, unknown>
  return (
    typeof c.id === 'string' &&
    typeof c.name === 'string' &&
    (c.description === null || typeof c.description === 'string') &&
    typeof c.createdAt === 'string' &&
    typeof c.updatedAt === 'string'
  )
}

// Retorna null em qualquer falha. Detalhes técnicos não chegam à interface.
async function fetchCampaigns(): Promise<RealCampaign[] | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const response = await fetch(CAMPAIGNS_URL, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    })
    if (!response.ok) return null
    const data: unknown = await response.json()
    if (typeof data !== 'object' || data === null) return null
    const list = (data as { campaigns?: unknown }).campaigns
    if (!Array.isArray(list) || !list.every(isRealCampaign)) return null
    return list
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export function useCampaigns() {
  const [state, setState] = useState<CampaignListState>({ status: 'loading', campaigns: [] })
  const latestRequest = useRef(0)
  const started = useRef(false)

  // Descarta respostas antigas caso haja recarregamentos seguidos.
  const reload = useCallback(async () => {
    const requestId = ++latestRequest.current
    setState((prev) => ({ status: 'loading', campaigns: prev.campaigns }))
    const campaigns = await fetchCampaigns()
    if (requestId !== latestRequest.current) return
    setState((prev) =>
      campaigns ? { status: 'ready', campaigns } : { status: 'error', campaigns: prev.campaigns },
    )
  }, [])

  // Carregamento inicial: uma vez por página, mesmo com o modo estrito do React em desenvolvimento.
  useEffect(() => {
    if (started.current) return
    started.current = true
    void reload()
  }, [reload])

  // Remove a campanha da lista imediatamente, sem esperar nova consulta ao servidor.
  const removeCampaign = useCallback((id: string) => {
    setState((prev) => ({ ...prev, campaigns: prev.campaigns.filter((c) => c.id !== id) }))
  }, [])

  return { status: state.status, campaigns: state.campaigns, reload, removeCampaign }
}