// Sugestões de local a partir da narração. Fica no chat: a barra mostra a oferta aberta (novo local ou retorno a um cenário
// já cadastrado) e, depois de criar, oferece GERAR IMAGEM ou IMPORTAR IMAGEM. Nada é criado sem a revisão do usuário,
// e nenhuma imagem é gerada aqui (a geração continua com confirmação no painel do Tabletop).
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import {
  approveLocationOffer,
  checkLocationOffer,
  draftLocationOffer,
  EMPTY_ARCHITECTURE,
  FEATURE_LABEL,
  RELATION_LABEL,
  type ArchitectureView,
  type ContextSourceView,
  type LayoutAnalysis,
  type LayoutNotice,
  getLocationSuggestions,
  rejectLocationOffer,
  returnLocationOffer,
  setLocationSuggestionsEnabled,
  type CreatedScenario,
  type DraftCharacter,
  type FeatureKind,
  type LocationOffer,
  type LocationSuggestionsState,
  type ProposalFeature,
  type ScenarioProposal,
} from '../api/locationSuggestionsApi'
import { ENVIRONMENT_OPTIONS, updateCharacterToken, type Environment } from '../api/tabletopScenariosApi'
import { LocationPlanPreview, type PlanCell, type PlanToken } from './LocationPlanPreview'
import { ScenarioImageDialog } from './ScenarioImageDialog'
import { createScenarioAutomatically, generateTokensFor, nearestFreeCell, protagonistOf, type MissingToken } from '../utils/autoScenario'
import { notifyTabletopChanged } from '../utils/tabletopEvents'

const POLL_MS = 6000
const PROMPT_MAX = 4000
const KIND_OPTIONS = Object.entries(FEATURE_LABEL) as Array<[FeatureKind, string]>
const PRESET_OPTIONS = [
  { value: 'campo', label: 'Campo' },
  { value: 'masmorra', label: 'Masmorra' },
  { value: 'vazio', label: 'Vazio' },
]
const DIAGONAL_OPTIONS = [
  { value: 'uniform', label: 'Uniforme' },
  { value: 'alternating', label: 'Alternada' },
  { value: 'none', label: 'Sem diagonal' },
] as const

interface Created {
  scenario: CreatedScenario
  how: 'created' | 'returned'
  layout?: LayoutAnalysis
}

interface BarProps {
  campaignId: string
  // Nome da campanha: reconhece o protagonista mesmo quando ele foi cadastrado como NPC.
  campaignName?: string
  onOpenTabletop?: () => void
}

