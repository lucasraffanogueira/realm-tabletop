import { useEffect, useRef, useState } from 'react'
import { deleteTokenImage, tokenImageUrl, uploadTokenImage } from '../api/imageAiApi'
import { PORTRAIT_ACCEPT, portraitFileError, portraitUrl, removePortrait, uploadPortrait } from '../api/portraitsApi'
import { ensureNpcCharacter, fetchCharacters } from '../api/tabletopScenariosApi'
import { TokenGenerator } from './ImageAiPanels'
import { protagonistOf } from '../utils/autoScenario'

// Slots visíveis de imagem: retrato (o do protagonista) e token do Tabletop. Cada um tem envio, troca, visualização e remoção.
// O token pertence ao personagem persistente (tabletop_characters): não há cópia nova do arquivo por cenário.

type Note = { text: string; error: boolean } | null

// Retrato do protagonista: o mesmo arquivo usado no chat (slot "player"), agora também na ficha.
export function PlayerPortraitSlot({ campaignId }: { campaignId: string }) {
  const input = useRef<HTMLInputElement>(null)
  const [version, setVersion] = useState(0)
  const [hasImage, setHasImage] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<Note>(null)

  async function pick(file: File | undefined) {
    if (!file) return
    const problem = portraitFileError(file)
    if (problem) {
      setNote({ text: problem, error: true })
      return
    }
    setBusy(true)
    const result = await uploadPortrait(campaignId, 'player', file)
    setBusy(false)
    if (result.ok) {
      setHasImage(null)
      setVersion(Date.now())
      setNote({ text: 'Retrato guardado.', error: false })
    } else setNote({ text: result.message, error: true })
  }

  async function remove() {
    setBusy(true)
    const result = await removePortrait(campaignId, 'player')
    setBusy(false)
    if (result.ok) {
      setHasImage(false)
      setVersion(Date.now())
      setNote({ text: 'Retrato removido. O avatar padrão volta a ser usado.', error: false })
    } else setNote({ text: result.message, error: true })
  }

  return (
    <div className="char-image-slot" role="group" aria-label="Retrato do protagonista">
      <div className="char-image-frame">
        {hasImage !== false && (
          <img key={version} src={portraitUrl(campaignId, 'player', version)} alt="Retrato do protagonista" onLoad={() => setHasImage(true)} onError={() => setHasImage(false)} />
        )}
        {hasImage === false && <span className="char-image-empty">Sem retrato</span>}
      </div>
      <div className="char-image-actions">
        <input ref={input} type="file" accept={PORTRAIT_ACCEPT} hidden aria-label="Arquivo do retrato do protagonista" onChange={(event) => { void pick(event.target.files?.[0]); event.target.value = '' }} />
        <button type="button" className="sheet-btn" onClick={() => input.current?.click()} disabled={busy}>
          {hasImage ? 'Trocar retrato' : 'Enviar retrato'}
        </button>
        {hasImage === true && (
          <button type="button" className="sheet-btn" onClick={() => void remove()} disabled={busy}>
            Remover retrato
          </button>
        )}
      </div>
      {note && (
        <p className={note.error ? 'form-error' : 'hint'} role={note.error ? 'alert' : 'status'}>
          {note.text}
        </p>
      )}
    </div>
  )
}

// Token de um personagem do Tabletop: envio, troca, visualização e remoção. Sem personagem, explica como obter um.
export function TokenSlot({ campaignId, characterId, emptyHint }: { campaignId: string; characterId: string | null; emptyHint: string }) {
  if (characterId === null) {
    return (
      <div className="char-image-slot" role="group" aria-label="Token no Tabletop">
        <div className="char-image-frame">
          <span className="char-image-empty">Sem token</span>
        </div>
        <p className="hint">{emptyHint}</p>
      </div>
    )
  }
  return <TokenSlotEditor key={characterId} campaignId={campaignId} characterId={characterId} />
}

