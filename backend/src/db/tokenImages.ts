// Imagem do TOKEN de um personagem persistente (Fase 5). Fica no personagem (tabletop_characters), não na presença
// nem no cenário: por isso sobrevive à troca de cenário. É separada do retrato da ficha do jogador e do retrato da NPC.
// Nenhuma função aqui lê ou grava retratos. Os bytes ficam em arquivo; aqui só metadados e caminho relativo.
import type { DatabaseSync } from 'node:sqlite'
import { hasTokenExtras } from './tabletopRepository.js'

export interface CharacterImageRow {
  id: string
  campaignId: string
  name: string
  kind: 'player' | 'npc' | 'enemy' | 'marker'
  npcCardId: string | null
  relativePath: string | null
  mimeType: string | null
  byteSize: number | null
  sha256: string | null
  pixelWidth: number | null
  pixelHeight: number | null
  source: 'upload' | 'generated' | null
  provider: string | null
  model: string | null
  version: number
  updatedAt: string | null
}

export interface CharacterImageMeta {
  relativePath: string
  mimeType: string
  byteSize: number
  sha256: string
  pixelWidth: number
  pixelHeight: number
  source: 'upload' | 'generated'
  provider: string | null
  model: string | null
}

// Migração 0015 aplicada? Sem ela não existem as colunas de imagem do token.
export function hasCharacterImageColumns(db: DatabaseSync): boolean {
  const columns = db.prepare('PRAGMA table_info(tabletop_characters)').all() as unknown as Array<{ name: string }>
  return columns.some((column) => column.name === 'imageRelativePath')
}

export function characterImageRow(db: DatabaseSync, campaignId: string, characterId: string): CharacterImageRow | null {
  const row = db
    .prepare(
      `SELECT id, campaignId, name, kind, npcCardId, imageRelativePath, imageMimeType, imageByteSize, imageSha256,
              imagePixelWidth, imagePixelHeight, imageSource, imageProvider, imageModel, imageVersion, imageUpdatedAt
         FROM tabletop_characters WHERE campaignId = ? AND id = ?`,
    )
    .get(campaignId, characterId) as unknown as Record<string, unknown> | undefined
  if (!row) return null
  return {
    id: String(row.id),
    campaignId: String(row.campaignId),
    name: String(row.name),
    kind: row.kind as CharacterImageRow['kind'],
    npcCardId: (row.npcCardId as string | null) ?? null,
    relativePath: (row.imageRelativePath as string | null) ?? null,
    mimeType: (row.imageMimeType as string | null) ?? null,
    byteSize: (row.imageByteSize as number | null) ?? null,
    sha256: (row.imageSha256 as string | null) ?? null,
    pixelWidth: (row.imagePixelWidth as number | null) ?? null,
    pixelHeight: (row.imagePixelHeight as number | null) ?? null,
    source: (row.imageSource as CharacterImageRow['source']) ?? null,
    provider: (row.imageProvider as string | null) ?? null,
    model: (row.imageModel as string | null) ?? null,
    version: Number(row.imageVersion ?? 0),
    updatedAt: (row.imageUpdatedAt as string | null) ?? null,
  }
}

// Grava a imagem do token. Devolve o caminho anterior para limpeza do arquivo antigo. Não toca em retratos nem em presenças.
export function saveCharacterImage(
  db: DatabaseSync,
  campaignId: string,
  characterId: string,
  meta: CharacterImageMeta,
  now = new Date().toISOString(),
): { status: 'saved'; previousPath: string | null; version: number } | { status: 'not_found' } {
  const current = characterImageRow(db, campaignId, characterId)
  if (current === null) return { status: 'not_found' }
  const version = current.version + 1
  db.prepare(
    `UPDATE tabletop_characters SET imageRelativePath = ?, imageMimeType = ?, imageByteSize = ?, imageSha256 = ?,
            imagePixelWidth = ?, imagePixelHeight = ?, imageSource = ?, imageProvider = ?, imageModel = ?,
            imageVersion = ?, imageUpdatedAt = ?
      WHERE campaignId = ? AND id = ?`,
  ).run(meta.relativePath, meta.mimeType, meta.byteSize, meta.sha256, meta.pixelWidth, meta.pixelHeight, meta.source, meta.provider, meta.model, version, now, campaignId, characterId)
  return { status: 'saved', previousPath: current.relativePath, version }
}

