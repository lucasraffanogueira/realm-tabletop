import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { artSrc, fetchCharacters, fetchScenarios, type CharacterInfo, type ScenarioList } from '../api/tabletopScenariosApi'
import { ArtPanel, CharactersPanel, ScenarioLibrary } from './TabletopScenarios'
import { ScenarioArtGenerator, SnapshotPanel, TokenImagePanel } from './ImageAiPanels'
import { fetchNpcOptions, type CellEdit, type LosInfo, type NpcOption, type ReachInfo, type RouteInfo, type TabletopToken } from '../api/tabletopApi'
import { useTabletop, type ActionResult } from '../hooks/useTabletop'
import { cellCenter, cellLabel, inBounds, mapBounds } from '../utils/tabletopGeometry'
import { cellKey, losOverlay, reachMap, routeOverlay, type Cell } from '../utils/tabletopOverlays'
import { AssistantDialog } from './AssistantDialog'
import { INITIAL_VIEW, MAX_ZOOM, MIN_ZOOM, TabletopMap, type MapArt, type MapView } from './TabletopMap'
import { spriteFor, type TokenSprite } from '../utils/tokenSprite'
import { TokenCard } from './TokenCard'
import { onTabletopChanged } from '../utils/tabletopEvents'
import { areaLabel, artRect, scaleLabel } from '../utils/tabletopScenarios'
import { emptyTokenForm, MapSettings, TerrainEditor, TokenForm, TokenList, type TokenFormValues } from './TabletopSide'

interface TabletopPanelProps {
  campaignId: string
  campaignName: string
  // Fecha o Tabletop e volta só ao chat.
  onClose: () => void
  // Mostra o botão "Fechar Tabletop" no cabeçalho. A janela flutuante já tem o seu próprio botão de fechar.
  showClose?: boolean
  // Modo avançado (ferramentas, coordenadas, terreno e painel técnico). Sem valor, usa a preferência salva.
  advancedDefault?: boolean
}

type Tool = 'select' | 'move' | 'route' | 'los' | 'terrain'
const TOOL_LABEL: Record<Tool, string> = { select: 'Selecionar', move: 'Mover', route: 'Rota', los: 'Linha de visão', terrain: 'Terreno' }
const TOOL_HINT: Record<Tool, string> = {
  select: 'Clique num token ou numa casa para selecionar. As setas do teclado movem o token selecionado, uma casa por vez.',
  move: 'Ferramenta Mover: clique na casa de destino. O servidor mostra o caminho e o custo; você confirma antes de o token andar.',
  route: 'Ferramenta Rota: clique no destino. A origem é o token selecionado ou a casa selecionada. Nada é movido.',
  los: 'Linha de visão: clique no destino. A origem é o token selecionado (ou a primeira casa marcada). Nada é movido.',
  terrain: 'Editor de terreno: marque as casas e aplique o tipo ou as propriedades no painel ao lado.',
}
const MAX_EDIT_CELLS = 400

type Message = { tone: 'ok' | 'error'; text: string } | null

// Preferências só de tela (por navegador): não são dado da campanha.
const PREFS_KEY = 'realm-tabletop:tabletop-prefs-v2'
interface Prefs {
  showGrid: boolean
  showCoords: boolean
  showReach: boolean
  showBlocked: boolean
  reachBudget: number
}
const DEFAULT_PREFS: Prefs = { showGrid: true, showCoords: false, showReach: false, showBlocked: true, reachBudget: 6 }

function readPrefs(): Prefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY)
    const parsed = raw ? (JSON.parse(raw) as Partial<Prefs>) : {}
    return {
      showGrid: typeof parsed.showGrid === 'boolean' ? parsed.showGrid : DEFAULT_PREFS.showGrid,
      showCoords: typeof parsed.showCoords === 'boolean' ? parsed.showCoords : DEFAULT_PREFS.showCoords,
      showReach: typeof parsed.showReach === 'boolean' ? parsed.showReach : DEFAULT_PREFS.showReach,
      showBlocked: typeof parsed.showBlocked === 'boolean' ? parsed.showBlocked : DEFAULT_PREFS.showBlocked,
      reachBudget: typeof parsed.reachBudget === 'number' && parsed.reachBudget >= 1 && parsed.reachBudget <= 200 ? Math.floor(parsed.reachBudget) : DEFAULT_PREFS.reachBudget,    }
  } catch {
    return DEFAULT_PREFS
  }
}

function writePrefs(prefs: Prefs): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
  } catch {
    // sem armazenamento: as preferências valem só nesta sessão
  }
}

const FLIPS_KEY = 'realm-tabletop:token-girado'
const BACKS_KEY = 'realm-tabletop:token-costas'
const readFlips = () => readFlagMap(FLIPS_KEY)
function readFlagMap(key: string): Record<string, boolean> {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key) ?? '{}') as Record<string, unknown>
    const flips: Record<string, boolean> = {}
    for (const [id, value] of Object.entries(parsed)) if (value === true) flips[id] = true
    return flips
  } catch {
    return {}
  }
}
function writeFlips(flips: Record<string, boolean>, key = FLIPS_KEY): Record<string, boolean> {
  try {
    window.localStorage.setItem(key, JSON.stringify(flips))
  } catch {
    // sem armazenamento: o giro vale só nesta sessão
  }
  return flips
}

