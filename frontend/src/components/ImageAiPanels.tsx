// Interface da IA de imagem (Fase 5). Regra comum: preparar o prompt NÃO chama a API; gerar exige revisar o texto e
// marcar a confirmação. Nenhum componente gera imagem sozinho, repete uma chamada ou troca um modelo em silêncio.
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react'
import { listNarratorTurns, type TurnView } from '../api/narratorApi'
import type { CharacterInfo, ScenarioInfo } from '../api/tabletopScenariosApi'
import { KIND_LABEL, type TokenKind } from '../api/tabletopApi'
import { formatDateTime } from '../utils/format'
import {
  checkImageModel,
  deleteSnapshot,
  deleteTokenImage,
  draftScenarioArt,
  draftSnapshot,
  draftTokenImage,
  fetchImageSettings,
  fetchVisualPrompts,
  generateScenarioArt,
  generateSnapshot,
  generateTokenImage,
  listSnapshots,
  saveImageSettings,
  saveVisualPrompts,
  tokenImageUrl,
  uploadTokenImage,
  type ImageSettingsView,
  type SnapshotInfo,
  type VisualPrompts,
} from '../api/imageAiApi'

// Limites amplos e iguais aos do servidor (db/tabletopScenarios.ts e imageAi/geminiImage.ts). Acima deles, nada é cortado: recusa.
const PROMPT_LIMIT = 40000
const MASTER_LIMIT = 10000

const STATE_LABEL: Record<ImageSettingsView['state'], string> = {
  not_configured: 'Não configurada',
  needs_credential: 'Falta a chave da narração',
  unchecked: 'Modelo ainda não verificado',
  ready: 'Modelo verificado pela API',
  error: 'Verificação falhou',
  unavailable: 'Credenciais indisponíveis',
  invalid: 'Arquivo inválido',
}

const when = (iso: string) => {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })
}

// ---------------------------------------------------------------- Configurações: IA de imagem (separada da narração)

export function ImageSettingsSection({ baseId }: { baseId: string }) {
  const [view, setView] = useState<ImageSettingsView | null>(null)
  const [model, setModel] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmCheck, setConfirmCheck] = useState(false)
  const [checkAck, setCheckAck] = useState(false)
  const modelId = useId()

  useEffect(() => {
    let alive = true
    void fetchImageSettings().then((result) => {
      if (!alive) return
      if (result.ok) {
        setView(result.value)
        setModel(result.value.model ?? '')
      } else setError(result.message)
    })
    return () => {
      alive = false
    }
  }, [])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    setNotice(null)
    const trimmed = model.trim()
    const result = await saveImageSettings({ provider: trimmed === '' ? null : 'gemini', model: trimmed === '' ? null : trimmed })
    setBusy(false)
    if (result.ok) {
      setView(result.value)
      setNotice(
        trimmed === ''
          ? 'Modelo de imagem removido. A configuração voltou ao estado inicial. A narração não foi alterada.'
          : 'Identificador salvo. Ele ainda precisa ser verificado pela API. A narração não foi alterada.',
      )
    } else setError(result.message)
  }

  async function runCheck() {
    setBusy(true)
    setError(null)
    setNotice(null)
    const result = await checkImageModel()
    setBusy(false)
    setConfirmCheck(false)
    setCheckAck(false)
    if (!result.ok) {
      setError(result.message)
      return
    }
    setView(result.value.settings)
    setNotice(result.value.ok ? 'Modelo encontrado pela API. A saída de imagem só fica confirmada depois de uma geração real.' : result.value.message)
  }

  return (
    <section className="narrator-section" aria-labelledby={`${baseId}-image-title`}>
      <h3 id={`${baseId}-image-title`}>IA de imagem</h3>
      <p className="narrator-hint">
        Serve para mapas, tokens e Snapshots. É separada da narração: escolher aqui não altera o modelo da narração. Usa a mesma chave Gemini
        conectada na narração, sem guardar uma segunda cópia.
      </p>
      {view ? (
        <>
          <p role="status">
            <strong>{STATE_LABEL[view.state]}.</strong> {view.stateMessage}
          </p>
          {view.sameModelAsNarrator ? (
            <p className="narrator-hint" role="alert">
              Este identificador é igual ao da narração. Confirme que é um modelo de imagem.
            </p>
          ) : null}
          {view.lastGeneration && !view.lastGeneration.ok ? (
            <p className="narrator-hint">Última geração falhou: {view.lastGeneration.code}. Nada foi salvo.</p>
          ) : null}
        </>
      ) : null}
      <form onSubmit={save} className="narrator-form">
        <label htmlFor={modelId}>Identificador do modelo de imagem</label>
        <input
          id={modelId}
          type="text"
          value={model}
          onChange={(event) => setModel(event.target.value)}
          placeholder="ex.: gemini-nano-banana-2.1"
          autoComplete="off"
          disabled={busy}
        />
        <div className="narrator-actions">
          <button type="submit" className="btn" disabled={busy}>
            Salvar modelo de imagem
          </button>
          <button type="button" className="btn btn-small" disabled={busy || !view?.model} onClick={() => setConfirmCheck(true)}>
            Verificar modelo na API
          </button>
        </div>
      </form>
      {confirmCheck ? (
        <div className="narrator-confirm" role="group" aria-label="Confirmar verificação do modelo de imagem">
          <p>A verificação faz uma requisição ao provedor com a chave da narração, só para confirmar o identificador. Não gera imagem e não é cobrada como geração.</p>
          <label className="narrator-checkbox">
            <input type="checkbox" checked={checkAck} onChange={(event) => setCheckAck(event.target.checked)} /> Entendo e quero verificar
          </label>
          <div className="narrator-actions">
            <button type="button" className="btn" onClick={() => setConfirmCheck(false)} disabled={busy}>
              Cancelar
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void runCheck()} disabled={busy || !checkAck}>
              Verificar agora
            </button>
          </div>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="narrator-error">
          {error}
        </p>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
    </section>
  )
}

