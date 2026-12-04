// Retratos das NPC Cards. A imagem vai do navegador ao servidor local como arquivo binário (até 40 MB) e fica em pasta
// gerenciada pela aplicação; nenhum caminho do usuário é enviado. O servidor confere o conteúdo real (PNG, JPEG ou WebP).
// A miniatura da grade é gerada aqui, no navegador, e enviada em seguida.
export const NPC_PORTRAIT_MAX_BYTES = 40 * 1024 * 1024
export const NPC_PORTRAIT_ACCEPT = 'image/png,image/jpeg,image/webp'
const THUMB_SIDE = 320

export type NpcPortraitSize = 'full' | 'thumb'

export function npcPortraitUrl(campaignId: string, cardId: string, size: NpcPortraitSize, version: number | null): string {
  return `/api/campaigns/${encodeURIComponent(campaignId)}/npc-cards/${encodeURIComponent(cardId)}/portrait?size=${size}&v=${version ?? 0}`
}

export type NpcPortraitResult = { ok: true } | { ok: false; message: string }

// Validação rápida no navegador (o servidor confere de novo pelos bytes).
export function npcPortraitFileError(file: { size: number; type: string }): string | null {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return 'Use uma imagem PNG, JPEG ou WebP. SVG, GIF e outros formatos não são aceitos.'
  if (file.size === 0) return 'A imagem está vazia.'
  if (file.size > NPC_PORTRAIT_MAX_BYTES) return 'A imagem passa de 40 MB. Escolha uma imagem menor.'
  return null
}

// Miniatura (lado maior de 320 px) em WebP, gerada no navegador. Se o navegador não conseguir decodificar, devolve null.
export async function makeThumbnail(file: Blob): Promise<Blob | null> {
  try {
    const bitmap = await createImageBitmap(file)
    const scale = Math.min(1, THUMB_SIDE / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) return null
    context.drawImage(bitmap, 0, 0, width, height)
    bitmap.close?.()
    return await new Promise<Blob | null>((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/webp', 0.85))
  } catch {
    return null
  }
}

async function put(url: string, body: Blob): Promise<NpcPortraitResult> {
  try {
    const response = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', Accept: 'application/json' }, body })
    if (response.ok) return { ok: true }
    const data = (await response.json().catch(() => null)) as { error?: unknown } | null
    return { ok: false, message: typeof data?.error === 'string' ? data.error : 'Não foi possível guardar a imagem.' }
  } catch {
    return { ok: false, message: 'Não foi possível conectar ao servidor local.' }
  }
}

// Envia o retrato e, em seguida, a miniatura. Se só a miniatura falhar, o retrato continua guardado (a grade mostra a imagem padrão).
export async function uploadNpcPortrait(campaignId: string, cardId: string, file: File): Promise<NpcPortraitResult & { thumbnail?: boolean }> {
  const invalid = npcPortraitFileError(file)
  if (invalid) return { ok: false, message: invalid }
  const base = `/api/campaigns/${encodeURIComponent(campaignId)}/npc-cards/${encodeURIComponent(cardId)}/portrait`
  const full = await put(`${base}?size=full`, file)
  if (!full.ok) return full
  const thumb = await makeThumbnail(file)
  if (thumb === null) return { ok: true, thumbnail: false }
  const sent = await put(`${base}?size=thumb`, thumb)
  return { ok: true, thumbnail: sent.ok }
}

export async function removeNpcPortrait(campaignId: string, cardId: string): Promise<NpcPortraitResult> {
  try {
    const response = await fetch(`/api/campaigns/${encodeURIComponent(campaignId)}/npc-cards/${encodeURIComponent(cardId)}/portrait`, { method: 'DELETE', headers: { Accept: 'application/json' } })
    return response.ok ? { ok: true } : { ok: false, message: 'Não foi possível remover a imagem.' }
  } catch {
    return { ok: false, message: 'Não foi possível conectar ao servidor local.' }
  }
}
