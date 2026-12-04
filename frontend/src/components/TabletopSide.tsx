import { useId, useState, type FormEvent } from 'react'
import {
  COVER_LABEL,
  COVER_LEVELS,
  DIAGONAL_LABEL,
  KIND_COLOR,
  KIND_LABEL,
  TERRAIN_LABEL,
  TERRAIN_TYPES,
  TOKEN_KINDS,
  type CellEdit,
  type CoverLevel,
  type DiagonalRule,
  type NpcOption,
  type TabletopMapInfo,
  type TabletopToken,
  type TerrainType,
  type TokenKind,
} from '../api/tabletopApi'
import type { ActionResult } from '../hooks/useTabletop'
import { MAX_SIDE, MIN_SIDE, cellLabel } from '../utils/tabletopGeometry'
import type { Cell } from '../utils/tabletopOverlays'
import { PRESET_IDS, PRESET_LABEL } from '../utils/tabletopPresets'

// ---------------------------------------------------------------- Editor de terreno

type Tri = 'keep' | 'yes' | 'no'

interface TerrainEditorProps {
  selection: readonly Cell[]
  onApply: (edits: CellEdit[]) => Promise<ActionResult>
  onClear: () => void
}

// Aplica o tipo e as propriedades às casas marcadas. Cada gravação passa pelo servidor, que valida tudo.
export function TerrainEditor({ selection, onApply, onClear }: TerrainEditorProps) {
  const id = useId()
  const [terrain, setTerrain] = useState<TerrainType | ''>('')
  const [walkable, setWalkable] = useState<Tri>('keep')
  const [moveCost, setMoveCost] = useState('')
  const [blocksSight, setBlocksSight] = useState<Tri>('keep')
  const [cover, setCover] = useState<CoverLevel | ''>('')
  const [elevation, setElevation] = useState('')
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  const costNumber = moveCost === '' ? null : Number(moveCost)
  const costProblem = costNumber !== null && !(Number.isInteger(costNumber) && costNumber >= 1 && costNumber <= 9) ? 'O custo para entrar vai de 1 a 9.' : null
  const labels = selection.map((cell) => cellLabel(cell.x, cell.y))

  // Só entra no pedido o que foi mudado. "Manter" não envia nada.
  function changes(): Partial<CellEdit> {
    const out: Partial<CellEdit> = {}
    if (terrain !== '') out.terrain = terrain
    if (walkable !== 'keep') out.walkable = walkable === 'yes'
    if (costNumber !== null) out.moveCost = costNumber
    else if (walkable === 'yes') out.moveCost = 1
    if (blocksSight !== 'keep') out.blocksSight = blocksSight === 'yes'
    if (cover !== '') out.cover = cover
    if (elevation !== '') out.elevation = Number(elevation)
    if (label.trim() !== '') out.label = label.trim()
    return out
  }

  async function apply() {
    const change = changes()
    if (selection.length === 0 || busy || costProblem) return
    if (Object.keys(change).length === 0) {
      setMessage({ ok: false, text: 'Escolha ao menos um campo para alterar. "Manter" não muda nada.' })
      return
    }
    setBusy(true)
    setMessage(null)
    const result = await onApply(selection.map((cell) => ({ x: cell.x, y: cell.y, ...change })))
    setBusy(false)
    setMessage(result.ok ? { ok: true, text: 'Alterações gravadas no servidor.' } : { ok: false, text: result.message })
  }

  async function restore() {
    if (selection.length === 0 || busy) return
    setBusy(true)
    setMessage(null)
    const result = await onApply(selection.map((cell) => ({ x: cell.x, y: cell.y, reset: true })))
    setBusy(false)
    setMessage(result.ok ? { ok: true, text: 'Padrão do desenho restaurado nas casas marcadas.' } : { ok: false, text: result.message })
  }

  return (
    <section className="tt-card tt-terrain-editor" aria-label="Editor de terreno">
      <h3>
        Editor de terreno <span className="badge">{selection.length}</span>
      </h3>
      <p className="hint">
        Clique nas casas do mapa para marcá-las ou desmarcá-las. Escolher um tipo aplica as regras padrão dele; os campos avançados substituem o padrão. Campos em "Manter" não mudam.
      </p>
      {selection.length === 0 ? (
        <p className="hint">Nenhuma casa marcada.</p>
      ) : (
        <p className="hint tt-edit-list" data-testid="edit-list">
          {labels.slice(0, 12).join(', ')}
          {labels.length > 12 ? ` e mais ${labels.length - 12}` : ''}
        </p>
      )}
      <div className="field">
        <label htmlFor={`${id}-terrain`}>Tipo de terreno</label>
        <select id={`${id}-terrain`} value={terrain} onChange={(event) => setTerrain(event.target.value as TerrainType | '')}>
          <option value="">Manter</option>
          {TERRAIN_TYPES.map((type) => (
            <option key={type} value={type}>
              {TERRAIN_LABEL[type]}
            </option>
          ))}
        </select>
      </div>
      <details className="tt-details">
        <summary>Propriedades avançadas</summary>
        <div className="tt-form-row">
          <div className="field">
            <label htmlFor={`${id}-walk`}>Passável</label>
            <select id={`${id}-walk`} value={walkable} onChange={(event) => setWalkable(event.target.value as Tri)}>
              <option value="keep">Manter</option>
              <option value="yes">Sim</option>
              <option value="no">Não</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${id}-cost`}>Custo para entrar (1 a 9)</label>
            <input id={`${id}-cost`} type="number" min={1} max={9} value={moveCost} placeholder="Manter" onChange={(event) => setMoveCost(event.target.value)} />
          </div>
        </div>
        <p className="hint">Ao marcar como passável sem informar custo, a casa passa a custar 1.</p>
        <div className="tt-form-row">
          <div className="field">
            <label htmlFor={`${id}-sight`}>Bloqueia a visão</label>
            <select id={`${id}-sight`} value={blocksSight} onChange={(event) => setBlocksSight(event.target.value as Tri)}>
              <option value="keep">Manter</option>
              <option value="yes">Sim</option>
              <option value="no">Não</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${id}-cover`}>Cobertura</label>
            <select id={`${id}-cover`} value={cover} onChange={(event) => setCover(event.target.value as CoverLevel | '')}>
              <option value="">Manter</option>
              {COVER_LEVELS.map((level) => (
                <option key={level} value={level}>
                  {COVER_LABEL[level]}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="tt-form-row">
          <div className="field">
            <label htmlFor={`${id}-elev`}>Elevação (0 a 3)</label>
            <select id={`${id}-elev`} value={elevation} onChange={(event) => setElevation(event.target.value)}>
              <option value="">Manter</option>
              <option value="0">0</option>
              <option value="1">1</option>
              <option value="2">2</option>
              <option value="3">3</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${id}-label`}>Nome da casa</label>
            <input id={`${id}-label`} value={label} maxLength={80} placeholder="Manter" onChange={(event) => setLabel(event.target.value)} />
          </div>
        </div>
      </details>
      {costProblem && <p className="form-error">{costProblem}</p>}
      {message && (
        <p className={message.ok ? 'hint' : 'form-error'} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </p>
      )}
      <div className="form-actions">
        <button type="button" className="btn btn-ghost btn-small" onClick={onClear} disabled={selection.length === 0 || busy}>
          Limpar seleção
        </button>
        <button type="button" className="btn btn-small" onClick={() => void restore()} disabled={selection.length === 0 || busy}>
          Restaurar padrão
        </button>
        <button type="button" className="btn btn-small btn-primary" onClick={() => void apply()} disabled={selection.length === 0 || busy || costProblem !== null}>
          {busy ? 'Aplicando...' : 'Aplicar às casas marcadas'}
        </button>
      </div>
    </section>
  )
}

// ---------------------------------------------------------------- Formulário de token

export interface TokenFormValues {
  name: string
  kind: TokenKind
  icon: string
  color: string
  npcCardId: string
  // Texto do campo: vazio = sem limite de deslocamento.
  speed: string
}

interface TokenFormProps {
  mode: 'create' | 'edit'
  initial: TokenFormValues
  npcs: readonly NpcOption[]
  // Texto do botão e dica de onde o token vai ser colocado.
  submitLabel: string
  hint?: string
  onSubmit: (values: TokenFormValues) => Promise<ActionResult>
  onCancel?: () => void
}

export function emptyTokenForm(): TokenFormValues {
  return { name: '', kind: 'npc', icon: '', color: '', npcCardId: '', speed: '' }
}

export function TokenForm({ mode, initial, npcs, submitLabel, hint, onSubmit, onCancel }: TokenFormProps) {
  const id = useId()
  const [values, setValues] = useState<TokenFormValues>(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const set = (patch: Partial<TokenFormValues>) => setValues((current) => ({ ...current, ...patch }))
  const nameProblem = values.name.trim().length === 0 ? 'Dê um nome ao token.' : null
  const iconProblem = Array.from(values.icon.trim()).length > 4 ? 'O ícone aceita até 4 caracteres.' : null
  const speedNumber = Number(values.speed)
  const speedProblem = values.speed.trim() !== '' && !(Number.isInteger(speedNumber) && speedNumber >= 0 && speedNumber <= 200) ? 'O deslocamento vai de 0 a 200 (vazio = sem limite).' : null
  const problem = nameProblem ?? iconProblem ?? speedProblem

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (problem || busy) return
    setBusy(true)
    setError(null)
    const result = await onSubmit({ ...values, name: values.name.trim(), icon: values.icon.trim(), speed: values.speed.trim() })
    setBusy(false)
    if (!result.ok) setError(result.message)
    else if (mode === 'create') setValues(emptyTokenForm())
  }

  function chooseNpc(npcCardId: string) {
    const npc = npcs.find((item) => item.id === npcCardId)
    set({ npcCardId, ...(npc && values.name.trim() === '' ? { name: npc.name } : {}) })
  }

  return (
    <form className="tt-form" onSubmit={submit} aria-label={mode === 'create' ? 'Adicionar token' : 'Editar token'}>
      <div className="field">
        <label htmlFor={`${id}-name`}>Nome</label>
        <input id={`${id}-name`} value={values.name} maxLength={120} onChange={(event) => set({ name: event.target.value })} />
      </div>
      <div className="tt-form-row">
        <div className="field">
          <label htmlFor={`${id}-kind`}>Tipo</label>
          <select id={`${id}-kind`} value={values.kind} onChange={(event) => set({ kind: event.target.value as TokenKind })}>
            {TOKEN_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {KIND_LABEL[kind]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-icon`}>Ícone (até 4)</label>
          <input id={`${id}-icon`} value={values.icon} placeholder="⚔ ou K" onChange={(event) => set({ icon: event.target.value })} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-color`}>Cor</label>
          <div className="tt-color">
            <input id={`${id}-color`} type="color" value={values.color || KIND_COLOR[values.kind]} onChange={(event) => set({ color: event.target.value.toUpperCase() })} />
            <button type="button" className="btn btn-ghost btn-small" onClick={() => set({ color: '' })} disabled={values.color === ''}>
              Do tipo
            </button>
          </div>
        </div>
      </div>
      <div className="tt-form-row">
        <div className="field">
          <label htmlFor={`${id}-speed`}>Deslocamento (custo)</label>
          <input id={`${id}-speed`} type="number" min={0} max={200} value={values.speed} placeholder="Sem limite" onChange={(event) => set({ speed: event.target.value })} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-npc`}>Ficha de NPC</label>
          <select id={`${id}-npc`} value={values.npcCardId} onChange={(event) => chooseNpc(event.target.value)}>
            <option value="">Sem vínculo</option>
            {npcs.map((npc) => (
              <option key={npc.id} value={npc.id}>
                {npc.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <p className="hint">Deslocamento é o custo de terreno que o token pode gastar por movimento. Vazio = sem limite. Com vínculo, o token mostra o retrato da ficha.</p>
      {hint && <p className="hint">{hint}</p>}
      {problem && (values.name.length > 0 || speedProblem) && <p className="form-error">{problem}</p>}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="form-actions">
        {onCancel && (
          <button type="button" className="btn btn-small" onClick={onCancel} disabled={busy}>
            Cancelar
          </button>
        )}
        <button type="submit" className="btn btn-small btn-primary" disabled={busy || problem !== null}>
          {busy ? 'Salvando...' : submitLabel}
        </button>
      </div>
    </form>
  )
}

// ---------------------------------------------------------------- Lista de tokens

interface TokenListProps {
  tokens: readonly TabletopToken[]
  npcs: ReadonlyMap<string, NpcOption>
  selectedId: string | null
  onSelect: (token: TabletopToken) => void
  onEdit: (token: TabletopToken) => void
  onRemove: (token: TabletopToken) => Promise<ActionResult>
}

export function TokenList({ tokens, npcs, selectedId, onSelect, onEdit, onRemove }: TokenListProps) {
  const [confirming, setConfirming] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  return (
    <section className="tt-card" aria-label="Tokens no mapa">
      <h3>
        Tokens <span className="badge">{tokens.length}</span>
      </h3>
      {tokens.length === 0 && <p className="hint">Nenhum token ainda. Adicione o protagonista, NPCs, inimigos ou marcadores.</p>}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <ul className="tt-token-list">
        {tokens.map((token) => {
          const selected = token.id === selectedId
          const npc = token.npcCardId ? npcs.get(token.npcCardId) : undefined
          return (
            <li key={token.id} className={`tt-token-row${selected ? ' is-selected' : ''}`}>
              <button type="button" className="tt-token-pick" aria-pressed={selected} aria-label={`Selecionar ${token.name}, ${KIND_LABEL[token.kind]}, célula ${cellLabel(token.x, token.y)}`} onClick={() => onSelect(token)}>
                <span className="tt-dot" style={{ background: token.color ?? KIND_COLOR[token.kind] }} aria-hidden="true" />
                <span className="tt-token-text">
                  <strong>{token.name}</strong>
                  <span className="hint">
                    {KIND_LABEL[token.kind]}
                    {token.speed !== null ? ` · desloca ${token.speed}` : ''}
                    {npc ? ` · ficha ${npc.name}` : ''}
                  </span>
                </span>
                <span className="tt-token-cell">{cellLabel(token.x, token.y)}</span>
              </button>
              <div className="tt-token-actions">
                <button type="button" className="btn btn-ghost btn-small" onClick={() => onEdit(token)} aria-label={`Editar ${token.name}`}>
                  Editar
                </button>
                {confirming === token.id ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-small btn-danger"
                      onClick={async () => {
                        const result = await onRemove(token)
                        setConfirming(null)
                        setError(result.ok ? null : result.message)
                      }}
                    >
                      Confirmar remoção
                    </button>
                    <button type="button" className="btn btn-ghost btn-small" onClick={() => setConfirming(null)}>
                      Cancelar
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn btn-ghost btn-small" onClick={() => setConfirming(token.id)} aria-label={`Remover ${token.name}`}>
                    Remover
                  </button>
                )}
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

// ---------------------------------------------------------------- Configuração do mapa

interface MapSettingsProps {
  map: TabletopMapInfo
  onSave: (values: { title: string; preset: string; cols: number; rows: number; diagonalRule: DiagonalRule }) => Promise<ActionResult>
}

const DIAGONAL_RULES = Object.keys(DIAGONAL_LABEL) as DiagonalRule[]

export function MapSettings({ map, onSave }: MapSettingsProps) {
  const id = useId()
  const [title, setTitle] = useState(map.title)
  const [preset, setPreset] = useState(map.preset)
  const [cols, setCols] = useState(String(map.cols))
  const [rows, setRows] = useState(String(map.rows))
  const [diagonal, setDiagonal] = useState<DiagonalRule>(map.diagonalRule)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const colsNumber = Number(cols)
  const rowsNumber = Number(rows)
  const valid = title.trim().length > 0 && Number.isInteger(colsNumber) && Number.isInteger(rowsNumber) && colsNumber >= MIN_SIDE && colsNumber <= MAX_SIDE && rowsNumber >= MIN_SIDE && rowsNumber <= MAX_SIDE
  const changed = title.trim() !== map.title || preset !== map.preset || colsNumber !== map.cols || rowsNumber !== map.rows || diagonal !== map.diagonalRule

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!valid || busy) return
    setBusy(true)
    setMessage(null)
    const result = await onSave({ title: title.trim(), preset, cols: colsNumber, rows: rowsNumber, diagonalRule: diagonal })
    setBusy(false)
    setMessage(result.ok ? { ok: true, text: 'Mapa atualizado.' } : { ok: false, text: result.message })
  }

  return (
    <details className="tt-card tt-details">
      <summary>Mapa: desenho, tamanho e diagonais</summary>
      <form className="tt-form" onSubmit={submit} aria-label="Configuração do mapa">
        <div className="field">
          <label htmlFor={`${id}-title`}>Título</label>
          <input id={`${id}-title`} value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-preset`}>Desenho</label>
          <select id={`${id}-preset`} value={preset} onChange={(event) => setPreset(event.target.value)}>
            {PRESET_IDS.map((presetId) => (
              <option key={presetId} value={presetId}>
                {PRESET_LABEL[presetId]}
              </option>
            ))}
          </select>
        </div>
        <div className="tt-form-row">
          <div className="field">
            <label htmlFor={`${id}-cols`}>Colunas (letras)</label>
            <input id={`${id}-cols`} type="number" min={MIN_SIDE} max={MAX_SIDE} value={cols} onChange={(event) => setCols(event.target.value)} />
          </div>
          <div className="field">
            <label htmlFor={`${id}-rows`}>Linhas (números)</label>
            <input id={`${id}-rows`} type="number" min={MIN_SIDE} max={MAX_SIDE} value={rows} onChange={(event) => setRows(event.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={`${id}-diag`}>Regra das diagonais</label>
          <select id={`${id}-diag`} value={diagonal} onChange={(event) => setDiagonal(event.target.value as DiagonalRule)}>
            {DIAGONAL_RULES.map((rule) => (
              <option key={rule} value={rule}>
                {DIAGONAL_LABEL[rule]}
              </option>
            ))}
          </select>
          <p className="hint">Vale para movimento e rota. A regra é aplicada pelo servidor.</p>
        </div>
        <p className="hint">
          De {MIN_SIDE} a {MAX_SIDE} casas por lado. Reduzir o mapa só é possível se nenhum token nem célula editada ficar fora dele.
        </p>
        {message && (
          <p className={message.ok ? 'hint' : 'form-error'} role={message.ok ? 'status' : 'alert'}>
            {message.text}
          </p>
        )}
        <div className="form-actions">
          <button type="submit" className="btn btn-small btn-primary" disabled={!valid || !changed || busy}>
            {busy ? 'Salvando...' : 'Aplicar mapa'}
          </button>
        </div>
      </form>
    </details>
  )
}
