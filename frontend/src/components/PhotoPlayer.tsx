import { useRef, useState } from 'react'
import { PORTRAIT_ACCEPT, portraitUrl, removePortrait, uploadPortrait, type PortraitSlot } from '../api/portraitsApi'
import { Avatar } from './Avatar'
import { ProtagonistTokenSlot } from './CharacterImageSlots'

interface PhotoPlayerProps {
  campaignId: string
  // Reconhece o protagonista no Tabletop mesmo quando ele foi cadastrado como NPC (campanha com o nome do herói).
  campaignName?: string
  playerVersion: number
  narratorVersion: number
  onChanged: (slot: PortraitSlot) => void
}

// PhotoPlayer (COMANDO 078): retrato do protagonista no início da conversa, com envio, troca e remoção controlados, e o
// avatar do narrador. As imagens são locais (escolhidas pelo usuário) e ficam só nesta máquina.
// Não há geração de imagem por IA aqui: isso é escopo separado e nenhum serviço é chamado.
export function PhotoPlayer({ campaignId, campaignName = '', playerVersion, narratorVersion, onChanged }: PhotoPlayerProps) {
  const playerInput = useRef<HTMLInputElement>(null)
  const narratorInput = useRef<HTMLInputElement>(null)
  const [hasPlayerImage, setHasPlayerImage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<PortraitSlot | null>(null)
  const playerKey = `${campaignId}:${playerVersion}`

  async function handleFile(slot: PortraitSlot, file: File | undefined) {
    if (!file) return
    setBusy(true)
    setMessage(null)
    const result = await uploadPortrait(campaignId, slot, file)
    setBusy(false)
    if (result.ok) {
      setMessage({ text: slot === 'player' ? 'Retrato do protagonista guardado.' : 'Avatar do narrador guardado.', error: false })
      onChanged(slot)
    } else {
      setMessage({ text: result.message, error: true })
    }
  }

  async function handleRemove(slot: PortraitSlot) {
    setConfirmRemove(null)
    setBusy(true)
    const result = await removePortrait(campaignId, slot)
    setBusy(false)
    setMessage(result.ok ? { text: 'Imagem removida. O avatar padrão volta a ser usado.', error: false } : { text: result.message, error: true })
    if (result.ok) onChanged(slot)
  }

  return (
    <section className="photo-player" aria-label="PhotoPlayer: retrato do protagonista">
      <div className="photo-player-media">
      <div className="photo-player-frame">
        <img
          key={playerKey}
          src={portraitUrl(campaignId, 'player', playerVersion)}
          alt="Retrato do protagonista"
          className={hasPlayerImage === playerKey ? '' : 'is-hidden'}
          onLoad={() => setHasPlayerImage(playerKey)}
          onError={() => setHasPlayerImage(null)}
        />
        {hasPlayerImage !== playerKey && (
          <div className="photo-player-empty">
            <Avatar campaignId={null} slot="player" version={0} label="Protagonista" size="lg" />
            <p>Sem retrato do protagonista. Escolha uma imagem sua (PNG, JPEG ou WebP, até 20 MB). Ela fica só neste computador.</p>
          </div>
        )}
      </div>
      {/* Token do protagonista ao lado da photoplay: o mesmo que aparece no mapa do Tabletop. */}
      <ProtagonistTokenSlot campaignId={campaignId} campaignName={campaignName} />
      </div>
      <div className="photo-player-actions">
        <input ref={playerInput} type="file" accept={PORTRAIT_ACCEPT} hidden onChange={(event) => { void handleFile('player', event.target.files?.[0]); event.target.value = '' }} />
        <input ref={narratorInput} type="file" accept={PORTRAIT_ACCEPT} hidden onChange={(event) => { void handleFile('narrator', event.target.files?.[0]); event.target.value = '' }} />
        <button type="button" className="btn btn-small btn-primary" disabled={busy} onClick={() => playerInput.current?.click()}>
          {hasPlayerImage === playerKey ? 'Trocar retrato' : 'Enviar retrato'}
        </button>
        {hasPlayerImage === playerKey && (
          <button type="button" className="btn btn-small btn-ghost" disabled={busy} onClick={() => setConfirmRemove('player')}>
            Remover retrato
          </button>
        )}
        <span className="photo-player-narrator">
          <Avatar campaignId={campaignId} slot="narrator" version={narratorVersion} label="Narrador" size="sm" />
          <button type="button" className="btn btn-small" disabled={busy} onClick={() => narratorInput.current?.click()}>
            Avatar do narrador
          </button>
          <button type="button" className="btn btn-small btn-ghost" disabled={busy} onClick={() => setConfirmRemove('narrator')}>
            Remover avatar do narrador
          </button>
        </span>
      </div>
      {confirmRemove !== null && (
        <div className="photo-player-confirm" role="alertdialog" aria-label="Confirmar remoção da imagem">
          <span>Remover {confirmRemove === 'player' ? 'o retrato do protagonista' : 'o avatar do narrador'}? A imagem é apagada deste computador.</span>
          <button type="button" className="btn btn-small btn-danger" onClick={() => void handleRemove(confirmRemove)}>
            Remover
          </button>
          <button type="button" className="btn btn-small btn-ghost" onClick={() => setConfirmRemove(null)}>
            Manter
          </button>
        </div>
      )}
      {message && (
        <p className={message.error ? 'form-error' : 'hint'} role={message.error ? 'alert' : 'status'}>
          {message.text}
        </p>
      )}
    </section>
  )
}
