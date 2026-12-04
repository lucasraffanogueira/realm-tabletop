import { useEffect, useState } from 'react'
import { getNpcCardRevision, listNpcCardRevisions, type NpcCardRevision, type NpcCardRevisionInfo } from '../api/npcCardsApi'
import { formatDateTime } from '../utils/format'
import { NPC_FIELD_LABEL, NPC_TEXT_FIELDS } from '../utils/npcCardState'

interface NpcCardHistoryProps {
  campaignId: string
  cardId: string
  currentVersion: number
  disabled: boolean
  onRestore: (version: number) => void
}

const ORIGIN_LABEL: Record<NpcCardRevisionInfo['origin'], string> = {
  create: 'Criação',
  update: 'Edição',
  restore: 'Restauração',
}

// Histórico de versões: a lista não traz os textos; "Ver" mostra o conteúdo daquela versão como texto puro;
// restaurar cria uma nova versão e não apaga nada do histórico.
export function NpcCardHistory({ campaignId, cardId, currentVersion, disabled, onRestore }: NpcCardHistoryProps) {
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<NpcCardRevisionInfo[] | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [viewing, setViewing] = useState<NpcCardRevision | null>(null)
  const [confirmVersion, setConfirmVersion] = useState<number | null>(null)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    void (async () => {
      const result = await listNpcCardRevisions(campaignId, cardId)
      if (cancelled) return
      if (result.ok) {
        setItems(result.value)
        setMessage(null)
      } else {
        setMessage(result.message)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [open, campaignId, cardId, currentVersion])

  async function view(version: number) {
    const result = await getNpcCardRevision(campaignId, cardId, version)
    if (result.ok) setViewing(result.value)
    else setMessage(result.message)
  }

  return (
    <section className="npc-history" aria-label="Histórico de versões">
      <div className="npc-history-head">
        <button type="button" className="btn btn-small btn-ghost" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? 'Ocultar histórico de versões' : 'Histórico de versões'}
        </button>
        {disabled && open && <span className="hint">Salve ou descarte as alterações para restaurar uma versão.</span>}
      </div>
      {open && (
        <>
          {message && (
            <p className="form-error" role="alert">
              {message}
            </p>
          )}
          {items && items.length === 0 && <p className="hint">Nenhuma versão registrada.</p>}
          {items && items.length > 0 && (
            <ol className="npc-revisions">
              {items.map((item) => (
                <li key={item.id} className={item.version === currentVersion ? 'is-current' : undefined}>
                  <div>
                    <strong>Versão {item.version}</strong>{' '}
                    <span className="hint">
                      {ORIGIN_LABEL[item.origin]} · {formatDateTime(item.createdAt)} · nome “{item.name}”
                    </span>
                    {item.version === currentVersion && <span className="badge"> Atual</span>}
                  </div>
                  <div className="form-actions">
                    <button type="button" className="btn btn-small btn-ghost" onClick={() => void view(item.version)}>
                      Ver
                    </button>
                    {item.version !== currentVersion && (
                      <button
                        type="button"
                        className="btn btn-small btn-ghost"
                        disabled={disabled}
                        onClick={() => setConfirmVersion(item.version)}
                      >
                        Restaurar
                      </button>
                    )}
                  </div>
                  {confirmVersion === item.version && (
                    <div className="cd-conflict" role="group" aria-label={`Confirmar restauração da versão ${item.version}`}>
                      <p>Restaurar cria uma nova versão com este conteúdo. Nada do histórico é apagado. Confirmar?</p>
                      <div className="form-actions">
                        <button type="button" className="btn" onClick={() => setConfirmVersion(null)}>
                          Cancelar
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() => {
                            setConfirmVersion(null)
                            onRestore(item.version)
                          }}
                        >
                          Sim, restaurar como nova versão
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
          {viewing && (
            <section className="npc-revision-view" aria-label={`Conteúdo da versão ${viewing.version}`}>
              <div className="npc-history-head">
                <strong>Versão {viewing.version} (somente leitura)</strong>
                <button type="button" className="btn btn-small btn-ghost" onClick={() => setViewing(null)}>
                  Fechar versão
                </button>
              </div>
              <dl className="npc-revision-fields">
                <div>
                  <dt>Nome</dt>
                  <dd>{viewing.name}</dd>
                </div>
                <div>
                  <dt>Cor</dt>
                  <dd>{viewing.color}</dd>
                </div>
                <div>
                  <dt>Etiquetas</dt>
                  <dd>{viewing.tags.length > 0 ? viewing.tags.join(', ') : 'Nenhuma'}</dd>
                </div>
                {NPC_TEXT_FIELDS.map((key) => (
                  <div key={key}>
                    <dt>{NPC_FIELD_LABEL[key]}</dt>
                    <dd className="npc-revision-text">{viewing[key] || 'Não preenchido.'}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
        </>
      )}
    </section>
  )
}
