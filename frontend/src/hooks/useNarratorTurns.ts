// Estado do ciclo narrativo na tela (COMANDO 076, revisado no 078): envio, repetição, cancelamento e recuperação.
//
// COMANDO 078 — causa do "aguardando resposta" preso até F5: quando outra operação (consulta de estado, cancelamento)
// invalidava o token de um envio em curso, o envio terminava sem desligar "busy". Agora:
// - "busy" depende só de quantos envios/repetições estão de fato em curso nesta tela (contador), nunca de token;
// - o token só decide se a resposta ainda pode atualizar o turno exibido (respostas atrasadas não sobrescrevem);
// - o servidor é a autoridade: enquanto há envio em curso ou rodada pendente, a tela consulta o turno a cada poucos
//   segundos e também ao voltar o foco para a janela. Rodada concluída ou falha encerra a espera sem F5;
// - nenhuma consulta repete a ação nem chama o provedor: só leitura do estado (GET).
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  cancelNarratorTurn,
  fetchNarratorStatus,
  listNarratorTurns,
  retryNarratorTurn,
  startNarratorTurnStream,
  type NarratorStatus,
  type TurnView,
} from '../api/narratorApi'
import { newClientRequestId } from '../utils/narratorTurnState'

export const TURN_RECONCILE_INTERVAL_MS = 4000

export interface NarratorTurnsState {
  status: NarratorStatus | null
  statusError: string | null
  turn: TurnView | null
  // Há uma requisição de envio ou de repetição em curso nesta tela.
  busy: boolean
  // Momento (Date.now) em que a espera atual começou, para mostrar o tempo real decorrido. null sem espera.
  waitingSince: number | null
  notices: string[]
  error: string | null
  // Envio cuja confirmação não chegou: pode ser repetido com o mesmo identificador, sem duplicar a ação.
  uncertain: { clientRequestId: string; content: string } | null
  // Texto da narração chegando por streaming (COMANDO 079). null quando não há fragmentos em curso.
  streamText: string | null
}

export interface NarratorTurnsActions {
  send: (content: string) => Promise<boolean>
  resendUncertain: () => Promise<boolean>
  retry: () => Promise<boolean>
  cancel: () => Promise<void>
  refresh: () => Promise<void>
}

