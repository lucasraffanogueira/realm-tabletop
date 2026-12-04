// Terreno por célula (Fase 3). FONTE ÚNICA: regras de movimento, linha de visão e cobertura leem daqui, e o desenho do
// frontend também. Nada disto é decidido pela aparência. Funções puras, sem banco e sem HTTP.

export const TERRAIN_TYPES = ['normal', 'difficult', 'wall', 'water', 'tree', 'obstacle'] as const
export type TerrainType = (typeof TERRAIN_TYPES)[number]

export const TERRAIN_LABEL: Record<TerrainType, string> = {
  normal: 'Terreno normal',
  difficult: 'Terreno difícil',
  wall: 'Parede',
  water: 'Água',
  tree: 'Árvore',
  obstacle: 'Obstáculo',
}

export const COVER_LEVELS = ['none', 'half', 'three_quarters', 'full'] as const
export type CoverLevel = (typeof COVER_LEVELS)[number]
export const COVER_LABEL: Record<CoverLevel, string> = {
  none: 'sem cobertura',
  half: 'meia cobertura',
  three_quarters: 'três quartos de cobertura',
  full: 'cobertura total',
}
export const COVER_RANK: Record<CoverLevel, number> = { none: 0, half: 1, three_quarters: 2, full: 3 }

export const ELEVATION_MAX = 3
export const MOVE_COST_MAX = 9
export const CELL_LABEL_MAX = 80
export const BULK_CELLS_MAX = 400

export interface CellProps {
  terrain: TerrainType
  // Se uma criatura pode entrar nesta célula. Paredes e obstáculos não podem.
  walkable: boolean
  // Custo (em casas de deslocamento) para entrar na célula. 1 = normal. Irrelevante quando não é transitável (vale 0).
  moveCost: number
  // Se a célula bloqueia a linha de visão.
  blocksSight: boolean
  // Cobertura que a célula oferece a quem está atrás dela na linha de tiro.
  cover: CoverLevel
  // Altura. Uma célula mais alta que as duas pontas bloqueia a visão entre elas.
  elevation: number
  label: string
}

// Valores padrão de cada tipo. Ao escolher um tipo no editor, estes valores são o ponto de partida (podem ser ajustados).
export const TERRAIN_DEFAULTS: Record<TerrainType, Omit<CellProps, 'label'>> = {
  normal: { terrain: 'normal', walkable: true, moveCost: 1, blocksSight: false, cover: 'none', elevation: 0 },
  difficult: { terrain: 'difficult', walkable: true, moveCost: 2, blocksSight: false, cover: 'none', elevation: 0 },
  wall: { terrain: 'wall', walkable: false, moveCost: 0, blocksSight: true, cover: 'full', elevation: 0 },
  water: { terrain: 'water', walkable: true, moveCost: 2, blocksSight: false, cover: 'none', elevation: 0 },
  tree: { terrain: 'tree', walkable: false, moveCost: 0, blocksSight: false, cover: 'half', elevation: 0 },
  obstacle: { terrain: 'obstacle', walkable: false, moveCost: 0, blocksSight: false, cover: 'three_quarters', elevation: 0 },
}

export function isTerrainType(value: unknown): value is TerrainType {
  return typeof value === 'string' && (TERRAIN_TYPES as readonly string[]).includes(value)
}
export function isCoverLevel(value: unknown): value is CoverLevel {
  return typeof value === 'string' && (COVER_LEVELS as readonly string[]).includes(value)
}

export function defaultsFor(terrain: TerrainType): CellProps {
  return { ...TERRAIN_DEFAULTS[terrain], label: '' }
}

export function cellKey(x: number, y: number): string {
  return `${x},${y}`
}

// Variação visual estável (0..2) para o chão: só cosmética, não entra em nenhuma regra.
export function variantOf(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263 + 4 * 2147483647) >>> 0
  h = ((h ^ (h >>> 13)) * 1274126177) >>> 0
  // `^` devolve inteiro com sinal: sem `>>> 0`, o resto podia ser negativo (-1, -2) e o desenho perdia a cor.
  return ((h ^ (h >>> 16)) >>> 0) % 3
}

// Como cada mapa pronto desenha o terreno por padrão. Determinístico: mesmo preset, mesma célula, mesmo resultado.
export function presetCell(preset: string, x: number, y: number, cols: number, rows: number): CellProps {
  if (preset === 'masmorra') {
    const border = x === 0 || y === 0 || x === cols - 1 || y === rows - 1
    const pillar = x > 0 && y > 0 && x < cols - 1 && y < rows - 1 && x % 5 === 2 && y % 5 === 2
    const wallA = x === Math.floor(cols / 3) && y >= 1 && y <= Math.floor(rows / 2) - 1
    const wallB = y === Math.floor((rows * 2) / 3) && x >= Math.floor(cols / 2) && x <= cols - 3
    if (border || wallA || wallB) return defaultsFor('wall')
    if (pillar) return defaultsFor('obstacle')
    return defaultsFor('normal')
  }
  if (preset === 'campo') {
    const pathRow = Math.floor(rows / 2)
    const onPath = y === pathRow || y === pathRow - 1 || (x === Math.floor(cols / 2) && y >= pathRow)
    const lake = (x - 2) ** 2 + (y - (rows - 3)) ** 2 <= 5
    const nearCenter = Math.abs(x - Math.floor(cols / 2)) <= 1 && Math.abs(y - Math.floor(rows / 2)) <= 1
    if (lake && !onPath) return defaultsFor('water')
    if (onPath || nearCenter) return defaultsFor('normal')
    const roll = (x * 7919 + y * 104729 + 3 * 15485863) % 100
    if (roll < 7) return defaultsFor('tree')
    if (roll < 10) return defaultsFor('obstacle')
    if (roll < 15) return defaultsFor('difficult')
    return defaultsFor('normal')
  }
  return defaultsFor('normal')
}

export interface GridCell extends CellProps {
  x: number
  y: number
  variant: number
  // true quando a célula tem uma edição salva (não é o padrão do mapa).
  overridden: boolean
}

// Grade efetiva: padrão do preset, substituído pelas edições salvas. É ela que o servidor usa e devolve ao frontend.
export function buildGrid(cols: number, rows: number, preset: string, overrides: ReadonlyMap<string, CellProps>): GridCell[] {
  const out: GridCell[] = []
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < cols; x += 1) {
      const saved = overrides.get(cellKey(x, y))
      const props = saved ?? presetCell(preset, x, y, cols, rows)
      out.push({ x, y, ...props, variant: variantOf(x, y), overridden: saved !== undefined })
    }
  }
  return out
}

export function gridMap(cells: readonly GridCell[]): Map<string, GridCell> {
  return new Map(cells.map((cell) => [cellKey(cell.x, cell.y), cell]))
}

export function isValidMoveCost(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= MOVE_COST_MAX
}
