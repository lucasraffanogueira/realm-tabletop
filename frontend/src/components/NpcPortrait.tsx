import { useState } from 'react'
import type { NpcPortraitInfo } from '../api/npcCardsApi'
import { npcPortraitUrl } from '../api/npcPortraitsApi'

interface NpcPortraitProps {
  campaignId: string
  cardId: string
  name: string
  portrait?: NpcPortraitInfo
  // thumb: miniatura da grade; full: retrato inteiro (ficha). Sem imagem, mostra a imagem padrão.
  size: 'thumb' | 'full'
  color?: string
}

// Imagem padrão: silhueta simples com a cor narrativa da ficha. Não depende de arquivo nenhum.
function DefaultPortrait({ color }: { color?: string }) {
  return (
    <svg className="npc-portrait-default" viewBox="0 0 100 100" aria-hidden="true" focusable="false" style={{ color: color ?? 'currentColor' }}>
      <rect width="100" height="100" fill="currentColor" opacity="0.14" />
      <circle cx="50" cy="38" r="17" fill="currentColor" opacity="0.55" />
      <path d="M16 96c2-22 16-34 34-34s32 12 34 34z" fill="currentColor" opacity="0.55" />
    </svg>
  )
}

export function NpcPortrait({ campaignId, cardId, name, portrait, size, color }: NpcPortraitProps) {
  const [failed, setFailed] = useState(false)
  const available = size === 'thumb' ? portrait?.hasThumb === true : portrait?.hasPortrait === true
  // Na grade, retrato sem miniatura mostra a imagem padrão (a imagem inteira, até 40 MB, não é carregada na grade).
  const show = available && !failed
  return (
    <span className={`npc-portrait is-${size}`}>
      {show ? (
        <img src={npcPortraitUrl(campaignId, cardId, size, portrait?.version ?? null)} alt={`Retrato de ${name}`} loading="lazy" decoding="async" onError={() => setFailed(true)} />
      ) : (
        <DefaultPortrait color={color} />
      )}
    </span>
  )
}