function TokenSlotEditor({ campaignId, characterId }: { campaignId: string; characterId: string }) {
  const input = useRef<HTMLInputElement>(null)
  const [version, setVersion] = useState(0)
  const [hasImage, setHasImage] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<Note>(null)

  async function pick(file: File | undefined) {
    if (!file) return
    setBusy(true)
    const result = await uploadTokenImage(campaignId, characterId, file)
    setBusy(false)
    if (result.ok) {
      setHasImage(null)
      setVersion(Date.now())
      setNote({ text: 'Token guardado. Ele aparece no mapa do Tabletop.', error: false })
    } else setNote({ text: result.message, error: true })
  }

  async function remove() {
    setBusy(true)
    const result = await deleteTokenImage(campaignId, characterId)
    setBusy(false)
    if (result.ok) {
      setHasImage(false)
      setVersion(Date.now())
      setNote({ text: 'Token removido. O marcador padrão volta a aparecer.', error: false })
    } else setNote({ text: result.message, error: true })
  }

  return (
    <div className="char-image-slot" role="group" aria-label="Token no Tabletop">
      <div className="char-image-frame">
        {hasImage !== false && (
          <img key={version} src={tokenImageUrl(campaignId, characterId, version)} alt="Token do personagem" onLoad={() => setHasImage(true)} onError={() => setHasImage(false)} />
        )}
        {hasImage === false && <span className="char-image-empty">Sem token</span>}
      </div>
      <div className="char-image-actions">
        <input ref={input} type="file" accept={PORTRAIT_ACCEPT} hidden aria-label="Arquivo do token" onChange={(event) => { void pick(event.target.files?.[0]); event.target.value = '' }} />
        <button type="button" className="sheet-btn" onClick={() => input.current?.click()} disabled={busy}>
          {hasImage ? 'Trocar token' : 'Enviar token'}
        </button>
        {hasImage === true && (
          <button type="button" className="sheet-btn" onClick={() => void remove()} disabled={busy}>
            Remover token
          </button>
        )}
      </div>
      {note && (
        <p className={note.error ? 'form-error' : 'hint'} role={note.error ? 'alert' : 'status'}>
          {note.text}
        </p>
      )}
    </div>
  )
}

// Slots do protagonista na ficha: retrato e token (o token vem do personagem "player" do Tabletop).
export function CharacterImageSlots({ campaignId }: { campaignId: string }) {
  const [playerId, setPlayerId] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    let alive = true
    void fetchCharacters(campaignId).then((result) => {
      if (!alive) return
      if (result.ok) setPlayerId(result.value.characters.find((character) => character.kind === 'player')?.id ?? null)
      else setPlayerId(null)
    })
    return () => {
      alive = false
    }
  }, [campaignId])
  return (
    <section className="char-image-row" aria-label="Imagens do protagonista">
      <PlayerPortraitSlot campaignId={campaignId} />
      <TokenSlot
        campaignId={campaignId}
        characterId={playerId ?? null}
        emptyHint={playerId === undefined ? 'Carregando o token...' : 'O protagonista ainda não tem personagem no Tabletop. O token aparece aqui quando ele entrar num mapa.'}
      />
    </section>
  )
}

// Token do protagonista ao lado da photoplay: o personagem do tipo jogador ou, sem ele, o que tem o nome da campanha.
export function ProtagonistTokenSlot({ campaignId, campaignName }: { campaignId: string; campaignName: string }) {
  const [characterId, setCharacterId] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    let alive = true
    void fetchCharacters(campaignId).then((result) => {
      if (!alive) return
      setCharacterId(result.ok ? (protagonistOf(result.value.characters, campaignName)?.id ?? null) : null)
    })
    return () => {
      alive = false
    }
  }, [campaignId, campaignName])
  return (
    <TokenSlot
      campaignId={campaignId}
      characterId={characterId ?? null}
      emptyHint={characterId === undefined ? 'Carregando o token...' : 'O token aparece aqui quando seu personagem entrar num mapa do Tabletop.'}
    />
  )
}

