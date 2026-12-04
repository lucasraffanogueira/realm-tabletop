// Carregamento e atualização da Character Sheet de uma campanha (COMANDO 075).
// Respostas antigas são descartadas: se a campanha mudar ou o componente sair, nada atrasado é aplicado.
import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchCharacterSheet, type CharacterSheet, type CharacterSheetLimits } from '../api/characterSheetApi'

export type CharacterSheetLoadState =
  | { status: 'loading' }
  | { status: 'ready' }
  | { status: 'unavailable'; message: string }
  | { status: 'error'; message: string }

interface Loaded {
  campaignId: string
  state: CharacterSheetLoadState
  sheet: CharacterSheet | null
  limits: CharacterSheetLimits | null
}

export function useCharacterSheet(campaignId: string) {
  const [loaded, setLoaded] = useState<Loaded>({ campaignId, state: { status: 'loading' }, sheet: null, limits: null })
  const tokenRef = useRef(0)

  // Só a resposta assíncrona atualiza o estado. Sem campanha carregada, o estado já é "carregando" (derivado abaixo).
  const fetchSheet = useCallback((targetCampaignId: string) => {
    tokenRef.current += 1
    const token = tokenRef.current
    fetchCharacterSheet(targetCampaignId).then((result) => {
      if (token !== tokenRef.current) return
      if (result.ok) {
        setLoaded({ campaignId: targetCampaignId, state: { status: 'ready' }, sheet: result.value.sheet, limits: result.value.limits })
      } else if (result.unavailable) {
        setLoaded({ campaignId: targetCampaignId, state: { status: 'unavailable', message: result.message }, sheet: null, limits: null })
      } else {
        setLoaded((previous) => ({
          campaignId: targetCampaignId,
          state: { status: 'error', message: result.message },
          sheet: previous.campaignId === targetCampaignId ? previous.sheet : null,
          limits: previous.campaignId === targetCampaignId ? previous.limits : null,
        }))
      }
    })
  }, [])

  // Recarregamento pedido pelo usuário (botão, conflito ou restauração): mostra "carregando" e busca de novo.
  const reload = useCallback(() => {
    setLoaded((previous) => ({
      campaignId,
      state: { status: 'loading' },
      sheet: previous.campaignId === campaignId ? previous.sheet : null,
      limits: previous.campaignId === campaignId ? previous.limits : null,
    }))
    fetchSheet(campaignId)
  }, [campaignId, fetchSheet])

  useEffect(() => {
    fetchSheet(campaignId)
    return () => {
      // Invalida qualquer resposta pendente quando a campanha muda ou o painel sai da tela.
      tokenRef.current += 1
    }
  }, [campaignId, fetchSheet])

  // Aplica uma ficha recém-gravada (ou restaurada), somente se ela pertencer à campanha atual.
  const applySheet = useCallback(
    (sheet: CharacterSheet) => {
      setLoaded((previous) => (previous.campaignId === campaignId ? { ...previous, state: { status: 'ready' }, sheet } : previous))
    },
    [campaignId],
  )

  const ready = loaded.campaignId === campaignId && loaded.state.status === 'ready'
  return {
    state: loaded.campaignId === campaignId ? loaded.state : ({ status: 'loading' } as CharacterSheetLoadState),
    sheet: loaded.campaignId === campaignId ? loaded.sheet : null,
    limits: loaded.campaignId === campaignId ? loaded.limits : null,
    ready,
    reload,
    applySheet,
  }
}
