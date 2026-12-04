import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { NarrativeKind, NarrativeMessage, NarrativeRole } from '../api/narrativeApi'
import type { PortraitSlot } from '../api/portraitsApi'
import { useNarrativeChat } from '../hooks/useNarrativeChat'
import { useNarratorTurns } from '../hooks/useNarratorTurns'
import { useNpcNameColors } from '../hooks/useNpcNameColors'
import { activeReplyFor, KIND_LABEL } from '../utils/narrativeChat'
import { actionBlockReason, isNarratorReady } from '../utils/narratorTurnState'
import { splitHudLine } from '../utils/narrativeLayout'
import { formatDateTime } from '../utils/format'
import { Avatar } from './Avatar'
import { PhotoPlayer } from './PhotoPlayer'
import { RichText } from './RichText'
import { NarratorTurnBanner } from './NarratorTurnBanner'
import { LocationSuggestionsBar } from './LocationSuggestions'
import { SnapshotButton, useSnapshotIndex } from './SnapshotButton'

interface NarrativeChatProps {
  campaignId: string
  campaignName: string
  // Abre o painel do Tabletop (usado pelas sugestões de local para gerar ou importar a imagem do cenário).
  onOpenTabletop?: () => void
}

const KIND_OPTIONS: NarrativeKind[] = ['action', 'dialogue', 'narration', 'roll', 'note']
// Distância do fim (em pixels) dentro da qual a rolagem continua acompanhando as novas mensagens.
const STICK_THRESHOLD = 160
// Altura máxima do campo de texto antes de rolar por dentro (o histórico nunca fica escondido pelo campo).
const COMPOSER_MAX_HEIGHT = 240

function authorLabel(message: NarrativeMessage): string {
  if (message.authorName) return message.authorName
  return message.role === 'gm' ? 'Mestre' : 'Jogador'
}

// Tempo real decorrido desde o início da espera (não é animação de digitação: só mostra quanto tempo passou).
function useElapsedSeconds(since: number | null): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (since === null) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [since])
  return since === null ? 0 : Math.max(0, Math.floor((now - since) / 1000))
}

