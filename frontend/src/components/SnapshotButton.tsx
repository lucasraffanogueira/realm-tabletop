import { useCallback, useEffect, useState } from 'react'
import { draftSnapshot, generateSnapshot, listSnapshots, type SnapshotInfo } from '../api/imageAiApi'
import { listNarratorTurns } from '../api/narratorApi'

// Snapshot da narração: um botão no fim de cada resposta do mestre. O clique é a autorização: usa o prompt de snapshot da
// campanha, gera a cena daquela rodada e mostra a imagem aqui mesmo, no quadro da narração. Uma chamada paga por clique.

export interface SnapshotIndex {
  // Rodada que gerou cada mensagem do mestre.
  turnByMessage: Record<string, string>
  // Snapshot já gerado de cada rodada (o mais recente).
  snapshotByTurn: Record<string, SnapshotInfo>
}

// Carrega as rodadas e os snapshots da campanha (uma vez, e de novo quando chega mensagem nova).
export function useSnapshotIndex(campaignId: string, messageCount: number): { index: SnapshotIndex; reload: () => void } {
  const [index, setIndex] = useState<SnapshotIndex>({ turnByMessage: {}, snapshotByTurn: {} })
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let alive = true
    void (async () => {
      const [turns, snapshots] = await Promise.all([listNarratorTurns(campaignId, 100), listSnapshots(campaignId)])
      if (!alive) return
      const turnByMessage: Record<string, string> = {}
      if (turns.ok) for (const turn of turns.value.turns) if (turn.responseMessageId) turnByMessage[turn.responseMessageId] = turn.id
      const snapshotByTurn: Record<string, SnapshotInfo> = {}
      if (snapshots.ok) {
        // Do mais antigo para o mais novo: o último de cada rodada prevalece.
        for (const snapshot of [...snapshots.value.snapshots].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) snapshotByTurn[snapshot.turnId] = snapshot
      }
      setIndex({ turnByMessage, snapshotByTurn })
    })()
    return () => {
      alive = false
    }
  }, [campaignId, messageCount, tick])
  const reload = useCallback(() => setTick((value) => value + 1), [])
  return { index, reload }
}

export function SnapshotButton({ campaignId, turnId, existing, onGenerated }: { campaignId: string; turnId: string | null; existing: SnapshotInfo | null; onGenerated: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(true)

  async function generate() {
    if (turnId === null) return
    setBusy(true)
    setError(null)
    const draft = await draftSnapshot(campaignId, turnId)
    if (!draft.ok) {
      setBusy(false)
      setError(draft.message)
      return
    }
    const result = await generateSnapshot(campaignId, turnId, draft.value.prompt)
    setBusy(false)
    if (result.ok) {
      setOpen(true)
      onGenerated()
    } else setError(result.message)
  }

  return (
    <>
      {turnId !== null && (
        <button type="button" className="btn btn-small btn-ghost narrative-snapshot-btn" disabled={busy} onClick={() => void generate()}>
          {busy ? 'Gerando a cena...' : existing ? 'Gerar outro snapshot' : 'Snapshot'}
        </button>
      )}
      {existing !== null && (
        <button type="button" className="btn btn-small btn-ghost" onClick={() => setOpen((value) => !value)}>
          {open ? 'Esconder cena' : 'Ver cena'}
        </button>
      )}
      {error !== null && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
      {existing !== null && open && (
        <figure className="narrative-snapshot">
          <img src={`/api${existing.imageUrl}`} alt="Snapshot da cena desta narração" loading="lazy" />
        </figure>
      )}
    </>
  )
}
