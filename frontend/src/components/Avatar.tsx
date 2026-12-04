import { useState } from 'react'
import { portraitUrl, type PortraitSlot } from '../api/portraitsApi'

interface AvatarProps {
  campaignId: string | null
  slot: PortraitSlot
  // Muda quando o retrato é trocado, para o navegador buscar a imagem nova.
  version: number
  label: string
  size?: 'sm' | 'md' | 'lg'
}

// Avatar das mensagens e do PhotoPlayer (COMANDO 078). Imagem local da campanha, com reserva sem imagem:
// iniciais para o protagonista e um selo próprio (arte original, sem asset de terceiros) para o narrador.
export function Avatar({ campaignId, slot, version, label, size = 'md' }: AvatarProps) {
  const [failedKey, setFailedKey] = useState<string | null>(null)
  const key = `${campaignId ?? ''}:${slot}:${version}`
  const showImage = campaignId !== null && failedKey !== key
  const initials =
    label
      .split(/\s+/)
      .filter((part) => part.length > 0)
      .slice(0, 2)
      .map((part) => Array.from(part)[0]?.toUpperCase() ?? '')
      .join('') || '?'
  return (
    <span className={`avatar avatar-${size} avatar-${slot}`} aria-hidden="true">
      {showImage ? (
        <img src={portraitUrl(campaignId, slot, version)} alt="" draggable={false} onError={() => setFailedKey(key)} />
      ) : slot === 'narrator' ? (
        <svg viewBox="0 0 32 32" className="avatar-mark">
          <path d="M16 3 28 10v12L16 29 4 22V10Z" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path d="M16 3v26M4 10l12 7 12-7" fill="none" stroke="currentColor" strokeWidth="1.2" opacity="0.6" />
        </svg>
      ) : (
        <span className="avatar-initials">{initials}</span>
      )}
    </span>
  )
}