// Token da NPC: pode ser enviado ou gerado com IA ANTES de a NPC entrar em algum cenário. A ficha ganha o personagem na hora
// (sem colocar nada no mapa). Quando a NPC estiver num cenário, o token aparece lá sozinho.
export function NpcTokenSlot({ campaignId, cardId }: { campaignId: string; cardId: string }) {
  const input = useRef<HTMLInputElement>(null)
  const [characterId, setCharacterId] = useState<string | null | undefined>(undefined)
  const [version, setVersion] = useState(0)
  const [hasImage, setHasImage] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<Note>(null)

  useEffect(() => {
    let alive = true
    void fetchCharacters(campaignId).then((result) => {
      if (!alive) return
      if (result.ok) setCharacterId(result.value.characters.find((character) => character.npcCardId === cardId)?.id ?? null)
      else setCharacterId(null)
    })
    return () => {
      alive = false
    }
  }, [campaignId, cardId])

  // Garante o personagem da ficha (criado se preciso, sem colocar no mapa) e devolve o id.
  async function ensureCharacter(): Promise<string | null> {
    if (characterId) return characterId
    const result = await ensureNpcCharacter(campaignId, cardId)
    if (!result.ok) {
      setNote({ text: result.message, error: true })
      return null
    }
    setCharacterId(result.value.character.id)
    return result.value.character.id
  }

  async function pick(file: File | undefined) {
    if (!file) return
    setBusy(true)
    setNote(null)
    const id = await ensureCharacter()
    if (id === null) {
      setBusy(false)
      return
    }
    const result = await uploadTokenImage(campaignId, id, file)
    setBusy(false)
    if (result.ok) {
      setHasImage(null)
      setVersion(Date.now())
      setNote({ text: 'Token guardado. Ele aparece no mapa quando a NPC estiver nele.', error: false })
    } else setNote({ text: result.message, error: true })
  }

  async function remove() {
    if (!characterId) return
    setBusy(true)
    const result = await deleteTokenImage(campaignId, characterId)
    setBusy(false)
    if (result.ok) {
      setHasImage(false)
      setVersion(Date.now())
      setNote({ text: 'Token removido.', error: false })
    } else setNote({ text: result.message, error: true })
  }

  const loaded = characterId !== undefined
  return (
    <section className="char-image-row" aria-label="Token do NPC">
      <div className="char-image-slot" role="group" aria-label="Token no Tabletop">
        <div className="char-image-frame">
          {characterId && hasImage !== false && (
            <img key={version} src={tokenImageUrl(campaignId, characterId, version)} alt="Token da NPC" onLoad={() => setHasImage(true)} onError={() => setHasImage(false)} />
          )}
          {(!characterId || hasImage === false) && <span className="char-image-empty">{loaded ? 'Sem token' : 'Carregando...'}</span>}
        </div>
        <div className="char-image-actions">
          <input ref={input} type="file" accept={PORTRAIT_ACCEPT} hidden aria-label="Arquivo do token da NPC" onChange={(event) => { void pick(event.target.files?.[0]); event.target.value = '' }} />
          <button type="button" className="sheet-btn" onClick={() => input.current?.click()} disabled={busy || !loaded}>
            {hasImage === true ? 'Trocar token' : 'Enviar token'}
          </button>
          {characterId && hasImage === true && (
            <button type="button" className="sheet-btn" onClick={() => void remove()} disabled={busy}>
              Remover token
            </button>
          )}
        </div>
        {loaded && (
          <TokenGenerator
            campaignId={campaignId}
            ensureCharacter={ensureCharacter}
            onGenerated={() => {
              setHasImage(null)
              setVersion(Date.now())
            }}
            onNotice={(tone, text) => setNote({ text, error: tone === 'error' })}
          />
        )}
        {note && (
          <p className={note.error ? 'form-error' : 'hint'} role={note.error ? 'alert' : 'status'}>
            {note.text}
          </p>
        )}
      </div>
      <p className="hint">Pode enviar ou gerar o token antes de a NPC entrar no mapa. Quando ela estiver num cenário, o token aparece lá.</p>
    </section>
  )
}