export function LocationSuggestionsBar({ campaignId, campaignName = '', onOpenTabletop }: BarProps) {
  const [state, setState] = useState<LocationSuggestionsState | null>(null)
  const [migrationPending, setMigrationPending] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [dialog, setDialog] = useState<{ offer: LocationOffer; asNew: boolean } | null>(null)
  const [created, setCreated] = useState<Created | null>(null)
  // Fluxo do "Sim, gerar o mapa": progresso e, no fim, a pergunta sobre os tokens de quem ficou sem imagem.
  const [progress, setProgress] = useState<string | null>(null)
  // Resposta à pergunta dos tokens de quem entrou no mesmo local.
  const [sceneReport, setSceneReport] = useState<string | null>(null)
  const [auto, setAuto] = useState<{
    scenario: CreatedScenario
    placed: string[]
    missing: MissingToken[]
    imageError: string | null
    tokenStep: 'ask' | 'manual' | 'done'
    report: { done: string[]; failed: Array<{ name: string; message: string }> } | null
  } | null>(null)
  // Cenário cuja imagem está sendo gerada (fluxo guiado, com confirmação).
  const [imageFor, setImageFor] = useState<CreatedScenario | null>(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const knownPending = useRef<string>('')
  const refresh = useCallback(async () => {
    const result = await getLocationSuggestions(campaignId)
    if (!mounted.current) return
    if (result.ok) {
      setState(result.value)
      setMigrationPending(false)
      // Alguém novo entrou no mapa pela narração: o Tabletop aberto recarrega para mostrar os tokens.
      const pendingKey = (result.value.pendingTokens ?? []).map((p) => p.id).join(',')
      if (pendingKey !== knownPending.current) {
        if (pendingKey !== '') notifyTabletopChanged(campaignId)
        knownPending.current = pendingKey
      }
      return
    }
    if (result.code === 'location_migration_pending') setMigrationPending(true)
  }, [campaignId])

  // A barra é remontada por campanha (key no chat), então não há estado antigo para limpar aqui.
  useEffect(() => {
    void refresh()
  }, [refresh])

  // Enquanto ligada, a barra atualiza sozinha (uma leitura local e leve). Desligada, não consulta nada além do estado.
  const enabled = state?.enabled === true
  useEffect(() => {
    if (!enabled) return undefined
    const timer = window.setInterval(() => void refresh(), POLL_MS)
    return () => window.clearInterval(timer)
  }, [enabled, refresh])

  if (migrationPending) return null

  // Desligada, a barra não mostra ofertas pendentes (a detecção também não roda mais).
  const offer = enabled ? (state?.offers[0] ?? null) : null
  const pending: MissingToken[] = enabled ? (state?.pendingTokens ?? []) : []

  async function toggle(next: boolean) {
    setBusy(true)
    setMessage(null)
    const result = await setLocationSuggestionsEnabled(campaignId, next)
    if (!mounted.current) return
    setBusy(false)
    if (!result.ok) {
      setMessage(result.message)
      return
    }
    await refresh()
  }

  async function reject(target: LocationOffer) {
    setBusy(true)
    const result = await rejectLocationOffer(campaignId, target.id)
    if (!mounted.current) return
    setBusy(false)
    if (!result.ok) setMessage(result.message)
    await refresh()
  }

  // "Sim, gerar o mapa": planta, cenário com os personagens e imagem, de uma vez. Abre o Tabletop no fim.
  async function generateNow(target: LocationOffer, asNew: boolean) {
    setBusy(true)
    setMessage(null)
    setCreated(null)
    const result = await createScenarioAutomatically(
      campaignId,
      target,
      asNew,
      (text) => {
        if (mounted.current) setProgress(text)
      },
      campaignName,
    )
    if (!mounted.current) return
    setBusy(false)
    setProgress(null)
    if (!result.ok) {
      setMessage(result.message)
      await refresh()
      return
    }
    setAuto({
      scenario: result.scenario,
      placed: result.placed,
      missing: result.missingTokens,
      imageError: result.imageError,
      tokenStep: result.missingTokens.length > 0 ? 'ask' : 'done',
      report: null,
    })
    notifyTabletopChanged(campaignId)
    onOpenTabletop?.()
    await refresh()
  }

  // A pergunta "gerar ou subir" foi respondida: ela não volta para estes personagens.
  async function clearPending(targets: readonly MissingToken[]) {
    await Promise.all(targets.map((t) => updateCharacterToken(campaignId, t.id, { tokenPending: false })))
  }

  // "Pode criar os tokens": gera o token de cada um que ficou sem imagem, com o prompt de token da campanha.
  async function generateTokens() {
    if (auto === null) return
    setBusy(true)
    const report = await generateTokensFor(campaignId, auto.missing, (text) => {
      if (mounted.current) setProgress(text)
    })
    await clearPending(auto.missing)
    if (!mounted.current) return
    setBusy(false)
    setProgress(null)
    setAuto({ ...auto, tokenStep: 'done', report })
    notifyTabletopChanged(campaignId)
    await refresh()
  }

  // Mesmo local: quem a IA colocou no mapa sem imagem. "Pode criar" gera todos; "Eu subo" só encerra a pergunta.
  async function answerScene(targets: readonly MissingToken[], generate: boolean) {
    setBusy(true)
    let text = 'Clique no token no mapa e use "Subir token".'
    if (generate) {
      const report = await generateTokensFor(campaignId, targets, (step) => {
        if (mounted.current) setProgress(step)
      })
      text = `${report.done.length > 0 ? `Tokens gerados: ${report.done.join(', ')}.` : ''}${report.failed.length > 0 ? ` Não gerados: ${report.failed.map((f) => `${f.name} (${f.message})`).join('; ')}.` : ''}`
    }
    await clearPending(targets)
    if (!mounted.current) return
    setBusy(false)
    setProgress(null)
    setSceneReport(text)
    notifyTabletopChanged(campaignId)
    await refresh()
  }

  async function returnTo(target: LocationOffer) {
    setBusy(true)
    setMessage(null)
    const result = await returnLocationOffer(campaignId, target.id)
    if (!mounted.current) return
    setBusy(false)
    if (!result.ok) {
      setMessage(result.message)
      await refresh()
      return
    }
    setCreated({ scenario: result.value.scenario, how: 'returned' })
    await refresh()
  }

  return (
    <section className="location-bar" aria-label="Sugestões de local">
      <div className="location-toggle-row">
        <label className="location-toggle">
          <input type="checkbox" checked={enabled} disabled={busy || state === null} onChange={(event) => void toggle(event.target.checked)} />
          <span>Sugerir locais a partir da narração</span>
        </label>
        <span className="location-hint">
          {enabled ? 'Uma consulta de texto ao narrador por rodada. Imagens só quando você disser sim.' : 'Desligado: a narração segue só por texto.'}
        </span>
      </div>

      {enabled && state !== null && !state.available && (
        <p className="location-notice" role="status">
          O narrador (Gemini) não está disponível para sugerir locais agora. A narração continua normalmente.
        </p>
      )}

      {message !== null && (
        <p className="location-notice is-error" role="alert">
          {message}
        </p>
      )}

      {created !== null && (
        <div className="location-card is-done" role="status">
          <p>
            {created.how === 'created' ? 'Cenário criado' : 'Voltou ao cenário'}: <strong>{created.scenario.name}</strong>.
            {created.how === 'returned' ? ' Nenhum personagem foi movido.' : ' Nenhum personagem foi movido de lugar.'}
          </p>
          <div className="location-actions">
            {created.how === 'created' && (
              <>
                <button type="button" className="btn btn-small" onClick={() => setImageFor(created.scenario)}>
                  Gerar imagem
                </button>
                <button type="button" className="btn btn-small" onClick={onOpenTabletop}>
                  Importar imagem
                </button>
              </>
            )}
            <button type="button" className="btn btn-small" onClick={() => setCreated(null)}>
              Fechar
            </button>
          </div>
          {created.layout && created.layout.notices.some((n) => n.severity === 'aviso') && (
            <ul className="location-notices" aria-label="Avisos aplicados">
              {created.layout.notices
                .filter((n) => n.severity === 'aviso')
                .map((n) => (
                  <li key={`${n.code}-${n.message}`} className="is-warning">
                    {n.message}
                  </li>
                ))}
            </ul>
          )}
          {created.how === 'created' && <p className="location-hint">A imagem só é gerada depois da sua confirmação. Nada é gerado sozinho.</p>}
        </div>
      )}

      {auto !== null && (
        <div className="location-card is-done" role="status" aria-label="Mapa criado">
          <p>
            Mapa criado: <strong>{auto.scenario.name}</strong>.{auto.placed.length > 0 ? ` No mapa: ${auto.placed.join(', ')}.` : ''}
          </p>
          {auto.imageError !== null && (
            <p className="location-notice is-error" role="alert">
              A imagem do mapa não foi gerada ({auto.imageError}). O cenário foi criado; a imagem pode ser gerada ou importada no Tabletop.
            </p>
          )}
          {auto.tokenStep === 'ask' && (
            <>
              <p>
                Quer que eu gere os tokens de {auto.missing.map((m) => m.name).join(', ')}? Ou você sobe os seus.
              </p>
              <div className="location-actions">
                <button type="button" className="btn btn-small btn-primary" disabled={busy} onClick={() => void generateTokens()}>
                  Pode criar os tokens
                </button>
                <button
                  type="button"
                  className="btn btn-small"
                  disabled={busy}
                  onClick={() => {
                    setAuto({ ...auto, tokenStep: 'manual' })
                    void clearPending(auto.missing).then(() => refresh())
                  }}
                >
                  Eu subo
                </button>
              </div>
            </>
          )}
          {auto.tokenStep === 'manual' && <p className="location-hint">Clique no token no mapa e use &quot;Subir token&quot;.</p>}
          {auto.tokenStep === 'done' && auto.report !== null && (
            <p className="location-hint">
              {auto.report.done.length > 0 ? `Tokens gerados: ${auto.report.done.join(', ')}.` : ''}
              {auto.report.failed.length > 0 ? ` Não gerados: ${auto.report.failed.map((f) => `${f.name} (${f.message})`).join('; ')}.` : ''}
            </p>
          )}
          <div className="location-actions">
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => setAuto(null)}>
              Fechar
            </button>
          </div>
        </div>
      )}

      {progress !== null && (
        <p className="location-notice" role="status">
          {progress}
        </p>
      )}

      {(auto === null || auto.tokenStep !== 'ask') && pending.length > 0 && (
        <div className="location-card" role="group" aria-label="Entraram no mapa">
          <p>
            Entraram no mapa: <strong>{pending.map((p) => p.name).join(', ')}</strong>.
          </p>
          <p>Quer que eu gere os tokens? Ou você sobe os seus.</p>
          <div className="location-actions">
            <button type="button" className="btn btn-small btn-primary" disabled={busy} onClick={() => void answerScene(pending, true)}>
              Pode criar os tokens
            </button>
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => void answerScene(pending, false)}>
              Eu subo
            </button>
          </div>
        </div>
      )}
      {sceneReport !== null && pending.length === 0 && (
        <div className="location-card is-done" role="status">
          <p className="location-hint">{sceneReport}</p>
          <div className="location-actions">
            <button type="button" className="btn btn-small" onClick={() => setSceneReport(null)}>
              Fechar
            </button>
          </div>
        </div>
      )}

      {offer !== null && offer.kind === 'new' && (
        <div className="location-card" role="group" aria-label="Novo cenário detectado">
          <p className="location-title">NOVO CENÁRIO DETECTADO</p>
          <p>
            <strong>{offer.name}</strong>
            {offer.narrativeLocation ? ` · ${offer.narrativeLocation}` : ''}
          </p>
          <p>Quer gerar este mapa?</p>
          <div className="location-actions">
            <button type="button" className="btn btn-small btn-primary" disabled={busy} onClick={() => void generateNow(offer, false)}>
              Sim, gerar o mapa
            </button>
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => setDialog({ offer, asNew: false })}>
              Revisar antes
            </button>
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => void reject(offer)}>
              Agora não
            </button>
          </div>
        </div>
      )}

      {offer !== null && offer.kind === 'return' && (
        <div className="location-card" role="group" aria-label="Local já cadastrado">
          <p>
            Parece ser o cenário <strong>{offer.scenarioName ?? offer.name}</strong>.
          </p>
          {offer.reason && <p className="location-hint">{offer.reason}</p>}
          <div className="location-actions">
            <button type="button" className="btn btn-small btn-primary" disabled={busy} onClick={() => void returnTo(offer)}>
              Voltar a {offer.scenarioName ?? 'este cenário'}
            </button>
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => setDialog({ offer, asNew: true })}>
              Criar novo local
            </button>
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => void reject(offer)}>
              Não agora
            </button>
          </div>
        </div>
      )}

      {dialog !== null && (
        <LocationProposalDialog
          campaignId={campaignId}
          campaignName={campaignName}
          offer={dialog.offer}
          asNew={dialog.asNew}
          onClose={() => setDialog(null)}
          onCreated={(scenario, layout) => {
            setDialog(null)
            setCreated({ scenario, how: 'created', layout })
            notifyTabletopChanged(campaignId)
            void refresh()
          }}
          onRejected={() => {
            setDialog(null)
            void refresh()
          }}
        />
      )}
      {imageFor !== null && (
        <ScenarioImageDialog
          campaignId={campaignId}
          scenario={imageFor}
          onClose={() => setImageFor(null)}
          onApplied={() => void refresh()}
          onOpenTabletop={() => {
            setImageFor(null)
            onOpenTabletop?.()
          }}
        />
      )}
    </section>
  )
}

