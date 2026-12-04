import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchNarratorSettings } from '../api/narratorSettingsApi'
import { stateTitle } from '../utils/narratorSettingsState'

// Resumo do narrador para a barra lateral. Lê só o arquivo de preferências: nenhuma credencial é acessada ao abrir a aplicação.
export function useNarratorSummary(): { label: string; refresh: () => void } {
  const [label, setLabel] = useState<string>(stateTitle('loading'))
  const mounted = useRef(true)

  const refresh = useCallback(() => {
    void (async () => {
      const result = await fetchNarratorSettings()
      if (!mounted.current) return
      setLabel(result.ok ? stateTitle(result.value.state) : 'Indisponível')
    })()
  }, [])

  useEffect(() => {
    mounted.current = true
    refresh()
    return () => {
      mounted.current = false
    }
  }, [refresh])

  return { label, refresh }
}
