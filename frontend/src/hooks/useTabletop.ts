import { useCallback, useEffect, useRef, useState } from 'react'
import {
  createToken,
  deleteToken,
  fetchLos,
  fetchReach,
  fetchRoute,
  fetchTabletop,
  moveToken,
  saveCells,
  saveMap,
  updateToken,
  type CellEdit,
  type GridCell,
  type MapInput,
  type NewTokenInput,
  type TabletopMapInfo,
  type TabletopToken,
  type TokenPatchInput,
} from '../api/tabletopApi'

export interface TabletopState {
  campaignId: string
  status: 'loading' | 'ready' | 'error' | 'unavailable'
  tabletop: TabletopMapInfo | null
  tokens: TabletopToken[]
  cells: GridCell[]
  message: string | null
}

export type ActionResult = { ok: true } | { ok: false; message: string; route?: Array<{ cell: string; cost: number }> | null }

const INITIAL = (campaignId: string): TabletopState => ({ campaignId, status: 'loading', tabletop: null, tokens: [], cells: [], message: null })

// Estado do Tabletop da campanha. O servidor é a fonte da verdade: depois de cada gravação a tela recarrega do servidor.
// Movimento, alcance, rota e visão são SEMPRE perguntados ao servidor; nada disso é calculado aqui.
export function useTabletop(campaignId: string) {
  const [state, setState] = useState<TabletopState>(() => INITIAL(campaignId))
  const current = useRef(campaignId)
  useEffect(() => {
    current.current = campaignId
  }, [campaignId])

  const load = useCallback(async (): Promise<void> => {
    const result = await fetchTabletop(campaignId)
    if (current.current !== campaignId) return
    setState(
      result.ok
        ? { campaignId, status: 'ready', tabletop: result.value.tabletop, tokens: result.value.tokens, cells: result.value.cells, message: null }
        : { campaignId, status: result.unavailable ? 'unavailable' : 'error', tabletop: null, tokens: [], cells: [], message: result.message },
    )
  }, [campaignId])

  useEffect(() => {
    void load()
  }, [campaignId, load])

  const wrap = useCallback(
    async (work: () => Promise<{ ok: true } | { ok: false; message: string; route?: Array<{ cell: string; cost: number }> | null }>): Promise<ActionResult> => {
      const result = await work()
      await load()
      return result
    },
    [load],
  )

  const move = useCallback(
    (token: TabletopToken, cell: string): Promise<ActionResult> =>
      wrap(async () => {
        const result = await moveToken(campaignId, token.id, token.version, cell)
        return result.ok ? { ok: true } : { ok: false, message: result.message, route: result.route }
      }),
    [campaignId, wrap],
  )

  const add = useCallback(
    (input: NewTokenInput): Promise<ActionResult> =>
      wrap(async () => {
        const result = await createToken(campaignId, input)
        return result.ok ? { ok: true } : { ok: false, message: result.message }
      }),
    [campaignId, wrap],
  )

  const update = useCallback(
    (tokenId: string, patch: TokenPatchInput): Promise<ActionResult> =>
      wrap(async () => {
        const result = await updateToken(campaignId, tokenId, patch)
        return result.ok ? { ok: true } : { ok: false, message: result.message }
      }),
    [campaignId, wrap],
  )

  const remove = useCallback(
    (tokenId: string): Promise<ActionResult> =>
      wrap(async () => {
        const result = await deleteToken(campaignId, tokenId)
        return result.ok ? { ok: true } : { ok: false, message: result.message }
      }),
    [campaignId, wrap],
  )

  const changeMap = useCallback(
    (input: MapInput): Promise<ActionResult> =>
      wrap(async () => {
        const result = await saveMap(campaignId, input)
        return result.ok ? { ok: true } : { ok: false, message: result.message }
      }),
    [campaignId, wrap],
  )

  const editCells = useCallback(
    (expectedVersion: number, cells: CellEdit[]): Promise<ActionResult> =>
      wrap(async () => {
        const result = await saveCells(campaignId, expectedVersion, cells)
        return result.ok ? { ok: true } : { ok: false, message: result.message }
      }),
    [campaignId, wrap],
  )

  // Consultas (não gravam): o servidor responde com o caminho, o custo e a validade.
  const route = useCallback((from: string, to: string, tokenId?: string | null) => fetchRoute(campaignId, from, to, tokenId), [campaignId])
  const reach = useCallback((tokenId: string, budget: number) => fetchReach(campaignId, tokenId, budget), [campaignId])
  const los = useCallback((from: string, to: string) => fetchLos(campaignId, from, to), [campaignId])

  return { state: state.campaignId === campaignId ? state : INITIAL(campaignId), reload: load, move, add, update, remove, changeMap, editCells, route, reach, los }
}
