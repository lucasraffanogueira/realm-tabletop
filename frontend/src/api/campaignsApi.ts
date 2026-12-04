// Cliente da exclusão de campanhas. Não expõe detalhes técnicos: devolve apenas o motivo da falha.

export type DeleteFailureReason =
  | 'not_found'
  | 'invalid'
  | 'unavailable'
  | 'server'
  | 'migration_pending'
  | 'name_required'
  | 'gm_guides_required'
  | 'gm_guides_changed'
  | 'npc_cards_required'
  | 'npc_cards_changed'
  | 'character_sheet_required'
  | 'character_sheet_changed'
  | 'name_mismatch'

export type DeleteResult = { ok: true } | { ok: false; reason: DeleteFailureReason }

// Confirmação enviada ao servidor quando a campanha tem GM Guides, NPC Cards e/ou itens da Character Sheet: o nome exato e as
// quantidades vistas no aviso. Só entram no envio as quantidades que existem (a chave ausente significa "não há itens").
export interface DeletionConfirmation {
  confirmName: string
  expectedGmGuideCount?: number
  expectedNpcCardCount?: number
  expectedCharacterSheetItemCount?: number
}

export interface CampaignDeletionPreview {
  campaignId: string
  name: string
  gmGuides: { total: number; archived: number }
  npcCards?: { total: number; archived: number }
  characterSheet?: { sections: number; fields: number }
  // Histórico narrativo: vai junto com a campanha. Contado para o aviso.
  narrative?: { messages: number; turns: number }
  // false quando o banco ainda não tem a migração 0010. Com histórico, a exclusão fica recusada até ela estar aplicada.
  migrationApplied?: boolean
}

export type PreviewResult = { ok: true; value: CampaignDeletionPreview } | { ok: false; reason: 'not_found' | 'unavailable' | 'server' }

const TIMEOUT_MS = 8000

export const DELETE_ERROR_MESSAGES: Record<DeleteFailureReason, string> = {
  not_found: 'Esta campanha não foi encontrada no servidor. Ela pode já ter sido excluída. Atualize a lista.',
  invalid: 'Não foi possível identificar esta campanha. Atualize a lista e tente novamente.',
  unavailable: 'Não foi possível excluir a campanha. Verifique se o servidor local está disponível e tente novamente.',
  server: 'Ocorreu um erro ao excluir a campanha. Tente novamente.',
  migration_pending:
    'Esta campanha tem histórico narrativo e o banco ainda não tem a migração 0010 (exclusão de campanha com histórico). Nada foi excluído. Aplique a migração e tente de novo.',
  name_required: 'Para excluir a campanha, digite o nome exato dela. Nada foi excluído.',
  gm_guides_required: 'Esta campanha tem GM Guides. Confirme o nome e a quantidade de guias antes de excluir. Nada foi excluído.',
  gm_guides_changed: 'A quantidade de GM Guides mudou desde o aviso. Nada foi excluído. Revise o aviso e tente de novo.',
  npc_cards_required: 'Esta campanha tem NPC Cards. Confirme o nome e a quantidade de fichas antes de excluir. Nada foi excluído.',
  npc_cards_changed: 'A quantidade de NPC Cards mudou desde o aviso. Nada foi excluído. Revise o aviso e tente de novo.',
  character_sheet_required:
    'Esta campanha tem itens na Character Sheet. Confirme o nome e a quantidade de itens antes de excluir. Nada foi excluído.',
  character_sheet_changed: 'A quantidade de itens da Character Sheet mudou desde o aviso. Nada foi excluído. Revise o aviso e tente de novo.',
  name_mismatch: 'O nome digitado não confere com o nome da campanha. Nada foi excluído.',
}

export const PREVIEW_ERROR_MESSAGE = 'Não foi possível verificar a campanha antes da exclusão. Nada foi excluído. Tente novamente.'

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

// Aviso antes da exclusão: quantidade de GM Guides e histórico narrativo. Somente leitura.
export async function getCampaignDeletionPreview(id: string): Promise<PreviewResult> {
  try {
    const response = await fetchWithTimeout(`/api/campaigns/${encodeURIComponent(id)}/deletion-preview`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    })
    if (response.status === 404) return { ok: false, reason: 'not_found' }
    if (response.status === 503) return { ok: false, reason: 'unavailable' }
    if (response.status !== 200) return { ok: false, reason: 'server' }
    const data = (await response.json().catch(() => null)) as CampaignDeletionPreview | null
    if (!data || typeof data.gmGuides?.total !== 'number') return { ok: false, reason: 'server' }
    return { ok: true, value: data }
  } catch {
    return { ok: false, reason: 'unavailable' }
  }
}

// Exclusão. Campanha com GM Guides exige a confirmação (nome exato e quantidade). O servidor valida tudo.
export async function deleteCampaign(id: string, confirmation?: DeletionConfirmation): Promise<DeleteResult> {
  try {
    const response = await fetchWithTimeout(`/api/campaigns/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: confirmation
        ? { Accept: 'application/json', 'Content-Type': 'application/json' }
        : { Accept: 'application/json' },
      body: confirmation ? JSON.stringify(confirmation) : undefined,
    })
    if (response.status === 204) return { ok: true }
    if (response.status === 404) return { ok: false, reason: 'not_found' }
    if (response.status === 400) {
      const data = (await response.json().catch(() => null)) as { code?: string } | null
      return { ok: false, reason: data?.code === 'name_mismatch' ? 'name_mismatch' : 'invalid' }
    }
    if (response.status === 503) return { ok: false, reason: 'unavailable' }
    if (response.status === 409) {
      const data = (await response.json().catch(() => null)) as { code?: string } | null
      if (data?.code === 'gm_guides_confirmation_required') return { ok: false, reason: 'gm_guides_required' }
      if (data?.code === 'gm_guides_count_changed') return { ok: false, reason: 'gm_guides_changed' }
      if (data?.code === 'npc_cards_confirmation_required') return { ok: false, reason: 'npc_cards_required' }
      if (data?.code === 'npc_cards_count_changed') return { ok: false, reason: 'npc_cards_changed' }
      if (data?.code === 'character_sheet_confirmation_required') return { ok: false, reason: 'character_sheet_required' }
      if (data?.code === 'character_sheet_count_changed') return { ok: false, reason: 'character_sheet_changed' }
      if (data?.code === 'name_confirmation_required') return { ok: false, reason: 'name_required' }
      if (data?.code === 'deletion_migration_pending') return { ok: false, reason: 'migration_pending' }
      return { ok: false, reason: 'server' }
    }
    return { ok: false, reason: 'server' }
  } catch {
    return { ok: false, reason: 'unavailable' }
  }
}
