// Funções puras da biblioteca de cenários (Fase 4). Só formatam e calculam a GEOMETRIA DA IMAGEM na tela:
// nenhuma regra de movimento, visão ou transferência mora aqui.

// Largura isométrica de uma casa, em unidades do mapa (mesma escala de tabletopGeometry: TILE_W / 2).
export const UNIT_PER_CELL_SIDE = 32
export const ART_SCALE_MIN = 0.01
export const ART_SCALE_MAX = 100

// Texto para pesquisa: sem acento e sem caixa (espelha normalizeText do servidor).
export function normalizeText(value: string): string {
  return value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}

// "1,5 m" (vírgula decimal, como no português).
export function formatMeters(value: number): string {
  if (!Number.isFinite(value)) return '— m'
  return `${Number(value.toFixed(2)).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} m`
}

// Área do mapa em metros: "18 m × 15 m".
export function areaLabel(cols: number, rows: number, metersPerCell: number): string {
  return `${formatMeters(cols * metersPerCell)} × ${formatMeters(rows * metersPerCell)}`
}

// Frase de escala para o cabeçalho e para o cartão do cenário.
export function scaleLabel(metersPerCell: number): string {
  return `1 casa = ${formatMeters(metersPerCell)}`
}

export interface ArtGeometry {
  pixelWidth: number
  pixelHeight: number
  originX: number
  originY: number
  scale: number
}

// Retângulo da imagem no sistema do mapa isométrico (unidades do mapa).
export function artRect(art: ArtGeometry): { x: number; y: number; width: number; height: number } {
  return { x: art.originX, y: art.originY, width: art.pixelWidth * art.scale, height: art.pixelHeight * art.scale }
}

// Escala que faz a imagem cobrir a largura do mapa (colunas + linhas, como o desenho isométrico).
export function fitScaleToMap(pixelWidth: number, cols: number, rows: number): number {
  const mapWidthUnits = (cols + rows) * UNIT_PER_CELL_SIDE
  return clampScale(mapWidthUnits / Math.max(1, pixelWidth))
}

export function clampScale(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.min(ART_SCALE_MAX, Math.max(ART_SCALE_MIN, value))
}

// Origem padrão da imagem: canto esquerdo do losângulo do mapa (igual ao servidor ao criar a arte).
export function defaultOrigin(rows: number): { x: number; y: number } {
  return { x: -(rows * UNIT_PER_CELL_SIDE), y: 0 }
}

export interface MapPoint {
  x: number
  y: number
}

export type FloorCornerKey = 'left' | 'top' | 'right' | 'bottom'

// Ordem em que o usuário marca os cantos do piso na imagem.
export const FLOOR_CORNER_ORDER: readonly FloorCornerKey[] = ['left', 'top', 'right', 'bottom']

export const FLOOR_CORNER_LABEL: Record<FloorCornerKey, string> = {
  left: 'esquerdo',
  top: 'de cima (fundo)',
  right: 'direito',
  bottom: 'de baixo (frente)',
}

// Vértices do retículo do piso, em unidades do mapa. Mesma projeção do desenho: a casa (x, y) fica em
// ((x - y) × 32, (x + y) × 16), e o canto (i, j) do retículo usa a mesma fórmula. Mapas não quadrados têm um losango
// assimétrico: por isso os quatro cantos são calculados, e não estimados como um losango simétrico.
export function floorCorners(cols: number, rows: number): Record<FloorCornerKey, MapPoint> {
  const at = (i: number, j: number): MapPoint => ({ x: (i - j) * UNIT_PER_CELL_SIDE, y: ((i + j) * UNIT_PER_CELL_SIDE) / 2 })
  return { top: at(0, 0), right: at(cols, 0), bottom: at(cols, rows), left: at(0, rows) }
}

export interface FloorFit {
  ok: true
  scale: number
  originX: number
  originY: number
  // Erro de cada canto, em unidades do mapa (posição obtida menos posição do piso).
  residuals: Array<{ corner: FloorCornerKey; dx: number; dy: number }>
  sumSquares: number
}

export type FloorFitResult = FloorFit | { ok: false; reason: string }

// Escala uniforme e origem que levam os cantos marcados (em pixels da imagem) aos cantos do piso, por mínimos quadrados.
// A imagem é desenhada com origem (originX, originY) e escala única: pixel (u, v) cai em (originX + escala × u, originY + escala × v).
export function fitArtToFloor(marks: Record<FloorCornerKey, MapPoint>, cols: number, rows: number): FloorFitResult {
  const keys = FLOOR_CORNER_ORDER
  for (const key of keys) {
    const point = marks[key]
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return { ok: false, reason: `Falta o canto ${FLOOR_CORNER_LABEL[key]}.` }
  }
  const corners = floorCorners(cols, rows)
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length
  const u = keys.map((key) => marks[key].x)
  const v = keys.map((key) => marks[key].y)
  const X = keys.map((key) => corners[key].x)
  const Y = keys.map((key) => corners[key].y)
  const ub = mean(u)
  const vb = mean(v)
  const Xb = mean(X)
  const Yb = mean(Y)
  let numerator = 0
  let denominator = 0
  keys.forEach((_, i) => {
    numerator += (u[i] - ub) * (X[i] - Xb) + (v[i] - vb) * (Y[i] - Yb)
    denominator += (u[i] - ub) ** 2 + (v[i] - vb) ** 2
  })
  if (!(denominator > 0)) return { ok: false, reason: 'Os quatro cantos estão no mesmo ponto. Marque cada canto em um lugar diferente.' }
  const scale = numerator / denominator
  if (!Number.isFinite(scale) || scale < ART_SCALE_MIN || scale > ART_SCALE_MAX) {
    return { ok: false, reason: 'Os cantos não formam um piso: a escada resultante fica fora do limite. Confira a ordem (esquerdo, de cima, direito, de baixo).' }
  }
  const originX = Xb - scale * ub
  const originY = Yb - scale * vb
  const residuals = keys.map((key, i) => ({ corner: key, dx: scale * u[i] + originX - X[i], dy: scale * v[i] + originY - Y[i] }))
  const sumSquares = residuals.reduce((sum, r) => sum + r.dx * r.dx + r.dy * r.dy, 0)
  return { ok: true, scale, originX, originY, residuals, sumSquares }
}

// Deslocamento com a seta do teclado ou o botão de ajuste fino (em unidades do mapa).
export function nudgeOrigin(origin: { x: number; y: number }, dx: number, dy: number, step = 1): { x: number; y: number } {
  return { x: Math.round((origin.x + dx * step) * 100) / 100, y: Math.round((origin.y + dy * step) * 100) / 100 }
}

export function clampOpacity(value: number): number {
  if (!Number.isFinite(value)) return 0.85
  return Math.min(1, Math.max(0, Math.round(value * 100) / 100))
}

// Mensagem curta de tamanho do arquivo ("2,4 MB").
export function fileSizeLabel(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}
