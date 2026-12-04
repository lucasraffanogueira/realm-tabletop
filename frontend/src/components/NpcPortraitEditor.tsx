import { useId, useRef, useState } from 'react'
import type { NpcPortraitInfo } from '../api/npcCardsApi'
import { NPC_PORTRAIT_ACCEPT, removeNpcPortrait, uploadNpcPortrait } from '../api/npcPortraitsApi'
import { NpcPortrait } from './NpcPortrait'

interface NpcPortraitEditorProps {
  campaignId: string
  cardId: string
  name: string
  color: string
  portrait?: NpcPortraitInfo
  // Avisa o painel que a imagem mudou (para atualizar a grade).
  onChanged: () => void
}

type Status = { tone: 'ok' | 'error' | 'busy'; text: string } | null

// Retrato da ficha: escolher, substituir e remover (com confirmação). Cada operação grava na hora, separada do texto da ficha.
export function NpcPortraitEditor({ campaignId, cardId, name, color, portrait, onChanged }: NpcPortraitEditorProps) {
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [current, setCurrent] = useState<NpcPortraitInfo | undefined>(portrait)
  const [status, setStatus] = useState<Status>(null)
  const [confirmReplace, setConfirmReplace] = useState<File | null>(null)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const has = current?.hasPortrait === true
  const busy = status?.tone === 'busy'

  async function send(file: File) {
    setConfirmReplace(null)
    setStatus({ tone: 'busy', text: 'Enviando imagem...' })
    const result = await uploadNpcPortrait(campaignId, cardId, file)
    if (!result.ok) {
      setStatus({ tone: 'error', text: result.message })
      return
    }
    setCurrent({ hasPortrait: true, hasThumb: result.thumbnail !== false, version: Date.now() })
    setStatus({ tone: 'ok', text: result.thumbnail === false ? 'Imagem guardada, mas a miniatura da grade não foi gerada (a grade mostra a imagem padrão).' : 'Imagem guardada.' })
    onChanged()
  }

  function picked(file: File | undefined) {
    if (inputRef.current) inputRef.current.value = ''
    if (!file) return
    // Substituir uma imagem existente pede confirmação antes de enviar.
    if (has) setConfirmReplace(file)
    else void send(file)
  }

  async function remove() {
    setConfirmRemove(false)
    setStatus({ tone: 'busy', text: 'Removendo imagem...' })
    const result = await removeNpcPortrait(campaignId, cardId)
    if (!result.ok) {
      setStatus({ tone: 'error', text: result.message })
      return
    }
    setCurrent({ hasPortrait: false, hasThumb: false, version: null })
    setStatus({ tone: 'ok', text: 'Imagem removida. A ficha usa a imagem padrão.' })
    onChanged()
  }

  return (
    <section className="npc-portrait-editor" aria-label="Retrato do NPC">
      <NpcPortrait campaignId={campaignId} cardId={cardId} name={name} portrait={current} size="full" color={color} />
      <div className="npc-portrait-actions">
        <p className="hint">PNG, JPEG ou WebP, até 40 MB. A imagem fica guardada só neste computador, em pasta da aplicação.</p>
        <input id={inputId} ref={inputRef} className="npc-file-input" type="file" accept={NPC_PORTRAIT_ACCEPT} aria-label="Arquivo de imagem do retrato" onChange={(event) => picked(event.target.files?.[0])} />
        <div className="form-actions">
          <button type="button" className="btn btn-small" disabled={busy} onClick={() => inputRef.current?.click()}>
            {has ? 'Substituir imagem' : 'Escolher imagem'}
          </button>
          {has && (
            <button type="button" className="btn btn-small btn-ghost" disabled={busy} onClick={() => setConfirmRemove(true)}>
              Remover imagem
            </button>
          )}
        </div>
        {confirmReplace && (
          <div className="cd-confirm" role="group" aria-label="Confirmar substituição da imagem">
            <p>Substituir o retrato atual por <strong>{confirmReplace.name}</strong>? A imagem anterior deixa de existir.</p>
            <div className="form-actions">
              <button type="button" className="btn btn-small" onClick={() => setConfirmReplace(null)}>
                Cancelar
              </button>
              <button type="button" className="btn btn-small btn-primary" onClick={() => void send(confirmReplace)}>
                Substituir
              </button>
            </div>
          </div>
        )}
        {confirmRemove && (
          <div className="cd-confirm" role="group" aria-label="Confirmar remoção da imagem">
            <p>Remover o retrato de <strong>{name}</strong>? A ficha volta a usar a imagem padrão.</p>
            <div className="form-actions">
              <button type="button" className="btn btn-small" onClick={() => setConfirmRemove(false)}>
                Cancelar
              </button>
              <button type="button" className="btn btn-small btn-danger" onClick={() => void remove()}>
                Remover imagem
              </button>
            </div>
          </div>
        )}
        {status && (
          <p className={status.tone === 'error' ? 'form-error' : 'hint'} role={status.tone === 'error' ? 'alert' : 'status'}>
            {status.text}
          </p>
        )}
      </div>
    </section>
  )
}
