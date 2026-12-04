// Retratos locais do PhotoPlayer (COMANDO 078). A imagem vai do navegador ao servidor local e fica na pasta de
// configuração do Windows. Nenhum envio para nuvem. Formatos aceitos: PNG, JPEG e WebP, até 20 MB.
export type PortraitSlot = 'player' | 'narrator'

// COMANDO 079: até 20 MB (o servidor também confere dimensões pelo cabeçalho).
export const PORTRAIT_MAX_BYTES = 20 * 1024 * 1024
export const PORTRAIT_ACCEPT = 'image/png,image/jpeg,image/webp'

export function portraitUrl(campaignId: string, slot: PortraitSlot, version: number): string {
  return `/api/campaigns/${encodeURIComponent(campaignId)}/portraits/${slot}?v=${version}`
}

export type PortraitResult = { ok: true } | { ok: false; message: string }

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}

// Validação no navegador (o servidor confere de novo pelos bytes).
export function portraitFileError(file: { size: number; type: string }): string | null {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return 'Use uma imagem PNG, JPEG ou WebP. SVG e outros formatos não são aceitos.'
  if (file.size === 0) return 'A imagem está vazia.'
  if (file.size > PORTRAIT_MAX_BYTES) return 'A imagem passa de 20 MB. Escolha uma imagem menor.'
  return null
}

export async function uploadPortrait(campaignId: string, slot: PortraitSlot, file: File): Promise<PortraitResult> {
  const invalid = portraitFileError(file)
  if (invalid) return { ok: false, message: invalid }
  const bytes = new Uint8Array(await file.arrayBuffer())
  try {
    const response = await fetch(`/api/campaigns/${encodeURIComponent(campaignId)}/portraits/${slot}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ dataBase64: bytesToBase64(bytes) }),
    })
    if (response.ok) return { ok: true }
    const data = (await response.json().catch(() => null)) as { error?: unknown } | null
    return { ok: false, message: typeof data?.error === 'string' ? data.error : 'Não foi possível guardar a imagem.' }
  } catch {
    return { ok: false, message: 'Não foi possível conectar ao servidor local.' }
  }
}

export async function removePortrait(campaignId: string, slot: PortraitSlot): Promise<PortraitResult> {
  try {
    const response = await fetch(`/api/campaigns/${encodeURIComponent(campaignId)}/portraits/${slot}`, { method: 'DELETE', headers: { Accept: 'application/json' } })
    return response.ok ? { ok: true } : { ok: false, message: 'Não foi possível remover a imagem.' }
  } catch {
    return { ok: false, message: 'Não foi possível conectar ao servidor local.' }
  }
}
