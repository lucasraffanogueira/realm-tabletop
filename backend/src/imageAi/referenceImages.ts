// Fotos de referência para o Snapshot: as photoplays (retrato do protagonista e retrato de cada NPC Card) dos personagens que
// estão no cenário ativo. O modelo vê as fotos e repete os personagens na cena. Só lê arquivos da aplicação; nada é alterado.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { activeScenarioId } from '../db/tabletopRepository.js'
import { portraitsDir } from '../portraitRoutes.js'
import type { ReferenceImage } from './geminiImage.js'

const EXTS = [
  { ext: 'png', mime: 'image/png' },
  { ext: 'jpg', mime: 'image/jpeg' },
  { ext: 'webp', mime: 'image/webp' },
] as const
// Cada foto até 3 MB e no máximo 6 por snapshot: o pedido ao modelo não cresce sem limite.
const MAX_BYTES = 3 * 1024 * 1024
const MAX_REFERENCES = 6

function readFirst(dir: string, candidates: string[]): { mime: string; base64: string } | null {
  for (const base of candidates) {
    for (const { ext, mime } of EXTS) {
      const path = join(dir, `${base}.${ext}`)
      if (!existsSync(path)) continue
      if (statSync(path).size > MAX_BYTES) continue
      return { mime, base64: readFileSync(path).toString('base64') }
    }
  }
  return null
}

export function collectReferenceImages(db: DatabaseSync, appData: string | undefined, campaignId: string): ReferenceImage[] {
  if (!appData) return []
  const scenarioId = activeScenarioId(db, campaignId)
  if (scenarioId === null) return []
  const campaign = db.prepare('SELECT name FROM campaigns WHERE id = ?').get(campaignId) as unknown as { name: string } | undefined
  const rows = db
    .prepare(
      `SELECT DISTINCT c.name, c.kind, c.npcCardId FROM tabletop_tokens t JOIN tabletop_characters c ON c.id = t.characterId
        WHERE t.scenarioId = ? ORDER BY c.name`,
    )
    .all(scenarioId) as unknown as Array<{ name: string; kind: string; npcCardId: string | null }>
  const dir = portraitsDir(appData)
  const out: ReferenceImage[] = []
  for (const row of rows) {
    if (out.length >= MAX_REFERENCES) break
    const isProtagonist = row.kind === 'player' || (campaign !== undefined && row.name.trim().toLowerCase() === String(campaign.name).trim().toLowerCase())
    // Protagonista: a photoplay do jogador. NPC: o retrato da ficha (original; sem ele, a miniatura).
    const found = isProtagonist ? readFirst(dir, [`${campaignId}-player`]) : row.npcCardId ? readFirst(dir, [`npc-${campaignId}-${row.npcCardId}`, `npc-${campaignId}-${row.npcCardId}.thumb`]) : null
    if (found) out.push({ name: row.name, mimeType: found.mime, base64: found.base64 })
  }
  return out
}