// Modo avançado: desligado por padrão. Só afeta a tela (por navegador). A chave mudou (v2) em 25/11/2026 para que todos
// voltem ao modo simples: mapa, clique no token e clique para andar. Ferramentas técnicas ficam no modo avançado.
const ADVANCED_KEY = 'realm-tabletop:modo-avancado-v2'
function readAdvancedPref(): boolean {
  try {
    return window.localStorage.getItem(ADVANCED_KEY) === '1'
  } catch {
    return false
  }
}
function writeAdvancedPref(value: boolean): void {
  try {
    window.localStorage.setItem(ADVANCED_KEY, value ? '1' : '0')
  } catch {
    // sem armazenamento: vale só nesta sessão
  }
}

// Prévia de caminho: a resposta do servidor para uma origem e um destino. Nada é gravado até a confirmação.
interface RoutePreview {
  tokenId: string | null
  from: Cell
  to: Cell
  info: RouteInfo | null
  error: string | null
}

// Prévia de linha de visão: a resposta do servidor entre duas casas.
interface LosPreview {
  from: Cell
  to: Cell | null
  info: LosInfo | null
  error: string | null
}

const sameCell = (a: Cell | null, b: Cell | null) => a !== null && b !== null && a.x === b.x && a.y === b.y
const toCell = (token: TabletopToken): Cell => ({ x: token.x, y: token.y })
const speedOf = (text: string): number | null => (text.trim() === '' ? null : Number(text))

