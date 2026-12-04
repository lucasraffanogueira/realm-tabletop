import { useEffect, useId, useRef, useState, type RefObject } from 'react'
import {
  fetchMemoryPreferences,
  fetchMemoryStatus,
  namesFromText,
  saveMemoryPreference,
  type MemoryPreferences,
  type MemoryStatus,
  type SavePreferenceInput,
} from '../api/memoryApi'
import { useModal } from '../hooks/useModal'

interface MemoryPreferencesDialogProps {
  // Campanha real selecionada (ou null). A aba "Esta campanha" só existe quando há uma.
  campaign: { id: string; name: string } | null
  onClose: () => void
  returnFocusRef: RefObject<HTMLElement | null>
}

type Scope = 'global' | 'campaign'

const AUTO_UPDATE_STATUS_LABEL: Record<string, string> = {
  applied: 'aplicada',
  conflicts: 'só conflitos (nada gravado)',
  no_changes: 'nada a alterar',
  failed: 'falhou (será tentada de novo)',
  disabled: 'desligada',
}

// Preferências de memória (COMANDO 079). Preferência vazia mantém o padrão ligado. Nada aqui desliga a obrigação do
// protocolo sem escolha explícita. Nomenclaturas são sempre por campanha.
export function MemoryPreferencesDialog({ campaign, onClose, returnFocusRef }: MemoryPreferencesDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const baseId = useId()
  const [scope, setScope] = useState<Scope>('global')
  const [preferences, setPreferences] = useState<MemoryPreferences | null>(null)
  const [status, setStatus] = useState<MemoryStatus | null>(null)
  const [draftInherit, setDraftInherit] = useState(true)
  // Auto-Summary
  const [draftEnabled, setDraftEnabled] = useState(true)
  const [draftStyle, setDraftStyle] = useState('')
  // Auto-Update
  const [updateEnabled, setUpdateEnabled] = useState(true)
  const [updateFocus, setUpdateFocus] = useState('')
  // Nomenclaturas (texto das listas: uma por linha)
  const [nameEnabled, setNameEnabled] = useState(true)
  const [nameCultural, setNameCultural] = useState('')
  const [nameBanned, setNameBanned] = useState('')
  const [nameCanonical, setNameCanonical] = useState('')
  const [busy, setBusy] = useState<null | 'summary' | 'update' | 'names'>(null)
  const [message, setMessage] = useState<{ section: string; tone: 'ok' | 'error'; text: string } | null>(null)
  const { onDialogKeyDown } = useModal({ dialogRef, returnFocusRef, onClose, closeDisabled: busy !== null })

  useEffect(() => {
    let active = true
    void (async () => {
      const result = await fetchMemoryPreferences()
      if (!active) return
      if (result.ok) setPreferences(result.value)
      else setMessage({ section: 'global', tone: 'error', text: result.message })
    })()
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    if (campaign === null) return
    let active = true
    void (async () => {
      const result = await fetchMemoryStatus(campaign.id)
      if (active && result.ok) setStatus(result.value)
    })()
    return () => {
      active = false
    }
  }, [campaign])

  // Carrega os rascunhos do escopo escolhido a partir das preferências salvas.
  useEffect(() => {
    if (preferences === null) return
    const own = scope === 'campaign' && campaign !== null ? preferences.campaigns[campaign.id] : undefined
    setDraftInherit(scope === 'global' ? true : own === undefined ? true : own.inherit)
    const summary = own?.autoSummary ?? preferences.global.autoSummary
    setDraftEnabled(summary.enabled)
    setDraftStyle(summary.stylePreference)
    const update = own?.autoUpdate ?? preferences.global.autoUpdate
    setUpdateEnabled(update.enabled)
    setUpdateFocus(update.focus)
    const names = own?.nomenclature
    setNameEnabled(names?.enabled ?? true)
    setNameCultural(names?.cultural ?? '')
    setNameBanned((names?.bannedNames ?? []).join('\n'))
    setNameCanonical((names?.canonicalNames ?? []).join('\n'))
  }, [preferences, scope, campaign])

  const ownId = campaign?.id ?? ''
  const own = preferences !== null && campaign !== null ? preferences.campaigns[ownId] : undefined
  const savedSummary = preferences === null ? null : scope === 'global' ? preferences.global.autoSummary : (own?.autoSummary ?? preferences.global.autoSummary)
  const savedUpdate = preferences === null ? null : scope === 'global' ? preferences.global.autoUpdate : (own?.autoUpdate ?? preferences.global.autoUpdate)
  const savedNames = own?.nomenclature ?? null
  const inheritChanged = scope === 'campaign' && draftInherit !== (own?.inherit ?? true)
  const summaryDirty = savedSummary !== null && (draftEnabled !== savedSummary.enabled || draftStyle !== savedSummary.stylePreference || inheritChanged)
  const updateDirty = savedUpdate !== null && (updateEnabled !== savedUpdate.enabled || updateFocus !== savedUpdate.focus || inheritChanged)
  const namesDirty = preferences !== null && (nameEnabled !== (savedNames?.enabled ?? true) || nameCultural !== (savedNames?.cultural ?? '') || nameBanned !== (savedNames?.bannedNames ?? []).join('\n') || nameCanonical !== (savedNames?.canonicalNames ?? []).join('\n'))
  const bannedList = namesFromText(nameBanned)
  const canonicalList = namesFromText(nameCanonical)
  const campaignScope = scope === 'campaign' && campaign !== null

  async function save(section: 'summary' | 'update' | 'names') {
    setBusy(section)
    setMessage(null)
    let payload: SavePreferenceInput
    if (section === 'summary') {
      payload =
        scope === 'global'
          ? { scope: 'global', enabled: draftEnabled, stylePreference: draftStyle }
          : { scope: 'campaign', campaignId: campaign?.id, inherit: draftInherit, enabled: draftEnabled, stylePreference: draftStyle }
    } else if (section === 'update') {
      payload =
        scope === 'global'
          ? { section: 'autoUpdate', scope: 'global', enabled: updateEnabled, focus: updateFocus }
          : { section: 'autoUpdate', scope: 'campaign', campaignId: campaign?.id, inherit: draftInherit, enabled: updateEnabled, focus: updateFocus }
    } else {
      payload = { section: 'nomenclature', scope: 'campaign', campaignId: campaign?.id ?? '', enabled: nameEnabled, cultural: nameCultural.trim(), bannedNames: bannedList, canonicalNames: canonicalList }
    }
    const result = await saveMemoryPreference(payload)
    setBusy(null)
    if (result.ok) {
      setPreferences(result.value)
      setMessage({ section, tone: 'ok', text: 'Preferência salva.' })
    } else {
      setMessage({ section, tone: 'error', text: result.message })
    }
  }

  const feedback = (section: string) =>
    message && message.section === section ? (
      <p className={message.tone === 'ok' ? 'narrator-feedback is-ok' : 'form-error'} role={message.tone === 'ok' ? 'status' : 'alert'}>
        {message.text}
      </p>
    ) : null

  return (
    <div className="modal-backdrop">
      <div ref={dialogRef} className="form-dialog narrator-settings memory-preferences" role="dialog" aria-modal="true" aria-labelledby={`${baseId}-title`} tabIndex={-1} onKeyDown={onDialogKeyDown}>
        <header className="notes-header">
          <div>
            <h2 id={`${baseId}-title`} className="notes-title">
              Preferências
            </h2>
            <p className="notes-campaign">Personalizam o resumo, a atualização da ficha e os nomes. Nada aqui desliga o que o protocolo exige sem que você escolha.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} disabled={busy !== null} aria-label="Fechar preferências">
            ×
          </button>
        </header>

        <div className="form-body narrator-settings-body">
          <div className="memory-scope" role="tablist" aria-label="Escopo das preferências">
            <button type="button" role="tab" aria-selected={scope === 'global'} className={`btn btn-small${scope === 'global' ? ' btn-primary' : ''}`} onClick={() => setScope('global')}>
              Global
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'campaign'}
              className={`btn btn-small${scope === 'campaign' ? ' btn-primary' : ''}`}
              onClick={() => setScope('campaign')}
              disabled={campaign === null}
              title={campaign === null ? 'Escolha uma campanha real para ajustar preferências dela.' : undefined}
            >
              Esta campanha
            </button>
          </div>
          {campaignScope && (
            <label className="narrator-radio">
              <input type="checkbox" checked={draftInherit} onChange={(event) => setDraftInherit(event.target.checked)} disabled={busy !== null || preferences === null} />
              <span>Usar as preferências globais de Auto-Summary e Auto-Update nesta campanha</span>
            </label>
          )}

          <section className="narrator-section" aria-labelledby={`${baseId}-auto-summary`}>
            <h3 id={`${baseId}-auto-summary`}>Auto-Summary</h3>
            <p className="hint">
              O resumo é atualizado sozinho a cada 15 mensagens do jogador salvas, mesmo sem preferências preenchidas. Pode consumir chamadas ao modelo configurado.
            </p>
            {status !== null && campaign !== null && (
              <p className="hint" role="status">
                {status.playerMessages} mensagem(ns) do jogador. Próxima atualização na mensagem {status.nextCheckpoint}.{' '}
                {status.pending ? 'Há uma atualização pendente.' : 'Resumo em dia.'} Versão atual: {status.summaryVersion || 'nenhuma'}.
              </p>
            )}
            {preferences === null && <p className="hint">Carregando preferências...</p>}
            <label className="narrator-radio">
              <input id={`${baseId}-enabled`} type="checkbox" checked={draftEnabled} onChange={(event) => setDraftEnabled(event.target.checked)} disabled={busy !== null || preferences === null} />
              <span>Atualização automática do resumo ligada</span>
            </label>
            <div className="field">
              <label htmlFor={`${baseId}-style`}>Estilo do resumo (opcional)</label>
              <textarea id={`${baseId}-style`} rows={4} value={draftStyle} onChange={(event) => setDraftStyle(event.target.value)} disabled={busy !== null || preferences === null} />
              <div className="field-meta">
                <span>
                  {draftStyle.length} caracteres (sem limite). Ex.: “foque nas relações entre facções”. Não altera as regras nem o cânone.
                </span>
              </div>
            </div>
            <div className="form-actions">
              <button type="button" className="btn btn-primary" onClick={() => void save('summary')} disabled={busy !== null || !summaryDirty || preferences === null}>
                {preferences === null ? 'Carregando...' : busy === 'summary' ? 'Salvando...' : summaryDirty ? 'Salvar alterações' : 'Nada a salvar'}
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => setDraftStyle('')} disabled={busy !== null || draftStyle.length === 0}>
                Limpar estilo
              </button>
            </div>
            {feedback('summary')}
          </section>

          <section className="narrator-section" aria-labelledby={`${baseId}-auto-update`}>
            <h3 id={`${baseId}-auto-update`}>Auto-Update da ficha</h3>
            <p className="hint">
              Depois de cada rodada, atualiza PV, dinheiro, inventário, habilidades, magias, progressão, relações e outros estados que a narração confirma. Valores que você editou à mão não são sobrescritos: viram conflito visível no registro.
              Sem nenhum texto, a atualização continua ligada.
            </p>
            {status !== null && campaign !== null && (
              <p className="hint" role="status">
                {status.lastAutoUpdate
                  ? `Última atualização: ${AUTO_UPDATE_STATUS_LABEL[status.lastAutoUpdate.status] ?? status.lastAutoUpdate.status}. ${status.lastAutoUpdate.changes} alteração(ões), ${status.lastAutoUpdate.conflicts} conflito(s).`
                  : 'Nenhuma atualização automática registrada ainda.'}
                {!status.autoUpdateAvailable && ' O modelo não está configurado: a atualização só roda com um modelo disponível.'}
              </p>
            )}
            <label className="narrator-radio">
              <input type="checkbox" checked={updateEnabled} onChange={(event) => setUpdateEnabled(event.target.checked)} disabled={busy !== null || preferences === null} />
              <span>Atualização automática da ficha ligada</span>
            </label>
            <div className="field">
              <label htmlFor={`${baseId}-focus`}>Áreas de atenção (opcional)</label>
              <textarea id={`${baseId}-focus`} rows={3} value={updateFocus} onChange={(event) => setUpdateFocus(event.target.value)} disabled={busy !== null || preferences === null} />
              <div className="field-meta">
                <span>
                  {updateFocus.length} caracteres (sem limite). Ex.: “dinheiro e inventário”. Orienta a leitura; não cria campos.
                </span>
              </div>
            </div>
            <div className="form-actions">
              <button type="button" className="btn btn-primary" onClick={() => void save('update')} disabled={busy !== null || !updateDirty || preferences === null}>
                {busy === 'update' ? 'Salvando...' : updateDirty ? 'Salvar Auto-Update' : 'Nada a salvar (Auto-Update)'}
              </button>
            </div>
            {feedback('update')}
          </section>

          <section className="narrator-section" aria-labelledby={`${baseId}-names`}>
            <h3 id={`${baseId}-names`}>Nomenclaturas do mundo</h3>
            {!campaignScope ? (
              <p className="hint">As nomenclaturas são configuradas por campanha. Escolha “Esta campanha” para editá-las.</p>
            ) : (
              <>
                <p className="hint">
                  Orientam a criação de novos NPCs, locais e instituições. Nomes canônicos são preservados e nunca são renomeados. Nomes proibidos não entram em criações novas; se aparecerem na narração, ficam registrados.
                </p>
                <label className="narrator-radio">
                  <input type="checkbox" checked={nameEnabled} onChange={(event) => setNameEnabled(event.target.checked)} disabled={busy !== null || preferences === null} />
                  <span>Nomenclaturas ligadas nesta campanha</span>
                </label>
                <div className="field">
                  <label htmlFor={`${baseId}-culture`}>Regras culturais e fonéticas (opcional)</label>
                  <textarea id={`${baseId}-culture`} rows={3} value={nameCultural} onChange={(event) => setNameCultural(event.target.value)} disabled={busy !== null || preferences === null} />
                  <div className="field-meta">
                    <span>
                      {nameCultural.length} caracteres. Ex.: “nomes curtos; sufixo -ach para povos do norte”.
                    </span>
                  </div>
                </div>
                <div className="field">
                  <label htmlFor={`${baseId}-banned`}>Nomes proibidos (um por linha)</label>
                  <textarea id={`${baseId}-banned`} rows={3} value={nameBanned} onChange={(event) => setNameBanned(event.target.value)} disabled={busy !== null || preferences === null} />
                  <div className="field-meta">
                    <span>{bannedList.length} nome(s).</span>
                  </div>
                </div>
                <div className="field">
                  <label htmlFor={`${baseId}-canonical`}>Nomes canônicos preservados (um por linha)</label>
                  <textarea id={`${baseId}-canonical`} rows={3} value={nameCanonical} onChange={(event) => setNameCanonical(event.target.value)} disabled={busy !== null || preferences === null} />
                  <div className="field-meta">
                    <span>{canonicalList.length} nome(s).</span>
                  </div>
                </div>
                <div className="form-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void save('names')}
                    disabled={busy !== null || !namesDirty || preferences === null}
                  >
                    {busy === 'names' ? 'Salvando...' : namesDirty ? 'Salvar nomenclaturas' : 'Nada a salvar (nomenclaturas)'}
                  </button>
                </div>
                {feedback('names')}
              </>
            )}
          </section>

          <section className="narrator-section" aria-labelledby={`${baseId}-pending`}>
            <h3 id={`${baseId}-pending`}>Em desenvolvimento</h3>
            <p className="hint">Temas maduros e limites narrativos: pendente, aguarda revisão do provedor. Nada é configurado para eles.</p>
          </section>

          {feedback('global')}
        </div>
      </div>
    </div>
  )
}
