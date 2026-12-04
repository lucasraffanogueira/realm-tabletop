// Aviso "o Tabletop mudou fora do painel" (mapa criado pelo chat, tokens gerados): o painel aberto recarrega o mapa e os
// personagens. Só dentro desta página; nada sai do navegador.
const EVENT = 'realm:tabletop-changed'

export function notifyTabletopChanged(campaignId: string): void {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { campaignId } }))
}

export function onTabletopChanged(campaignId: string, listener: () => void): () => void {
  const handler = (event: Event) => {
    if ((event as CustomEvent<{ campaignId: string }>).detail?.campaignId === campaignId) listener()
  }
  window.addEventListener(EVENT, handler)
  return () => window.removeEventListener(EVENT, handler)
}
