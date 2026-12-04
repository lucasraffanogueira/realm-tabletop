// Ligação da memória ao narrador (COMANDO 079). Sem rotas aqui, para não criar dependência circular com o ciclo narrativo.
import { openDatabase } from '../db/connection.js'
import { runAutoSummaryForCampaign, type SummaryProvider } from './autoSummary.js'
import { runAutoUpdateForTurn, type AutoUpdateTurn, type UpdateProvider } from './autoUpdate.js'
import type { MemoryStore } from './memoryStore.js'

export interface MemoryRuntime {
  store: MemoryStore
  // Provedor de consolidação atual (null quando não há modelo configurado e autorizado).
  summaryProvider: () => SummaryProvider | null
  // Provedor de extração do Auto-Update (mesmo modelo configurado; null quando indisponível).
  updateProvider: () => UpdateProvider | null
}

// Chamado quando uma mensagem do jogador foi salva. Roda em segundo plano: a narração não espera a consolidação.
// Erros não aparecem para o jogador; o estado fica visível em GET /memory/status.
export function scheduleAutoSummary(databasePath: string, campaignId: string, memory: MemoryRuntime): void {
  const open = () => openDatabase(databasePath)
  void runAutoSummaryForCampaign(campaignId, open, { store: memory.store, provider: memory.summaryProvider() }).catch(() => undefined)
}

// Chamado quando uma rodada narrativa foi concluída e gravada. Roda em segundo plano, depois da narração.
export function scheduleAutoUpdate(databasePath: string, campaignId: string, turn: AutoUpdateTurn, memory: MemoryRuntime): void {
  const open = () => openDatabase(databasePath)
  void runAutoUpdateForTurn(open, campaignId, turn, { store: memory.store, provider: memory.updateProvider() }).catch(() => undefined)
}