// ---------------------------------------------------------------- Prompts-mestres da campanha

export function VisualPromptsPanel({ campaignId, onNotice }: { campaignId: string; onNotice: (tone: 'error' | 'ok', text: string) => void }) {
  const [prompts, setPrompts] = useState<VisualPrompts | null>(null)
  const [draft, setDraft] = useState({ mapPrompt: '', tokenPrompt: '', snapshotPrompt: '' })
  const [error, setError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    void fetchVisualPrompts(campaignId).then((result) => {
      if (!alive) return
      if (result.ok) {
        setPrompts(result.value)
        setDraft({ mapPrompt: result.value.mapPrompt, tokenPrompt: result.value.tokenPrompt, snapshotPrompt: result.value.snapshotPrompt })
        setError(null)
        setLoadError(null)
      } else setLoadError(result.message)
    })
    return () => {
      alive = false
    }
  }, [campaignId])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!prompts) return
    const patch: { mapPrompt?: string; tokenPrompt?: string; snapshotPrompt?: string } = {}
    if (draft.mapPrompt !== prompts.mapPrompt) patch.mapPrompt = draft.mapPrompt
    if (draft.tokenPrompt !== prompts.tokenPrompt) patch.tokenPrompt = draft.tokenPrompt
    if (draft.snapshotPrompt !== prompts.snapshotPrompt) patch.snapshotPrompt = draft.snapshotPrompt
    if (Object.keys(patch).length === 0) {
      onNotice('ok', 'Nada mudou nos prompts-mestres.')
      return
    }
    setBusy(true)
    setError(null)
    const result = await saveVisualPrompts(campaignId, patch)
    setBusy(false)
    if (result.ok) {
      setPrompts(result.value)
      setDraft({ mapPrompt: result.value.mapPrompt, tokenPrompt: result.value.tokenPrompt, snapshotPrompt: result.value.snapshotPrompt })
      onNotice('ok', 'Prompts-mestres salvos para esta campanha.')
    } else setError(result.message)
  }

  const fields: Array<{ key: 'mapPrompt' | 'tokenPrompt' | 'snapshotPrompt'; label: string; suggestion: string | null; needsMigration: boolean }> = [
    { key: 'mapPrompt', label: 'Mapas (estilo isométrico, cores, arquitetura, detalhe)', suggestion: prompts?.suggestions.map ?? null, needsMigration: false },
    { key: 'tokenPrompt', label: 'Tokens (estilo, enquadramento, proporções, contorno, fundo)', suggestion: prompts?.suggestions.token ?? null, needsMigration: true },
    { key: 'snapshotPrompt', label: 'Snapshots (composição cinematográfica)', suggestion: prompts?.suggestions.snapshot ?? null, needsMigration: true },
  ]

  return (
    <section className="tt-image-block" aria-labelledby="tt-visual-prompts-title">
      <h3 id="tt-visual-prompts-title">Estilo visual da campanha</h3>
      <p className="tt-hint">Textos completos, salvos por campanha. Acima de {MASTER_LIMIT} caracteres o salvamento é recusado; nada é cortado.</p>
      {prompts && !prompts.promptColumnsReady ? (
        <p className="tt-hint" role="status">
          Os prompts de tokens e de Snapshots dependem da migração 0015, ainda não aplicada. O prompt de mapas funciona normalmente.
        </p>
      ) : null}
      {loadError ? <p className="tt-hint">Estilo da campanha indisponível agora: {loadError}</p> : null}
      <form onSubmit={save}>
        {fields.map((field) => {
          const value = draft[field.key]
          const disabled = busy || !prompts || (field.needsMigration && !prompts.promptColumnsReady)
          const id = `tt-prompt-${field.key}`
          return (
            <div key={field.key} className="tt-prompt-area">
              <label htmlFor={id}>{field.label}</label>
              <textarea id={id} rows={4} value={value} disabled={disabled} onChange={(event) => setDraft({ ...draft, [field.key]: event.target.value })} />
              <div className="tt-prompt-meta">
                <span className={value.length > MASTER_LIMIT ? 'tt-counter-over' : undefined}>
                  {value.length}/{MASTER_LIMIT}
                </span>
                {field.suggestion && value.trim() === '' ? (
                  <button type="button" className="btn btn-small btn-ghost" disabled={disabled} onClick={() => setDraft({ ...draft, [field.key]: field.suggestion ?? '' })}>
                    Usar sugestão inicial
                  </button>
                ) : null}
              </div>
            </div>
          )
        })}
        <button type="submit" className="btn btn-primary" disabled={busy || !prompts}>
          Salvar estilo da campanha
        </button>
      </form>
      {error ? (
        <p role="alert" className="narrator-error">
          {error}
        </p>
      ) : null}
    </section>
  )
}

