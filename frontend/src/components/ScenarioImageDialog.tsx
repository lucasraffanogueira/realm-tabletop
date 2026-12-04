// "Gerar imagem do cenário" (etapa 4): o prompt é montado pelo sistema (cenário, descrição e prompt-mestre da campanha), mostrado
// só para leitura, sem copiar nem colar. O modelo precisa estar escolhido e verificado (uma consulta de metadados, sem gerar
// imagem). Gerar exige a caixa de confirmação e um clique. A imagem é aplicada ao cenário pelo servidor; não há repetição
// automática. Erros mostram a causa real e permitem tentar de novo, por ação do usuário.
import { useEffect, useId, useState } from 'react'
import { checkImageModel, draftScenarioArt, fetchImageSettings, generateScenarioArt, type ImageSettingsView, type PromptDraft } from '../api/imageAiApi'

export interface ScenarioImageTarget {
  id: string
  name: string
}

interface ScenarioImageDialogProps {
  campaignId: string
  scenario: ScenarioImageTarget
  onClose: () => void
  onApplied: () => void
  onOpenTabletop?: () => void
}

// Frase para o usuário por código de erro. A causa real aparece sempre; nunca falha em silêncio.
function explain(code: string | null, message: string): string {
  switch (code) {
    case 'image_not_ready':
      return 'Escolha o modelo de imagem em Configurações do Narrador antes de gerar.'
    case 'image_credential_missing':
      return 'Conecte a chave Gemini em Configurações do Narrador. A IA de imagem usa a mesma chave. Nada foi gerado.'
    case 'image_settings_invalid':
      return 'O arquivo da IA de imagem está inválido. Nada foi gerado.'
    case 'invalid_image':
      return 'O provedor devolveu uma imagem inválida. Nada foi salvo.'
    case 'blocked':
      return 'O provedor bloqueou esta imagem. Nada foi salvo. Ajuste o prompt-mestre de mapas em Preferências do Tabletop e tente de novo.'
    case 'timeout':
      return 'O provedor demorou demais. Nada foi salvo. Tente de novo quando quiser.'
    case 'network':
      return 'Não foi possível falar com o servidor local. Nada foi salvo.'
    default:
      return message
  }
}