export function clearCharacterImage(
  db: DatabaseSync,
  campaignId: string,
  characterId: string,
  now = new Date().toISOString(),
): { status: 'removed'; previousPath: string } | { status: 'not_found' } | { status: 'no_image' } {
  const current = characterImageRow(db, campaignId, characterId)
  if (current === null) return { status: 'not_found' }
  if (current.relativePath === null) return { status: 'no_image' }
  db.prepare(
    `UPDATE tabletop_characters SET imageRelativePath = NULL, imageMimeType = NULL, imageByteSize = NULL, imageSha256 = NULL,
            imagePixelWidth = NULL, imagePixelHeight = NULL, imageSource = NULL, imageProvider = NULL, imageModel = NULL,
            imageVersion = ?, imageUpdatedAt = ?
      WHERE campaignId = ? AND id = ?`,
  ).run(current.version + 1, now, campaignId, characterId)
  return { status: 'removed', previousPath: current.relativePath }
}

// Token DE COSTAS (migração 0018): uma segunda imagem por personagem, escolhida no mapa pelo botão "De costas".
export function hasBackImageColumns(db: DatabaseSync): boolean {
  const columns = db.prepare('PRAGMA table_info(tabletop_characters)').all() as unknown as Array<{ name: string }>
  return columns.some((column) => column.name === 'backImagePath')
}

export interface BackImageRow {
  path: string | null
  mime: string | null
  version: number
}

// null = personagem inexistente nesta campanha (ou banco sem a 0018).
export function backImageRow(db: DatabaseSync, campaignId: string, characterId: string): BackImageRow | null {
  if (!hasBackImageColumns(db)) return null
  const row = db.prepare('SELECT backImagePath, backImageMime, backImageVersion FROM tabletop_characters WHERE campaignId = ? AND id = ?').get(campaignId, characterId) as unknown as
    | { backImagePath: string | null; backImageMime: string | null; backImageVersion: number }
    | undefined
  return row ? { path: row.backImagePath ?? null, mime: row.backImageMime ?? null, version: Number(row.backImageVersion ?? 0) } : null
}

export function saveBackImage(db: DatabaseSync, campaignId: string, characterId: string, path: string, mime: string): { previousPath: string | null; version: number } | null {
  const current = backImageRow(db, campaignId, characterId)
  if (current === null) return null
  const version = current.version + 1
  db.prepare('UPDATE tabletop_characters SET backImagePath = ?, backImageMime = ?, backImageVersion = ? WHERE campaignId = ? AND id = ?').run(path, mime, version, campaignId, characterId)
  return { previousPath: current.path, version }
}

export function clearBackImage(db: DatabaseSync, campaignId: string, characterId: string): { previousPath: string } | null {
  const current = backImageRow(db, campaignId, characterId)
  if (current === null || current.path === null) return null
  db.prepare('UPDATE tabletop_characters SET backImagePath = NULL, backImageMime = NULL, backImageVersion = ? WHERE campaignId = ? AND id = ?').run(current.version + 1, campaignId, characterId)
  return { previousPath: current.path }
}

// Quais personagens têm token de costas, com a versão (cache do navegador).
export function backImageIndex(db: DatabaseSync, campaignId: string): Map<string, { version: number }> {
  const index = new Map<string, { version: number }>()
  if (!hasBackImageColumns(db)) return index
  const rows = db.prepare('SELECT id, backImageVersion FROM tabletop_characters WHERE campaignId = ? AND backImagePath IS NOT NULL').all(campaignId) as unknown as Array<{ id: string; backImageVersion: number }>
  for (const row of rows) index.set(String(row.id), { version: Number(row.backImageVersion) })
  return index
}

// Quais personagens da campanha têm imagem de token, com a versão (para o cache do navegador). Sem a 0015: vazio.
export function characterImageIndex(db: DatabaseSync, campaignId: string): Map<string, { version: number }> {
  const index = new Map<string, { version: number }>()
  if (!hasCharacterImageColumns(db)) return index
  const rows = db
    .prepare('SELECT id, imageVersion FROM tabletop_characters WHERE campaignId = ? AND imageRelativePath IS NOT NULL')
    .all(campaignId) as unknown as Array<{ id: string; imageVersion: number }>
  for (const row of rows) index.set(String(row.id), { version: Number(row.imageVersion) })
  return index
}