// Proposta como vai para o servidor: só quem se desloca (modo "move") entra, com a referência espacial da narrativa.
function buildProposalPayload(form: ScenarioProposal, characters: DraftCharacter[], placements: Record<string, Placement>): ScenarioProposal {
  return {
    ...form,
    features: form.features.map((f) => ({ ...f, label: f.label.trim() })),
    placements: characters
      .filter((c) => (placements[c.id]?.mode ?? 'none') !== 'none')
      .map((c) => ({
        characterId: c.id,
        x: Number(placements[c.id]?.x ?? 0),
        y: Number(placements[c.id]?.y ?? 0),
        mode: 'move' as const,
        reference: form.placements.find((p) => p.characterId === c.id)?.reference ?? null,
      })),
  }
}

// Análise de geometria: inclui TODAS as posições propostas (mesmo as que o usuário ainda não marcou para mover), para que
// um aviso sobre a casa sugerida não desapareça. A aprovação, em compensação, aplica só quem foi marcado para mover.
function buildAnalysisPayload(form: ScenarioProposal, characters: DraftCharacter[], placements: Record<string, Placement>): ScenarioProposal {
  return {
    ...form,
    features: form.features.map((f) => ({ ...f, label: f.label.trim() })),
    placements: characters
      .filter((c) => form.placements.some((p) => p.characterId === c.id))
      .map((c) => ({
        characterId: c.id,
        x: Number(placements[c.id]?.x ?? 0),
        y: Number(placements[c.id]?.y ?? 0),
        mode: 'move' as const,
        reference: form.placements.find((p) => p.characterId === c.id)?.reference ?? null,
      })),
  }
}

