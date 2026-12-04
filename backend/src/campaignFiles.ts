// Arquivos da campanha que ficam FORA do banco, em %APPDATA%\RealmTabletop. Excluir a campanha apaga também estes:
// - dice\dice-<campanha>.json                     rolagens (DiceStore)
// - organization\gm-guide-folders-<campanha>.json pastas dos GM Guides (GuideFolderStore)
// - memory\journal-<campanha>.jsonl               diário de consolidações e atualizações (FileMemoryStore)
// - memory\preferences.json                       entrada da campanha nas preferências de memória (só a entrada dela)
// - portraits\<campanha>-<player|narrator>.<png|jpg|webp>  retratos (portraitRoutes)
// - scenario-art\<campanha>\                       imagens de cenário do Tabletop (pasta inteira)
//
// Chamado depois que a exclusão no banco foi confirmada. Cada remoção é independente: uma falha não impede as outras e
// é devolvida ao chamador, que registra o caminho (nunca o conteúdo).
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { removeCampaignNpcPortraits } from './npcPortraitRoutes.js'

const PORTRAIT_SLOT_NAMES = ['player', 'narrator'] as const
const PORTRAIT_EXTENSIONS = ['png', 'jpg', 'webp'] as const

export interface CampaignFilesResult {
  removed: string[]
  failed: Array<{ path: string; message: string }>
}

// Caminhos dos arquivos próprios da campanha (exceto a entrada em preferences.json, tratada à parte).
export function campaignOwnFilePaths(root: string, campaignId: string): string[] {
  const id = campaignId.toLowerCase()
  const paths = [join(root, 'dice', `dice-${id}.json`), join(root, 'organization', `gm-guide-folders-${id}.json`), join(root, 'memory', `journal-${id}.jsonl`)]
  for (const slot of PORTRAIT_SLOT_NAMES) {
    for (const ext of PORTRAIT_EXTENSIONS) paths.push(join(root, 'portraits', `${id}-${slot}.${ext}`))
  }
  return paths
}

// Remove os arquivos da campanha em %APPDATA%\RealmTabletop (a pasta `root`). Sem a pasta ou sem o arquivo, nada acontece.
export function removeCampaignFiles(root: string, campaignId: string): CampaignFilesResult {
  const result: CampaignFilesResult = { removed: [], failed: [] }
  const id = campaignId.toLowerCase()
  for (const path of campaignOwnFilePaths(root, id)) removeOne(path, result)
  try {
    result.removed.push(...removeCampaignNpcPortraits(join(root, 'portraits'), id))
  } catch (error) {
    result.failed.push({ path: join(root, 'portraits'), message: errorMessage(error) })
  }
  removeCampaignPreferenceEntry(join(root, 'memory', 'preferences.json'), id, result)
  // Imagens de cenário (Tabletop, Fase 4): a pasta inteira desta campanha.
  const artFolder = join(root, 'scenario-art', id)
  if (existsSync(artFolder)) {
    try {
      rmSync(artFolder, { recursive: true, force: true })
      result.removed.push(artFolder)
    } catch (error) {
      result.failed.push({ path: artFolder, message: errorMessage(error) })
    }
  }
  // Fase 5: imagens de token e de Snapshot desta campanha (pastas próprias por campanha).
  for (const folder of ['token-art', 'snapshots']) {
    const target = join(root, folder, id)
    if (!existsSync(target)) continue
    try {
      rmSync(target, { recursive: true, force: true })
      result.removed.push(target)
    } catch (error) {
      result.failed.push({ path: target, message: errorMessage(error) })
    }
  }
  return result
}

function removeOne(path: string, result: CampaignFilesResult): void {
  if (!existsSync(path)) return
  try {
    rmSync(path, { force: true })
    result.removed.push(path)
  } catch (error) {
    result.failed.push({ path, message: errorMessage(error) })
  }
}

// Tira só a entrada desta campanha de preferences.json. As preferências globais e as das outras campanhas ficam como estão.
function removeCampaignPreferenceEntry(path: string, campaignId: string, result: CampaignFilesResult): void {
  if (!existsSync(path)) return
  let data: Record<string, unknown>
  try {
    data = JSON.parse(readFileSync(path, 'utf8').replace(/^﻿/, '')) as Record<string, unknown>
  } catch (error) {
    // Arquivo ilegível: não é reescrito, para não perder o conteúdo original.
    result.failed.push({ path, message: `preferências ilegíveis, nada foi alterado: ${errorMessage(error)}` })
    return
  }
  const campaigns = data.campaigns
  if (campaigns === null || typeof campaigns !== 'object' || !Object.prototype.hasOwnProperty.call(campaigns, campaignId)) return
  delete (campaigns as Record<string, unknown>)[campaignId]
  const temp = `${path}.tmp-${process.pid}`
  try {
    writeFileSync(temp, JSON.stringify(data, null, 2), 'utf8')
    renameSync(temp, path)
    result.removed.push(`${path} (entrada da campanha)`)
  } catch (error) {
    rmSync(temp, { force: true })
    result.failed.push({ path, message: errorMessage(error) })
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'erro desconhecido'
}