export function ScenarioImageDialog({ campaignId, scenario, onClose, onApplied, onOpenTabletop }: ScenarioImageDialogProps) {
  const titleId = useId()
  const [draft, setDraft] = useState<PromptDraft | null>(null)
  const [settings, setSettings] = useState<ImageSettingsView | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState<null | 'check' | 'generate'>(null)
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [applied, setApplied] = useState(false)

  // Leitura inicial: o texto que será usado e o estado do modelo. Nenhuma das duas consulta gera imagem.
  useEffect(() => {
    let alive = true
    void Promise.all([draftScenarioArt(campaignId, scenario.id), fetchImageSettings()]).then(([draftResult, settingsResult]) => {
      if (!alive) return
      if (draftResult.ok) setDraft(draftResult.value)
      else setLoadError(draftResult.message)
      if (settingsResult.ok) setSettings(settingsResult.value)
      else setLoadError((current) => current ?? settingsResult.message)
      setLoading(false)
    })
    return () => {
      alive = false
    }
  }, [campaignId, scenario.id])

  const configured = settings !== null && settings.provider === 'gemini' && settings.model !== null
  // Só vale a verificação feita para o modelo que está escolhido agora.
  const verified = settings?.lastCheck?.ok === true && settings.lastCheck.model === settings.model && settings.lastCheck.acceptsGenerateContent
  const canGenerate = draft !== null && configured && verified && confirmed && busy === null && !applied && draft.withinLimit

  async function verify() {
    setBusy('check')
    setMessage(null)
    const result = await checkImageModel()
    setBusy(null)
    if (result.ok) {
      setSettings(result.value.settings)
      if (result.value.acceptsGenerateContent) setMessage({ tone: 'ok', text: 'Modelo verificado. A geração ainda não foi feita: ela só acontece quando você confirmar.' })
      else setMessage({ tone: 'error', text: 'O modelo escolhido não aceita geração de imagem. Escolha outro em Configurações do Narrador.' })
    } else setMessage({ tone: 'error', text: explain(result.code, result.message) })
  }

  async function generate() {
    if (!draft || !canGenerate) return
    setBusy('generate')
    setMessage(null)
    const result = await generateScenarioArt(campaignId, scenario.id, draft.prompt)
    setBusy(null)
    setConfirmed(false)
    if (result.ok) {
      setApplied(true)
      setMessage({ tone: 'ok', text: 'Imagem gerada e aplicada ao cenário. A geometria, as casas, o terreno e as presenças não mudaram.' })
      onApplied()
      return
    }
    setMessage({ tone: 'error', text: explain(result.code, result.message) })
  }

  return (
    <div className="modal-backdrop">
      <div className="form-dialog location-dialog scenario-image-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <header className="notes-header">
          <h2 id={titleId} className="notes-title">
            Gerar imagem do cenário
          </h2>
          <p className="location-hint">{scenario.name}</p>
        </header>

        {loading && <p role="status">Preparando a imagem...</p>}
        {loadError !== null && (
          <p role="alert" className="location-notice is-error">
            {loadError}
          </p>
        )}

        {draft !== null && (
          <>
            <p className="location-hint">
              A imagem é só uma camada visual. Ela não cria nem move paredes, casas, terreno ou personagens. O alinhamento volta ao padrão depois da geração, e você pode ajustá-lo.
            </p>

            <section className="scenario-image-block" aria-label="O que será usado">
              <strong>O que será usado</strong>
              <ul>
                <li>Nome e descrição do cenário.</li>
                <li>{draft.masterPrompt ? 'Prompt-mestre de mapas da campanha.' : 'Sem prompt-mestre de mapas: a campanha ainda não definiu um.'}</li>
                <li>Regra fixa: a imagem não deve mostrar texto escrito.</li>
              </ul>
              <p className="location-hint">
                Texto montado: {draft.promptLength} de {draft.limit} caracteres.{draft.withinLimit ? '' : ' Passou do limite: não é possível gerar.'}
              </p>
              <details>
                <summary>Ver o texto enviado ao modelo</summary>
                <pre className="scenario-image-prompt" aria-label="Texto enviado ao modelo (somente leitura)">
                  {draft.prompt}
                </pre>
              </details>
            </section>

            <section className="scenario-image-block" aria-label="Modelo de imagem">
              <strong>Modelo de imagem</strong>
              {settings === null ? (
                <p className="location-hint">Não foi possível ler a configuração da IA de imagem.</p>
              ) : (
                <>
                  <p>
                    {configured ? `Modelo escolhido: ${settings.model}.` : 'Nenhum modelo de imagem escolhido.'}{' '}
                    {!verified && <span className="location-hint">{settings.stateMessage}</span>}
                  </p>
                  <p className="location-hint">
                    {verified ? `Verificado em ${settings.lastCheck?.at ? new Date(settings.lastCheck.at).toLocaleString('pt-BR') : 'data desconhecida'}.` : 'Ainda não verificado para este modelo.'}
                  </p>
                  {!verified && (
                    <button type="button" className="btn btn-small" onClick={() => void verify()} disabled={busy !== null || !configured}>
                      {busy === 'check' ? 'Verificando...' : 'Verificar modelo'}
                    </button>
                  )}
                  {!configured && <p className="location-hint">Escolha o modelo em Configurações do Narrador (a IA de imagem usa a mesma chave).</p>}
                </>
              )}
            </section>

            {applied ? (
              <div className="location-actions">
                {onOpenTabletop && (
                  <button type="button" className="btn btn-primary" onClick={onOpenTabletop}>
                    Ver no Tabletop
                  </button>
                )}
                <button type="button" className="btn" onClick={onClose}>
                  Fechar
                </button>
              </div>
            ) : (
              <>
                <label className="location-check">
                  <input type="checkbox" checked={confirmed} disabled={!verified || busy !== null} onChange={(e) => setConfirmed(e.target.checked)} />
                  <span>Confirmo a geração. Ela faz uma chamada paga ao provedor de imagem.</span>
                </label>
                <div className="location-actions">
                  <button type="button" className="btn btn-primary" disabled={!canGenerate} onClick={() => void generate()}>
                    {busy === 'generate' ? 'Gerando...' : 'Gerar imagem do cenário'}
                  </button>
                  <button type="button" className="btn" onClick={onClose} disabled={busy !== null}>
                    Fechar
                  </button>
                </div>
              </>
            )}
          </>
        )}

        {message !== null && (
          <p role={message.tone === 'error' ? 'alert' : 'status'} className={message.tone === 'error' ? 'location-notice is-error' : 'location-notice'}>
            {message.text}
          </p>
        )}
      </div>
    </div>
  )
}
