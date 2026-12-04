// Regras puras do chat narrativo: validação (mesmas regras do backend), mesclagem de páginas,
// resposta ativa, verificação de envio incerto e rascunhos por campanha. Sem React e sem HTTP.
import type { NarrativeKind, NarrativeMessage, NarrativeRole, NewNarrativeMessagePayload } from '../api/narrativeApi'
import { NARRATIVE_BODY_LIMIT_BYTES } from '../api/narrativeApi.ts'
import { countCharacters } from './summaryState.ts'

export const NARRATIVE_AUTHOR_MAX_CHARACTERS = 150
// Nome usado nas mensagens gravadas pelo modo manual de teste (sem origem própria no banco).
export const MANUAL_GM_AUTHOR = 'Narrador (teste manual)'

// NUL e controles C0, exceto tabulação, quebra de linha e retorno de carro (mesma regra do backend).
function hasForbiddenControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return true
  }
  return false
}
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

export const KIND_LABEL: Record<NarrativeKind, string> = {
  action: 'Ação',
  dialogue: 'Diálogo',
  narration: 'Narração',
  roll: 'Rolagem',
  note: 'Nota',
}

// Erro do texto da mensagem, ou null quando é aceito. Quebras de linha e tabulações são preservadas.
export function narrativeTextError(text: string): string | null {
  if (text.trim().length === 0) return 'Escreva o texto da mensagem antes de enviar.'
  if (hasForbiddenControlCharacter(text)) return 'O texto contém caracteres de controle não permitidos.'
  if (LONE_SURROGATE.test(text)) return 'O texto contém caracteres Unicode inválidos.'
  return null
}

export function narrativeAuthorError(name: string): string | null {
  const trimmed = name.trim()
  if (trimmed.length === 0) return null
  if (countCharacters(trimmed) > NARRATIVE_AUTHOR_MAX_CHARACTERS) {
    return `O nome do autor deve ter no máximo ${NARRATIVE_AUTHOR_MAX_CHARACTERS} caracteres.`
  }
  return null
}

// Monta o corpo exatamente como será enviado e confere o tamanho de transporte.
export function buildNarrativePayload(input: {
  role: NarrativeRole
  kind: NarrativeKind
  text: string
  authorName: string
  replyToId: string | null
}): NewNarrativeMessagePayload {
  const name = input.authorName.trim()
  const authorName = name.length > 0 ? name : input.role === 'gm' ? MANUAL_GM_AUTHOR : null
  return {
    role: input.role,
    kind: input.kind,
    content: input.text,
    authorName,
    replyToId: input.role === 'gm' ? input.replyToId : null,
  }
}

export function payloadTooLarge(payload: NewNarrativeMessagePayload): boolean {
  return new TextEncoder().encode(JSON.stringify(payload)).length > NARRATIVE_BODY_LIMIT_BYTES
}

// Mescla mensagens por sequência (única por campanha): sem duplicatas e em ordem crescente.
export function mergeMessages(existing: NarrativeMessage[], incoming: NarrativeMessage[]): NarrativeMessage[] {
  const bySequence = new Map<number, NarrativeMessage>()
  for (const message of existing) bySequence.set(message.sequence, message)
  for (const message of incoming) bySequence.set(message.sequence, message)
  return Array.from(bySequence.values()).sort((a, b) => a.sequence - b.sequence)
}

// Resposta ativa do narrador para uma mensagem do jogador, considerando só as mensagens carregadas.
export function activeReplyFor(messages: NarrativeMessage[], playerMessageId: string): NarrativeMessage | null {
  const superseded = new Set(messages.map((m) => m.regeneratesId).filter((id): id is string => id !== null))
  const reply = messages.find(
    (m) => m.role === 'gm' && m.replyToId === playerMessageId && !superseded.has(m.id),
  )
  return reply ?? null
}

// Trecho curto só para identificar a mensagem na tela. O texto completo continua no histórico.
export function excerptOf(text: string, max = 90): string {
  const firstLine = text.split('\n').find((line) => line.trim().length > 0) ?? ''
  const chars = Array.from(firstLine.trim())
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('')
}

function sameAuthor(a: string | null, b: string | null): boolean {
  return (a ?? null) === (b ?? null)
}

// Procura, entre mensagens posteriores a um envio incerto, a que corresponde exatamente ao envio.
export function findMatchingMessage(candidates: NarrativeMessage[], payload: NewNarrativeMessagePayload): NarrativeMessage | null {
  const matches = candidates.filter(
    (m) =>
      m.role === payload.role &&
      m.kind === payload.kind &&
      m.content === payload.content &&
      sameAuthor(m.authorName, payload.authorName ?? null) &&
      (m.replyToId ?? null) === (payload.replyToId ?? null),
  )
  return matches.length > 0 ? matches[matches.length - 1] : null
}

// Rascunhos por campanha, guardados no navegador (apenas para não perder o texto ao recarregar).
// Falhas de armazenamento (modo privativo, cota, bloqueio) são ignoradas: o texto continua na tela.
export function draftKey(campaignId: string): string {
  return `realm-tabletop:narrative-draft:${campaignId}`
}

export function pendingKey(campaignId: string): string {
  return `realm-tabletop:narrative-pending:${campaignId}`
}

export function readStoredDraft(campaignId: string): string {
  try {
    return window.localStorage.getItem(draftKey(campaignId)) ?? ''
  } catch {
    return ''
  }
}

export function writeStoredDraft(campaignId: string, text: string): void {
  try {
    if (text.length === 0) window.localStorage.removeItem(draftKey(campaignId))
    else window.localStorage.setItem(draftKey(campaignId), text)
  } catch {
    // Sem armazenamento disponível, o rascunho vive apenas na tela.
  }
}

export interface StoredPending {
  payload: NewNarrativeMessagePayload
  sinceSequence: number
}

// Envio com resultado incerto, guardado antes da requisição. Assim, mesmo após recarregar a página,
// a campanha mostra que é preciso verificar o histórico antes de reenviar.
export function readStoredPending(campaignId: string): StoredPending | null {
  try {
    const raw = window.localStorage.getItem(pendingKey(campaignId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== 'object' || parsed === null) return null
    const value = parsed as { payload?: unknown; sinceSequence?: unknown }
    if (typeof value.sinceSequence !== 'number' || typeof value.payload !== 'object' || value.payload === null) return null
    const payload = value.payload as NewNarrativeMessagePayload
    if (typeof payload.content !== 'string' || typeof payload.kind !== 'string' || typeof payload.role !== 'string') return null
    return { payload, sinceSequence: value.sinceSequence }
  } catch {
    return null
  }
}

export function writeStoredPending(campaignId: string, pending: StoredPending | null): void {
  try {
    if (pending === null) window.localStorage.removeItem(pendingKey(campaignId))
    else window.localStorage.setItem(pendingKey(campaignId), JSON.stringify(pending))
  } catch {
    // Sem armazenamento disponível, a verificação depende da própria sessão.
  }
}
