import { useEffect, useState } from 'react'
import { buildSpeakerColorMap } from '../utils/speakerColors'

// Cores das fichas de NPC da campanha (nome -> cor), para colorir as falas na narração.
// Leitura simples: se a lista falhar, as falas usam a paleta de reserva. Recarrega ao trocar de campanha.
export function useNpcNameColors(campaignId: string): ReadonlyMap<string, string> {
  const [state, setState] = useState<{ campaignId: string; colors: ReadonlyMap<string, string> }>({ campaignId: '', colors: new Map() })

  useEffect(() => {
    const controller = new AbortController()
    fetch(`/api/campaigns/${encodeURIComponent(campaignId)}/npc-cards`, { headers: { Accept: 'application/json' }, signal: controller.signal })
      .then((response) => (response.ok ? (response.json() as Promise<{ cards?: Array<{ name: string; color: string; archived?: boolean }> }>) : null))
      .then((data) => {
        if (controller.signal.aborted) return
        setState({ campaignId, colors: buildSpeakerColorMap(Array.isArray(data?.cards) ? data.cards : []) })
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ campaignId, colors: new Map() })
      })
    return () => controller.abort()
  }, [campaignId])

  return state.campaignId === campaignId ? state.colors : new Map()
}
