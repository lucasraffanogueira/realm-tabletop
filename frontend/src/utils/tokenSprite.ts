// Recorte do boneco do token (só visual; nenhum dado do servidor muda). A imagem do personagem vira um sprite com fundo
// transparente, cortado na silhueta: o mapa encosta o pé do boneco na base da casa.
//
// Duas situações: (1) a imagem já tem transparência nas bordas: só corta o espaço vazio em volta; (2) a imagem tem fundo
// chapado (verde ou branco, por exemplo): remove esse fundo a partir das bordas e depois corta.

export interface RgbaImage {
  width: number
  height: number
  data: Uint8ClampedArray
}

export interface TokenSprite {
  href: string
  width: number
  height: number
}

// Distância máxima, em RGB, para tratar um pixel como cor de fundo.
const BACKGROUND_TOLERANCE = 40
// Alpha mínimo para contar um pixel como parte do boneco (o resto é espaço vazio).
const VISIBLE_ALPHA = 8
// Cantos com alpha abaixo disto significam que a imagem já tem fundo transparente.
const CORNER_ALPHA_OPAQUE = 200
// Lado maior do sprite no mapa. 2048 mantém a qualidade da imagem original mesmo com bastante zoom; só imagens maiores que isso
// são reduzidas (para não gastar memória à toa).
export const SPRITE_MAX_SIDE = 2048

function colorDistance(data: Uint8ClampedArray, index: number, r: number, g: number, b: number): number {
  const dr = data[index] - r
  const dg = data[index + 1] - g
  const db = data[index + 2] - b
  return Math.sqrt(dr * dr + dg * dg + db * db)
}

// Fundo chapado: as quatro quinas são opacas e têm a mesma cor. Sem isso, a imagem não tem fundo a remover.
function solidBackground(image: RgbaImage): { r: number; g: number; b: number } | null {
  const { width, height, data } = image
  const corners = [0, width - 1, (height - 1) * width, (height - 1) * width + width - 1]
  if (corners.some((pixel) => data[pixel * 4 + 3] < CORNER_ALPHA_OPAQUE)) return null
  // Verde-chave da geração (o prompt pede #00FF00): verde forte, sem muito vermelho nem azul. A cor pode variar um pouco
  // de canto a canto, então a regra é a do verde, não a de igualdade exata.
  const greenKey = corners.every((pixel) => {
    const o = pixel * 4
    return data[o + 1] >= 150 && data[o + 1] - data[o] >= 80 && data[o + 1] - data[o + 2] >= 80
  })
  if (greenKey) return { r: 0, g: 255, b: 0 }
  const r = data[0]
  const g = data[1]
  const b = data[2]
  for (const pixel of corners) {
    if (colorDistance(data, pixel * 4, r, g, b) > BACKGROUND_TOLERANCE) return null
  }
  return { r, g, b }
}

// Apaga (alpha 0) o fundo que está ligado às bordas. Um fundo cercado pelo boneco não é tocado.
function removeBackground(image: RgbaImage, background: { r: number; g: number; b: number }): void {
  const { width, height, data } = image
  const seen = new Uint8Array(width * height)
  const queue = new Int32Array(width * height)
  let head = 0
  let tail = 0
  const offer = (pixel: number) => {
    if (seen[pixel] === 1) return
    if (colorDistance(data, pixel * 4, background.r, background.g, background.b) > BACKGROUND_TOLERANCE) return
    seen[pixel] = 1
    queue[tail] = pixel
    tail += 1
  }
  for (let x = 0; x < width; x += 1) {
    offer(x)
    offer((height - 1) * width + x)
  }
  for (let y = 0; y < height; y += 1) {
    offer(y * width)
    offer(y * width + width - 1)
  }
  while (head < tail) {
    const pixel = queue[head]
    head += 1
    data[pixel * 4 + 3] = 0
    const x = pixel % width
    const y = (pixel - x) / width
    if (x > 0) offer(pixel - 1)
    if (x < width - 1) offer(pixel + 1)
    if (y > 0) offer(pixel - width)
    if (y < height - 1) offer(pixel + width)
  }
}

// Recorta o boneco: devolve a imagem só com a silhueta (sem fundo e sem espaço vazio em volta), ou null se não sobrar nada.
export function cutOutSprite(input: RgbaImage): RgbaImage | null {
  const image: RgbaImage = { width: input.width, height: input.height, data: Uint8ClampedArray.from(input.data) }
  const background = solidBackground(image)
  if (background) removeBackground(image, background)
  const { width, height, data } = image
  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] < VISIBLE_ALPHA) continue
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  if (maxX < 0) return null
  const croppedWidth = maxX - minX + 1
  const croppedHeight = maxY - minY + 1
  const out = new Uint8ClampedArray(croppedWidth * croppedHeight * 4)
  for (let y = 0; y < croppedHeight; y += 1) {
    const start = ((minY + y) * width + minX) * 4
    out.set(data.subarray(start, start + croppedWidth * 4), y * croppedWidth * 4)
  }
  return { width: croppedWidth, height: croppedHeight, data: out }
}

// Carrega a imagem do token (uma vez por URL, que já inclui a versão) e devolve o sprite. Falhas viram null: o mapa
// continua com a base e o marcador genérico.
const cache = new Map<string, Promise<TokenSprite | null>>()

export function spriteFor(url: string): Promise<TokenSprite | null> {
  let pending = cache.get(url)
  if (!pending) {
    pending = loadSprite(url).catch(() => null)
    cache.set(url, pending)
    // Falha não fica guardada: a próxima tentativa (por exemplo, depois de uma nova versão) refaz o carregamento.
    void pending.then((sprite) => {
      if (sprite === null) cache.delete(url)
    })
  }
  return pending
}

async function loadSprite(url: string): Promise<TokenSprite | null> {
  const response = await fetch(url, { credentials: 'same-origin' })
  if (!response.ok) return null
  const bitmap = await createImageBitmap(await response.blob())
  const scale = Math.min(1, SPRITE_MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const source = document.createElement('canvas')
  source.width = Math.max(1, Math.round(bitmap.width * scale))
  source.height = Math.max(1, Math.round(bitmap.height * scale))
  const sourceContext = source.getContext('2d', { willReadFrequently: true })
  if (!sourceContext) return null
  sourceContext.drawImage(bitmap, 0, 0, source.width, source.height)
  bitmap.close()
  const pixels = sourceContext.getImageData(0, 0, source.width, source.height)
  const cut = cutOutSprite({ width: pixels.width, height: pixels.height, data: pixels.data })
  if (!cut) return null
  const out = document.createElement('canvas')
  out.width = cut.width
  out.height = cut.height
  out.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(cut.data), cut.width, cut.height), 0, 0)
  return { href: out.toDataURL('image/png'), width: cut.width, height: cut.height }
}
