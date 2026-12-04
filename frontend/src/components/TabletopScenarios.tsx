import { useEffect, useId, useState, type FormEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { createToken, type TabletopMapInfo } from '../api/tabletopApi'
import {
  ART_ACCEPT,
  ENVIRONMENT_OPTIONS,
  activateScenario,
  artSrc,
  createScenario,
  deleteArt,
  deleteCharacter,
  deleteScenario,
  fetchHistory,
  patchArt,
  patchScenario,
  setScenarioArchived,
  setVisualPrompt,
  travel,
  uploadArt,
  type CharacterInfo,
  type Environment,
  type ScenarioInfo,
  type ScenarioInput,
  type ScenarioList,
  type VisitInfo,
} from '../api/tabletopScenariosApi'
import { parseCellLabel } from '../utils/tabletopGeometry'
import { PRESET_IDS, PRESET_LABEL } from '../utils/tabletopPresets'
import { areaLabel, artRect, clampOpacity, defaultOrigin, FLOOR_CORNER_LABEL, FLOOR_CORNER_ORDER, fileSizeLabel, fitArtToFloor, fitScaleToMap, type FloorCornerKey, type MapPoint, nudgeOrigin, normalizeText, scaleLabel } from '../utils/tabletopScenarios'

// Letra de cada canto sobre a imagem: E (esquerdo), C (cima), D (direito), B (baixo).
const MARK_LETTER: Record<FloorCornerKey, string> = { left: 'E', top: 'C', right: 'D', bottom: 'B' }
import type { MapArt } from './TabletopMap'

type Notice = (tone: 'ok' | 'error', text: string) => void

const KIND_NAME: Record<CharacterInfo['kind'], string> = { player: 'Jogador', npc: 'NPC', enemy: 'Inimigo', marker: 'Marcador' }

// ---------------------------------------------------------------- Formulário de cenário (criar e editar)

interface ScenarioFormProps {
  initial: ScenarioInfo | null
  onSave: (input: ScenarioInput, activate: boolean) => Promise<string | null>
  onCancel: () => void
}

function ScenarioForm({ initial, onSave, onCancel }: ScenarioFormProps) {
  const id = useId()
  const [name, setName] = useState(initial?.name ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [location, setLocation] = useState(initial?.narrativeLocation ?? '')
  const [environment, setEnvironment] = useState<Environment>(initial?.environment ?? 'interior')
  const [preset, setPreset] = useState(initial?.preset ?? 'vazio')
  const [cols, setCols] = useState(String(initial?.cols ?? 16))
  const [rows, setRows] = useState(String(initial?.rows ?? 12))
  const [meters, setMeters] = useState(String(initial?.metersPerCell ?? 1.5))
  const [diagonal, setDiagonal] = useState<ScenarioInput['diagonalRule']>(initial?.diagonalRule ?? 'uniform')
  const [activate, setActivate] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const colsNumber = Number(cols)
  const rowsNumber = Number(rows)
  const metersNumber = Number(meters)
  const problem =
    name.trim().length === 0
      ? 'Dê um nome ao cenário.'
      : !Number.isInteger(colsNumber) || colsNumber < 4 || colsNumber > 40
        ? 'Colunas: de 4 a 40.'
        : !Number.isInteger(rowsNumber) || rowsNumber < 4 || rowsNumber > 40
          ? 'Linhas: de 4 a 40.'
          : !Number.isFinite(metersNumber) || metersNumber < 0.1 || metersNumber > 1000
            ? 'Escala: de 0,1 a 1000 metros por casa.'
            : null

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (problem || busy) return
    setBusy(true)
    setError(null)
    const input: ScenarioInput = { name: name.trim(), description, narrativeLocation: location, environment, preset, cols: colsNumber, rows: rowsNumber, metersPerCell: metersNumber, diagonalRule: diagonal }
    const failure = await onSave(input, activate)
    setBusy(false)
    if (failure) setError(failure)
  }

  return (
    <form className="tt-form tt-scenario-form" onSubmit={submit} aria-label={initial ? `Editar ${initial.name}` : 'Novo cenário'}>
      <div className="field">
        <label htmlFor={`${id}-name`}>Nome</label>
        <input id={`${id}-name`} value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
      </div>
      <div className="tt-form-row">
        <div className="field">
          <label htmlFor={`${id}-env`}>Ambiente</label>
          <select id={`${id}-env`} value={environment} onChange={(event) => setEnvironment(event.target.value as Environment)}>
            {ENVIRONMENT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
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
      </div>
      <div className="tt-form-row">
        <div className="field">
          <label htmlFor={`${id}-cols`}>Colunas (letras)</label>
          <input id={`${id}-cols`} type="number" min={4} max={40} value={cols} onChange={(event) => setCols(event.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-rows`}>Linhas (números)</label>
          <input id={`${id}-rows`} type="number" min={4} max={40} value={rows} onChange={(event) => setRows(event.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-meters`}>Metros por casa</label>
          <input id={`${id}-meters`} type="number" min={0.1} max={1000} step="any" value={meters} onChange={(event) => setMeters(event.target.value)} />
        </div>
      </div>
      <p className="hint" data-testid="scenario-area">
        {Number.isFinite(metersNumber) && Number.isInteger(colsNumber) && Number.isInteger(rowsNumber) && problem === null
          ? `${scaleLabel(metersNumber)}; área de ${areaLabel(colsNumber, rowsNumber, metersNumber)}.`
          : 'Confira as dimensões e a escala.'}
      </p>
      <div className="field">
        <label htmlFor={`${id}-diag`}>Regra das diagonais</label>
        <select id={`${id}-diag`} value={diagonal} onChange={(event) => setDiagonal(event.target.value as ScenarioInput['diagonalRule'])}>
          <option value="uniform">Diagonal conta 1 casa</option>
          <option value="none">Sem diagonal</option>
          <option value="alternating">Diagonal alterna 1 e 2 casas</option>
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${id}-location`}>Local narrativo</label>
        <input id={`${id}-location`} value={location} maxLength={200} placeholder="Ex.: Vila de Brumas, praça norte" onChange={(event) => setLocation(event.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={`${id}-desc`}>Descrição</label>
        <textarea id={`${id}-desc`} rows={3} value={description} maxLength={2000} onChange={(event) => setDescription(event.target.value)} />
      </div>
      {!initial && (
        <label className="tt-check">
          <input type="checkbox" checked={activate} onChange={(event) => setActivate(event.target.checked)} />
          Tornar este o cenário ativo ao criar
        </label>
      )}
      {problem && name.length > 0 && <p className="form-error">{problem}</p>}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="form-actions">
        <button type="button" className="btn btn-small" onClick={onCancel} disabled={busy}>
          Cancelar
        </button>
        <button type="submit" className="btn btn-small btn-primary" disabled={busy || problem !== null}>
          {busy ? 'Salvando...' : initial ? 'Salvar cenário' : 'Criar cenário'}
        </button>
      </div>
    </form>
  )
}

// ---------------------------------------------------------------- Biblioteca

interface ScenarioLibraryProps {
  campaignId: string
  list: ScenarioList | null
  onChanged: () => void
  onNotice: Notice
}

// Lista de cenários com pesquisa, ativação, arquivamento, exclusão com confirmação e histórico de visitas.
export function ScenarioLibrary({ campaignId, list, onChanged, onNotice }: ScenarioLibraryProps) {
  const [query, setQuery] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const [editing, setEditing] = useState<ScenarioInfo | 'new' | null>(null)
  const [confirming, setConfirming] = useState<ScenarioInfo | null>(null)
  const [confirmText, setConfirmText] = useState('')
  const [history, setHistory] = useState<VisitInfo[]>([])
  // Visualizar: prévia do cenário sem mudar o cenário ativo nem os personagens.
  const [preview, setPreview] = useState<ScenarioInfo | null>(null)
  // Estado atual do cenário, em linguagem de jogo (sem configuração técnica).
  const scenarioState = (scenario: ScenarioInfo): string => {
    if (scenario.archived) return 'Arquivado'
    if (scenario.active) return 'Em uso agora'
    return scenario.tokenCount > 0 ? `${scenario.tokenCount} ${scenario.tokenCount === 1 ? 'personagem' : 'personagens'} aqui` : 'Sem personagens neste local'
  }

  useEffect(() => {
    let cancelled = false
    void fetchHistory(campaignId).then((result) => {
      if (!cancelled && result.ok) setHistory(result.value.visits)
    })
    return () => {
      cancelled = true
    }
  }, [campaignId, list])

  const scenarios = list?.scenarios ?? []
  const term = normalizeText(query)
  const visible = scenarios.filter(
    (scenario) => (showArchived || !scenario.archived) && (term === '' || normalizeText([scenario.name, scenario.description, scenario.narrativeLocation, scenario.environmentLabel].join(' | ')).includes(term)),
  )

  async function activate(scenario: ScenarioInfo) {
    const result = await activateScenario(campaignId, scenario.id)
    if (result.ok) {
      onNotice('ok', `${scenario.name} é o cenário ativo agora. Os personagens não foram movidos.`)
      onChanged()
    } else onNotice('error', result.message)
  }

  async function archive(scenario: ScenarioInfo, archived: boolean) {
    const result = await setScenarioArchived(campaignId, scenario.id, archived)
    if (result.ok) {
      onNotice('ok', archived ? `${scenario.name} foi arquivado.` : `${scenario.name} voltou à lista.`)
      onChanged()
    } else onNotice('error', result.message)
  }

  async function remove(scenario: ScenarioInfo) {
    const result = await deleteScenario(campaignId, scenario.id, confirmText)
    if (result.ok) {
      onNotice('ok', `${scenario.name} foi excluído. Os personagens continuam na campanha.`)
      setConfirming(null)
      setConfirmText('')
      onChanged()
    } else onNotice('error', result.message)
  }

  async function save(input: ScenarioInput, activateNow: boolean, current: ScenarioInfo | 'new' | null): Promise<string | null> {
    if (current === 'new' || current === null) {
      const result = await createScenario(campaignId, { ...input, activate: activateNow })
      if (!result.ok) return result.message
      onNotice('ok', `Cenário "${input.name}" criado.`)
    } else {
      const result = await patchScenario(campaignId, current.id, current.version, input)
      if (!result.ok) return result.message
      onNotice('ok', `Cenário "${input.name}" salvo.`)
    }
    setEditing(null)
    onChanged()
    return null
  }

  return (
    <section className="tt-card tt-library" aria-label="Biblioteca de cenários">
      <h3>
        Cenários <span className="badge">{scenarios.filter((s) => !s.archived).length}</span>
      </h3>
      <input type="search" className="tt-search" aria-label="Pesquisar cenários" placeholder="Nome, descrição ou local" value={query} onChange={(event) => setQuery(event.target.value)} />
      <label className="tt-check">
        <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
        Mostrar arquivados
      </label>
      {visible.length === 0 && <p className="hint">{scenarios.length === 0 ? 'Nenhum cenário ainda. Crie o primeiro: uma taverna, um porto, uma masmorra.' : 'Nenhum cenário com esse texto.'}</p>}
      <ul className="tt-scenario-list">
        {visible.map((scenario) => (
          <li key={scenario.id} className={`tt-scenario${scenario.active ? ' is-active' : ''}${scenario.archived ? ' is-archived' : ''}`} data-testid="scenario-row">
            <figure className="tt-scenario-thumb">
              {scenario.art ? <img src={artSrc(scenario.art)} alt={`Miniatura de ${scenario.name}`} loading="lazy" /> : <span className="tt-scenario-thumb-empty">Sem imagem</span>}
            </figure>
            <div className="tt-scenario-body">
              <div className="tt-scenario-head">
                <strong>{scenario.name}</strong>
                {scenario.active && <span className="badge">ativo</span>}
                {scenario.archived && <span className="badge">arquivado</span>}
              </div>
              <p className="hint">{scenario.narrativeLocation || 'Sem local narrativo'}</p>
              <p className="hint" data-testid="scenario-state">
                {scenarioState(scenario)}
                {scenario.art ? ' · com imagem' : ''}
              </p>
              <div className="tt-token-actions">
                <button type="button" className="btn btn-ghost btn-small" aria-label={`Visualizar ${scenario.name}`} onClick={() => setPreview(scenario)}>
                  Visualizar
                </button>
                {!scenario.active && !scenario.archived && (
                  <button type="button" className="btn btn-small" aria-label={`Entrar em ${scenario.name}`} onClick={() => void activate(scenario)}>
                    Entrar
                  </button>
                )}
                <button type="button" className="btn btn-ghost btn-small" aria-label={`Editar ${scenario.name}`} onClick={() => setEditing(scenario)}>
                  Editar
                </button>
                {!scenario.active && (
                  <button type="button" className="btn btn-ghost btn-small" onClick={() => void archive(scenario, !scenario.archived)}>
                    {scenario.archived ? 'Desarquivar' : 'Arquivar'}
                  </button>
                )}
                {!scenario.active && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-small"
                    aria-label={`Excluir ${scenario.name}`}
                    onClick={() => {
                      setConfirming(scenario)
                      setConfirmText('')
                    }}
                  >
                    Excluir
                  </button>
                )}
              </div>
            </div>
          </li>
        ))}
      </ul>
      {preview && (
        <div className="tt-preview" role="dialog" aria-label={`Visualizar ${preview.name}`}>
          {preview.art ? <img className="tt-preview-art" src={artSrc(preview.art)} alt={`Imagem do cenário ${preview.name}`} /> : <p className="hint">Este cenário ainda não tem imagem.</p>}
          <h4>{preview.name}</h4>
          <p className="hint">
            {preview.environmentLabel} · {preview.narrativeLocation || 'Sem local narrativo'} · {scenarioState(preview)}
          </p>
          {preview.description && <p>{preview.description}</p>}
          <p className="hint">Visualizar não muda o cenário ativo nem move personagens.</p>
          <div className="form-actions">
            {!preview.active && !preview.archived && (
              <button
                type="button"
                className="btn btn-small"
                onClick={() => {
                  void activate(preview)
                  setPreview(null)
                }}
              >
                Entrar neste cenário
              </button>
            )}
            <button type="button" className="btn btn-small" onClick={() => setPreview(null)}>
              Fechar
            </button>
          </div>
        </div>
      )}
      {confirming && (
        <div className="tt-confirm" role="alertdialog" aria-label={`Confirmar exclusão de ${confirming.name}`}>
          <p>
            Isto apaga o cenário <strong>{confirming.name}</strong>, com o terreno, as presenças nele e a imagem. Os personagens continuam na campanha. Não tem volta.
          </p>
          <div className="field">
            <label htmlFor="scenario-confirm">Digite o nome exato para confirmar</label>
            <input id="scenario-confirm" value={confirmText} onChange={(event) => setConfirmText(event.target.value)} />
          </div>
          <div className="form-actions">
            <button type="button" className="btn btn-small" onClick={() => setConfirming(null)}>
              Cancelar
            </button>
            <button type="button" className="btn btn-small btn-danger" disabled={confirmText !== confirming.name} onClick={() => void remove(confirming)}>
              Excluir cenário
            </button>
          </div>
        </div>
      )}
      {editing ? (
        <ScenarioForm initial={editing === 'new' ? null : editing} onSave={(input, activateNow) => save(input, activateNow, editing)} onCancel={() => setEditing(null)} />
      ) : (
        <div className="form-actions">
          <button type="button" className="btn btn-small" onClick={() => setEditing('new')}>
            Novo cenário
          </button>
        </div>
      )}
      <details className="tt-details">
        <summary>Histórico de cenários visitados</summary>
        {history.length === 0 ? (
          <p className="hint">Nenhuma visita registrada ainda.</p>
        ) : (
          <ol className="tt-history">
            {history.slice(0, 12).map((visit, index) => (
              <li key={`${visit.visitedAt}-${index}`}>
                {visit.name} <span className="hint">· {new Date(visit.visitedAt).toLocaleString('pt-BR')}</span>
              </li>
            ))}
          </ol>
        )}
      </details>
    </section>
  )
}

// ---------------------------------------------------------------- Imagem do cenário (camada visual)

interface ArtPanelProps {
  campaignId: string
  scenario: ScenarioInfo | null
  onChanged: () => void
  onNotice: Notice
  onDraft: (art: MapArt | null) => void
}

// Envia, alinha, escala, ajusta a opacidade e remove a imagem. A geometria tática nunca muda com a imagem.
export function ArtPanel({ campaignId, scenario, onChanged, onNotice, onDraft }: ArtPanelProps) {
  const id = useId()
  const art = scenario?.art ?? null
  const [origin, setOrigin] = useState({ x: art?.originX ?? 0, y: art?.originY ?? 0 })
  const [scale, setScale] = useState(String(art?.scale ?? 1))
  const [opacity, setOpacity] = useState(art?.opacity ?? 0.85)
  const [visible, setVisible] = useState(art?.visible ?? true)
  const [prompt, setPrompt] = useState(scenario?.visualPrompt ?? '')
  const [busy, setBusy] = useState(false)
  // Marcação dos cantos do piso sobre a imagem: só preenche o formulário; gravar continua sendo o botão de salvar.
  const [marking, setMarking] = useState(false)
  const [marks, setMarks] = useState<Partial<Record<FloorCornerKey, MapPoint>>>({})

  useEffect(() => {
    setMarking(false)
    setMarks({})
    setOrigin({ x: art?.originX ?? 0, y: art?.originY ?? 0 })
    setScale(String(art?.scale ?? 1))
    setOpacity(art?.opacity ?? 0.85)
    setVisible(art?.visible ?? true)
    setPrompt(scenario?.visualPrompt ?? '')
    // Só recarrega quando chega outra versão da imagem ou troca de cenário (não a cada digitação).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scenario?.id, art?.version, scenario?.visualPrompt])

  // Mapa recebe a imagem com o rascunho atual de alinhamento (só visual).
  useEffect(() => {
    if (!scenario || !art) {
      onDraft(null)
      return
    }
    const numericScale = Number(scale)
    const rect = artRect({ pixelWidth: art.pixelWidth, pixelHeight: art.pixelHeight, originX: origin.x, originY: origin.y, scale: Number.isFinite(numericScale) && numericScale > 0 ? numericScale : art.scale })
    onDraft({ src: artSrc(art), ...rect, opacity, visible })
  }, [scenario, art, origin, scale, opacity, visible, onDraft])

  if (!scenario) {
    return (
      <section className="tt-card" aria-label="Imagem do cenário">
        <h3>Imagem do cenário</h3>
        <p className="hint">Escolha um cenário ativo para enviar ou alinhar a imagem.</p>
      </section>
    )
  }

  async function upload(file: File | undefined) {
    if (!file || !scenario) return
    setBusy(true)
    const result = await uploadArt(campaignId, scenario.id, file)
    setBusy(false)
    if (result.ok) {
      onNotice('ok', 'Imagem enviada. O alinhamento e as posições continuam como estavam.')
      onChanged()
    } else onNotice('error', result.message)
  }

  // Próximo canto a marcar, na ordem esquerdo, cima, direito, baixo.
  const nextCorner = FLOOR_CORNER_ORDER.find((key) => !marks[key]) ?? null
  const fit = nextCorner === null && scenario ? fitArtToFloor(marks as Record<FloorCornerKey, MapPoint>, scenario.cols, scenario.rows) : null

  // Converte o clique na imagem exibida em pixels da imagem original (a exibição pode estar reduzida).
  function markCorner(event: ReactMouseEvent<HTMLImageElement>) {
    if (!art || nextCorner === null) return
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const point = { x: ((event.clientX - rect.left) * art.pixelWidth) / rect.width, y: ((event.clientY - rect.top) * art.pixelHeight) / rect.height }
    setMarks((current) => ({ ...current, [nextCorner]: point }))
  }

  function applyFit() {
    if (!fit || !fit.ok) return
    setOrigin({ x: fit.originX, y: fit.originY })
    setScale(String(fit.scale))
    setMarking(false)
    setMarks({})
    onNotice('ok', 'Valores da marcação colocados na pré-visualização. Clique em "Salvar alinhamento" para gravar.')
  }

  async function saveAlignment() {
    if (!art || !scenario) return
    const numericScale = Number(scale)
    if (!Number.isFinite(numericScale) || numericScale <= 0 || numericScale > 100) {
      onNotice('error', 'A escala deve estar entre 0 e 100.')
      return
    }
    setBusy(true)
    const result = await patchArt(campaignId, scenario.id, art.version, { originX: origin.x, originY: origin.y, scale: numericScale, opacity: clampOpacity(opacity), visible })
    setBusy(false)
    if (result.ok) {
      onNotice('ok', 'Alinhamento salvo.')
      onChanged()
    } else onNotice('error', result.message)
  }

  async function removeArt() {
    if (!scenario) return
    setBusy(true)
    const result = await deleteArt(campaignId, scenario.id)
    setBusy(false)
    if (result.ok) {
      onNotice('ok', 'Imagem removida. Obstáculos, personagens e posições não foram alterados.')
      onChanged()
    } else onNotice('error', result.message)
  }

  async function savePrompt() {
    if (!scenario) return
    const result = await setVisualPrompt(campaignId, scenario.id, prompt)
    if (result.ok) {
      onNotice('ok', 'Prompt visual salvo. A geração de imagem ainda não está disponível: o texto fica guardado para o futuro.')
      onChanged()
    } else onNotice('error', result.message)
  }

  return (
    <section className="tt-card tt-art" aria-label="Imagem do cenário">
      <h3>Imagem do cenário</h3>
      {art ? (
        <>
          <p className="hint" data-testid="art-info">
            {art.pixelWidth}×{art.pixelHeight} px · {fileSizeLabel(art.byteSize)} · {art.mimeType.replace('image/', '').toUpperCase()}
          </p>
          <div className="tt-form-row">
            <div className="field">
              <label htmlFor={`${id}-ox`}>Origem X</label>
              <input id={`${id}-ox`} type="number" step="any" value={origin.x} onChange={(event) => setOrigin({ ...origin, x: Number(event.target.value) })} />
            </div>
            <div className="field">
              <label htmlFor={`${id}-oy`}>Origem Y</label>
              <input id={`${id}-oy`} type="number" step="any" value={origin.y} onChange={(event) => setOrigin({ ...origin, y: Number(event.target.value) })} />
            </div>
            <div className="field">
              <label htmlFor={`${id}-scale`}>Escala (unidades por px)</label>
              <input id={`${id}-scale`} type="number" step="any" min={0.01} max={100} value={scale} onChange={(event) => setScale(event.target.value)} />
            </div>
          </div>
          <div className="tt-nudge" role="group" aria-label="Ajuste fino da imagem">
            <button type="button" className="btn btn-small" aria-label="Mover imagem para a esquerda" onClick={() => setOrigin(nudgeOrigin(origin, -1, 0))}>
              ←
            </button>
            <button type="button" className="btn btn-small" aria-label="Mover imagem para cima" onClick={() => setOrigin(nudgeOrigin(origin, 0, -1))}>
              ↑
            </button>
            <button type="button" className="btn btn-small" aria-label="Mover imagem para baixo" onClick={() => setOrigin(nudgeOrigin(origin, 0, 1))}>
              ↓
            </button>
            <button type="button" className="btn btn-small" aria-label="Mover imagem para a direita" onClick={() => setOrigin(nudgeOrigin(origin, 1, 0))}>
              →
            </button>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setOrigin(defaultOrigin(scenario.rows))}>
              Origem padrão
            </button>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setScale(String(fitScaleToMap(art.pixelWidth, scenario.cols, scenario.rows)))}>
              Ajustar à largura
            </button>
          </div>
          <div className="tt-form-row">
            <button type="button" className="btn btn-small" aria-expanded={marking} onClick={() => { setMarking((on) => !on); setMarks({}) }}>
              {marking ? 'Cancelar marcação' : 'Marcar cantos do piso'}
            </button>
          </div>
          {marking ? (
            <div className="tt-mark" aria-label="Marcação dos cantos do piso">
              <p className="hint">
                {nextCorner
                  ? `Clique no canto ${FLOOR_CORNER_LABEL[nextCorner]} do piso na imagem (${FLOOR_CORNER_ORDER.indexOf(nextCorner) + 1} de 4).`
                  : 'Os quatro cantos estão marcados.'}
              </p>
              <div style={{ position: 'relative', width: '100%' }}>
                <img
                  src={artSrc(art)}
                  alt="Imagem do cenário para marcar os cantos do piso"
                  draggable={false}
                  onClick={markCorner}
                  style={{ display: 'block', width: '100%', cursor: nextCorner ? 'crosshair' : 'default' }}
                />
                {FLOOR_CORNER_ORDER.map((key) => {
                  const point = marks[key]
                  if (!point) return null
                  return (
                    <span
                      key={key}
                      aria-hidden="true"
                      style={{
                        position: 'absolute',
                        left: `${(point.x / art.pixelWidth) * 100}%`,
                        top: `${(point.y / art.pixelHeight) * 100}%`,
                        transform: 'translate(-50%, -50%)',
                        width: 16,
                        height: 16,
                        borderRadius: '50%',
                        background: '#ffd34d',
                        border: '2px solid #000',
                        color: '#000',
                        fontSize: 10,
                        fontWeight: 700,
                        lineHeight: '12px',
                        textAlign: 'center',
                        pointerEvents: 'none',
                      }}
                    >
                      {MARK_LETTER[key]}
                    </span>
                  )
                })}
              </div>
              {fit ? (
                fit.ok ? (
                  <p className="hint" data-testid="fit-result">
                    Escala {fit.scale.toFixed(4)}, origem ({fit.originX.toFixed(1)}; {fit.originY.toFixed(1)}). Erros nos cantos, em unidades do mapa:{' '}
                    {fit.residuals.map((r) => `${FLOOR_CORNER_LABEL[r.corner]} (${r.dx.toFixed(1)}; ${r.dy.toFixed(1)})`).join(', ')}.
                  </p>
                ) : (
                  <p className="hint" role="alert">
                    {fit.reason}
                  </p>
                )
              ) : null}
              <div className="form-actions">
                {fit && fit.ok ? (
                  <button type="button" className="btn btn-small btn-primary" onClick={applyFit}>
                    Usar estes valores
                  </button>
                ) : null}
                <button type="button" className="btn btn-ghost btn-small" onClick={() => setMarks({})} disabled={Object.keys(marks).length === 0}>
                  Refazer marcações
                </button>
              </div>
            </div>
          ) : null}
          <div className="tt-form-row">
            <div className="field">
              <label htmlFor={`${id}-opacity`}>Opacidade ({Math.round(opacity * 100)}%)</label>
              <input id={`${id}-opacity`} type="range" min={0} max={1} step="any" value={opacity} onChange={(event) => setOpacity(Number(event.target.value))} />
            </div>
            <label className="tt-check">
              <input type="checkbox" checked={visible} onChange={(event) => setVisible(event.target.checked)} />
              Mostrar imagem
            </label>
          </div>
          <div className="form-actions">
            <button type="button" className="btn btn-small btn-primary" onClick={() => void saveAlignment()} disabled={busy}>
              Salvar alinhamento
            </button>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => void removeArt()} disabled={busy}>
              Remover imagem
            </button>
          </div>
        </>
      ) : (
        <p className="hint">Este cenário ainda não tem imagem. Envie uma imagem gerada por fora (PNG, JPEG ou WebP, até 25 MB): ela fica como camada e não muda obstáculos nem posições.</p>
      )}
      <div className="field">
        <label htmlFor={`${id}-file`}>{art ? 'Substituir imagem' : 'Enviar imagem'}</label>
        <input id={`${id}-file`} type="file" accept={ART_ACCEPT} disabled={busy} onChange={(event) => void upload(event.target.files?.[0])} />
      </div>
      <div className="field">
        <label htmlFor={`${id}-prompt`}>Prompt visual deste cenário</label>
        <textarea id={`${id}-prompt`} rows={3} maxLength={4000} value={prompt} onChange={(event) => setPrompt(event.target.value)} />
        <button type="button" className="btn btn-ghost btn-small" onClick={() => void savePrompt()}>
          Salvar prompt
        </button>
      </div>
    </section>
  )
}

// ---------------------------------------------------------------- Personagens, presença e transferências

interface TravelRowProps {
  campaignId: string
  character: CharacterInfo
  destinations: ScenarioInfo[]
  onNotice: Notice
  onChanged: () => void
}

// Leva um personagem do mapa ativo para outro cenário. Quem se desloca SAI do local anterior: uma única presença atual,
// sem cópia simultânea. Quem não se desloca simplesmente não é transferido.
function TravelRow({ campaignId, character, destinations, onNotice, onChanged }: TravelRowProps) {
  const id = useId()
  const [target, setTarget] = useState(destinations[0]?.id ?? '')
  const [activate, setActivate] = useState(true)
  const [cell, setCell] = useState('')
  const [busy, setBusy] = useState(false)
  if (destinations.length === 0) return <p className="hint">Crie outro cenário para levar {character.name} até ele.</p>
  const chosen = destinations.find((d) => d.id === target) ?? destinations[0]

  async function go() {
    const position = cell.trim() === '' ? null : parseCellLabel(cell)
    if (cell.trim() !== '' && !position) {
      onNotice('error', 'Célula inválida. Use letra e número, como C4.')
      return
    }
    setBusy(true)
    const result = await travel(campaignId, {
      characterId: character.id,
      toScenarioId: chosen.id,
      leaveBehind: false,
      activate,
      ...(position ? { x: position.x, y: position.y } : {}),
    })
    setBusy(false)
    if (result.ok) {
      onNotice('ok', `${character.name} foi para ${chosen.name} (saiu do local anterior).`)
      onChanged()
    } else onNotice('error', result.message)
  }

  return (
    <div className="tt-travel">
      <div className="field">
        <label htmlFor={`${id}-to`}>Levar para</label>
        <select id={`${id}-to`} value={chosen.id} onChange={(event) => setTarget(event.target.value)}>
          {destinations.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
      </div>
      <div className="tt-form-row">
        <div className="field">
          <label htmlFor={`${id}-cell`}>Casa (opcional)</label>
          <input id={`${id}-cell`} placeholder="Ex.: B2" value={cell} onChange={(event) => setCell(event.target.value)} />
        </div>
        <label className="tt-check">
          <input type="checkbox" checked={activate} onChange={(event) => setActivate(event.target.checked)} />
          Ativar o destino
        </label>
        <p className="hint">Quem se desloca sai do local anterior. Não há cópia simultânea.</p>
      </div>
      <div className="form-actions">
        <button type="button" className="btn btn-small" onClick={() => void go()} disabled={busy}>
          {busy ? 'Levando...' : `Levar ${character.name}`}
        </button>
      </div>
    </div>
  )
}

interface CharactersPanelProps {
  campaignId: string
  list: ScenarioList | null
  characters: CharacterInfo[]
  tabletop: TabletopMapInfo | null
  onChanged: () => void
  onNotice: Notice
}

export function CharactersPanel({ campaignId, list, characters, tabletop, onChanged, onNotice }: CharactersPanelProps) {
  const activeId = list?.activeScenarioId ?? null
  const scenarios = list?.scenarios ?? []
  const destinations = scenarios.filter((s) => s.id !== activeId && !s.archived)
  const here = characters.filter((c) => activeId !== null && c.presentIn.includes(activeId))
  const away = characters.filter((c) => !(activeId !== null && c.presentIn.includes(activeId)))
  const [placing, setPlacing] = useState<string | null>(null)
  const [cellText, setCellText] = useState('')
  const [deleting, setDeleting] = useState<string | null>(null)

  async function place(character: CharacterInfo) {
    const position = cellText.trim() === '' ? null : parseCellLabel(cellText)
    if (!position) {
      onNotice('error', 'Informe a casa, como C4.')
      return
    }
    const result = await createToken(campaignId, { name: character.name, kind: character.kind, npcCardId: character.npcCardId, characterId: character.id, x: position.x, y: position.y, speed: character.speed })
    if (result.ok) {
      onNotice('ok', `${character.name} entrou no mapa ativo.`)
      setPlacing(null)
      setCellText('')
      onChanged()
    } else onNotice('error', result.message)
  }

  async function remove(character: CharacterInfo) {
    const result = await deleteCharacter(campaignId, character.id)
    if (result.ok) {
      onNotice('ok', `${character.name} foi excluído da campanha.`)
      setDeleting(null)
      onChanged()
    } else onNotice('error', result.message)
  }

  if (!tabletop) return null

  return (
    <section className="tt-card tt-characters" aria-label="Personagens e transferências">
      <h3>
        Personagens <span className="badge">{characters.length}</span>
      </h3>
      {characters.length === 0 && <p className="hint">Os personagens da campanha aparecem aqui, mesmo quando não estão em nenhum mapa.</p>}
      <ul className="tt-token-list">
        {here.map((character) => (
          <li key={character.id} className="tt-token-row is-selected">
            <div className="tt-token-text">
              <strong>{character.name}</strong>
              <span className="hint">
                {KIND_NAME[character.kind]} · neste cenário{character.presentIn.length > 1 ? ` e em outros ${character.presentIn.length - 1}` : ''}
              </span>
            </div>
            <TravelRow campaignId={campaignId} character={character} destinations={destinations} onNotice={onNotice} onChanged={onChanged} />
          </li>
        ))}
        {away.map((character) => (
          <li key={character.id} className="tt-token-row">
            <div className="tt-token-text">
              <strong>{character.name}</strong>
              <span className="hint">
                {KIND_NAME[character.kind]} · {character.presentIn.length === 0 ? 'fora de todos os mapas' : 'em outro cenário'}
              </span>
            </div>
            {placing === character.id ? (
              <div className="tt-place">
                <input aria-label={`Casa para ${character.name}`} placeholder="Ex.: C4" value={cellText} onChange={(event) => setCellText(event.target.value)} />
                <button type="button" className="btn btn-small" onClick={() => void place(character)} disabled={activeId === null}>
                  Colocar no mapa ativo
                </button>
                <button type="button" className="btn btn-ghost btn-small" onClick={() => setPlacing(null)}>
                  Cancelar
                </button>
              </div>
            ) : (
              <div className="tt-token-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  disabled={activeId === null}
                  onClick={() => {
                    setPlacing(character.id)
                    setCellText('')
                  }}
                >
                  Colocar no mapa
                </button>
                {deleting === character.id ? (
                  <button type="button" className="btn btn-small btn-danger" onClick={() => void remove(character)}>
                    Confirmar exclusão
                  </button>
                ) : (
                  <button type="button" className="btn btn-ghost btn-small" onClick={() => setDeleting(character.id)}>
                    Excluir
                  </button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