interface DialogProps {
  campaignId: string
  campaignName?: string
  offer: LocationOffer
  asNew: boolean
  onClose: () => void
  onCreated: (scenario: CreatedScenario, layout: LayoutAnalysis) => void
  onRejected: () => void
}

// Escolha explícita por personagem. "none": não se desloca (fica onde está). "move": transfere a presença atual para este
// cenário. Não existe cópia simultânea: quem está num cenário e vai para outro sai do primeiro.
type PlacementChoice = 'none' | 'move'

interface Placement {
  mode: PlacementChoice
  x: number
  y: number
}

export function LocationProposalDialog({ campaignId, campaignName = '', offer, asNew, onClose, onCreated, onRejected }: DialogProps) {
  const baseId = useId()
  const titleId = `${baseId}-title`
  const [phase, setPhase] = useState<'drafting' | 'review' | 'failed'>('drafting')
  const [failure, setFailure] = useState<string | null>(null)
  const [notices, setNotices] = useState<string[]>([])
  // Pré-visualização do servidor: erros bloqueiam a aprovação; avisos de geometria e fidelidade apenas informam.
  const [check, setCheck] = useState<{ ok: boolean; errors: string[]; layout: LayoutAnalysis } | null>(null)
  const [form, setForm] = useState<ScenarioProposal | null>(null)
  const [characters, setCharacters] = useState<DraftCharacter[]>([])
  const [placements, setPlacements] = useState<Record<string, Placement>>({})
  const [activate, setActivate] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [errors, setErrors] = useState<string[]>([])
  const [similar, setSimilar] = useState<string[]>([])
  const [architecture, setArchitecture] = useState<ArchitectureView>(EMPTY_ARCHITECTURE)
  const [sources, setSources] = useState<ContextSourceView[]>([])
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  // O rascunho é pedido UMA vez por diálogo. Sem cancelamento por cleanup: o StrictMode executa o efeito duas vezes em
  // desenvolvimento, e um segundo pedido geraria outra chamada paga ao modelo (e uma falha que sobrescreve a proposta).
  const requested = useRef(false)
  useEffect(() => {
    if (requested.current) return
    requested.current = true
    void draftLocationOffer(campaignId, offer.id, asNew).then((result) => {
      if (!mounted.current) return
      if (!result.ok) {
        setFailure(result.message)
        setPhase('failed')
        return
      }
      const proposal = result.value.proposal
      const chars = result.value.characters
      setForm(proposal)
      setNotices(result.value.notices)
      setCheck({ ok: true, errors: [], layout: result.value.layout })
      setCharacters(chars)
      setArchitecture(result.value.architecture)
      setSources(result.value.sources)
      const initial: Record<string, Placement> = {}
      const used = new Set(proposal.placements.map((p) => `${p.x},${p.y}`))
      // O protagonista é quem a narração acompanha: se a proposta não o posicionou, ele entra na casa livre mais perto do centro.
      const protagonistId = protagonistOf(chars, campaignName)?.id
      for (const character of chars) {
        const proposed = proposal.placements.find((p) => p.characterId === character.id)
        if (proposed) {
          // Quem a proposta posicionou já vem marcado para entrar. Nada é gravado antes de "Aprovar e criar", e dá para trocar para "Não mover".
          initial[character.id] = { mode: 'move', x: proposed.x, y: proposed.y }
        } else if (character.id === protagonistId) {
          const cell = nearestFreeCell(proposal, used)
          used.add(`${cell.x},${cell.y}`)
          initial[character.id] = { mode: 'move', x: cell.x, y: cell.y }
        } else {
          initial[character.id] = { mode: 'none', x: 0, y: 0 }
        }
      }
      setPlacements(initial)
      setPhase('review')
    })
  }, [campaignId, offer.id, asNew])

  // Revisão ao vivo: cada mudança (campo, casa, personagem) é conferida no servidor, sem gravar nada, após uma pausa curta.
  useEffect(() => {
    if (phase !== 'review' || form === null) return undefined
    const timer = window.setTimeout(() => {
      void checkLocationOffer(campaignId, offer.id, buildAnalysisPayload(form, characters, placements)).then((result) => {
        if (mounted.current && result.ok) setCheck(result.value)
      })
    }, 450)
    return () => window.clearTimeout(timer)
  }, [phase, form, characters, placements, campaignId, offer.id])

  if (phase === 'drafting') {
    return (
      <div className="modal-backdrop">
        <div className="form-dialog location-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
          <header className="notes-header">
            <h2 id={titleId} className="notes-title">
              Gerando a proposta
            </h2>
          </header>
          <p role="status">O narrador está montando o cenário de “{offer.name}”. Isso pode levar alguns segundos. Nada é criado ainda.</p>
          <div className="location-actions">
            <button type="button" className="btn" onClick={onClose}>
              Cancelar
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (phase === 'failed' || form === null) {
    return (
      <div className="modal-backdrop">
        <div className="form-dialog location-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
          <header className="notes-header">
            <h2 id={titleId} className="notes-title">
              Proposta não gerada
            </h2>
          </header>
          <p role="alert">{failure ?? 'Não foi possível gerar a proposta. Nada foi criado.'}</p>
          <div className="location-actions">
            <button type="button" className="btn" onClick={onClose}>
              Fechar
            </button>
          </div>
        </div>
      </div>
    )
  }

  const current: ScenarioProposal = form
  const setField = <K extends keyof ScenarioProposal>(key: K, value: ScenarioProposal[K]) => setForm({ ...current, [key]: value })
  const setFeature = (index: number, patch: Partial<ProposalFeature>) => {
    setForm({ ...current, features: current.features.map((f, i) => (i === index ? { ...f, ...patch } : f)) })
  }
  const addFeature = () => setForm({ ...current, features: [...current.features, { kind: 'wall', x: 0, y: 0, label: '' }] })
  const removeFeature = (index: number) => setForm({ ...current, features: current.features.filter((_, i) => i !== index) })

  function payload(): ScenarioProposal {
    return buildProposalPayload(current, characters, placements)
  }

  async function submit(confirmSimilar: boolean) {
    setSubmitting(true)
    setErrors([])
    const result = await approveLocationOffer(campaignId, offer.id, { proposal: payload(), activate, confirmSimilar })
    if (!mounted.current) return
    setSubmitting(false)
    if (result.ok) {
      onCreated(result.value.scenario, result.value.layout)
      return
    }
    if (result.code === 'similar_name') {
      setSimilar(result.similar)
      setErrors([result.message])
      return
    }
    setSimilar([])
    setErrors(result.errors.length > 0 ? result.errors : [result.message])
  }

  async function reject() {
    setSubmitting(true)
    const result = await rejectLocationOffer(campaignId, offer.id)
    if (!mounted.current) return
    setSubmitting(false)
    if (result.ok) onRejected()
    else setErrors([result.message])
  }

  const idFor = (name: string) => `${baseId}-${name}`

  const planTokens: PlanToken[] = characters.flatMap((character) => {
    const placement = placements[character.id]
    const proposed = current.placements.some((p) => p.characterId === character.id)
    if (!placement || (placement.mode !== 'move' && !proposed)) return []
    return [{ id: character.id, name: character.name, kind: character.kind, x: placement.x, y: placement.y, chosen: placement.mode === 'move' }]
  })

  // Arrastar (ou usar as setas) um personagem na planta o escolhe para entrar neste cenário. A aprovação continua necessária.
  const moveToken = (id: string, cell: PlanCell) => {
    const previous = placements[id] ?? { mode: 'none' as PlacementChoice, x: 0, y: 0 }
    setPlacements({ ...placements, [id]: { ...previous, mode: 'move', x: cell.x, y: cell.y } })
  }

  // Colunas e linhas da prévia ficam no intervalo aceito pelo servidor (4 a 40), mesmo com campo vazio ou inválido.
  const previewCols = Math.min(40, Math.max(4, Math.round(Number(current.cols)) || 4))
  const previewRows = Math.min(40, Math.max(4, Math.round(Number(current.rows)) || 4))
  const geometryNotices = check?.layout.notices ?? []

  return (
    <div className="modal-backdrop">
      <div className="form-dialog location-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <header className="notes-header">
          <h2 id={titleId} className="notes-title">
            Revisar cenário proposto
          </h2>
        </header>
        <p className="location-hint">Confira a planta antes de criar. Arraste um personagem ou um objeto para ajustar. Nada é criado até você aprovar.</p>

        {check !== null && check.errors.length > 0 && (
          <div className="location-notice is-error" role="alert">
            <strong>Corrija antes de criar:</strong>
            <ul className="location-errors">
              {check.errors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          </div>
        )}

        {errors.length > 0 && (
          <div className="location-notice is-error" role="alert">
            {errors.map((error) => (
              <p key={error}>{error}</p>
            ))}
            {similar.length > 0 && (
              <button type="button" className="btn btn-small" disabled={submitting} onClick={() => void submit(true)}>
                Criar mesmo assim (é outro local)
              </button>
            )}
          </div>
        )}

        <div className="location-grid">
          <label className="location-field" htmlFor={idFor('name')}>
            <span>Nome</span>
            <input id={idFor('name')} type="text" maxLength={120} value={current.name} onChange={(e) => setField('name', e.target.value)} />
          </label>
          <label className="location-field" htmlFor={idFor('loc')}>
            <span>Local narrativo</span>
            <input id={idFor('loc')} type="text" maxLength={200} value={current.narrativeLocation} onChange={(e) => setField('narrativeLocation', e.target.value)} />
          </label>
        </div>

        <LocationPlanPreview
          cols={previewCols}
          rows={previewRows}
          features={current.features}
          tokens={planTokens}
          disabled={submitting}
          onMoveFeature={(index, cell) => setFeature(index, { x: cell.x, y: cell.y })}
          onMoveToken={moveToken}
        />

        <section className="location-context" aria-label="Contexto arquitetônico">
          <h3 className="location-context-title">Contexto arquitetônico</h3>
          {architecture.confirmed.length + architecture.inferred.length + architecture.gaps.length === 0 && (
            <p className="location-hint">A campanha ainda não tem informação sobre este lugar. Tudo na planta é sugestão: revise antes de criar.</p>
          )}
          <div className="location-context-grid">
            <div className="location-context-col is-confirmed">
              <strong>Confirmado pela campanha</strong>
              {architecture.confirmed.length === 0 ? (
                <p className="location-hint">Nada confirmado.</p>
              ) : (
                <ul>
                  {architecture.confirmed.map((item) => (
                    <li key={`${item.source}-${item.text}`}>
                      {item.text} <span className="location-badge">fonte: {sources.find((s) => s.id === item.source)?.label ?? item.source}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="location-context-col is-inferred">
              <strong>Inferência plausível</strong>
              {architecture.inferred.length === 0 ? (
                <p className="location-hint">Nenhuma inferência.</p>
              ) : (
                <ul>
                  {architecture.inferred.map((item) => (
                    <li key={item.text}>{item.text}</li>
                  ))}
                </ul>
              )}
            </div>
            <div className="location-context-col is-gap">
              <strong>Lacunas: a decidir</strong>
              {architecture.gaps.length === 0 ? (
                <p className="location-hint">Nenhuma lacuna.</p>
              ) : (
                <ul>
                  {architecture.gaps.map((gap) => (
                    <li key={gap}>{gap}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
          {sources.length > 0 && <p className="location-hint">Fontes consultadas: {sources.map((s) => s.label).join('; ')}.</p>}
        </section>

        <fieldset className="location-fieldset">
          <legend>Personagens</legend>
          {characters.length === 0 && <p className="location-hint">Nenhum personagem cadastrado nesta campanha.</p>}
          {characters.map((character) => {
            const placement = placements[character.id] ?? { mode: 'none' as PlacementChoice, x: 0, y: 0 }
            const isPlayer = character.kind === 'player'
            const proposed = current.placements.some((p) => p.characterId === character.id)
            const here = character.presentIn.length > 0 ? `Hoje em: ${character.presentIn.map((s) => s.name).join(', ')}` : 'Sem presença em nenhum cenário'
            const ref = current.placements.find((p) => p.characterId === character.id)?.reference ?? null
            let status = 'Não entra neste cenário'
            if (placement.mode === 'move') status = character.presentIn.length > 0 ? 'Vai para cá (sai do cenário anterior)' : 'Entra neste cenário ao criar'
            else if (proposed) status = 'Posição sugerida pela narrativa: ainda não se move'
            return (
              <div className="location-row" key={character.id}>
                <span className="location-character">
                  <strong>{character.name}</strong>
                  {isPlayer ? ' (protagonista)' : ''}
                  <span className="location-hint">
                    {' '}
                    {status}. {here}.
                  </span>
                  {ref !== null && (
                    <span className="location-hint">
                      {' '}
                      Narrativa: {RELATION_LABEL[ref.relation]} {ref.target}
                      {ref.confidence === 'suggested' ? ' (sugestão: a descrição não determina a casa)' : ''}
                    </span>
                  )}
                </span>
                <select
                  aria-label={`Situação de ${character.name}`}
                  value={placement.mode}
                  onChange={(e) => setPlacements({ ...placements, [character.id]: { ...placement, mode: e.target.value as PlacementChoice } })}
                >
                  <option value="none">{character.presentIn.length > 0 ? 'Não mover (fica onde está)' : 'Não colocar'}</option>
                  <option value="move">{character.presentIn.length > 0 ? 'Mover para cá (sai do cenário anterior)' : 'Colocar aqui'}</option>
                </select>
              </div>
            )
          })}
        </fieldset>

        <label className="location-check">
          <input type="checkbox" checked={activate} onChange={(e) => setActivate(e.target.checked)} />
          <span>Tornar este cenário o ativo ao criar (nenhum personagem é movido)</span>
        </label>

        <div className="location-actions is-sticky">
          <button type="button" className="btn btn-primary" disabled={submitting || check?.ok === false} onClick={() => void submit(false)}>
            Aprovar e criar
          </button>
          <button type="button" className="btn" disabled={submitting} onClick={() => void reject()}>
            Não criar
          </button>
          <button type="button" className="btn" disabled={submitting} onClick={onClose}>
            Fechar
          </button>
        </div>

        <details className="location-advanced">
          <summary>Detalhes técnicos</summary>

          {notices.length > 0 && (
            <div className="location-notice" role="status">
              <strong>Avisos do rascunho:</strong>
              <ul>
                {notices.map((notice) => (
                  <li key={notice}>{notice}</li>
                ))}
              </ul>
            </div>
          )}

          {check !== null && (
            <div className="location-notice location-layout" role="region" aria-label="Avisos da geometria">
              <strong>
                Geometria: {check.layout.stats.reachable} casas alcançáveis a partir da entrada; {Math.round(check.layout.stats.blockedShare * 100)}% bloqueadas (informativo).
              </strong>
              {geometryNotices.length === 0 && check.errors.length === 0 && <p className="location-hint">Nenhum aviso: a entrada alcança os elementos e todos os personagens.</p>}
              {geometryNotices.length > 0 && (
                <ul className="location-notices">
                  {geometryNotices.map((notice: LayoutNotice) => (
                    <li key={`${notice.code}-${notice.message}`} className={notice.severity === 'aviso' ? 'is-warning' : 'is-info'}>
                      <span className="location-badge">{notice.severity === 'aviso' ? 'Aviso' : 'Sugestão'}</span> {notice.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="location-grid">
            <label className="location-field location-wide" htmlFor={idFor('desc')}>
              <span>Descrição</span>
              <textarea id={idFor('desc')} rows={3} maxLength={2000} value={current.description} onChange={(e) => setField('description', e.target.value)} />
            </label>
            <label className="location-field" htmlFor={idFor('env')}>
              <span>Ambiente</span>
              <select id={idFor('env')} value={current.environment} onChange={(e) => setField('environment', e.target.value as Environment)}>
                {ENVIRONMENT_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="location-field" htmlFor={idFor('preset')}>
              <span>Desenho</span>
              <select id={idFor('preset')} value={current.preset} onChange={(e) => setField('preset', e.target.value)}>
                {PRESET_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="location-field" htmlFor={idFor('cols')}>
              <span>Colunas (4 a 40)</span>
              <input id={idFor('cols')} type="number" min={4} max={40} step={1} value={current.cols} onChange={(e) => setField('cols', Number(e.target.value))} />
            </label>
            <label className="location-field" htmlFor={idFor('rows')}>
              <span>Linhas (4 a 40)</span>
              <input id={idFor('rows')} type="number" min={4} max={40} step={1} value={current.rows} onChange={(e) => setField('rows', Number(e.target.value))} />
            </label>
            <label className="location-field" htmlFor={idFor('meters')}>
              <span>Metros por casa</span>
              <input id={idFor('meters')} type="number" min={0.1} max={1000} step={0.1} value={current.metersPerCell} onChange={(e) => setField('metersPerCell', Number(e.target.value))} />
            </label>
            <label className="location-field" htmlFor={idFor('diag')}>
              <span>Diagonal</span>
              <select id={idFor('diag')} value={current.diagonalRule} onChange={(e) => setField('diagonalRule', e.target.value as ScenarioProposal['diagonalRule'])}>
                {DIAGONAL_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <fieldset className="location-fieldset">
            <legend>Elementos do desenho ({current.features.length})</legend>
            {current.features.map((feature, index) => (
              <div className="location-row" key={`${index}-${feature.kind}-${feature.x}-${feature.y}`}>
                <select aria-label={`Tipo do elemento ${index + 1}`} value={feature.kind} onChange={(e) => setFeature(index, { kind: e.target.value as FeatureKind })}>
                  {KIND_OPTIONS.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
                <input aria-label={`Coluna do elemento ${index + 1}`} type="number" min={0} max={40} value={feature.x} onChange={(e) => setFeature(index, { x: Number(e.target.value) })} />
                <input aria-label={`Linha do elemento ${index + 1}`} type="number" min={0} max={40} value={feature.y} onChange={(e) => setFeature(index, { y: Number(e.target.value) })} />
                <input aria-label={`Rótulo do elemento ${index + 1}`} type="text" maxLength={80} value={feature.label} placeholder={FEATURE_LABEL[feature.kind]} onChange={(e) => setFeature(index, { label: e.target.value })} />
                <button type="button" className="btn btn-small" onClick={() => removeFeature(index)}>
                  Remover
                </button>
              </div>
            ))}
            <button type="button" className="btn btn-small" onClick={addFeature}>
              Adicionar elemento
            </button>
          </fieldset>

          <fieldset className="location-fieldset">
            <legend>Posições exatas (também se ajustam arrastando na planta)</legend>
            {characters.length === 0 && <p className="location-hint">Nenhum personagem cadastrado nesta campanha.</p>}
            {characters.map((character) => {
              const placement = placements[character.id] ?? { mode: 'none' as PlacementChoice, x: 0, y: 0 }
              return (
                <div className="location-row" key={`pos-${character.id}`}>
                  <span className="location-character">
                    <strong>{character.name}</strong>
                  </span>
                  <input
                    aria-label={`Coluna de ${character.name}`}
                    type="number"
                    min={0}
                    max={40}
                    disabled={placement.mode === 'none'}
                    value={placement.x}
                    onChange={(e) => setPlacements({ ...placements, [character.id]: { ...placement, x: Number(e.target.value) } })}
                  />
                  <input
                    aria-label={`Linha de ${character.name}`}
                    type="number"
                    min={0}
                    max={40}
                    disabled={placement.mode === 'none'}
                    value={placement.y}
                    onChange={(e) => setPlacements({ ...placements, [character.id]: { ...placement, y: Number(e.target.value) } })}
                  />
                </div>
              )
            })}
          </fieldset>

          <label className="location-field location-wide" htmlFor={idFor('prompt')}>
            <span>
              Prompt visual do cenário ({current.visualPrompt.length}/{PROMPT_MAX})
            </span>
            <textarea id={idFor('prompt')} rows={4} maxLength={PROMPT_MAX} value={current.visualPrompt} onChange={(e) => setField('visualPrompt', e.target.value)} />
          </label>
        </details>
      </div>
    </div>
  )
}