export function NarrativeChat({ campaignId, campaignName, onOpenTabletop }: NarrativeChatProps) {
  const chat = useNarrativeChat(campaignId)
  const { state } = chat
  // Cor de cada NPC (ficha) para as falas da narração.
  const npcColors = useNpcNameColors(campaignId)
  // Ciclo narrativo (COMANDO 076): quando uma rodada muda, atualiza o histórico SEM escondê-lo (COMANDO 078: antes a
  // lista voltava a "carregando", sumia e a rolagem pulava para o topo) e a contagem de rodadas.
  const narrator = useNarratorTurns(campaignId, () => {
    chat.refreshLatest()
    chat.refreshRounds()
  })
  const narratorReady = isNarratorReady(narrator.state.status)
  const actionTurnMode = state.draft.role === 'player' && state.draft.kind === 'action'
  const actionBlock = actionTurnMode ? actionBlockReason(narrator.state.status) : null
  const scrollRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLOListElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const stickRef = useRef(true)
  const [showJump, setShowJump] = useState(false)
  const anchorRef = useRef<{ height: number; top: number } | null>(null)
  const draftTextRef = useRef(state.draft.text)
  useLayoutEffect(() => {
    draftTextRef.current = state.draft.text
  })
  const forceBottomRef = useRef(false)
  const [portraitVersions, setPortraitVersions] = useState<Record<PortraitSlot, number>>({ player: 1, narrator: 1 })
  // Rodada e snapshot de cada resposta do mestre (botão "Snapshot" no fim da narração).
  const snapshots = useSnapshotIndex(campaignId, state.messages.length)
  // Registro manual (outros tipos, narrador de teste, nome do autor): fora do caminho do jogador no dia a dia.
  const [manualOpenChoice, setManualOpenChoice] = useState(false)
  const manualOpen = manualOpenChoice || state.draft.role === 'gm' || state.draft.kind !== 'action'
  const elapsed = useElapsedSeconds(narrator.state.waitingSince)

  const sending = state.send.status === 'sending'
  const locked = sending || state.send.status === 'uncertain' || state.send.status === 'verifying'
  const readOnlyComposer = state.load !== 'ready' || locked
  const isGmDraft = state.draft.role === 'gm'
  const replyTarget = state.draft.replyTo
  const waiting = narrator.state.busy

  // Rolagem (COMANDO 078):
  // - ao carregar mensagens antigas, mantém a posição de leitura (âncora);
  // - ao enviar, ou estando perto do fim, acompanha o fim;
  // - lendo o histórico mais acima, nada rouba a rolagem; aparece "Ir para as mensagens mais recentes".
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (anchorRef.current) {
      el.scrollTop = el.scrollHeight - anchorRef.current.height + anchorRef.current.top
      anchorRef.current = null
      return
    }
    if (forceBottomRef.current || stickRef.current) {
      el.scrollTop = el.scrollHeight
      forceBottomRef.current = false
      stickRef.current = true
    }
  }, [state.messages, state.load, waiting, narrator.state.streamText])

  // Conteúdo que muda de altura depois de desenhado (imagens, fontes, largura da janela, zoom): mantém o fim visível
  // somente para quem está acompanhando o fim.
  useEffect(() => {
    const el = scrollRef.current
    const list = listRef.current
    if (!el || !list || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (stickRef.current) el.scrollTop = el.scrollHeight
    })
    observer.observe(list)
    observer.observe(el)
    return () => observer.disconnect()
  }, [state.load])

  // O campo cresce com o texto até um limite; depois rola por dentro.
  useLayoutEffect(() => {
    const area = textareaRef.current
    if (!area) return
    area.style.height = 'auto'
    area.style.height = `${Math.min(area.scrollHeight, COMPOSER_MAX_HEIGHT)}px`
  }, [state.draft.text])

  function handleScroll() {
    const el = scrollRef.current
    if (!el) return
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD
    // O botão de voltar ao fim aparece sempre que o jogador está lendo acima do fim (estado vindo do evento de rolagem).
    setShowJump(!stickRef.current)
  }

  function jumpToLatest() {
    const el = scrollRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
    stickRef.current = true
    setShowJump(false)
  }

  function loadOlderKeepingPosition() {
    const el = scrollRef.current
    if (el) anchorRef.current = { height: el.scrollHeight, top: el.scrollTop }
    chat.loadOlder()
  }

  // Depois que o servidor aceitou um texto, limpa o campo, mas só se ele ainda for esse texto.
  function clearDraftIfStill(sentText: string) {
    if (draftTextRef.current === sentText) chat.updateDraft({ text: '' })
  }

  function handleSend() {
    forceBottomRef.current = true
    stickRef.current = true
    if (actionTurnMode) {
      if (!narratorReady) return
      const text = state.draft.text
      void narrator.actions.send(text).then((accepted) => {
        if (accepted) clearDraftIfStill(text)
      })
      return
    }
    chat.send()
  }

  function handleComposerKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    // COMANDO 079: Ctrl+Enter envia uma vez. Não envia durante a composição de IME (acentos, teclados asiáticos) nem
    // em autorepetição da tecla; Enter sozinho continua quebrando a linha.
    if (event.nativeEvent.isComposing || event.repeat) return
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      if (chat.canSend) handleSend()
    }
  }

  function scrollToMessage(id: string) {
    document.getElementById(`narrative-msg-${id}`)?.scrollIntoView({ block: 'center' })
  }

  const messages = state.messages
  const sendDisabled = !chat.canSend || (actionTurnMode && (waiting || !narratorReady))

  return (
    <section className="narrative-chat" aria-label={`Histórico narrativo de ${campaignName}`}>
      <div className="narrative-toolbar">
        <div className="narrative-stats" aria-live="polite">
          {state.load === 'ready' && (
            <>
              <span>{messages.length} mensagens carregadas</span>
              <span>
                {state.rounds.status === 'ready' && state.rounds.completed !== null
                  ? state.rounds.completed === 1
                    ? `1 rodada completa`
                    : `${state.rounds.completed} rodadas completas`
                  : state.rounds.status === 'error'
                    ? 'Rodadas indisponíveis'
                    : 'Contando rodadas...'}
              </span>
            </>
          )}
        </div>
        <div className="narrative-tools">
          {state.load === 'ready' && (
            <button type="button" className="btn btn-small btn-ghost" onClick={chat.loadNewer} disabled={state.newer.status === 'loading'}>
              {state.newer.status === 'loading' ? 'Buscando...' : 'Buscar novas mensagens'}
            </button>
          )}
          <button type="button" className="btn btn-small btn-ghost" onClick={chat.refreshRounds}>
            Atualizar contagem
          </button>
        </div>
        {isGmDraft && (
          <p className="narrative-test-badge" role="note">
            Modo manual de teste: você está escrevendo como narrador. Esta não é uma resposta de IA.
          </p>
        )}
        {state.newer.message && (
          <p className="form-error" role="alert">
            {state.newer.message}
          </p>
        )}
      </div>

      <div className="narrative-scroll" ref={scrollRef} onScroll={handleScroll} tabIndex={0} aria-label="Mensagens da campanha">
        {state.load === 'loading' && (
          <p className="hint" role="status">
            Carregando histórico...
          </p>
        )}

        {state.load === 'error' && (
          <div className="list-state" role="alert">
            <p className="form-error">{state.loadMessage}</p>
            <button type="button" className="btn btn-ghost btn-small" onClick={chat.reloadLatest}>
              Tentar novamente
            </button>
          </div>
        )}

        {state.load === 'unavailable' && (
          <section className="placeholder narrative-unavailable" role="status">
            <span className="placeholder-mark" aria-hidden="true" />
            <h3>Histórico narrativo indisponível</h3>
            <p>{state.loadMessage}</p>
            <p>As mensagens desta campanha continuam guardadas. Nenhum texto de exemplo está sendo mostrado no lugar delas.</p>
            <span className="badge">Indisponível</span>
          </section>
        )}

        {state.load === 'ready' && (
          <div className="narrative-column">
            {state.hasMoreBefore ? (
              <div className="narrative-older">
                <button type="button" className="btn btn-small" onClick={loadOlderKeepingPosition} disabled={state.older.status === 'loading'}>
                  {state.older.status === 'loading' ? 'Carregando anteriores...' : 'Carregar mensagens anteriores'}
                </button>
                {state.older.message && (
                  <p className="form-error" role="alert">
                    {state.older.message}
                  </p>
                )}
              </div>
            ) : (
              // Início da conversa: o PhotoPlayer abre a história, como na referência.
              <PhotoPlayer
                campaignId={campaignId}
                campaignName={campaignName}
                playerVersion={portraitVersions.player}
                narratorVersion={portraitVersions.narrator}
                onChanged={(slot) => setPortraitVersions((current) => ({ ...current, [slot]: current[slot] + 1 }))}
              />
            )}

            {messages.length === 0 && (
              <section className="placeholder narrative-empty">
                <span className="placeholder-mark" aria-hidden="true" />
                <h3>Nenhuma mensagem nesta campanha</h3>
                <p>
                  A história ainda não começou aqui. Escreva a primeira ação do protagonista abaixo. O histórico mostra somente o
                  que foi gravado.
                </p>
                <span className="badge">Vazio</span>
              </section>
            )}

            <ol className="narrative-list" ref={listRef}>
              {messages.map((message) => {
                const answered = message.role === 'player' && activeReplyFor(messages, message.id) !== null
                const isTarget = replyTarget !== null && replyTarget.id === message.id
                const repliesTo = message.role === 'gm' ? message.replyToId : null
                const slot: PortraitSlot = message.role === 'gm' ? 'narrator' : 'player'
                const { hud, body } = message.role === 'gm' ? splitHudLine(message.content) : { hud: null, body: message.content }
                return (
                  <li key={message.id} id={`narrative-msg-${message.id}`} className={`narrative-item narrative-${message.role}${isTarget ? ' is-target' : ''}`}>
                    <Avatar campaignId={campaignId} slot={slot} version={portraitVersions[slot]} label={authorLabel(message)} />
                    <article className={`entry entry-${message.kind} entry-by-${message.role}`}>
                      <header className="entry-head">
                        <span className="entry-author">{authorLabel(message)}</span>
                        <span className="entry-kind">
                          {KIND_LABEL[message.kind]} · #{message.sequence}
                        </span>
                      </header>
                      {hud !== null && <p className="narrative-hud">{hud}</p>}
                      <RichText source={body} className="entry-text narrative-text" speakers={message.role === 'gm'} speakerColors={npcColors} />
                      <footer className="narrative-meta">
                        <span>{formatDateTime(message.createdAt)}</span>
                        {message.role === 'player' && answered && <span className="narrative-tag">Respondida</span>}
                        {message.role === 'player' && !answered && <span className="narrative-tag is-open">Sem resposta ativa</span>}
                        {repliesTo && <span className="narrative-tag">Resposta à mensagem anterior do jogador</span>}
                        {message.role === 'gm' && message.replyToId === null && (
                          <span className="narrative-tag is-open">Narração sem vínculo (não conta rodada)</span>
                        )}
                        {message.role === 'gm' && (
                          <SnapshotButton
                            campaignId={campaignId}
                            turnId={snapshots.index.turnByMessage[message.id] ?? null}
                            existing={snapshots.index.snapshotByTurn[snapshots.index.turnByMessage[message.id] ?? ''] ?? null}
                            onGenerated={snapshots.reload}
                          />
                        )}
                        {message.role === 'player' && !answered && (
                          <button
                            type="button"
                            className="btn btn-small btn-ghost narrative-reply-btn"
                            onClick={() => chat.setReplyTarget(message)}
                            disabled={locked || state.load !== 'ready'}
                            aria-label={`Escolher a mensagem #${message.sequence} como alvo da resposta do narrador de teste`}
                          >
                            Responder como narrador (teste)
                          </button>
                        )}
                      </footer>
                    </article>
                  </li>
                )
              })}
              {waiting && (
                <li className="narrative-item narrative-gm narrative-waiting">
                  <Avatar campaignId={campaignId} slot="narrator" version={portraitVersions.narrator} label="Narrador" />
                  <div className="narrative-waiting-body">
                    {narrator.state.streamText ? (
                      // Texto chegando: aparece como texto puro enquanto a resposta não termina; o Markdown é
                      // interpretado só na conclusão, para não mostrar marcações quebradas no meio do caminho.
                      <div className="narrative-stream">
                        <p className="narrative-stream-text">{narrator.state.streamText}</p>
                        <span className="narrative-stream-state">Recebendo a resposta… <span className="narrative-elapsed">{elapsed} s</span></span>
                      </div>
                    ) : (
                      <div role="status" className="narrative-stream-wait">
                        <span className="spinner" aria-hidden="true" />
                        <span>O narrador está respondendo. Sua ação já foi guardada.</span>
                        <span className="narrative-elapsed">{elapsed} s</span>
                      </div>
                    )}
                    <button type="button" className="btn btn-small btn-ghost" onClick={() => void narrator.actions.cancel()}>
                      Cancelar resposta
                    </button>
                  </div>
                </li>
              )}
            </ol>
          </div>
        )}
        {showJump && state.load === 'ready' && (
          <button type="button" className="narrative-jump" onClick={jumpToLatest}>
            Ir para as mensagens mais recentes
          </button>
        )}
      </div>

      {state.load !== 'unavailable' && <LocationSuggestionsBar key={campaignId} campaignId={campaignId} campaignName={campaignName} onOpenTabletop={onOpenTabletop} />}
      {state.load !== 'unavailable' && (
        <form
          className="narrative-composer"
          onSubmit={(event) => {
            event.preventDefault()
            if (chat.canSend) handleSend()
          }}
          aria-label="Compor mensagem"
        >
          <div className="narrative-composer-inner">
            <NarratorTurnBanner
              status={narrator.state.status}
              statusError={narrator.state.statusError}
              turn={narrator.state.turn}
              busy={waiting}
              notices={narrator.state.notices}
              error={narrator.state.error}
              uncertain={narrator.state.uncertain !== null}
              onRetry={() => void narrator.actions.retry()}
              onCancel={() => void narrator.actions.cancel()}
              onRefresh={() => {
                void narrator.actions.refresh()
                chat.refreshLatest()
              }}
              onResend={() => {
                const sentText = narrator.state.uncertain?.content ?? null
                void narrator.actions.resendUncertain().then((accepted) => {
                  if (accepted && sentText !== null) clearDraftIfStill(sentText)
                })
              }}
            />

            <fieldset className="narrative-fieldset" disabled={readOnlyComposer}>
              <legend className="sr-only">Quem escreve</legend>
              <div className="narrative-manual" hidden={!manualOpen}>
                <div className="narrative-row">
                  <label className="narrative-field">
                    <span>Quem escreve</span>
                    <select value={state.draft.role} onChange={(event) => chat.updateDraft({ role: event.target.value as NarrativeRole })}>
                      <option value="player">Jogador</option>
                      <option value="gm">Narrador (modo manual de teste)</option>
                    </select>
                  </label>
                  <label className="narrative-field">
                    <span>Tipo</span>
                    <select value={state.draft.kind} onChange={(event) => chat.updateDraft({ kind: event.target.value as NarrativeKind })}>
                      {KIND_OPTIONS.map((kind) => (
                        <option key={kind} value={kind}>
                          {KIND_LABEL[kind]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="narrative-field narrative-author">
                    <span>Nome de quem fala (opcional)</span>
                    <input
                      type="text"
                      value={state.draft.authorName}
                      onChange={(event) => chat.updateDraft({ authorName: event.target.value })}
                      placeholder={isGmDraft ? 'Narrador (teste manual)' : 'Ex.: Aldric'}
                    />
                  </label>
                </div>

                {isGmDraft && (
                  <div className="narrative-target" role="status">
                    {replyTarget ? (
                      <>
                        <span>
                          Respondendo à mensagem #{replyTarget.sequence}: <em>“{replyTarget.excerpt}”</em>
                        </span>
                        <button type="button" className="btn btn-small btn-ghost" onClick={chat.clearReplyTarget}>
                          Remover vínculo
                        </button>
                      </>
                    ) : (
                      <span>Nenhuma mensagem escolhida: esta narração será gravada sem vínculo e não conta como rodada completa.</span>
                    )}
                  </div>
                )}
              </div>

              <div className="narrative-input-row">
                <label className="sr-only" htmlFor={`narrative-input-${campaignId}`}>
                  Texto da mensagem
                </label>
                <textarea
                  ref={textareaRef}
                  id={`narrative-input-${campaignId}`}
                  className="narrative-textarea"
                  rows={1}
                  value={state.draft.text}
                  onChange={(event) => chat.updateDraft({ text: event.target.value })}
                  onKeyDown={handleComposerKey}
                  placeholder={
                    state.load === 'ready'
                      ? isGmDraft
                        ? 'Escreva a resposta do narrador de teste. Ctrl+Enter envia.'
                        : 'Descreva a ação do protagonista. Ctrl+Enter envia.'
                      : 'Aguarde o histórico carregar para escrever.'
                  }
                  aria-describedby="narrative-composer-status"
                />
                <button type="submit" className="btn btn-primary narrative-send" disabled={sendDisabled}>
                  {sending ? 'Enviando...' : waiting && actionTurnMode ? 'Aguardando o narrador...' : state.send.status === 'verifying' ? 'Verificando...' : 'Enviar'}
                </button>
              </div>
            </fieldset>

            <div className="narrative-actions">
              <span className="hint" id="narrative-composer-status">
                {actionBlock ?? chat.blockReason ?? (state.draft.text.trim().length > 0 ? 'Pronto para enviar.' : 'Quebras de linha são preservadas.')}
              </span>
              <button
                type="button"
                className="btn btn-small btn-ghost narrative-manual-toggle"
                aria-expanded={manualOpen}
                onClick={() => {
                  if (manualOpen && !manualOpenChoice) return
                  setManualOpenChoice((value) => !value)
                }}
                disabled={manualOpen && !manualOpenChoice}
                title={manualOpen && !manualOpenChoice ? 'Volte para Jogador e Ação para recolher' : undefined}
              >
                {manualOpen ? 'Ocultar registro manual' : 'Registro manual'}
              </button>
            </div>

            {state.send.status === 'error' && state.send.message && (
              <p className="form-error" role="alert">
                {state.send.message}
                {state.send.conflictActiveId && (
                  <>
                    {' '}
                    <button type="button" className="btn btn-small btn-ghost" onClick={() => scrollToMessage(state.send.conflictActiveId ?? '')}>
                      Ver a resposta ativa
                    </button>
                  </>
                )}
              </p>
            )}

            {(state.send.status === 'uncertain' || state.send.status === 'verifying') && (
              <div className="cd-conflict" role="alert">
                <p>{state.send.message}</p>
                <div className="form-actions">
                  <button type="button" className="btn btn-primary" onClick={chat.verify} disabled={state.send.status === 'verifying'}>
                    {state.send.status === 'verifying' ? 'Verificando...' : 'Verificar no histórico'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </form>
      )}
    </section>
  )
}
