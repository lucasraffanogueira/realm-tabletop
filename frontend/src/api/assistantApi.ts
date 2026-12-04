// Cliente dos assistentes de IA. Duas etapas: "plan" (uma chamada ao modelo, só devolve a prévia) e "apply" (só depois da
// confirmação do usuário). Cancelar é simplesmente não chamar "apply": nada foi gravado pela prévia.
export type AssistantKind = 'character-data' | 'npc' | 'tabletop'

export interface PlanItem {
  index: number
  status: 'ok' | 'rejected'
  reason: string | null
  summary: string
  op: unknown
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  // Só NPC: o que o modelo deduziu (não está na fonte).
  inferences?: string[]
}

export interface AssistantPlan {
  provider: string
  durationMs: number
  items: PlanItem[]
  operations: unknown[]
  expected: unknown
}

export type AssistantResult<T> = { ok: true; value: T } | { ok: false; message: string; code?: string }

const TIMEOUT_MS = 200_000
const NETWORK = 'Não foi possível falar com o servidor local. Nada foi alterado.'

async function post<T>(path: string, body: unknown, timeoutMs: number): Promise<AssistantResult<T>> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body), signal: controller.signal })
    const data = (await response.json().catch(() => null)) as Record<string, unknown> | null
    if (response.ok) return { ok: true, value: data as T }
    return { ok: false, message: typeof data?.error === 'string' ? data.error : 'Não foi possível concluir. Nada foi alterado.', code: typeof data?.code === 'string' ? data.code : undefined }
  } catch {
    return { ok: false, message: NETWORK }
  } finally {
    clearTimeout(timer)
  }
}

const base = (campaignId: string, kind: AssistantKind) => `/api/campaigns/${encodeURIComponent(campaignId)}/assistants/${kind}`

export interface NpcPlanRequest {
  mode: 'create' | 'update'
  instruction: string
  sourceText: string
  useCampaignContext: boolean
}

export const planCharacterData = (campaignId: string, instruction: string) => post<AssistantPlan>(`${base(campaignId, 'character-data')}/plan`, { instruction }, TIMEOUT_MS)
export const planTabletop = (campaignId: string, request: { instruction: string; useCampaignContext: boolean }) => post<AssistantPlan>(`${base(campaignId, 'tabletop')}/plan`, request, TIMEOUT_MS)
export const planNpc = (campaignId: string, request: NpcPlanRequest) => post<AssistantPlan>(`${base(campaignId, 'npc')}/plan`, request, TIMEOUT_MS)

// confirm: true só é enviado por um clique de confirmação do usuário.
export const applyPlan = (campaignId: string, kind: AssistantKind, plan: Pick<AssistantPlan, 'operations' | 'expected'>) =>
  post<Record<string, number>>(`${base(campaignId, kind)}/apply`, { operations: plan.operations, expected: plan.expected, confirm: true }, 30_000)
