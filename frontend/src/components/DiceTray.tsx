// Dados na barra lateral (COMANDO 079, itens 13-14; reestruturado em 22/11/2026). O sorteio acontece SÓ no backend: a animação
// roda enquanto a resposta não chega e nunca define o resultado. Rolagem livre (ROLL/REROLL) é marcada como NÃO OFICIAL e não
// afeta a campanha. Pedido oficial do narrador é rolado uma vez, com o dado selecionado na grade.
import { useCallback, useEffect, useId, useState } from 'react'
import '../dice.css'

export type DieFaces = 4 | 6 | 8 | 10 | 12 | 20 | 100
export type RollMode = 'normal' | 'advantage' | 'disadvantage'
const FACES: DieFaces[] = [4, 6, 8, 10, 12, 20, 100]

export interface RollSpecView {
  faces: DieFaces
  count: number
  modifier: number
  mode: RollMode
}

export interface RollRequestView {
  id: string
  purpose: string
  dc: number | null
  spec: RollSpecView
  status: 'open' | 'rolled' | 'ignored'
  rollId: string | null
}

export interface RollView {
  id: string
  kind: 'official' | 'free'
  requestId: string | null
  spec: RollSpecView
  dice: number[]
  kept: number[]
  total: number
}

interface DiceData {
  requests: RollRequestView[]
  rolls: RollView[]
}

// Formas poliédricas em 2D (vista de frente). A animação gira a forma; o número vem do servidor.
const SHAPES: Record<DieFaces, string> = {
  4: '30,4 56,54 4,54',
  6: '8,8 52,8 52,52 8,52',
  8: '30,3 57,30 30,57 3,30',
  10: '30,3 54,24 30,57 6,24',
  12: '30,3 56,22 47,53 13,53 4,22',
  20: '30,3 54,17 54,43 30,57 6,43 6,17',
  100: '30,3 54,24 30,57 6,24',
}

export function specLabel(spec: RollSpecView): string {
  const base = spec.mode === 'normal' ? `${spec.count}d${spec.faces}` : `d${spec.faces} ${spec.mode === 'advantage' ? 'com vantagem' : 'com desvantagem'}`
  if (spec.modifier === 0) return base
  return `${base} ${spec.modifier > 0 ? '+' : '−'} ${Math.abs(spec.modifier)}`
}