// Tabletop da campanha: mapa isométrico, tokens, rota, linha de visão e terreno. Tudo que decide regra vem do servidor.
export function TabletopPanel({ campaignId, campaignName, onClose, showClose = true, advancedDefault }: TabletopPanelProps) {
  const { state, reload, move, add, update, remove, changeMap, editCells, route: queryRoute, reach: queryReach, los: queryLos } = useTabletop(campaignId)
  const [npcList, setNpcList] = useState<NpcOption[]>([])
  const [tool, setTool] = useState<Tool>('select')
  const [selectedTokenId, setSelectedTokenId] = useState<string | null>(null)
  const [selectedCell, setSelectedCell] = useState<Cell | null>(null)
  const [hoverCell, setHoverCell] = useState<Cell | null>(null)
  const [prefs, setPrefs] = useState<Prefs>(readPrefs)
  const [view, setView] = useState<MapView>(INITIAL_VIEW)
  const [message, setMessage] = useState<Message>(null)
  const [editing, setEditing] = useState<TabletopToken | null>(null)
  // Modo simples por padrão: mapa, tokens, zoom, cenários e opções. O modo avançado mostra ferramentas e o painel técnico.
  const [advanced, setAdvanced] = useState<boolean>(() => advancedDefault ?? readAdvancedPref())
  const [drawer, setDrawer] = useState<'cenarios' | 'opcoes' | null>(null)
  const changeAdvanced = (value: boolean) => {
    setAdvanced(value)
    writeAdvancedPref(value)
  }
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [routePreview, setRoutePreview] = useState<RoutePreview | null>(null)
  const [losPreview, setLosPreview] = useState<LosPreview | null>(null)
  const [reachInfo, setReachInfo] = useState<ReachInfo | null>(null)
  const [editSelection, setEditSelection] = useState<Cell[]>([])
  const assistantReturnRef = useRef<HTMLElement | null>(null)
  // Biblioteca de cenários (Fase 4): lista completa (com arquivados), personagens e a camada de imagem do cenário ativo.
  const [library, setLibrary] = useState<ScenarioList | null>(null)
  const [characters, setCharacters] = useState<CharacterInfo[]>([])
  const [artDraft, setArtDraft] = useState<MapArt | null>(null)
  // Bonecos recortados das imagens de token, por URL (a URL já traz a versão). Enquanto não ficam prontos, o mapa mostra o marcador.
  const [spritesByUrl, setSpritesByUrl] = useState<Record<string, TokenSprite>>({})
  // Tokens girados (espelhados): por personagem, guardado neste navegador. Não é imagem nova nem dado da campanha.
  const [tokenFlips, setTokenFlips] = useState<Record<string, boolean>>(readFlips)
  // Quem está de costas no mapa (escolhido no cartão do token; guardado neste navegador).
  const [tokenBacks, setTokenBacks] = useState<Record<string, boolean>>(() => readFlagMap(BACKS_KEY))
  // Tamanho em ajuste no cartão do token (aparece no mapa antes de salvar). null = vale o tamanho salvo.
  const [scaleDrafts, setScaleDrafts] = useState<Record<string, number | null>>({})
  // Saiu do modo avançado: a prévia do painel de imagem some, e o mapa volta à imagem salva do cenário.
  useEffect(() => {
    if (!advanced) setArtDraft(null)
  }, [advanced])
  // Cada consulta recebe um número; só a última resposta é mostrada (evita resposta antiga sobrescrever a nova).
  const routeSeq = useRef(0)
  const losSeq = useRef(0)

  useEffect(() => {
    let cancelled = false
    void fetchNpcOptions(campaignId).then((list) => {
      if (!cancelled) setNpcList(list)
    })
    return () => {
      cancelled = true
    }
  }, [campaignId])

  useEffect(() => {
    if (!message) return
    const timer = window.setTimeout(() => setMessage(null), 5000)
    return () => window.clearTimeout(timer)
  }, [message])

  const loadLibrary = useCallback(async () => {
    const [scenarios, people] = await Promise.all([fetchScenarios(campaignId, { archived: true }), fetchCharacters(campaignId)])
    if (scenarios.ok) setLibrary(scenarios.value)
    if (people.ok) setCharacters(people.value.characters)
  }, [campaignId])

  // Mapa criado ou tokens gerados pelo chat: recarrega o mapa e os personagens sem precisar reabrir o painel.
  useEffect(
    () =>
      onTabletopChanged(campaignId, () => {
        void reload()
        void loadLibrary()
      }),
    [campaignId, reload, loadLibrary],
  )

  // Chave de recarga: muda só quando o servidor devolve outro estado (evita laço de efeito).
  const libraryKey = `${state.status}:${state.tabletop?.id ?? ''}:${state.tabletop?.version ?? ''}:${state.tokens.length}`
  useEffect(() => {
    if (state.status === 'ready') void loadLibrary()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [libraryKey, loadLibrary])

  const activeScenario = library?.scenarios.find((scenario) => scenario.id === library.activeScenarioId) ?? null
  // Camada da imagem do cenário ativo, vinda do próprio cenário em qualquer modo: a imagem gerada aparece no mapa simples.
  // A prévia do ArtPanel (modo avançado, ao ajustar a origem ou a escala) tem prioridade enquanto o painel estiver aberto.
  const persistedArt = useMemo<MapArt | null>(() => {
    const art = activeScenario?.art
    if (!art) return null
    return { src: artSrc(art), ...artRect(art), opacity: art.opacity, visible: art.visible }
  }, [activeScenario])
  const npcs = useMemo(() => new Map(npcList.map((npc) => [npc.id, npc])), [npcList])
  // Imagem do token por personagem (Fase 5). Vem da lista de personagens; sem imagem, o mapa usa o marcador genérico.
  const tokenImagesByCharacter = useMemo(
    () => Object.fromEntries(characters.flatMap((character) => (character.image ? [[character.id, `/api${character.image.url}`]] : []))),
    [characters],
  )
  // Token de costas (migração 0018): só entra quando o personagem tem a imagem e o usuário o virou de costas no cartão.
  const backImagesByCharacter = useMemo(() => {
    const out: Record<string, string> = {}
    for (const character of characters) if (character.backImage) out[character.id] = `/api${character.backImage.url}`
    return out
  }, [characters])
  // Recorta o fundo de cada imagem de token uma vez (cache por URL). Falha ou imagem sem silhueta: fica sem boneco.
  useEffect(() => {
    let cancelled = false
    for (const url of new Set([...Object.values(tokenImagesByCharacter), ...Object.values(backImagesByCharacter)])) {
      void spriteFor(url).then((sprite) => {
        if (cancelled || sprite === null) return
        setSpritesByUrl((current) => (current[url] ? current : { ...current, [url]: sprite }))
      })
    }
    return () => {
      cancelled = true
    }
  }, [tokenImagesByCharacter, backImagesByCharacter])
  const tokenSprites = useMemo(() => {
    const out: Record<string, TokenSprite> = {}
    for (const [characterId, url] of Object.entries(tokenImagesByCharacter)) {
      const sprite = spritesByUrl[url]
      if (sprite) out[characterId] = sprite
    }
    // De costas: troca a imagem de frente pela de costas, quando já está pronta.
    for (const [characterId, url] of Object.entries(backImagesByCharacter)) {
      const sprite = spritesByUrl[url]
      if (sprite && tokenBacks[characterId]) out[characterId] = sprite
    }
    return out
  }, [tokenImagesByCharacter, backImagesByCharacter, spritesByUrl, tokenBacks])
  const tabletop = state.tabletop
  const tokens = state.tokens
  const cells = state.cells
  // Tokens como o mapa mostra: com o tamanho em ajuste no cartão, quando houver.
  const mapTokens = useMemo(
    () =>
      tokens.map((token) => {
        const draft = token.characterId ? scaleDrafts[token.characterId] : undefined
        return draft === undefined || draft === null ? token : { ...token, tokenScale: draft }
      }),
    [tokens, scaleDrafts],
  )
  // Personagens com token no cenário ativo (é o que o mapa mostra). O painel de imagem usa isso como padrão.
  const mapCharacterIds = useMemo(() => new Set(tokens.flatMap((token) => (token.characterId ? [token.characterId] : []))), [tokens])
  const selectedToken = tokens.find((token) => token.id === selectedTokenId) ?? null
  const selectedTokenKey = selectedToken?.id ?? null
  // Com token selecionado, o alcance usa o deslocamento dele (quando tiver limite); senão, o campo "Alcance".
  const reachBudget = selectedToken?.speed ?? prefs.reachBudget
  const showReach = prefs.showReach
  const editKeys = useMemo(() => new Set(editSelection.map(cellKey)), [editSelection])
  // Só vale a resposta do token selecionado agora (uma resposta antiga de outro token é ignorada).
  const reachCells = reachInfo && reachInfo.tokenId === selectedTokenKey ? reachMap(reachInfo) : new Map<string, number>()
  const routeOver = routePreview?.info ? routeOverlay(routePreview.info, routePreview.from) : null
  const losOver = losPreview?.info && losPreview.to ? losOverlay(losPreview.info, losPreview.from, losPreview.to) : null

  // Alcance: o servidor responde quais casas o token alcança. Recalcula quando o token, o mapa ou o terreno mudam.
  useEffect(() => {
    // Sem alcance ligado ou sem token não há consulta.
    if (!showReach || !selectedTokenKey) return
    let cancelled = false
    void queryReach(selectedTokenKey, reachBudget).then((result) => {
      if (!cancelled) setReachInfo(result.ok ? result.value : null)
    })
    return () => {
      cancelled = true
    }
  }, [showReach, selectedTokenKey, reachBudget, tokens, cells, queryReach])

  function changePrefs(patch: Partial<Prefs>) {
    const next = { ...prefs, ...patch }
    setPrefs(next)
    writePrefs(next)
  }

  function tokenAt(cell: Cell): TabletopToken | null {
    return tokens.find((token) => token.x === cell.x && token.y === cell.y) ?? null
  }

  function say(tone: 'ok' | 'error', text: string) {
    setMessage({ tone, text })
  }

  function selectToken(token: TabletopToken) {
    setSelectedTokenId(token.id)
    setSelectedCell(toCell(token))
  }

  // Trocar de ferramenta descarta prévias pendentes (inclusive respostas ainda não chegadas).
  function changeTool(next: Tool) {
    setTool(next)
    setRoutePreview(null)
    setLosPreview(null)
    routeSeq.current += 1
    losSeq.current += 1
    if (next !== 'terrain') setEditSelection([])
  }

  async function previewRoute(from: Cell, to: Cell, tokenId: string | null) {
    const seq = ++routeSeq.current
    const result = await queryRoute(cellLabel(from.x, from.y), cellLabel(to.x, to.y), tokenId)
    if (seq !== routeSeq.current) return
    setRoutePreview({ tokenId, from, to, info: result.ok ? result.value : null, error: result.ok ? null : result.message })
  }

  async function previewLos(from: Cell, to: Cell) {
    const seq = ++losSeq.current
    const result = await queryLos(cellLabel(from.x, from.y), cellLabel(to.x, to.y))
    if (seq !== losSeq.current) return
    setLosPreview({ from, to, info: result.ok ? result.value : null, error: result.ok ? null : result.message })
  }

  async function confirmMove() {
    if (!routePreview || !selectedToken || routePreview.tokenId !== selectedToken.id) return
    const target = routePreview.to
    const result = await move(selectedToken, cellLabel(target.x, target.y))
    if (result.ok) {
      setSelectedCell(target)
      setRoutePreview(null)
      say('ok', `${selectedToken.name} foi para ${cellLabel(target.x, target.y)}.`)
    } else {
      say('error', result.message)
    }
  }

  // Setas do teclado: um passo por vez, validado pelo servidor.
  async function moveByStep(token: TabletopToken, x: number, y: number) {
    if (!tabletop) return
    if (!inBounds(x, y, tabletop.cols, tabletop.rows)) {
      say('error', 'Essa célula fica fora do mapa.')
      return
    }
    const result = await move(token, cellLabel(x, y))
    if (result.ok) {
      setSelectedCell({ x, y })
      setRoutePreview(null)
      say('ok', `${token.name} foi para ${cellLabel(x, y)}.`)
    } else {
      say('error', result.message)
    }
  }

  function toggleEdit(cell: Cell) {
    const key = cellKey(cell)
    if (editKeys.has(key)) {
      setEditSelection((current) => current.filter((item) => cellKey(item) !== key))
      return
    }
    if (editSelection.length >= MAX_EDIT_CELLS) {
      say('error', `No máximo ${MAX_EDIT_CELLS} casas por vez.`)
      return
    }
    setEditSelection((current) => [...current, cell])
  }

  async function pickRoute(cell: Cell) {
    const origin = selectedToken ? toCell(selectedToken) : selectedCell
    if (!origin) {
      say('error', 'Selecione um token ou uma casa de origem antes.')
      return
    }
    if (sameCell(origin, cell)) {
      say('error', 'Origem e destino são a mesma casa.')
      return
    }
    await previewRoute(origin, cell, selectedToken ? selectedToken.id : null)
  }

  async function pickLos(cell: Cell) {
    const origin = losPreview?.from ?? (selectedToken ? toCell(selectedToken) : null)
    if (!origin) {
      setLosPreview({ from: cell, to: null, info: null, error: null })
      say('ok', 'Origem marcada. Clique na casa de destino.')
      return
    }
    if (sameCell(origin, cell)) {
      say('error', 'Origem e destino são a mesma casa.')
      return
    }
    setLosPreview({ from: origin, to: cell, info: null, error: null })
    await previewLos(origin, cell)
  }

  function handleCellClick(cell: Cell) {
    if (tool === 'terrain') {
      toggleEdit(cell)
      return
    }
    if (tool === 'los') {
      void pickLos(cell)
      return
    }
    if (tool === 'route') {
      void pickRoute(cell)
      return
    }
    const occupant = tokenAt(cell)
    if (occupant) {
      clickToken(occupant)
      return
    }
    if (tool === 'move' && !selectedToken) {
      say('error', 'Selecione um token antes de mover.')
      return
    }
    // Token selecionado + casa livre: o clique anda com ele até a casa (um clique, sem confirmar).
    if (selectedToken) {
      if (!sameCell(toCell(selectedToken), cell)) void walkTo(selectedToken, cell)
      return
    }
    setSelectedCell(cell)
  }

  // Clicar no token o seleciona; clicar de novo no token já selecionado desfaz a seleção.
  function clickToken(token: TabletopToken) {
    if (token.id === selectedTokenId) {
      setSelectedTokenId(null)
      return
    }
    selectToken(token)
  }

  // Anda até a casa: o servidor valida o caminho, o terreno, a ocupação e o deslocamento. Se o caminho cabe no
  // deslocamento, grava direto. Se não cabe, a prévia mostra o custo e o motivo, e nada é gravado.
  async function walkTo(token: TabletopToken, cell: Cell) {
    const from = toCell(token)
    const seq = ++routeSeq.current
    const result = await queryRoute(cellLabel(from.x, from.y), cellLabel(cell.x, cell.y), token.id)
    if (seq !== routeSeq.current) return
    const info = result.ok ? result.value : null
    if (info === null || !info.ok || info.withinSpeed === false) {
      setSelectedCell(cell)
      setRoutePreview({ tokenId: token.id, from, to: cell, info, error: result.ok ? null : result.message })
      return
    }
    const moved = await move(token, cellLabel(cell.x, cell.y))
    if (!moved.ok) {
      say('error', moved.message)
      return
    }
    setSelectedCell(cell)
    setRoutePreview(null)
    say('ok', `${token.name} foi para ${cellLabel(cell.x, cell.y)}.`)
  }

  function handleTokenClick(tokenId: string) {
    const token = tokens.find((item) => item.id === tokenId)
    if (!token) return
    if (tool === 'select' || tool === 'move') {
      clickToken(token)
      return
    }
    handleCellClick(toCell(token))
  }

  function handleArrow(dx: number, dy: number) {
    if (!tabletop) return
    if (selectedToken) {
      void moveByStep(selectedToken, selectedToken.x + dx, selectedToken.y + dy)
      return
    }
    if (selectedCell) {
      const x = selectedCell.x + dx
      const y = selectedCell.y + dy
      if (inBounds(x, y, tabletop.cols, tabletop.rows)) setSelectedCell({ x, y })
    }
  }

  function centerMap() {
    setView(INITIAL_VIEW)
  }

  // Leva o token (ou a célula selecionada) para o meio da tela.
  function centerOnSelection() {
    if (!tabletop) return
    const target = selectedToken ?? selectedCell
    if (!target) return
    const bounds = mapBounds(tabletop.cols, tabletop.rows)
    const { cx, cy } = cellCenter(target.x, target.y)
    const centerX = bounds.minX + bounds.width / 2
    const centerY = bounds.minY + bounds.height / 2
    setView({ zoom: view.zoom, panX: -view.zoom * (cx - centerX), panY: -view.zoom * (cy - centerY) })
  }

  function zoomBy(factor: number) {
    setView((current) => ({ ...current, zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, current.zoom * factor)) }))
  }

  async function createFromForm(values: TokenFormValues) {
    const position = selectedCell && !tokenAt(selectedCell) ? { x: selectedCell.x, y: selectedCell.y } : {}
    const result = await add({
      name: values.name,
      kind: values.kind,
      icon: values.icon,
      color: values.color === '' ? null : values.color,
      npcCardId: values.npcCardId === '' ? null : values.npcCardId,
      speed: speedOf(values.speed),
      ...position,
    })
    if (result.ok) say('ok', `Token "${values.name}" adicionado.`)
    return result
  }

  async function saveEdit(token: TabletopToken, values: TokenFormValues) {
    const result = await update(token.id, {
      version: token.version,
      name: values.name,
      kind: values.kind,
      icon: values.icon,
      color: values.color === '' ? null : values.color,
      npcCardId: values.npcCardId === '' ? null : values.npcCardId,
      speed: speedOf(values.speed),
    })
    if (result.ok) {
      say('ok', 'Token atualizado.')
      setEditing(null)
    }
    return result
  }

  async function removeToken(token: TabletopToken) {
    const result = await remove(token.id)
    if (result.ok) {
      if (selectedTokenId === token.id) setSelectedTokenId(null)
      if (editing?.id === token.id) setEditing(null)
      say('ok', `Token "${token.name}" removido.`)
    }
    return result
  }

  // Grava o terreno das casas marcadas. O servidor valida tudo e recusa o lote inteiro se algo não couber.
  async function applyTerrain(edits: CellEdit[]): Promise<ActionResult> {
    if (!tabletop) return { ok: false, message: 'O Tabletop ainda não carregou.' }
    const result = await editCells(tabletop.version, edits)
    if (result.ok) {
      setEditSelection([])
      say('ok', edits.length === 1 ? 'Uma casa atualizada.' : `${edits.length} casas atualizadas.`)
    } else {
      say('error', result.message)
    }
    return result
  }

  const canConfirmMove = routePreview !== null && routePreview.info !== null && routePreview.info.ok && routePreview.info.withinSpeed !== false && selectedToken !== null && routePreview.tokenId === selectedToken.id

  return (
    <section className="tabletop-panel" aria-label={`Tabletop de ${campaignName}`}>
      <header className="tabletop-head">
        <div className="tabletop-title">
          <h2>Tabletop</h2>
          {tabletop && <span className="badge" data-testid="active-scenario">{activeScenario?.name ?? tabletop.title}</span>}
          {advanced && tabletop && (
            <span className="hint" data-testid="scenario-scale">
              {tabletop.cols}×{tabletop.rows} casas · {cellLabel(0, 0)} a {cellLabel(tabletop.cols - 1, tabletop.rows - 1)} · {scaleLabel(tabletop.metersPerCell)} · {areaLabel(tabletop.cols, tabletop.rows, tabletop.metersPerCell)}
            </span>
          )}
        </div>
        <div className="tt-group">
          <button type="button" className={`btn btn-small${drawer === 'cenarios' ? ' is-active' : ''}`} aria-pressed={drawer === 'cenarios'} onClick={() => setDrawer(drawer === 'cenarios' ? null : 'cenarios')}>
            Cenários
          </button>
          <button type="button" className={`btn btn-small${drawer === 'opcoes' ? ' is-active' : ''}`} aria-pressed={drawer === 'opcoes'} onClick={() => setDrawer(drawer === 'opcoes' ? null : 'opcoes')}>
            Opções
          </button>
          {advanced && (
            <button
              type="button"
              className="btn btn-small"
              aria-haspopup="dialog"
              disabled={state.status !== 'ready'}
              onClick={() => {
                assistantReturnRef.current = document.activeElement as HTMLElement | null
                setAssistantOpen(true)
              }}
            >
              Assistente de IA
            </button>
          )}
          {showClose && (
            <button type="button" className="btn btn-small" onClick={onClose}>
              Fechar Tabletop
            </button>
          )}
        </div>
      </header>

      {state.status === 'loading' && (
        <p className="hint tabletop-state" role="status">
          Carregando o Tabletop...
        </p>
      )}
      {state.status === 'unavailable' && (
        <section className="placeholder tabletop-state" role="status">
          <span className="placeholder-mark" aria-hidden="true" />
          <h3>Tabletop indisponível neste banco</h3>
          <p>{state.message}</p>
          <p>Nada foi criado ou alterado. Quando a migração for aplicada, o Tabletop volta a funcionar.</p>
        </section>
      )}
      {state.status === 'error' && (
        <div className="list-state tabletop-state" role="alert">
          <p className="form-error">{state.message}</p>
          <button type="button" className="btn btn-ghost btn-small" onClick={() => void reload()}>
            Tentar novamente
          </button>
        </div>
      )}

      {state.status === 'ready' && tabletop && (
        <>
          {advanced && (
          <div className="tabletop-toolbar" role="toolbar" aria-label="Ferramentas do Tabletop">
            <div className="tt-group" role="group" aria-label="Ferramenta">
              {(Object.keys(TOOL_LABEL) as Tool[]).map((item) => (
                <button key={item} type="button" className={`btn btn-small${tool === item ? ' is-active' : ''}`} aria-pressed={tool === item} onClick={() => changeTool(item)}>
                  {TOOL_LABEL[item]}
                </button>
              ))}
            </div>
            <div className="tt-group" role="group" aria-label="Visualização">
              <button type="button" className={`btn btn-small${prefs.showGrid ? ' is-active' : ''}`} aria-pressed={prefs.showGrid} onClick={() => changePrefs({ showGrid: !prefs.showGrid })}>
                Grade
              </button>
              <button type="button" className={`btn btn-small${prefs.showCoords ? ' is-active' : ''}`} aria-pressed={prefs.showCoords} onClick={() => changePrefs({ showCoords: !prefs.showCoords })}>
                Coordenadas
              </button>
              <button type="button" className="btn btn-small" onClick={() => zoomBy(1 / 1.2)} aria-label="Diminuir zoom">
                −
              </button>
              <button type="button" className="btn btn-small" onClick={() => zoomBy(1.2)} aria-label="Aumentar zoom">
                +
              </button>
              <button type="button" className="btn btn-small" onClick={centerMap}>
                Centralizar mapa
              </button>
              <button type="button" className="btn btn-small" onClick={centerOnSelection} disabled={!selectedToken && !selectedCell}>
                Centralizar no token
              </button>
            </div>
            <div className="tt-group" role="group" aria-label="Camadas">
              <label className="tt-check">
                <input type="checkbox" checked={prefs.showReach} onChange={(event) => changePrefs({ showReach: event.target.checked })} />
                Mostrar alcance
              </label>
              <label className="tt-range-field">
                <span>Alcance</span>
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={prefs.reachBudget}
                  aria-label="Alcance em custo"
                  onChange={(event) => {
                    const value = Math.floor(Number(event.target.value))
                    if (value >= 1 && value <= 200) changePrefs({ reachBudget: value })
                  }}
                />
              </label>
              <label className="tt-check">
                <input type="checkbox" checked={prefs.showBlocked} onChange={(event) => changePrefs({ showBlocked: event.target.checked })} />
                Mostrar bloqueios
              </label>
            </div>
          </div>
          )}

          {message && (
            <p className={`tt-message is-${message.tone}`} role={message.tone === 'error' ? 'alert' : 'status'}>
              {message.text}
            </p>
          )}

          <div className={`tabletop-body${advanced ? '' : ' is-simple'}`}>
            <div className="tabletop-stage">
              {selectedToken && selectedToken.characterId && (
                <TokenCard
                  key={selectedToken.id}
                  campaignId={campaignId}
                  token={selectedToken}
                  onClose={() => setSelectedTokenId(null)}
                  onChanged={() => {
                    void reload()
                    void loadLibrary()
                  }}
                  onScaleDraft={(characterId, scale) => setScaleDrafts((current) => ({ ...current, [characterId]: scale }))}
                  flipped={tokenFlips[selectedToken.characterId] === true}
                  onFlip={(characterId) => setTokenFlips((current) => writeFlips({ ...current, [characterId]: !current[characterId] }))}
                  hasBack={backImagesByCharacter[selectedToken.characterId] !== undefined}
                  facingBack={tokenBacks[selectedToken.characterId] === true}
                  onToggleBack={(characterId) => setTokenBacks((current) => writeFlips({ ...current, [characterId]: !current[characterId] }, BACKS_KEY))}
                />
              )}
              <TabletopMap
                campaignId={campaignId}
                tokenSprites={tokenSprites}
                tokenFlips={tokenFlips}
                map={tabletop}
                tokens={mapTokens}
                cells={cells}
                npcs={npcs}
                selectedTokenId={selectedTokenId}
                selectedCell={selectedCell}
                hoverCell={hoverCell}
                reach={reachCells}
                route={routeOver}
                los={losOver}
                editSelection={editKeys}
                showGrid={prefs.showGrid}
                showCoords={prefs.showCoords}
                showBlocked={prefs.showBlocked}
                showReach={showReach}
                art={artDraft ?? persistedArt}
                view={view}
                onViewChange={setView}
                onCellClick={handleCellClick}
                onTokenClick={handleTokenClick}
                onHover={setHoverCell}
                onArrow={handleArrow}
              />
              {advanced && (
              <p className="tt-legend hint">
                Cada casa é um quadrado: 1 passo em qualquer das 8 direções custa o terreno de entrada (diagonal conforme a regra do mapa). Colunas em letras (A, B…), linhas em números (1, 2…); A1 é o canto de cima. {TOOL_HINT[tool]}
              </p>
              )}
              {!advanced && (
                <div className="tt-zoom" role="group" aria-label="Zoom do mapa">
                  <button type="button" className="btn btn-small" onClick={() => zoomBy(1 / 1.2)} aria-label="Diminuir zoom">
                    −
                  </button>
                  <button type="button" className="btn btn-small" onClick={centerMap} aria-label="Ajustar mapa à janela">
                    Ajustar
                  </button>
                  <button type="button" className="btn btn-small" onClick={() => zoomBy(1.2)} aria-label="Aumentar zoom">
                    +
                  </button>
                </div>
              )}
            </div>

            {advanced && (
            <aside className="tabletop-side" aria-label="Painel do Tabletop">
              {tool === 'terrain' && <TerrainEditor selection={editSelection} onApply={applyTerrain} onClear={() => setEditSelection([])} />}

              {routePreview && (tool === 'route' || tool === 'move') && (
                <section className="tt-card tt-route-card" aria-label="Prévia do caminho" aria-live="polite">
                  <h3>
                    {tool === 'move' ? 'Mover até' : 'Rota até'} {cellLabel(routePreview.to.x, routePreview.to.y)}
                  </h3>
                  {routePreview.error && (
                    <p className="form-error" role="alert">
                      {routePreview.error}
                    </p>
                  )}
                  {routePreview.info && !routePreview.info.ok && (
                    <p className="form-error" role="alert" data-testid="route-refused">
                      {routePreview.info.message}
                    </p>
                  )}
                  {routePreview.info?.ok && (
                    <>
                      <dl className="tt-facts">
                        <div>
                          <dt>Custo do caminho</dt>
                          <dd data-testid="route-cost">{routePreview.info.cost}</dd>
                        </div>
                        <div>
                          <dt>Deslocamento</dt>
                          <dd>{routePreview.info.speed === null ? 'sem limite' : routePreview.info.speed}</dd>
                        </div>
                        <div>
                          <dt>Distância em casas</dt>
                          <dd>{routePreview.info.geometricDistance}</dd>
                        </div>
                      </dl>
                      <p className={routePreview.info.withinSpeed === false ? 'form-error' : 'hint'} data-testid="route-speed">
                        {routePreview.info.withinSpeed === false
                          ? `Acima do deslocamento: o caminho custa ${routePreview.info.cost} e o token desloca ${routePreview.info.speed}.`
                          : 'Dentro do deslocamento do token.'}
                      </p>
                      {routePreview.info.steps && routePreview.info.steps.length > 0 && (
                        <p className="hint tt-route-steps">{routePreview.info.steps.map((step) => `${step.cell} (${step.cost})`).join(' → ')}</p>
                      )}
                    </>
                  )}
                  <div className="form-actions">
                    {tool === 'move' && (
                      <button type="button" className="btn btn-small btn-primary" onClick={() => void confirmMove()} disabled={!canConfirmMove}>
                        Mover por este caminho
                      </button>
                    )}
                    <button type="button" className="btn btn-ghost btn-small" onClick={() => setRoutePreview(null)}>
                      Descartar prévia
                    </button>
                  </div>
                </section>
              )}

              {losPreview && tool === 'los' && (
                <section className="tt-card tt-los-card" aria-label="Linha de visão" aria-live="polite">
                  <h3>Linha de visão</h3>
                  {!losPreview.to && <p className="hint">Origem marcada em {cellLabel(losPreview.from.x, losPreview.from.y)}. Clique na casa de destino.</p>}
                  {losPreview.to && (
                    <p className="hint">
                      De {cellLabel(losPreview.from.x, losPreview.from.y)} até {cellLabel(losPreview.to.x, losPreview.to.y)}
                    </p>
                  )}
                  {losPreview.error && (
                    <p className="form-error" role="alert">
                      {losPreview.error}
                    </p>
                  )}
                  {losPreview.info && (
                    <>
                      <p className={`tt-los-verdict ${losPreview.info.clear ? 'is-clear' : 'is-blocked'}`} data-testid="los-verdict">
                        {losPreview.info.clear
                          ? 'Visão livre'
                          : `Visão bloqueada em ${losPreview.info.blockedBy?.cell ?? '?'}: ${losPreview.info.blockedBy?.reason ?? ''}`}
                      </p>
                      <dl className="tt-facts">
                        <div>
                          <dt>Cobertura</dt>
                          <dd data-testid="los-cover">{losPreview.info.coverLabel}</dd>
                        </div>
                        <div>
                          <dt>Distância em casas</dt>
                          <dd>{losPreview.info.geometricDistance}</dd>
                        </div>
                        <div>
                          <dt>Percurso andando</dt>
                          <dd>{losPreview.info.travelDistance ?? '—'}</dd>
                        </div>
                      </dl>
                      <p className="hint">{losPreview.info.summary}</p>
                    </>
                  )}
                  <div className="form-actions">
                    <button type="button" className="btn btn-ghost btn-small" onClick={() => setLosPreview(null)}>
                      Nova medição
                    </button>
                  </div>
                </section>
              )}

              {showReach && selectedToken && reachInfo && reachInfo.tokenId === selectedToken.id && (
                <section className="tt-card" aria-label="Alcance do token">
                  <h3>Alcance de {selectedToken.name}</h3>
                  <p className="hint" data-testid="reach-summary">
                    {reachCells.size} {reachCells.size === 1 ? 'casa' : 'casas'} dentro do custo {reachBudget}
                    {selectedToken.speed !== null ? ' (deslocamento do token)' : ' (campo Alcance)'}.
                  </p>
                </section>
              )}

              <TokenList
                tokens={tokens}
                npcs={npcs}
                selectedId={selectedTokenId}
                onSelect={(token) => handleTokenClick(token.id)}
                onEdit={(token) => setEditing(token)}
                onRemove={removeToken}
              />

              {editing ? (
                <section className="tt-card" aria-label="Editar token">
                  <h3>Editar token</h3>
                  <TokenForm
                    key={`${editing.id}:${editing.version}`}
                    mode="edit"
                    initial={{
                      name: editing.name,
                      kind: editing.kind,
                      icon: editing.icon,
                      color: editing.color ?? '',
                      npcCardId: editing.npcCardId ?? '',
                      speed: editing.speed === null ? '' : String(editing.speed),
                    }}
                    npcs={npcList}
                    submitLabel="Salvar token"
                    onSubmit={(values) => saveEdit(editing, values)}
                    onCancel={() => setEditing(null)}
                  />
                </section>
              ) : (
                <details className="tt-card tt-details" open={tokens.length === 0}>
                  <summary>Adicionar token</summary>
                  <TokenForm
                    mode="create"
                    initial={emptyTokenForm()}
                    npcs={npcList}
                    submitLabel="Adicionar token"
                    hint={selectedCell && !tokenAt(selectedCell) ? `Será colocado em ${cellLabel(selectedCell.x, selectedCell.y)} (casa selecionada).` : 'Sem casa livre selecionada, vai para a casa livre mais perto do centro.'}
                    onSubmit={createFromForm}
                  />
                </details>
              )}

              <ScenarioLibrary
                campaignId={campaignId}
                list={library}
                onChanged={() => {
                  void reload()
                  void loadLibrary()
                }}
                onNotice={say}
              />
              <ArtPanel
                campaignId={campaignId}
                scenario={activeScenario}
                onChanged={() => {
                  void reload()
                  void loadLibrary()
                }}
                onNotice={say}
                onDraft={setArtDraft}
              />
              <ScenarioArtGenerator
                key={activeScenario?.id ?? 'sem-cenario'}
                campaignId={campaignId}
                scenario={activeScenario}
                onChanged={() => {
                  void reload()
                  void loadLibrary()
                }}
                onNotice={say}
              />
              <CharactersPanel
                campaignId={campaignId}
                list={library}
                characters={characters}
                tabletop={tabletop}
                onChanged={() => {
                  void reload()
                  void loadLibrary()
                }}
                onNotice={say}
              />
              <TokenImagePanel
                campaignId={campaignId}
                characters={characters}
                mapCharacterIds={mapCharacterIds}
                onChanged={() => {
                  void reload()
                  void loadLibrary()
                }}
                onNotice={say}
              />
              <SnapshotPanel campaignId={campaignId} onNotice={say} />

              <MapSettings
                key={`${tabletop.version}:${tabletop.preset}:${tabletop.cols}x${tabletop.rows}:${tabletop.title}:${tabletop.diagonalRule}`}
                map={tabletop}
                onSave={async (values) => {
                  const result = await changeMap({ ...values, expectedVersion: tabletop.version })
                  if (result.ok) say('ok', 'Mapa atualizado.')
                  return result
                }}
              />
            </aside>
            )}

            {drawer === 'cenarios' && (
              <div className="tt-drawer" role="dialog" aria-label="Cenários do Tabletop">
                <div className="tt-drawer-head">
                  <h3>Cenários</h3>
                  <button type="button" className="btn btn-ghost btn-small" aria-label="Fechar cenários" onClick={() => setDrawer(null)}>
                    Fechar
                  </button>
                </div>
                <ScenarioLibrary
                  campaignId={campaignId}
                  list={library}
                  onChanged={() => {
                    void reload()
                    void loadLibrary()
                  }}
                  onNotice={say}
                />
              </div>
            )}
            {drawer === 'opcoes' && (
              <div className="tt-drawer" role="dialog" aria-label="Opções do Tabletop">
                <div className="tt-drawer-head">
                  <h3>Opções</h3>
                  <button type="button" className="btn btn-ghost btn-small" aria-label="Fechar opções" onClick={() => setDrawer(null)}>
                    Fechar
                  </button>
                </div>
                <label className="tt-check">
                  <input type="checkbox" checked={advanced} onChange={(event) => changeAdvanced(event.target.checked)} />
                  Modo avançado (ferramentas, coordenadas, terreno e painel técnico)
                </label>
                {!advanced && (
                  <button
                    type="button"
                    className="btn btn-small"
                    aria-haspopup="dialog"
                    disabled={state.status !== 'ready'}
                    onClick={() => {
                      setDrawer(null)
                      assistantReturnRef.current = document.activeElement as HTMLElement | null
                      setAssistantOpen(true)
                    }}
                  >
                    Assistente de IA
                  </button>
                )}
                <p className="hint">Estilo dos mapas, dos tokens e dos snapshots terá uma seção própria em Preferências do Tabletop (próxima etapa).</p>
              </div>
            )}
          </div>
        </>
      )}
      {assistantOpen && (
        <AssistantDialog
          campaignId={campaignId}
          kind="tabletop"
          returnFocusRef={assistantReturnRef}
          onClose={() => setAssistantOpen(false)}
          onApplied={() => {
            say('ok', 'Plano do assistente aplicado.')
            void reload()
          }}
        />
      )}
    </section>
  )
}