// ---------------------------------------------------------------- Revisão de prompt com confirmação (compartilhada)

interface ReviewProps {
  prompt: string
  onPrompt: (value: string) => void
  confirmed: boolean
  onConfirm: (value: boolean) => void
  busy: boolean
  actionLabel: string
  onAction: () => void
  promptLength: number | null
}

function PromptReview({ prompt, onPrompt, confirmed, onConfirm, busy, actionLabel, onAction, promptLength }: ReviewProps) {
  const id = useId()
  const [copyState, setCopyState] = useState<'ok' | 'fail' | null>(null)
  const tooLong = prompt.length > PROMPT_LIMIT

  // Copia o texto ATUAL (já editado), não o rascunho original.
  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt)
      setCopyState('ok')
    } catch {
      setCopyState('fail')
    }
  }

  return (
    <div className="tt-prompt-review">
      <label htmlFor={id}>Prompt revisável (edite antes de confirmar)</label>
      <textarea id={id} rows={7} value={prompt} onChange={(event) => onPrompt(event.target.value)} disabled={busy} />
      <div className="tt-prompt-meta">
        <span className={tooLong ? 'tt-counter-over' : undefined}>
          {prompt.length}/{PROMPT_LIMIT}
        </span>
        {promptLength !== null ? <span>(montado: {promptLength})</span> : null}
        <button type="button" className="btn btn-small btn-ghost" onClick={() => void copy()} disabled={busy || prompt.trim() === ''}>
          Copiar prompt
        </button>
      </div>
      {copyState === 'ok' ? <p role="status" className="tt-hint">Prompt copiado.</p> : null}
      {copyState === 'fail' ? <p role="status" className="tt-hint">Não foi possível copiar automaticamente. Selecione o texto e copie manualmente.</p> : null}
      {tooLong ? (
        <p role="alert" className="narrator-error">
          O prompt passa de {PROMPT_LIMIT} caracteres. Encurte o texto editável; nada é cortado automaticamente.
        </p>
      ) : null}
      <label className="narrator-checkbox">
        <input type="checkbox" checked={confirmed} onChange={(event) => onConfirm(event.target.checked)} disabled={busy} /> Confirmo esta geração (chamada paga ao provedor, uma única vez)
      </label>
      <button type="button" className="btn btn-primary" disabled={busy || !confirmed || tooLong || prompt.trim() === ''} onClick={onAction}>
        {busy ? 'Gerando… (pode levar até dois minutos)' : actionLabel}
      </button>
    </div>
  )
}