export function useNarratorTurns(campaignId: string, onMessagesChanged: () => void): { state: NarratorTurnsState; actions: NarratorTurnsActions } {
  const [status, setStatus] = useState<NarratorStatus | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [turn, setTurn] = useState<TurnView | null>(null)
  const [busy, setBusy] = useState(false)
  const [waitingSince, setWaitingSince] = useState<number | null>(null)
  const [notices, setNotices] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [uncertain, setUncertain] = useState<{ clientRequestId: string; content: string } | null>(null)
  const [streamText, setStreamText] = useState<string | null>(null)
  // Token das operações que mudam o turno exibido (envio, repetição, cancelamento).
  const turnTokenRef = useRef(0)
  // Token só das consultas de estado: uma consulta nova descarta a anterior, sem afetar envios.
  const statusTokenRef = useRef(0)
  const inflightRef = useRef(0)
  // clientRequestId dos envios em curso e dos que o servidor já resolveu enquanto a resposta HTTP ainda não chegou.
  const pendingRequestsRef = useRef(new Set<string>())
  const settledRequestsRef = useRef(new Set<string>())
  const turnRef = useRef<TurnView | null>(null)
  const mountedRef = useRef(true)
  const changedRef = useRef(onMessagesChanged)
  useEffect(() => {
    changedRef.current = onMessagesChanged
  })
  useEffect(() => {
    turnRef.current = turn
  }, [turn])

  const beginWork = useCallback(() => {
    inflightRef.current += 1
    setBusy(true)
    setWaitingSince((value) => value ?? Date.now())
  }, [])

  const endWork = useCallback((clientRequestId?: string) => {
    if (clientRequestId !== undefined) {
      pendingRequestsRef.current.delete(clientRequestId)
      // Já encerrado pela reconciliação: não desconta duas vezes.
      if (settledRequestsRef.current.delete(clientRequestId)) return
    }
    inflightRef.current = Math.max(0, inflightRef.current - 1)
    if (inflightRef.current === 0 && mountedRef.current) {
      setBusy(false)
      setWaitingSince(null)
    }
  }, [])

  // Aplica o turno mais recente informado pelo servidor. Se uma rodada que estava pendente terminou, recarrega as mensagens.
  const applyServerTurn = useCallback((latest: TurnView | null) => {
    const previous = turnRef.current
    setTurn(latest)
    turnRef.current = latest
    const finished =
      latest !== null &&
      latest.status !== 'pending' &&
      (previous === null || previous.id !== latest.id || previous.status === 'pending' || previous.updatedAt !== latest.updatedAt)
    if (finished) changedRef.current()
  }, [])

  const refresh = useCallback(async () => {
    const token = ++statusTokenRef.current
    const [statusReply, turnsReply] = await Promise.all([fetchNarratorStatus(), listNarratorTurns(campaignId, 1)])
    if (token !== statusTokenRef.current || !mountedRef.current) return
    if (statusReply.ok) {
      setStatus(statusReply.value)
      setStatusError(null)
    } else {
      setStatusError(statusReply.message)
    }
    // Durante um envio desta tela, a resposta do envio é que atualiza o turno: a consulta só lê o estado.
    if (turnsReply.ok && inflightRef.current === 0) applyServerTurn(turnsReply.value.turns[0] ?? null)
  }, [applyServerTurn, campaignId])

  useEffect(() => {
    mountedRef.current = true
    // Carga inicial fora do corpo síncrono do efeito: a tela abre primeiro e o estado chega depois.
    queueMicrotask(() => void refresh())
    return () => {
      mountedRef.current = false
      turnTokenRef.current += 1
      statusTokenRef.current += 1
    }
  }, [refresh])

  // Reconciliação com o servidor enquanto há espera ou rodada pendente (somente leitura, sem repetir nada).
  const pendingOnServer = turn !== null && turn.status === 'pending'
  useEffect(() => {
    if (!busy && !pendingOnServer) return
    const timer = window.setInterval(() => {
      void (async () => {
        const reply = await listNarratorTurns(campaignId, 1)
        if (!mountedRef.current || !reply.ok) return
        const latest = reply.value.turns[0] ?? null
        // Com envio em curso nesta tela, só encerra a espera se o servidor já concluiu a rodada DESSE envio (mesmo
        // clientRequestId). Cobre a resposta HTTP que se perdeu ou demora: a tela não fica presa até o F5.
        if (inflightRef.current > 0) {
          if (latest !== null && latest.status !== 'pending' && pendingRequestsRef.current.has(latest.clientRequestId)) {
            pendingRequestsRef.current.delete(latest.clientRequestId)
            settledRequestsRef.current.add(latest.clientRequestId)
            inflightRef.current = Math.max(0, inflightRef.current - 1)
            if (inflightRef.current === 0) {
              setBusy(false)
              setWaitingSince(null)
            }
            setUncertain(null)
            applyServerTurn(latest)
          }
          return
        }
        applyServerTurn(latest)
      })()
    }, TURN_RECONCILE_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [applyServerTurn, busy, campaignId, pendingOnServer])

  // Ao voltar para a janela (outra aba, computador acordando), confere o estado real.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
    }
  }, [refresh])

  const applyTurnBody = useCallback(
    (body: { turn: TurnView | null; notices: string[] }) => {
      setTurn(body.turn)
      turnRef.current = body.turn
      setNotices(body.notices ?? [])
    },
    [],
  )

  const runStart = useCallback(
    async (clientRequestId: string, content: string): Promise<boolean> => {
      const token = ++turnTokenRef.current
      beginWork()
      pendingRequestsRef.current.add(clientRequestId)
      setError(null)
      try {
        const reply = await startNarratorTurnStream(campaignId, clientRequestId, content, {
          // Ação gravada: o turno aparece pendente na hora, antes da primeira palavra do narrador.
          onAccepted: (accepted) => {
            if (token === turnTokenRef.current && mountedRef.current) {
              setTurn(accepted)
              turnRef.current = accepted
            }
          },
          // Cada fragmento aparece na conversa assim que chega.
          onFragment: (fragment) => {
            if (token === turnTokenRef.current && mountedRef.current) setStreamText((current) => (current ?? '') + fragment)
          },
        })
        // A reconciliação já mostrou o resultado desta rodada: a resposta tardia não muda mais nada.
        if (settledRequestsRef.current.has(clientRequestId)) return reply.ok
        if (token !== turnTokenRef.current || !mountedRef.current) {
          // Resposta de um envio substituído: não muda o turno exibido, mas a lista é atualizada.
          if (reply.ok) changedRef.current()
          return reply.ok
        }
        if (reply.ok) {
          setUncertain(null)
          applyTurnBody(reply.value)
          changedRef.current()
          // Aceito pelo servidor: a ação está guardada, mesmo que a resposta do narrador tenha falhado.
          return true
        }
        if (reply.uncertain) {
          setUncertain({ clientRequestId, content })
          setError(reply.message)
          return false
        }
        setUncertain(null)
        setNotices(reply.notices)
        setError(reply.message)
        if (reply.code === 'turn_in_progress') void refresh()
        return false
      } finally {
        if (token === turnTokenRef.current && mountedRef.current) setStreamText(null)
        endWork(clientRequestId)
      }
    },
    [applyTurnBody, beginWork, campaignId, endWork, refresh],
  )

  const send = useCallback((content: string) => runStart(newClientRequestId(), content), [runStart])

  const resendUncertain = useCallback(async () => {
    if (uncertain === null) return false
    return runStart(uncertain.clientRequestId, uncertain.content)
  }, [runStart, uncertain])

  const retry = useCallback(async () => {
    const current = turnRef.current
    if (current === null) return false
    const token = ++turnTokenRef.current
    beginWork()
    setError(null)
    try {
      const reply = await retryNarratorTurn(campaignId, current.id)
      if (token !== turnTokenRef.current || !mountedRef.current) return false
      if (reply.ok) {
        applyTurnBody(reply.value)
        changedRef.current()
        return reply.value.turn?.status === 'completed'
      }
      setError(reply.message)
      if (reply.code === 'turn_in_progress') void refresh()
      return false
    } finally {
      endWork()
    }
  }, [applyTurnBody, beginWork, campaignId, endWork, refresh])

  const cancel = useCallback(async () => {
    // Durante o envio, a tela pode ainda não ter o turno: o servidor informa qual rodada está pendente.
    let target = turnRef.current
    if (target === null || target.status !== 'pending') {
      const listed = await listNarratorTurns(campaignId, 1)
      target = listed.ok ? (listed.value.turns.find((item) => item.status === 'pending') ?? null) : null
    }
    if (target === null) {
      void refresh()
      return
    }
    const reply = await cancelNarratorTurn(campaignId, target.id)
    if (!mountedRef.current) return
    if (!reply.ok) {
      setError(reply.message)
      void refresh()
      return
    }
    // Cancelamento de uma rodada sem execução viva: o servidor devolve o turno já marcado como falho (cancelado).
    // Com execução viva, a própria requisição de envio termina como cancelada e desliga a espera.
    if (reply.value.turn) applyServerTurn(reply.value.turn)
  }, [applyServerTurn, campaignId, refresh])

  return {
    state: { status, statusError, turn, busy, waitingSince, notices, error, uncertain, streamText },
    actions: { send, resendUncertain, retry, cancel, refresh },
  }
}