// Dados para montar o prompt do token: aparência da NPC (ficha da NPC) ou, para o jogador, campos da ficha com rótulo conhecido.
// Só lê o que já está estabelecido no sistema. Nada é inventado.
export interface TokenPromptFacts {
  name: string
  kind: CharacterImageRow['kind']
  species: string
  appearance: string
  clothing: string
  equipment: string
  extra: string
}

const SHEET_LABELS: Array<{ key: 'species' | 'appearance' | 'clothing' | 'equipment'; pattern: RegExp }> = [
  { key: 'species', pattern: /esp[eé]cie|ra[cç]a|povo|linhagem/i },
  { key: 'appearance', pattern: /apar[eê]ncia|descri[cç][aã]o f[ií]sica|tra[cç]os f[ií]sicos|f[ií]sico/i },
  { key: 'clothing', pattern: /roupa|veste|vestimenta|traje/i },
  { key: 'equipment', pattern: /equipamento|arma|armadura|escudo/i },
]

export function tokenPromptFacts(db: DatabaseSync, campaignId: string, characterId: string): TokenPromptFacts | null {
  const character = characterImageRow(db, campaignId, characterId)
  if (character === null) return null
  const facts: TokenPromptFacts = { name: character.name, kind: character.kind, species: '', appearance: '', clothing: '', equipment: '', extra: '' }
  if (character.npcCardId !== null) {
    const card = db
      .prepare('SELECT appearance, role FROM npc_cards WHERE campaignId = ? AND id = ?')
      .get(campaignId, character.npcCardId) as unknown as { appearance: string; role: string } | undefined
    if (card) {
      facts.appearance = String(card.appearance ?? '')
      facts.extra = String(card.role ?? '')
    }
  }
  // Protagonista (tipo jogador, ou o personagem com o nome da campanha): a ficha dele é o Character Data. As seções de aparência,
  // espécie, roupas e equipamento viram a descrição visual, para o personagem sair igual em token, mapa e snapshot.
  const campaign = db.prepare('SELECT name FROM campaigns WHERE id = ?').get(campaignId) as unknown as { name: string } | undefined
  const isProtagonist = character.kind === 'player' || (campaign !== undefined && character.name.trim().toLowerCase() === String(campaign.name).trim().toLowerCase())
  if (isProtagonist) {
    const sections = db
      .prepare("SELECT title, content FROM character_data_sections WHERE campaignId = ? AND enabled = 1 AND trim(content) <> '' ORDER BY sortOrder")
      .all(campaignId) as unknown as Array<{ title: string; content: string }>
    for (const section of sections) {
      for (const rule of SHEET_LABELS) {
        if (rule.pattern.test(section.title) && facts[rule.key] === '') facts[rule.key] = String(section.content).slice(0, 2000)
      }
    }
  }
  if (character.kind === 'player') {
    const fields = db
      .prepare(
        `SELECT f.label, f.value FROM character_sheet_fields f
           JOIN character_sheet_sections s ON s.id = f.sectionId
          WHERE f.campaignId = ? AND f.value <> '' ORDER BY s.sortOrder, f.sortOrder`,
      )
      .all(campaignId) as unknown as Array<{ label: string; value: string }>
    for (const field of fields) {
      for (const rule of SHEET_LABELS) {
        if (rule.pattern.test(field.label) && facts[rule.key] === '') facts[rule.key] = String(field.value).slice(0, 2000)
      }
    }
  }
  // Figurante sem ficha (guarda, lobo): a aparência que a narração descreveu e ficou guardada no personagem (migração 0017).
  if (facts.appearance === '' && hasTokenExtras(db)) {
    const row = db.prepare('SELECT appearance FROM tabletop_characters WHERE campaignId = ? AND id = ?').get(campaignId, characterId) as unknown as { appearance: string } | undefined
    if (row && row.appearance) facts.appearance = String(row.appearance)
  }
  return facts
}