// ---------------------------------------------------------------- Imagem do cenário (gerada)

export function ScenarioArtGenerator({
  campaignId,
  scenario,
  onChanged,
  onNotice,
}: {
  campaignId: string
  scenario: ScenarioInfo | null
  onChanged: () => void
  onNotice: (tone: 'error' | 'ok', text: string) => void
}) {
  const [prompt, setPrompt] = useState('')
  const [montedLength, setMontedLength] = useState<number | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!scenario) return null

  async function prepare() {
    if (!scenario) return
    setError(null)
    const result = await draftScenarioArt(campaignId, scenario.id)
    if (result.ok) {
      setPrompt(result.value.prompt)
      setMontedLength(result.value.promptLength)
      setConfirmed(false)
    } else setError(result.message)
  }

  async function generate() {
    if (!scenario) return
    setBusy(true)
    setError(null)
    const result = await generateScenarioArt(campaignId, scenario.id, prompt)
    setBusy(false)
    setConfirmed(false)
    if (result.ok) {
      onNotice('ok', 'Imagem gerada e anexada ao cenário. A geometria, as células e as presenças não foram alteradas.')
      setPrompt('')
      onChanged()
    } else setError(result.message)
  }

  return (
    <section className="tt-image-block" aria-labelledby="tt-scenario-gen-title">
      <h3 id="tt-scenario-gen-title">Gerar imagem do cenário</h3>
      <p className="tt-hint">A imagem é só de referência visual: não cria nem move paredes, obstáculos ou terrenos.</p>
      {prompt === '' ? (
        <button type="button" className="btn btn-small" onClick={() => void prepare()} disabled={busy}>
          Preparar prompt da imagem
        </button>
      ) : (
        <PromptReview
          prompt={prompt}
          onPrompt={setPrompt}
          confirmed={confirmed}
          onConfirm={setConfirmed}
          busy={busy}
          actionLabel="Gerar imagem do cenário"
          onAction={() => void generate()}
          promptLength={montedLength}
        />
      )}
      {error ? (
        <p role="alert" className="narrator-error">
          {error}
        </p>
      ) : null}
    </section>
  )
}

// ---------------------------------------------------------------- Imagem do token (separada do retrato)

const NO_MAP_IDS: ReadonlySet<string> = new Set<string>()
const OFF_MAP_NOTE = 'Este personagem não tem token no mapa do cenário ativo, então a imagem só aparece no mapa quando ele estiver nele.'

// Nome, tipo e onde está. Quando o nome se repete (personagens duplicados), a data de criação separa os dois.
function characterLabel(character: CharacterInfo, onMap: boolean, repeated: boolean): string {
  const parts = [character.name]
  const kind = KIND_LABEL[character.kind as TokenKind]
  if (kind) parts.push(kind)
  parts.push(onMap ? 'no mapa' : 'fora do mapa')
  if (repeated && character.createdAt) parts.push(`criado em ${formatDateTime(character.createdAt)}`)
  return parts.join(' · ')
}

export function TokenImagePanel({
  campaignId,
  characters,
  mapCharacterIds = NO_MAP_IDS,
  onChanged,
  onNotice,
}: {
  campaignId: string
  characters: CharacterInfo[]
  // Personagens com token no cenário ativo (são os que aparecem no mapa).
  mapCharacterIds?: ReadonlySet<string>
  onChanged: () => void
  onNotice: (tone: 'error' | 'ok', text: string) => void
}) {
  const [selectedId, setSelectedId] = useState<string>('')
  const selectId = useId()
  // Sem escolha, o padrão é o personagem que já está no mapa, não o primeiro da lista (que pode ser outro com o mesmo nome).
  const preferred = characters.find((character) => mapCharacterIds.has(character.id)) ?? characters[0] ?? null
  const current = characters.find((character) => character.id === selectedId) ?? preferred
  if (current === null) return null
  const nameCount = new Map<string, number>()
  for (const character of characters) nameCount.set(character.name, (nameCount.get(character.name) ?? 0) + 1)
  const selector: ReactNode = (
    <>
      <label htmlFor={selectId}>Personagem</label>
      <select id={selectId} value={current.id} onChange={(event) => setSelectedId(event.target.value)}>
        {characters.map((character) => (
          <option key={character.id} value={character.id}>
            {characterLabel(character, mapCharacterIds.has(character.id), (nameCount.get(character.name) ?? 0) > 1)}
          </option>
        ))}
      </select>
    </>
  )
  // Uma troca de personagem remonta o editor (chave pelo id): nenhum rascunho ou estado vaza para o outro.
  return (
    <TokenImageEditor
      key={current.id}
      campaignId={campaignId}
      character={current}
      onMap={mapCharacterIds.has(current.id)}
      selector={selector}
      onChanged={onChanged}
      onNotice={onNotice}
    />
  )
}

