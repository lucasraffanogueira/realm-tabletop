import { useEffect, useRef, useState } from 'react'
import { uploadBackTokenImage, uploadTokenImage } from '../api/imageAiApi'
import type { TabletopToken } from '../api/tabletopApi'
import { updateCharacterToken } from '../api/tabletopScenariosApi'

// Cartão do token selecionado no mapa: subir a imagem do token e ajustar o tamanho daquele personagem.
// O tamanho aparece no mapa enquanto a barra se move e é salvo logo depois (vale para o personagem em todo cenário).
const MIN = 20
const MAX = 400

export function TokenCard({
  campaignId,
  token,
  onClose,
  onChanged,
  onScaleDraft,
  flipped,
  onFlip,
  hasBack,
  facingBack,
  onToggleBack,
}: {
  campaignId: string
  token: TabletopToken
  onClose: () => void
  onChanged: () => void
  onScaleDraft: (characterId: string, scale: number | null) => void
  // Token espelhado para o outro lado (só visual) e o botão que alterna isso.
  flipped: boolean
  onFlip: (characterId: string) => void
  // Token de costas: se o personagem tem a imagem, se está virado de costas agora, e o botão que alterna.
  hasBack: boolean
  facingBack: boolean
  onToggleBack: (characterId: string) => void
}) {
  const characterId = token.characterId ?? ''
  const input = useRef<HTMLInputElement>(null)
  const backInput = useRef<HTMLInputElement>(null)
  const saved = Math.round((token.tokenScale ?? 1) * 100)
  const [percent, setPercent] = useState(saved)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null)

  // Salva o tamanho uma pausa curta depois do último movimento da barra.
  useEffect(() => {
    if (percent === saved || characterId === '') return undefined
    const timer = window.setTimeout(() => {
      void updateCharacterToken(campaignId, characterId, { tokenScale: percent / 100 }).then((result) => {
        if (result.ok) onChanged()
        else setNote({ text: result.message, error: true })
      })
    }, 400)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [percent])

  async function uploadBack(file: File | undefined) {
    if (!file || characterId === '') return
    setBusy(true)
    setNote(null)
    const result = await uploadBackTokenImage(campaignId, characterId, file)
    setBusy(false)
    if (result.ok) {
      setNote({ text: 'Token de costas guardado. Use "De costas" para virar o token no mapa.', error: false })
      onChanged()
    } else setNote({ text: result.message, error: true })
  }

  async function upload(file: File | undefined) {
    if (!file || characterId === '') return
    setBusy(true)
    setNote(null)
    const result = await uploadTokenImage(campaignId, characterId, file)
    setBusy(false)
    if (result.ok) {
      setNote({ text: 'Token guardado.', error: false })
      onChanged()
    } else setNote({ text: result.message, error: true })
  }

  return (
    <div className="tt-token-card" role="dialog" aria-label={`Token de ${token.name}`}>
      <div className="tt-token-card-head">
        <strong>{token.name}</strong>
        <button type="button" className="btn btn-ghost btn-small" aria-label="Fechar o cartão do token" onClick={onClose}>
          ×
        </button>
      </div>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        aria-label={`Arquivo do token de ${token.name}`}
        onChange={(event) => {
          void upload(event.target.files?.[0])
          event.target.value = ''
        }}
      />
      <div className="tt-token-card-actions">
        <button type="button" className="btn btn-small" onClick={() => input.current?.click()} disabled={busy || characterId === ''}>
          Subir token
        </button>
        <button type="button" className="btn btn-small" aria-pressed={flipped} onClick={() => onFlip(characterId)} disabled={characterId === ''}>
          Girar
        </button>
      </div>
      <input
        ref={backInput}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        aria-label={`Arquivo do token de costas de ${token.name}`}
        onChange={(event) => {
          void uploadBack(event.target.files?.[0])
          event.target.value = ''
        }}
      />
      <div className="tt-token-card-actions">
        <button type="button" className="btn btn-small" onClick={() => backInput.current?.click()} disabled={busy || characterId === ''}>
          {hasBack ? 'Trocar token de costas' : 'Subir token de costas'}
        </button>
        {hasBack && (
          <button type="button" className="btn btn-small" aria-pressed={facingBack} onClick={() => onToggleBack(characterId)}>
            De costas
          </button>
        )}
      </div>
      <label className="tt-token-size">
        <span>Tamanho</span>
        <input
          type="range"
          min={MIN}
          max={MAX}
          step={5}
          value={percent}
          aria-label={`Tamanho do token de ${token.name}`}
          onChange={(event) => {
            const value = Number(event.target.value)
            setPercent(value)
            onScaleDraft(characterId, value / 100)
          }}
        />
        <span>{percent}%</span>
      </label>
      {note && (
        <p className={note.error ? 'form-error' : 'hint'} role={note.error ? 'alert' : 'status'}>
          {note.text}
        </p>
      )}
    </div>
  )
}
