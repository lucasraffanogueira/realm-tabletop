import { useCallback, useEffect, useState } from 'react'
import { fetchCharacterDataFolders, fetchCharacterDataSections, type CharacterDataFolder, type CharacterDataSection } from '../api/characterDataApi'

interface SectionsState {
  campaignId: string | null
  status: 'loading' | 'ready' | 'error'
  sections: CharacterDataSection[]
  folders: CharacterDataFolder[]
  message: string | null
}

export interface CharacterDataSectionsView {
  status: 'idle' | 'loading' | 'ready' | 'error'
  sections: CharacterDataSection[]
  folders: CharacterDataFolder[]
  message: string | null
  reload: () => void
}

// Carrega seções e pastas da campanha atual. Respostas de campanhas anteriores são descartadas.
export function useCharacterDataSections(campaignId: string | null): CharacterDataSectionsView {
  const [state, setState] = useState<SectionsState>({ campaignId: null, status: 'loading', sections: [], folders: [], message: null })
  const [token, setToken] = useState(0)

  useEffect(() => {
    if (!campaignId) return
    const controller = new AbortController()
    Promise.all([fetchCharacterDataSections(campaignId, controller.signal), fetchCharacterDataFolders(campaignId, controller.signal)]).then(([result, folders]) => {
      if (controller.signal.aborted) return
      setState(
        result.ok
          ? { campaignId, status: 'ready', sections: result.sections, folders, message: null }
          : { campaignId, status: 'error', sections: [], folders: [], message: result.message },
      )
    })
    return () => controller.abort()
  }, [campaignId, token])

  // Recarregar mostra o carregamento e mantém os dados atuais visíveis até a nova resposta chegar.
  const reload = useCallback(() => {
    setState((prev) => ({ ...prev, status: 'loading', message: null }))
    setToken((t) => t + 1)
  }, [])

  if (!campaignId) return { status: 'idle', sections: [], folders: [], message: null, reload }
  if (state.campaignId !== campaignId) return { status: 'loading', sections: [], folders: [], message: null, reload }
  return { status: state.status, sections: state.sections, folders: state.folders, message: state.message, reload }
}