function TokenImageEditor({
  campaignId,
  character,
  onMap,
  selector,
  onChanged,
  onNotice,
}: {
  campaignId: string
  character: CharacterInfo
  onMap: boolean
  selector: ReactNode
  onChanged: () => void
  onNotice: (tone: 'error' | 'ok', text: string) => void
}) {
  const [version, setVersion] = useState(0)
  const [hasImage, setHasImage] = useState<boolean | null>(null)
  const [prompt, setPrompt] = useState('')
  const [montedLength, setMontedLength] = useState<number | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [removeArmed, setRemoveArmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileId = useId()
  const current = character
  const imageSrc = tokenImageUrl(campaignId, current.id, version)

  async function prepare() {
    if (!current) return
    setError(null)
    const result = await draftTokenImage(campaignId, current.id)
    if (result.ok) {
      setPrompt(result.value.prompt)
      setMontedLength(result.value.promptLength)
      setConfirmed(false)
    } else setError(result.message)
  }

  async function generate() {
    if (!current) return
    setBusy(true)
    setError(null)
    const result = await generateTokenImage(campaignId, current.id, prompt)
    setBusy(false)
    setConfirmed(false)
    if (result.ok) {
      setPrompt('')
      setVersion((v) => v + 1)
      setHasImage(true)
      onNotice('ok', onMap ? 'Imagem de token gerada. O retrato da ficha ou da NPC não foi alterado.' : `Imagem de token gerada. O retrato da ficha ou da NPC não foi alterado. ${OFF_MAP_NOTE}`)
      onChanged()
    } else setError(result.message)
  }

  async function upload(file: File | null) {
    if (!current || !file) return
    setBusy(true)
    setError(null)
    const result = await uploadTokenImage(campaignId, current.id, file)
    setBusy(false)
    if (result.ok) {
      setVersion((v) => v + 1)
      setHasImage(true)
      onNotice('ok', onMap ? 'Imagem de token enviada. O retrato não foi alterado.' : `Imagem de token enviada. O retrato não foi alterado. ${OFF_MAP_NOTE}`)
      onChanged()
    } else setError(result.message)
  }

  async function remove() {
    if (!current) return
    setBusy(true)
    setError(null)
    const result = await deleteTokenImage(campaignId, current.id)
    setBusy(false)
    setRemoveArmed(false)
    if (result.ok) {
      setVersion((v) => v + 1)
      setHasImage(false)
      onNotice('ok', 'Imagem do token removida. O marcador genérico volta a aparecer.')
      onChanged()
    } else setError(result.message)
  }

  return (
    <section className="tt-image-block" aria-labelledby="tt-token-image-title">
      <h3 id="tt-token-image-title">Imagem do token</h3>
      <p className="tt-hint">Separada do retrato. Sem imagem, o personagem continua com o marcador genérico e a posição no mapa não muda.</p>
      {selector}
      <p className="tt-hint" data-testid="token-map-state">
        {onMap ? 'Este personagem tem token no mapa do cenário ativo: a imagem aparece nele.' : OFF_MAP_NOTE}
      </p>
      <div className="tt-token-preview">
        {hasImage === false ? <span className="tt-hint">Sem imagem de token.</span> : null}
        <img
          src={imageSrc}
          alt={current ? `Imagem do token de ${current.name}` : ''}
          className={hasImage === false ? 'tt-token-empty' : 'tt-token-img'}
          onLoad={() => setHasImage(true)}
          onError={() => setHasImage(false)}
        />
      </div>
      <label htmlFor={fileId}>Enviar imagem (PNG, JPEG ou WebP)</label>
      <input id={fileId} type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={(event) => void upload(event.target.files?.[0] ?? null)} />
      {prompt === '' ? (
        <button type="button" className="btn btn-small" onClick={() => void prepare()} disabled={busy}>
          Preparar prompt do token
        </button>
      ) : (
        <PromptReview
          prompt={prompt}
          onPrompt={setPrompt}
          confirmed={confirmed}
          onConfirm={setConfirmed}
          busy={busy}
          actionLabel="Gerar token"
          onAction={() => void generate()}
          promptLength={montedLength}
        />
      )}
      {hasImage ? (
        removeArmed ? (
          <div className="narrator-confirm" role="group" aria-label="Confirmar remoção da imagem do token">
            <p>Remover só a imagem deste token. O personagem e a posição permanecem.</p>
            <button type="button" className="btn" onClick={() => setRemoveArmed(false)} disabled={busy}>
              Cancelar
            </button>{' '}
            <button type="button" className="btn btn-primary" onClick={() => void remove()} disabled={busy}>
              Remover imagem
            </button>
          </div>
        ) : (
          <button type="button" className="btn btn-small btn-ghost" onClick={() => setRemoveArmed(true)} disabled={busy}>
            Remover imagem do token
          </button>
        )
      ) : null}
      {error ? (
        <p role="alert" className="narrator-error">
          {error}
        </p>
      ) : null}
    </section>
  )
}

// Geração de token com IA para um personagem (usada na ficha da NPC). Prepara o prompt, mostra para revisão e só gera com a
// confirmação marcada. Se a ficha ainda não tem personagem, `ensureCharacter` cria (sem colocar nada no mapa).
export function TokenGenerator({
  campaignId,
  ensureCharacter,
  onGenerated,
  onNotice,
}: {
  campaignId: string
  ensureCharacter: () => Promise<string | null>
  onGenerated: () => void
  onNotice: (tone: 'error' | 'ok', text: string) => void
}) {
  const [target, setTarget] = useState<string | null>(null)
  const [prompt, setPrompt] = useState('')
  const [montedLength, setMontedLength] = useState<number | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function prepare() {
    setError(null)
    setBusy(true)
    const id = await ensureCharacter()
    if (id === null) {
      setBusy(false)
      return
    }
    const result = await draftTokenImage(campaignId, id)
    setBusy(false)
    if (result.ok) {
      setTarget(id)
      setPrompt(result.value.prompt)
      setMontedLength(result.value.promptLength)
      setConfirmed(false)
    } else setError(result.message)
  }

  async function generate() {
    if (target === null) return
    setBusy(true)
    setError(null)
    const result = await generateTokenImage(campaignId, target, prompt)
    setBusy(false)
    setConfirmed(false)
    if (result.ok) {
      setPrompt('')
      setTarget(null)
      onNotice('ok', 'Token gerado com IA.')
      onGenerated()
    } else setError(result.message)
  }

  return (
    <div className="char-image-generate">
      {prompt === '' ? (
        <button type="button" className="sheet-btn" onClick={() => void prepare()} disabled={busy}>
          Gerar token com IA
        </button>
      ) : (
        <PromptReview
          prompt={prompt}
          onPrompt={setPrompt}
          confirmed={confirmed}
          onConfirm={setConfirmed}
          busy={busy}
          actionLabel="Gerar token"
          onAction={() => void generate()}
          promptLength={montedLength}
        />
      )}
      {error ? (
        <p role="alert" className="narrator-error">
          {error}
        </p>
      ) : null}
    </div>
  )
}

// ---------------------------------------------------------------- Snapshots narrativos (galeria e geração por rodada)

export function SnapshotPanel({ campaignId, onNotice }: { campaignId: string; onNotice: (tone: 'error' | 'ok', text: string) => void }) {
  const [rounds, setRounds] = useState<TurnView[]>([])
  const [snapshots, setSnapshots] = useState<SnapshotInfo[]>([])
  const [selectedTurn, setSelectedTurn] = useState('')
  const [prompt, setPrompt] = useState('')
  const [montedLength, setMontedLength] = useState<number | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [deleteArmed, setDeleteArmed] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const selectId = useId()

  useEffect(() => {
    let alive = true
    void (async () => {
      const turns = await listNarratorTurns(campaignId, 30)
      const gallery = await listSnapshots(campaignId)
      if (!alive) return
      if (turns.ok) setRounds(turns.value.turns.filter((turn) => turn.status === 'completed' && turn.responseMessageId !== null))
      if (gallery.ok) setSnapshots(gallery.value.snapshots)
      if (!gallery.ok) setLoadError(gallery.message)
      else setLoadError(null)
    })()
    return () => {
      alive = false
    }
  }, [campaignId, reloadKey])

  async function prepare() {
    if (selectedTurn === '') return
    setError(null)
    const result = await draftSnapshot(campaignId, selectedTurn)
    if (result.ok) {
      setPrompt(result.value.prompt)
      setMontedLength(result.value.promptLength)
      setConfirmed(false)
    } else setError(result.message)
  }

  async function generate() {
    if (selectedTurn === '') return
    setBusy(true)
    setError(null)
    const result = await generateSnapshot(campaignId, selectedTurn, prompt)
    setBusy(false)
    setConfirmed(false)
    if (result.ok) {
      setPrompt('')
      setReloadKey((k) => k + 1)
      onNotice('ok', 'Snapshot gerado e salvo na galeria desta campanha.')
    } else setError(result.message)
  }

  async function remove(snapshotId: string) {
    setBusy(true)
    const result = await deleteSnapshot(campaignId, snapshotId)
    setBusy(false)
    setDeleteArmed(null)
    if (result.ok) setReloadKey((k) => k + 1)
    else setError(result.message)
  }

  return (
    <section className="tt-image-block" aria-labelledby="tt-snapshots-title">
      <h3 id="tt-snapshots-title">Snapshots da campanha</h3>
      <p className="tt-hint">Ilustração narrativa de uma rodada, não um mapa. Não é preciso gerar imagem para toda rodada.</p>
      {loadError ? <p className="tt-hint">Galeria indisponível agora: {loadError}</p> : null}
      {rounds.length === 0 ? (
        <p className="tt-hint">Nenhuma rodada concluída ainda.</p>
      ) : (
        <>
          <label htmlFor={selectId}>Rodada</label>
          <select
            id={selectId}
            value={selectedTurn}
            disabled={busy}
            onChange={(event) => {
              // Trocar de rodada descarta o rascunho anterior: nenhum prompt vai para a rodada errada.
              setSelectedTurn(event.target.value)
              setPrompt('')
              setConfirmed(false)
              setError(null)
            }}
          >
            <option value="">Escolha uma rodada</option>
            {rounds.map((round, index) => (
              <option key={round.id} value={round.id}>
                Rodada {index + 1} · {when(round.completedAt ?? round.createdAt)}
              </option>
            ))}
          </select>
          {selectedTurn !== '' && prompt === '' ? (
            <button type="button" className="btn btn-small" onClick={() => void prepare()} disabled={busy}>
              Gerar Snapshot: preparar prompt
            </button>
          ) : null}
          {prompt !== '' ? (
            <PromptReview
              prompt={prompt}
              onPrompt={setPrompt}
              confirmed={confirmed}
              onConfirm={setConfirmed}
              busy={busy}
              actionLabel="Gerar Snapshot"
              onAction={() => void generate()}
              promptLength={montedLength}
            />
          ) : null}
        </>
      )}
      {snapshots.length > 0 ? (
        <ul className="tt-gallery" aria-label="Galeria de Snapshots">
          {snapshots.map((snapshot) => (
            <li key={snapshot.id} className="tt-gallery-item">
              <img src={`/api${snapshot.imageUrl}`} alt={`Snapshot de ${when(snapshot.createdAt)}`} loading="lazy" />
              <div className="tt-hint">
                {when(snapshot.createdAt)} · {snapshot.model}
              </div>
              {deleteArmed === snapshot.id ? (
                <button type="button" className="btn btn-small btn-primary" onClick={() => void remove(snapshot.id)} disabled={busy}>
                  Confirmar exclusão
                </button>
              ) : (
                <button type="button" className="btn btn-small btn-ghost" onClick={() => setDeleteArmed(snapshot.id)} disabled={busy}>
                  Excluir
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p role="alert" className="narrator-error">
          {error}
        </p>
      ) : null}
    </section>
  )
}
