import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from 'react'
import {
  fetchModelCatalog,
  fetchNarratorSettings,
  loadModelCatalog,
  removeNarratorCredential,
  requestUseExistingCredential,
  saveNarratorApiKey,
  testNarratorConnection,
  updateNarratorSettings,
  verifyNarratorCredential,
  type ModelCatalogView,
  type NarratorSettingsView,
  type TestConnectionView,
} from '../api/narratorSettingsApi'
import { useModal } from '../hooks/useModal'
import { ImageSettingsSection } from './ImageAiPanels'
import { NarratorServiceSections, type RunSettings } from './NarratorServiceSections'
import {
  API_KEY_MAX_LENGTH,
  API_KEY_MIN_LENGTH,
  REMOVE_CONFIRMATION_TEXT,
  TEST_CONFIRMATION_TEXT,
  USE_EXISTING_CONFIRMATION_TEXT,
  canEnableNarration,
  credentialSourceLabel,
  narrationBlocker,
  settingsErrorMessage,
  stateTitle,
  stateTone,
  validateApiKeyInput,
  validateModelInput,
} from '../utils/narratorSettingsState'

const THINKING_LABEL = { low: 'baixo', medium: 'médio', high: 'alto' } as const
const DOCS_MODELS_URL = 'https://aistudio.google.com/docs/models'

type Busy = null | 'thinking' | 'provider' | 'model' | 'narration' | 'key' | 'use-existing' | 'verify' | 'remove' | 'test' | 'models' | 'service'
type ConfirmPanel = null | 'use-existing' | 'remove' | 'test' | 'models'

// COMANDO 078: carregar a lista usa a chave guardada e faz uma requisição de listagem (sem gerar texto).
export const MODELS_CONFIRMATION_TEXT =
  'Carregar a lista lê a chave guardada e faz uma requisição de listagem de modelos ao provedor. Nenhum texto é gerado e o modelo salvo não muda até você escolher e salvar.'

function formatTokens(value: number | null): string {
  if (value === null) return '?'
  return value >= 1000 ? `${Math.round(value / 1000)}k` : String(value)
}

interface NarratorSettingsDialogProps {
  onClose: () => void
  // Chamado depois de qualquer mudança gravada, para a barra lateral e a faixa do chat atualizarem.
  onChanged: () => void
  returnFocusRef: RefObject<HTMLElement | null>
}

