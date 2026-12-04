import { useState, type FormEvent } from 'react'
import {
  loadServiceModels,
  removeServiceApiKey,
  saveServiceApiKey,
  testServiceConnection,
  updateNarratorSettings,
  type CompatibleView,
  type ModelCatalogView,
  type NarratorSettingsView,
  type SettingsApiResult,
  type TestConnectionView,
} from '../api/narratorSettingsApi'

type Confirm = null | 'models' | 'remove' | 'test'

// Executa uma operação com o diálogo ocupado e mostra o erro do servidor quando falhar.
export type RunSettings = <T>(work: () => Promise<SettingsApiResult<T>>, onOk: (value: T) => void) => Promise<void>

interface Props {
  baseId: string
  view: NarratorSettingsView
  disabled: boolean
  run: RunSettings
  // message null = só atualiza o estado, sem aviso.
  onView: (view: NarratorSettingsView, message: string | null) => void
}

const EMPTY: CompatibleView = { service: null, baseUrl: null, model: null, enabled: false, keyStored: false, keyRequired: false, lastTest: null }

function isLocalService(service: string | null): boolean {
  return service === 'ollama' || service === 'lmstudio'
}

// Seções de um serviço no formato OpenAI (OpenAI, DeepSeek, OpenRouter, Groq, Mistral, Qwen, Ollama, LM Studio, outro).
export function NarratorServiceSections({ baseId, view, disabled, run, onView }: Props) {
  const current = view.compatible ?? EMPTY
  const services = view.services ?? []
  // null = o usuário não está editando: o campo mostra o valor salvo.
  const [addressDraft, setAddressDraft] = useState<string | null>(null)
  const [modelDraft, setModelDraft] = useState<string | null>(null)
  const [keyDraft, setKeyDraft] = useState('')
  const [replace, setReplace] = useState(false)
  const [confirm, setConfirm] = useState<Confirm>(null)
  const [catalog, setCatalog] = useState<ModelCatalogView | null>(null)
  const [filter, setFilter] = useState('')
  const [testResult, setTestResult] = useState<TestConnectionView | null>(null)

  const address = addressDraft ?? current.baseUrl ?? ''
  const model = modelDraft ?? current.model ?? ''
  const addressSaved = current.baseUrl !== null && address.trim() === current.baseUrl
  const keyOk = !current.keyRequired || current.keyStored
  const complete = current.baseUrl !== null && current.model !== null && keyOk

  function changeService(service: string) {
    if (service === '') return
    void run(
      () => updateNarratorSettings({ compatible: { service } }),
      (next) => {
        setAddressDraft(null)
        setModelDraft(null)
        setKeyDraft('')
        setReplace(false)
        setConfirm(null)
        setCatalog(null)
        setTestResult(null)
        onView(next, 'Serviço escolhido. A narração fica desligada até você ligar.')
      },
    )
  }

  function saveAddress(event: FormEvent) {
    event.preventDefault()
    void run(
      () => updateNarratorSettings({ compatible: { baseUrl: address.trim() } }),
      (next) => {
        setAddressDraft(null)
        setCatalog(null)
        setTestResult(null)
        onView(next, 'Endereço salvo.')
      },
    )
  }

  function saveKey(event: FormEvent) {
    event.preventDefault()
    const baseUrl = current.baseUrl
    if (baseUrl === null || keyDraft.trim().length === 0) return
    void run(
      () => saveServiceApiKey(keyDraft.trim(), baseUrl, replace),
      (next) => {
        setKeyDraft('')
        setReplace(false)
        onView(next, 'Chave salva no Gerenciador de Credenciais do Windows. Ela não será exibida novamente.')
      },
    )
  }

  function saveModel(event: FormEvent) {
    event.preventDefault()
    void run(
      () => updateNarratorSettings({ compatible: { model: model.trim() === '' ? null : model.trim() } }),
      (next) => {
        setModelDraft(null)
        setTestResult(null)
        onView(next, 'Modelo salvo. Ele não é testado até você confirmar o teste de conexão.')
      },
    )
  }

  function toggle(enabled: boolean) {
    void run(
      () => updateNarratorSettings({ compatible: { enabled } }),
      (next) => onView(next, enabled ? 'Narração ligada. Só as próximas ações enviadas pelo chat usarão este serviço.' : 'Narração desligada.'),
    )
  }

  function removeKey() {
    void run(removeServiceApiKey, (next) => {
      setConfirm(null)
      onView(next, 'Chave removida deste endereço.')
    })
  }

  function loadModels() {
    void run(loadServiceModels, (next) => {
      setConfirm(null)
      setCatalog(next)
    })
  }

  function test() {
    setTestResult(null)
    void run(testServiceConnection, (result) => {
      setConfirm(null)
      setTestResult(result)
      onView(result.settings, null)
    })
  }

  const shownModels = (catalog?.models ?? []).filter((item) => {
    const query = filter.trim().toLowerCase()
    return query.length === 0 || item.id.toLowerCase().includes(query) || item.displayName.toLowerCase().includes(query)
  })

  const confirmPanel = (name: Exclude<Confirm, null>, label: string, text: string, action: string, onConfirm: () => void) =>
    confirm === name && (
      <div className="narrator-confirm" role="group" aria-label={label}>
        <p>{text}</p>
        <div className="form-actions">
          <button type="button" className="btn" onClick={() => setConfirm(null)} disabled={disabled}>
            Cancelar
          </button>
          <button type="button" className="btn btn-primary" onClick={onConfirm} disabled={disabled}>
            {action}
          </button>
        </div>
      </div>
    )

  return (
    <>
      <section className="narrator-section" aria-labelledby={`${baseId}-service-title`}>
        <h3 id={`${baseId}-service-title`}>Serviço</h3>
        <div className="field">
          <label htmlFor={`${baseId}-service`}>Qual serviço</label>
          <select id={`${baseId}-service`} value={current.service ?? ''} disabled={disabled} onChange={(event) => changeService(event.target.value)}>
            <option value="" disabled>
              Escolha o serviço
            </option>
            {services.map((service) => (
              <option key={service.id} value={service.id}>
                {service.label}
              </option>
            ))}
          </select>
        </div>
        {current.service !== null && (
          <form onSubmit={saveAddress} noValidate>
            <div className="field">
              <label htmlFor={`${baseId}-address`}>Endereço do serviço</label>
              <input
                id={`${baseId}-address`}
                type="url"
                value={address}
                onChange={(event) => setAddressDraft(event.target.value)}
                placeholder="https://api.exemplo.com/v1"
                disabled={disabled}
                autoComplete="off"
                spellCheck={false}
              />
            </div>
            <div className="form-actions">
              <button type="submit" className="btn" disabled={disabled || address.trim() === '' || addressSaved}>
                Salvar endereço
              </button>
            </div>
          </form>
        )}
        <p className="hint">
          As regras, os guias, o histórico e as fichas da campanha são enviados a este serviço, na narração e nas tarefas automáticas (memória,
          cenas, resumo, assistentes). Campanhas grandes precisam de um modelo com contexto grande; se o texto não couber, a rodada falha com aviso.
        </p>
        {isLocalService(current.service) && (
          <p className="hint">
            O servidor precisa estar ligado no seu computador. Aumente o tamanho do contexto do modelo (no Ollama, OLLAMA_CONTEXT_LENGTH): o padrão
            costuma ser pequeno e o excesso é cortado sem aviso.
          </p>
        )}
      </section>

      {current.baseUrl !== null && (
        <section className="narrator-section" aria-labelledby={`${baseId}-service-key-title`}>
          <h3 id={`${baseId}-service-key-title`}>Chave do serviço</h3>
          <p className="hint">
            {current.keyStored
              ? 'Há uma chave guardada para este endereço, no Gerenciador de Credenciais do Windows. Ela nunca é exibida.'
              : current.keyRequired
                ? 'Nenhuma chave conectada para este endereço.'
                : 'Servidor no seu computador: a chave é opcional.'}
          </p>
          <form onSubmit={saveKey} noValidate>
            <div className="field">
              <label htmlFor={`${baseId}-service-key`}>Colar a chave deste serviço</label>
              <input
                id={`${baseId}-service-key`}
                type="password"
                value={keyDraft}
                onChange={(event) => setKeyDraft(event.target.value)}
                disabled={disabled}
                autoComplete="new-password"
                spellCheck={false}
              />
              <div className="field-meta">
                <span>A chave só é usada com o endereço salvo acima.</span>
              </div>
            </div>
            {current.keyStored && (
              <label className="narrator-checkbox" htmlFor={`${baseId}-service-replace`}>
                <input
                  id={`${baseId}-service-replace`}
                  type="checkbox"
                  checked={replace}
                  onChange={(event) => setReplace(event.target.checked)}
                  disabled={disabled}
                />
                <span>Confirmo a substituição da chave deste endereço</span>
              </label>
            )}
            <div className="form-actions">
              <button
                type="submit"
                className="btn btn-primary"
                disabled={disabled || !view.storeSupported || !addressSaved || keyDraft.trim() === '' || (current.keyStored && !replace)}
              >
                Salvar chave do serviço
              </button>
              {current.keyStored && (
                <button type="button" className="btn btn-small btn-ghost" onClick={() => setConfirm('remove')} disabled={disabled}>
                  Remover chave do serviço
                </button>
              )}
            </div>
          </form>
          {confirmPanel(
            'remove',
            'Confirmar remoção da chave do serviço',
            'Remove a chave guardada para este endereço. As outras chaves não são alteradas.',
            'Confirmar remoção',
            removeKey,
          )}
        </section>
      )}

      {current.baseUrl !== null && (
        <section className="narrator-section" aria-labelledby={`${baseId}-service-model-title`}>
          <h3 id={`${baseId}-service-model-title`}>Modelo do serviço</h3>
          <div className="model-catalog">
            <div className="form-actions">
              <button type="button" className="btn" onClick={() => setConfirm('models')} disabled={disabled || !keyOk}>
                {catalog ? 'Atualizar lista de modelos' : 'Carregar modelos disponíveis'}
              </button>
            </div>
            {confirmPanel(
              'models',
              'Confirmar carregamento da lista de modelos',
              `Faz uma requisição de listagem a ${current.baseUrl}. Nenhum texto é gerado e o modelo salvo não muda até você escolher e salvar.`,
              'Confirmar e carregar',
              loadModels,
            )}
            {catalog && catalog.models.length > 0 && (
              <>
                <label className="sr-only" htmlFor={`${baseId}-service-filter`}>
                  Filtrar modelos
                </label>
                <input
                  id={`${baseId}-service-filter`}
                  type="search"
                  className="model-filter"
                  placeholder="Filtrar por nome"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                />
                <ul className="model-list" role="listbox" aria-label="Modelos disponíveis">
                  {shownModels.map((item) => (
                    <li key={item.id} role="option" aria-selected={model === item.id}>
                      <button
                        type="button"
                        className={`model-option${model === item.id ? ' is-selected' : ''}`}
                        onClick={() => setModelDraft(item.id)}
                        disabled={disabled}
                      >
                        <span className="model-name">{item.displayName}</span>
                        <code>{item.id}</code>
                        <span className="model-meta">
                          {item.inputTokenLimit === null ? 'contexto não informado' : `contexto ${Math.round(item.inputTokenLimit / 1000)}k`}
                          {current.model === item.id ? ' · salvo' : ''}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {catalog && catalog.models.length === 0 && <p className="hint">O serviço não informou nenhum modelo.</p>}
          </div>
          <form onSubmit={saveModel} noValidate>
            <div className="field">
              <label htmlFor={`${baseId}-service-model`}>Identificador do modelo</label>
              <input
                id={`${baseId}-service-model`}
                type="text"
                value={model}
                onChange={(event) => setModelDraft(event.target.value)}
                disabled={disabled}
                autoComplete="off"
                spellCheck={false}
              />
              <div className="field-meta">
                <span>Escolha na lista ou digite o nome exato que o serviço usa. O aplicativo não escolhe um modelo por você.</span>
              </div>
            </div>
            <div className="form-actions">
              <button type="submit" className="btn" disabled={disabled}>
                Salvar modelo
              </button>
            </div>
          </form>
        </section>
      )}

      <section className="narrator-section" aria-labelledby={`${baseId}-service-narration-title`}>
        <h3 id={`${baseId}-service-narration-title`}>Narração por este serviço</h3>
        <label className="narrator-checkbox" htmlFor={`${baseId}-service-enabled`}>
          <input
            id={`${baseId}-service-enabled`}
            type="checkbox"
            checked={current.enabled}
            disabled={disabled || (!current.enabled && !complete)}
            onChange={(event) => toggle(event.target.checked)}
          />
          <span>Usar este serviço para narrar as ações do jogador</span>
        </label>
        <p className="hint">
          {complete ? 'Ligar ou desligar não inicia nenhuma narração.' : 'Para ligar: escolha o serviço, conecte a chave e salve o modelo.'}
        </p>
      </section>

      <section className="narrator-section" aria-labelledby={`${baseId}-service-test-title`}>
        <h3 id={`${baseId}-service-test-title`}>Teste de conexão</h3>
        <p className="hint">Confirme o teste apenas quando quiser verificar a chave e o modelo. Ele usa a sua cota.</p>
        <div className="narrator-actions">
          <button type="button" className="btn" onClick={() => setConfirm('test')} disabled={disabled || !complete}>
            Testar conexão
          </button>
        </div>
        {confirmPanel(
          'test',
          'Confirmar teste de conexão',
          `Esta ação fará uma requisição real a ${current.baseUrl}. Ela pode consumir cota ou gerar custo. Será enviada uma mensagem neutra, sem dados de campanha, somente uma vez. Nenhuma nova tentativa será feita automaticamente.`,
          'Confirmar teste',
          test,
        )}
        {testResult && (
          <p className={`narrator-test-result ${testResult.ok ? 'is-ok' : 'is-error'}`} role="status">
            {testResult.message}
          </p>
        )}
        {current.lastTest && !testResult && <p className="hint">Último teste: {current.lastTest.ok ? 'bem-sucedido' : 'falhou'}.</p>}
      </section>
    </>
  )
}
