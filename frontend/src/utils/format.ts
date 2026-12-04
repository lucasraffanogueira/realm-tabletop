// Data curta em português, por exemplo "21 de nov. de 2026". Texto vazio se a data for inválida.
export function formatCampaignDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' })
}

// Data e hora curtas em português, para diferenciar seções com o mesmo título.
export function formatDateTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })
}

// Trecho curto do ID único, exibido para identificar a seção.
export function shortId(id: string): string {
  return id.slice(0, 8)
}