export function NarratorSettingsDialog({ onClose, onChanged, returnFocusRef }: NarratorSettingsDialogProps) {
  const [view, setView] = useState<NarratorSettingsView | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState<Busy>(null)
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [modelDraft, setModelDraft] = useState('')
  const [modelError, setModelError] = useState<string | null>(null)
  const [keyDraft, setKeyDraft] = useState('')
  const [keyError, setKeyError] = useState<string | null>(null)
  const [replaceChecked, setReplaceChecked] = useState(false)
  const [confirmPanel, setConfirmPanel] = useState<ConfirmPanel>(null)
  const [testResult, setTestResult] = useState<TestConnectionView | null>(null)
  // Escolhas em andamento (estado otimista): aparecem na hora e são desfeitas se a gravação falhar.
  const [providerChoice, setProviderChoice] = useState<'gemini' | 'compatible' | null | undefined>(undefined)
  const [narrationChoice, setNarrationChoice] = useState<boolean | undefined>(undefined)
  const [catalog, setCatalog] = useState<ModelCatalogView | null>(null)
  const [catalogFilter, setCatalogFilter] = useState('')
  const dialogRef = useRef<HTMLDivElement>(null)
  const providerInputRef = useRef<HTMLInputElement>(null)
  const baseId = useId()
  const titleId = `${baseId}-title`
  const modelId = `${baseId}-model`
  const modelHintId = `${baseId}-model-hint`
  const keyId = `${baseId}-key`
  const keyHintId = `${baseId}-key-hint`
  const replaceId = `${baseId}-replace`
  const narrationId = `${baseId}-narration`

  const { onDialogKeyDown } = useModal({
    dialogRef,
    returnFocusRef,
    onClose,
    closeDisabled: busy !== null,
  })

  // Carrega o estado ao abrir. Só lê o arquivo de preferências: nenhuma credencial é acessada.
  useEffect(() => {
    let active = true
    void (async () => {
      const result = await fetchNarratorSettings()
      if (!active) return
      setLoading(false)
      if (result.ok) {
        setView(result.value)
        setModelDraft(result.value.model ?? '')
      } else {
        setLoadError(result.message)
      }
      // Última lista carregada nesta sessão do servidor (sem credencial e sem provedor).
      const listed = await fetchModelCatalog()
      // A lista de outro serviço não é da Gemini: ela é carregada de novo na seção do serviço.
      if (active && listed.ok && listed.value.loadedAt !== null && !(result.ok && result.value.provider === 'compatible')) setCatalog(listed.value)
    })()
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    if (!loading) providerInputRef.current?.focus()
  }, [loading])

  function applyView(next: NarratorSettingsView, text: string | null) {
    setView(next)
    if (text !== null) setFeedback({ tone: 'ok', text })
    onChanged()
  }

  function fail(text: string) {
    setFeedback({ tone: 'error', text })
  }

  async function changeProvider(value: 'gemini' | 'compatible' | null) {
    if (busy !== null) return
    setBusy('provider')
    setFeedback(null)
    setProviderChoice(value)
    const result = await updateNarratorSettings({ provider: value })
    setBusy(null)
    setProviderChoice(undefined)
    if (result.ok) {
      const chosen = value === 'gemini' ? 'Google Gemini escolhido como provedor.' : 'Outro serviço escolhido. Informe o serviço, a chave e o modelo.'
      applyView(result.value, value === null ? 'Nenhum provedor escolhido. A narração automática está desligada.' : chosen)
    }
    else fail(settingsErrorMessage(result.code, result.message))
  }

  async function saveModel(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy !== null) return
    const error = validateModelInput(modelDraft)
    setModelError(error)
    if (error) return
    setBusy('model')
    setFeedback(null)
    const result = await updateNarratorSettings({ model: modelDraft.trim() })
    setBusy(null)
    if (result.ok) {
      setModelDraft(result.value.model ?? '')
      applyView(result.value, 'Modelo salvo. Ele não é testado até você confirmar o teste de conexão.')
    } else {
      fail(settingsErrorMessage(result.code, result.message))
    }
  }

  async function changeThinking(level: 'default' | 'low' | 'medium' | 'high') {
    if (busy !== null) return
    setBusy('thinking')
    setFeedback(null)
    const result = await updateNarratorSettings({ thinkingLevel: level })
    setBusy(null)
    if (result.ok) {
      applyView(
        result.value,
        level === 'default'
          ? 'Raciocínio: padrão do modelo (nenhum nível é enviado).'
          : `Raciocínio da narração: ${THINKING_LABEL[level]}. Se o modelo não aceitar este nível, a rodada falha com aviso claro e nada é trocado em silêncio.`,
      )
    } else {
      fail(settingsErrorMessage(result.code, result.message))
    }
  }

  async function toggleNarration(enabled: boolean) {
    if (busy !== null || view === null) return
    setBusy('narration')
    setFeedback(null)
    setNarrationChoice(enabled)
    const result = await updateNarratorSettings({ geminiEnabled: enabled })
    setBusy(null)
    setNarrationChoice(undefined)
    if (result.ok) {
      applyView(
        result.value,
        enabled
          ? 'Narração pela Gemini ligada. Ligar não inicia nenhuma narração: só as próximas ações enviadas pelo chat usarão a Gemini.'
          : 'Narração pela Gemini desligada.',
      )
    } else {
      fail(settingsErrorMessage(result.code, result.message))
    }
  }

  async function saveKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy !== null || view === null) return
    const error = keyDraft.trim().length === 0 ? 'Cole a chave da API para salvá-la.' : validateApiKeyInput(keyDraft)
    setKeyError(error)
    if (error) return
    const replacing = view.credential.source === 'app' && view.credential.stored
    if (replacing && !replaceChecked) {
      setKeyError('Marque a confirmação de substituição para trocar a chave guardada.')
      return
    }
    setBusy('key')
    setFeedback(null)
    const result = await saveNarratorApiKey(keyDraft.trim(), replacing)
    setBusy(null)
    if (result.ok) {
      setKeyDraft('')
      setReplaceChecked(false)
      applyView(result.value, 'Chave salva no Gerenciador de Credenciais do Windows. Ela não será exibida novamente.')
    } else {
      fail(settingsErrorMessage(result.code, result.message))
    }
  }

  async function runUseExisting() {
    setBusy('use-existing')
    setFeedback(null)
    const result = await requestUseExistingCredential()
    setBusy(null)
    setConfirmPanel(null)
    if (result.ok) applyView(result.value, 'Credencial Windows existente registrada. Nenhum valor foi exibido.')
    else fail(settingsErrorMessage(result.code, result.message))
  }

  async function runVerify() {
    setBusy('verify')
    setFeedback(null)
    const result = await verifyNarratorCredential()
    setBusy(null)
    if (result.ok) applyView(result.value, result.value.credential.stored ? 'Chave verificada: continua guardada.' : 'A chave não está mais guardada. O registro foi corrigido.')
    else fail(settingsErrorMessage(result.code, result.message))
  }

  async function runRemove() {
    setBusy('remove')
    setFeedback(null)
    const result = await removeNarratorCredential()
    setBusy(null)
    setConfirmPanel(null)
    if (result.ok) applyView(result.value, 'Chave removida. A narração pela Gemini foi desligada.')
    else fail(settingsErrorMessage(result.code, result.message))
  }

  // Lista de modelos: uma requisição, só depois da confirmação. Falha não altera o modelo salvo.
  async function runLoadModels() {
    setBusy('models')
    setFeedback(null)
    const result = await loadModelCatalog()
    setBusy(null)
    setConfirmPanel(null)
    if (result.ok) {
      setCatalog(result.value)
      setFeedback({ tone: 'ok', text: `${result.value.models.length} modelo(s) compatível(is) com geração de texto. Escolha um e salve.` })
    } else {
      fail(result.message)
    }
  }

  // Uma única chamada: só existe depois do painel de confirmação. Sem retentativa.
  async function runTest() {
    setBusy('test')
    setFeedback(null)
    setTestResult(null)
    const result = await testNarratorConnection()
    setBusy(null)
    setConfirmPanel(null)
    if (result.ok) {
      setTestResult(result.value)
      setView(result.value.settings)
      onChanged()
    } else {
      fail(settingsErrorMessage(result.code, result.message))
    }
  }

  const runService: RunSettings = async (work, onOk) => {
    if (busy !== null) return
    setBusy('service')
    setFeedback(null)
    const result = await work()
    setBusy(null)
    if (result.ok) onOk(result.value)
    else fail(settingsErrorMessage(result.code, result.message))
  }

  // Com outro serviço escolhido, as seções da narração pela Gemini dão lugar às dele; a chave Gemini continua (imagens).
  const usingService = view?.provider === 'compatible'

  const keyPlaceholder = `Cole a chave (de ${API_KEY_MIN_LENGTH} a ${API_KEY_MAX_LENGTH} caracteres)`
  const storedBySource = view?.credential.source ?? 'none'
  const blocker = view ? narrationBlocker(view) : null
  const canEnable = view !== null && canEnableNarration(view)

  return (
    <div className="modal-backdrop">
      <div
        ref={dialogRef}
        className="form-dialog narrator-settings"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onDialogKeyDown}
      >
        <header className="notes-header">
          <div>
            <h2 id={titleId} className="notes-title">
              Configurações do Narrador
            </h2>
            <p className="notes-campaign">Provedor, modelo, chave e teste de conexão. A chave fica no Gerenciador de Credenciais do Windows.</p>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={busy !== null}
            aria-label="Fechar configurações do narrador"
          >
            ×
          </button>
        </header>

        <div className="form-body narrator-settings-body">
          {loading && <p className="hint">Carregando as configurações...</p>}
          {loadError && (
            <p className="form-error" role="alert">
              {loadError}
            </p>
          )}

          {view && (
            <>
              <section className="narrator-section" aria-labelledby={`${baseId}-state`}>
                <h3 id={`${baseId}-state`}>Estado</h3>
                <p>
                  <span className={`narrator-state-pill is-${stateTone(view.state)}`}>{stateTitle(view.state)}</span>
                </p>
                <p className="hint">{view.stateMessage}</p>
                {!view.availability.available && <p className="hint">Narração: {view.availability.message}</p>}
                {view.legacyEnvIgnored && (
                  <p className="hint">Uma variável de ambiente antiga pedia a Gemini. Ela foi ignorada: só estas configurações decidem.</p>
                )}
                {!view.storeSupported && (
                  <p className="form-error" role="alert">
                    O Gerenciador de Credenciais do Windows não está disponível neste sistema.
                  </p>
                )}
              </section>

              <section className="narrator-section" aria-labelledby={`${baseId}-provider`}>
                <h3 id={`${baseId}-provider`}>Provedor</h3>
                <fieldset className="narrator-radio-group" disabled={busy !== null}>
                  <legend className="hint">Escolha o provedor do narrador.</legend>
                  <label className="narrator-radio">
                    <input
                      ref={providerInputRef}
                      type="radio"
                      name={`${baseId}-provider-choice`}
                      value="gemini"
                      checked={(providerChoice !== undefined ? providerChoice : view.provider) === 'gemini'}
                      onChange={() => void changeProvider('gemini')}
                    />
                    <span>Google Gemini</span>
                  </label>
                  <label className="narrator-radio">
                    <input
                      type="radio"
                      name={`${baseId}-provider-choice`}
                      value="compatible"
                      checked={(providerChoice !== undefined ? providerChoice : view.provider) === 'compatible'}
                      onChange={() => void changeProvider('compatible')}
                    />
                    <span>Outro serviço (OpenAI, DeepSeek, OpenRouter, Ollama e outros)</span>
                  </label>
                  <label className="narrator-radio">
                    <input
                      type="radio"
                      name={`${baseId}-provider-choice`}
                      value="none"
                      checked={(providerChoice !== undefined ? providerChoice : view.provider) === null}
                      onChange={() => void changeProvider(null)}
                    />
                    <span>Nenhum provedor (narrador não configurado)</span>
                  </label>
                </fieldset>
              </section>

              {usingService && <NarratorServiceSections baseId={baseId} view={view} disabled={busy !== null} run={runService} onView={applyView} />}

              {!usingService && (
              <>
              <section className="narrator-section" aria-labelledby={`${baseId}-model-title`}>
                <h3 id={`${baseId}-model-title`}>Modelo</h3>
                <div className="model-catalog">
                  <div className="form-actions">
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setConfirmPanel('models')}
                      disabled={busy !== null || view.provider !== 'gemini' || !view.credential.stored}
                      title={view.credential.stored ? undefined : 'Conecte uma chave para carregar a lista'}
                    >
                      {catalog ? 'Atualizar lista de modelos' : 'Carregar modelos disponíveis'}
                    </button>
                    {catalog?.loadedAt && <span className="hint">Lista de {new Date(catalog.loadedAt).toLocaleString('pt-BR')}.</span>}
                  </div>
                  {confirmPanel === 'models' && (
                    <div className="narrator-confirm" role="group" aria-label="Confirmar carregamento da lista de modelos">
                      <p>{MODELS_CONFIRMATION_TEXT}</p>
                      <div className="form-actions">
                        <button type="button" className="btn" onClick={() => setConfirmPanel(null)} disabled={busy !== null}>
                          Cancelar
                        </button>
                        <button type="button" className="btn btn-primary" onClick={() => void runLoadModels()} disabled={busy !== null}>
                          {busy === 'models' ? 'Carregando...' : 'Confirmar e carregar'}
                        </button>
                      </div>
                    </div>
                  )}
                  {catalog && catalog.models.length > 0 && (
                    <>
                      <label className="sr-only" htmlFor={`${baseId}-model-filter`}>
                        Filtrar modelos
                      </label>
                      <input
                        id={`${baseId}-model-filter`}
                        type="search"
                        className="model-filter"
                        placeholder="Filtrar por nome ou geração (ex.: 3, flash, pro)"
                        value={catalogFilter}
                        onChange={(event) => setCatalogFilter(event.target.value)}
                      />
                      <ul className="model-list" role="listbox" aria-label="Modelos disponíveis">
                        {catalog.models
                          .filter((model) => {
                            const query = catalogFilter.trim().toLowerCase()
                            return query.length === 0 || model.id.includes(query) || model.displayName.toLowerCase().includes(query)
                          })
                          .map((model) => (
                            <li key={model.id} role="option" aria-selected={modelDraft === model.id}>
                              <button
                                type="button"
                                className={`model-option${modelDraft === model.id ? ' is-selected' : ''}`}
                                onClick={() => {
                                  setModelDraft(model.id)
                                  setModelError(null)
                                }}
                                disabled={busy !== null}
                              >
                                <span className="model-name">{model.displayName}</span>
                                <code>{model.id}</code>
                                <span className="model-meta">
                                  entrada {formatTokens(model.inputTokenLimit)} · saída {formatTokens(model.outputTokenLimit)}
                                  {model.thinking === true ? ' · raciocínio' : ''}
                                  {view.model === model.id ? ' · salvo' : ''}
                                </span>
                              </button>
                            </li>
                          ))}
                      </ul>
                    </>
                  )}
                  {catalog && catalog.models.length === 0 && <p className="hint">Nenhum modelo compatível com geração de texto foi informado pelo provedor.</p>}
                </div>
                <form onSubmit={saveModel} noValidate>
                  <div className="field">
                    <label htmlFor={modelId}>Identificador do modelo</label>
                    <input
                      id={modelId}
                      type="text"
                      value={modelDraft}
                      onChange={(event) => {
                        setModelDraft(event.target.value)
                        setModelError(null)
                      }}
                      disabled={busy !== null}
                      autoComplete="off"
                      spellCheck={false}
                      aria-invalid={modelError ? 'true' : 'false'}
                      aria-describedby={modelHintId}
                    />
                    <div className="field-meta">
                      <span id={modelHintId} className={modelError ? 'field-error' : undefined} role={modelError ? 'alert' : undefined}>
                        {modelError ?? 'Escolha na lista acima ou digite o identificador exato (entrada manual avançada). O aplicativo não escolhe um modelo por você.'}
                      </span>
                    </div>
                  </div>
                  <p className="hint">
                    <a href={DOCS_MODELS_URL} target="_blank" rel="noreferrer noopener">
                      Ver a lista de modelos na documentação da Google AI Studio
                    </a>
                  </p>
                  <div className="form-actions">
                    <button type="submit" className="btn" disabled={busy !== null}>
                      {busy === 'model' ? 'Salvando...' : 'Salvar modelo'}
                    </button>
                  </div>
                </form>
              </section>

              <section className="narrator-section" aria-labelledby={`${baseId}-thinking-title`}>
                <h3 id={`${baseId}-thinking-title`}>Raciocínio (thinking) da narração</h3>
                <p className="hint">
                  Controla quanto o modelo “pensa” antes de narrar. Níveis menores costumam responder mais rápido. Nem todo modelo aceita todos os níveis:
                  se o provedor recusar, a rodada falha com aviso e o nível não é trocado em silêncio. Vale só para a narração.
                </p>
                <div className="field">
                  <label htmlFor={`${baseId}-thinking`}>Nível</label>
                  <select
                    id={`${baseId}-thinking`}
                    value={view.thinkingLevel ?? 'default'}
                    disabled={busy !== null}
                    onChange={(event) => void changeThinking(event.target.value as 'default' | 'low' | 'medium' | 'high')}
                  >
                    <option value="default">Padrão do modelo (nada é enviado)</option>
                    <option value="low">Baixo</option>
                    <option value="medium">Médio</option>
                    <option value="high">Alto</option>
                  </select>
                </div>
                <p className="hint" data-testid="model-by-function">
                  Modelo usado em cada função: narração <code>{view.model ?? 'nenhum'}</code>, Auto-Update <code>{view.model ?? 'nenhum'}</code>, Auto-Summary{' '}
                  <code>{view.model ?? 'nenhum'}</code>. Todas usam o modelo escolhido por você acima; o raciocínio configurado aqui só se aplica à narração.
                </p>
              </section>

              </>
              )}

              <section className="narrator-section" aria-labelledby={`${baseId}-key-title`}>
                <h3 id={`${baseId}-key-title`}>{usingService ? 'Chave da Gemini (usada nas imagens)' : 'Chave da API'}</h3>
                {usingService && <p className="hint">As imagens continuam usando a Gemini. Sem essa chave, a narração funciona, mas não há geração de imagem.</p>}
                <p className="hint">{credentialSourceLabel(storedBySource)}.</p>
                {view.credential.stored && <p className="hint">Por segurança, a chave nunca é exibida. Você pode verificá-la, substituí-la ou removê-la.</p>}

                {view.credential.source === 'windows-existing' ? null : (
                  <form onSubmit={saveKey} noValidate>
                    <div className="field">
                      <label htmlFor={keyId}>Colar uma chave nova</label>
                      <input
                        id={keyId}
                        type="password"
                        value={keyDraft}
                        onChange={(event) => {
                          setKeyDraft(event.target.value)
                          setKeyError(null)
                        }}
                        placeholder={keyPlaceholder}
                        disabled={busy !== null}
                        autoComplete="new-password"
                        spellCheck={false}
                        aria-invalid={keyError ? 'true' : 'false'}
                        aria-describedby={keyHintId}
                      />
                      <div className="field-meta">
                        <span id={keyHintId} className={keyError ? 'field-error' : undefined} role={keyError ? 'alert' : undefined}>
                          {keyError ?? 'Ao salvar, o campo é limpo. Nenhuma chave é guardada no navegador.'}
                        </span>
                      </div>
                    </div>
                    {view.credential.source === 'app' && view.credential.stored && (
                      <label className="narrator-checkbox" htmlFor={replaceId}>
                        <input
                          id={replaceId}
                          type="checkbox"
                          checked={replaceChecked}
                          onChange={(event) => setReplaceChecked(event.target.checked)}
                          disabled={busy !== null}
                        />
                        <span>Confirmo a substituição da chave guardada pelo aplicativo</span>
                      </label>
                    )}
                    <div className="form-actions">
                      <button type="submit" className="btn btn-primary" disabled={busy !== null || !view.storeSupported}>
                        {busy === 'key' ? 'Salvando...' : 'Salvar chave'}
                      </button>
                    </div>
                  </form>
                )}

                <div className="narrator-actions">
                  {view.credential.stored && (
                    <button type="button" className="btn btn-small" onClick={() => void runVerify()} disabled={busy !== null}>
                      {busy === 'verify' ? 'Verificando...' : 'Verificar chave guardada'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-small"
                    onClick={() => setConfirmPanel('use-existing')}
                    disabled={busy !== null || !view.storeSupported || view.credential.source === 'windows-existing'}
                  >
                    Usar a credencial Windows existente
                  </button>
                  {view.credential.stored && (
                    <button type="button" className="btn btn-small btn-ghost" onClick={() => setConfirmPanel('remove')} disabled={busy !== null}>
                      Remover chave
                    </button>
                  )}
                </div>

                {confirmPanel === 'use-existing' && (
                  <div className="narrator-confirm" role="group" aria-label="Confirmar uso da credencial existente">
                    <p>{USE_EXISTING_CONFIRMATION_TEXT}</p>
                    <div className="form-actions">
                      <button type="button" className="btn" onClick={() => setConfirmPanel(null)} disabled={busy !== null}>
                        Cancelar
                      </button>
                      <button type="button" className="btn btn-primary" onClick={() => void runUseExisting()} disabled={busy !== null}>
                        {busy === 'use-existing' ? 'Verificando...' : 'Confirmar uso da credencial existente'}
                      </button>
                    </div>
                  </div>
                )}
                {confirmPanel === 'remove' && (
                  <div className="narrator-confirm" role="group" aria-label="Confirmar remoção da chave">
                    <p>{REMOVE_CONFIRMATION_TEXT}</p>
                    <div className="form-actions">
                      <button type="button" className="btn" onClick={() => setConfirmPanel(null)} disabled={busy !== null}>
                        Cancelar
                      </button>
                      <button type="button" className="btn btn-primary" onClick={() => void runRemove()} disabled={busy !== null}>
                        {busy === 'remove' ? 'Removendo...' : 'Confirmar remoção'}
                      </button>
                    </div>
                  </div>
                )}
              </section>

              <ImageSettingsSection baseId={baseId} />
              {!usingService && (
              <>
              <section className="narrator-section" aria-labelledby={`${baseId}-narration-title`}>
                <h3 id={`${baseId}-narration-title`}>Narração pela Gemini</h3>
                <label className="narrator-checkbox" htmlFor={narrationId}>
                  <input
                    id={narrationId}
                    type="checkbox"
                    checked={narrationChoice !== undefined ? narrationChoice : view.geminiEnabled}
                    disabled={busy !== null || (!view.geminiEnabled && !canEnable)}
                    onChange={(event) => void toggleNarration(event.target.checked)}
                  />
                  <span>Usar a Gemini para narrar as ações do jogador</span>
                </label>
                <p className="hint">
                  {blocker && !view.geminiEnabled
                    ? `Para ligar: ${blocker}`
                    : 'Ligar ou desligar não inicia nenhuma narração. Só as próximas ações enviadas pelo chat usarão a Gemini.'}
                </p>
              </section>

              <section className="narrator-section" aria-labelledby={`${baseId}-test-title`}>
                <h3 id={`${baseId}-test-title`}>Teste de conexão</h3>
                <p className="hint">Confirme o teste apenas quando quiser verificar a chave e o modelo. Ele usa a sua cota.</p>
                <div className="narrator-actions">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setConfirmPanel('test')}
                    disabled={busy !== null || view.model === null || !view.credential.stored}
                  >
                    Testar conexão
                  </button>
                </div>
                {confirmPanel === 'test' && (
                  <div className="narrator-confirm" role="group" aria-label="Confirmar teste de conexão">
                    <p>{TEST_CONFIRMATION_TEXT}</p>
                    <div className="form-actions">
                      <button type="button" className="btn" onClick={() => setConfirmPanel(null)} disabled={busy !== null}>
                        Cancelar
                      </button>
                      <button type="button" className="btn btn-primary" onClick={() => void runTest()} disabled={busy !== null}>
                        {busy === 'test' ? 'Testando...' : 'Confirmar teste'}
                      </button>
                    </div>
                  </div>
                )}
                {testResult && (
                  <p className={`narrator-test-result ${testResult.ok ? 'is-ok' : 'is-error'}`} role="status">
                    {testResult.message}
                  </p>
                )}
                {view.lastTest && !testResult && (
                  <p className="hint">Último teste: {view.lastTest.ok ? 'bem-sucedido' : 'falhou'}.</p>
                )}
              </section>

              </>
              )}

              {feedback && (
                <p className={feedback.tone === 'ok' ? 'narrator-feedback is-ok' : 'form-error'} role={feedback.tone === 'ok' ? 'status' : 'alert'}>
                  {feedback.text}
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