export function DieShape({ faces, value, rolling }: { faces: DieFaces; value: number | null; rolling: boolean }) {
  const label = value === null ? '' : faces === 100 ? String(value).padStart(2, '0') : String(value)
  return (
    <span className={`die-token${rolling ? ' is-rolling' : ''}`} aria-hidden="true">
      <svg viewBox="0 0 60 60" className="die-svg" focusable="false">
        <polygon points={SHAPES[faces]} className="die-body" />
      </svg>
      {label !== '' && <span className="die-value">{label}</span>}
    </span>
  )
}

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ ok: true; value: T } | { ok: false; message: string; code?: string; status: number }> {
  try {
    const response = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? { Accept: 'application/json' } : { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const data = (await response.json().catch(() => null)) as Record<string, unknown> | null
    if (!response.ok) {
      return { ok: false, status: response.status, message: typeof data?.error === 'string' ? data.error : 'Não foi possível concluir a rolagem.', code: typeof data?.code === 'string' ? data.code : undefined }
    }
    return { ok: true, value: data as T }
  } catch {
    return { ok: false, status: 0, message: 'Não foi possível falar com o servidor local.' }
  }
}

interface DiceTrayProps {
  // null: nenhuma campanha real aberta (os dados ficam visíveis, mas sem rolar).
  campaignId: string | null
}

export function DiceTray({ campaignId }: DiceTrayProps) {
  const baseId = useId()
  const [data, setData] = useState<DiceData | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selected, setSelected] = useState<DieFaces>(20)
  // Quantidade e modificador não são do jogador: o mestre contabiliza a partir das regras do GM Guide. A rolagem livre é 1 dado.
  const count = 1
  const modifier = 0
  const [mode, setMode] = useState<RollMode>('normal')
  const [rolling, setRolling] = useState<{ faces: DieFaces; count: number } | null>(null)
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error' | 'info'; text: string } | null>(null)
  const [lastRoll, setLastRoll] = useState<RollView | null>(null)

  const load = useCallback(async () => {
    if (campaignId === null) return
    const result = await request<DiceData>('GET', `/campaigns/${campaignId}/dice`)
    if (result.ok) {
      setData(result.value)
      setLoadError(null)
    } else {
      setLoadError(result.message)
    }
  }, [campaignId])

  useEffect(() => {
    setData(null)
    setLastRoll(null)
    setNotice(null)
    void load()
  }, [load])

  const open = (data?.requests ?? []).filter((item) => item.status === 'open')
  const recent = (data?.rolls ?? []).slice(-5).reverse()
  const d20Single = selected === 20 && count === 1
  const canRoll = campaignId !== null && rolling === null

  // ROLL / REROLL: rolagem livre da seleção atual. Não cumpre pedido nem altera resultados oficiais.
  async function freeRoll() {
    if (campaignId === null) return
    setNotice(null)
    setRolling({ faces: selected, count })
    const result = await request<{ roll: RollView }>('POST', `/campaigns/${campaignId}/dice/free`, { faces: selected, count, modifier, mode: d20Single ? mode : 'normal' })
    setRolling(null)
    if (result.ok) {
      setLastRoll(result.value.roll)
      setNotice({ tone: 'info', text: 'Rolagem livre (NÃO OFICIAL): não cumpre pedido nem altera resultados oficiais.' })
    } else {
      setNotice({ tone: 'error', text: result.message })
    }
    void load()
  }

  async function rollRequest(item: RollRequestView) {
    if (campaignId === null) return
    if (selected !== item.spec.faces) {
      // Recusado antes de rolar: o pedido continua aberto para o dado correto.
      setNotice({ tone: 'error', text: `Este teste pede ${item.spec.count}d${item.spec.faces}. Escolha o dado indicado; nada foi rolado.` })
      return
    }
    setNotice(null)
    setRolling({ faces: item.spec.faces, count: item.spec.count })
    const result = await request<{ roll: RollView; replayed: boolean }>('POST', `/campaigns/${campaignId}/dice/requests/${item.id}/roll`, {
      faces: selected,
      count: item.spec.count,
      mode: item.spec.mode,
    })
    setRolling(null)
    if (result.ok) {
      setLastRoll(result.value.roll)
      setNotice({ tone: 'ok', text: result.value.replayed ? 'Esta rolagem já tinha sido feita; mostrando o mesmo resultado.' : 'Rolagem oficial registrada.' })
    } else {
      setNotice({ tone: 'error', text: result.message })
    }
    void load()
  }

  async function ignoreRequest(item: RollRequestView) {
    if (campaignId === null) return
    const result = await request('POST', `/campaigns/${campaignId}/dice/requests/${item.id}/ignore`)
    setNotice(result.ok ? { tone: 'info', text: 'Pedido ignorado. A narrativa segue sem essa rolagem.' } : { tone: 'error', text: result.message })
    void load()
  }

  return (
    <div className="dice-side" aria-label="Dados">
      {campaignId === null && <p className="hint">Abra uma campanha para rolar dados.</p>}
      {loadError && <p className="form-error" role="alert">{loadError}</p>}

      <div className="dice-grid" role="group" aria-label="Escolha o dado">
        {FACES.map((faces) => (
          <button
            key={faces}
            type="button"
            className={`btn dice-pick${selected === faces ? ' is-selected' : ''}`}
            aria-pressed={selected === faces}
            aria-label={`d${faces}`}
            onClick={() => setSelected(faces)}
          >
            d{faces}
          </button>
        ))}
      </div>

      <button type="button" className="btn btn-primary btn-block dice-roll" disabled={!canRoll} onClick={() => void freeRoll()}>
        {lastRoll === null ? 'ROLL' : 'REROLL'} {specLabel({ faces: selected, count, modifier, mode: d20Single ? mode : 'normal' })}
      </button>
      <p className="hint dice-free-hint">Rolagem livre (NÃO OFICIAL): não altera a história.</p>

      <section className="dice-stage" aria-live="polite" aria-label="Resultado da rolagem">
        {rolling !== null && (
          <div className="dice-rolling" data-testid="dice-rolling">
            {Array.from({ length: Math.min(rolling.count, 6) }, (_, index) => (
              <DieShape key={index} faces={rolling.faces} value={null} rolling />
            ))}
          </div>
        )}
        {rolling === null && lastRoll !== null && (
          <div className="dice-result">
            <div className="dice-tokens">
              {lastRoll.dice.slice(0, 6).map((value, index) => (
                <DieShape key={index} faces={lastRoll.spec.faces} value={value} rolling={false} />
              ))}
            </div>
            <p className="dice-total">
              <span className={`dice-badge${lastRoll.kind === 'official' ? ' is-official' : ' is-free'}`}>{lastRoll.kind === 'official' ? 'Oficial' : 'NÃO OFICIAL'}</span>{' '}
              {specLabel(lastRoll.spec)}: total <strong>{lastRoll.total}</strong>
              {lastRoll.spec.modifier !== 0 && <span className="hint"> (inclui {lastRoll.spec.modifier > 0 ? '+' : ''}{lastRoll.spec.modifier})</span>}
            </p>
          </div>
        )}
      </section>

      {notice && (
        <p className={notice.tone === 'error' ? 'form-error' : 'narrator-feedback is-ok'} role={notice.tone === 'error' ? 'alert' : 'status'}>
          {notice.text}
        </p>
      )}

      <details className="dice-more">
        <summary>Mais opções</summary>
        <div className="dice-controls">
          <div className="field">
            <label htmlFor={`${baseId}-mode`}>Vantagem</label>
            <select id={`${baseId}-mode`} value={mode} disabled={!d20Single} onChange={(event) => setMode(event.target.value as RollMode)}>
              <option value="normal">Normal</option>
              <option value="advantage">Vantagem</option>
              <option value="disadvantage">Desvantagem</option>
            </select>
          </div>
        </div>
      </details>

      <section className="dice-requests-block" aria-labelledby={`${baseId}-open`}>
        <h3 id={`${baseId}-open`}>Pedidos do narrador{open.length > 0 ? ` (${open.length})` : ''}</h3>
        {open.length === 0 && <p className="hint">Nenhum pedido aberto.</p>}
        <ul className="dice-requests">
          {open.map((item) => (
            <li key={item.id} className="dice-request">
              <div>
                <strong>{item.purpose}</strong> <span className="hint">{specLabel(item.spec)}{item.dc !== null ? ` · CD ${item.dc}` : ''}</span>
              </div>
              <div className="form-actions">
                <button type="button" className="btn btn-primary btn-small" aria-label={`Rolar teste ${item.purpose}`} disabled={rolling !== null} onClick={() => void rollRequest(item)}>
                  Rolar oficial
                </button>
                <button type="button" className="btn btn-ghost btn-small" aria-label={`Ignorar teste ${item.purpose}`} disabled={rolling !== null} onClick={() => void ignoreRequest(item)}>
                  Ignorar
                </button>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby={`${baseId}-log`}>
        <h3 id={`${baseId}-log`}>Registro recente</h3>
        {recent.length === 0 && <p className="hint">Nenhuma rolagem ainda.</p>}
        <ul className="dice-log">
          {recent.map((roll) => (
            <li key={roll.id}>
              <span className={`dice-badge${roll.kind === 'official' ? ' is-official' : ' is-free'}`}>{roll.kind === 'official' ? 'Oficial' : 'NÃO OFICIAL'}</span> {specLabel(roll.spec)} → [{roll.dice.join(', ')}] → {roll.total}
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
