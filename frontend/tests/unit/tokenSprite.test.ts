// Recorte do boneco do token: fundo chapado (quinas iguais) é removido; imagem com transparência só perde o espaço vazio;
// quinas diferentes não são tratadas como fundo; imagem sem silhueta não gera boneco.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { cutOutSprite, type RgbaImage } from '../../src/utils/tokenSprite.ts'

type Pixel = [number, number, number, number]

function image(width: number, height: number, paint: (x: number, y: number) => Pixel): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = paint(x, y)
      const index = (y * width + x) * 4
      data[index] = r
      data[index + 1] = g
      data[index + 2] = b
      data[index + 3] = a
    }
  }
  return { width, height, data }
}

const WHITE: Pixel = [255, 255, 255, 255]
const RED: Pixel = [200, 20, 20, 255]
const CLEAR: Pixel = [0, 0, 0, 0]

function at(out: RgbaImage, x: number, y: number): number[] {
  const index = (y * out.width + x) * 4
  return [out.data[index], out.data[index + 1], out.data[index + 2], out.data[index + 3]]
}

describe('recorte do boneco do token', () => {
  it('fundo chapado (quinas iguais) é removido e o boneco sai sem espaço vazio em volta', () => {
    // 6 x 6 branco com um bloco vermelho de 2 x 3 no meio.
    const input = image(6, 6, (x, y) => (x >= 2 && x <= 3 && y >= 1 && y <= 3 ? RED : WHITE))
    const before = Uint8ClampedArray.from(input.data)
    const out = cutOutSprite(input)
    assert.ok(out, 'o boneco existe')
    assert.equal(out.width, 2)
    assert.equal(out.height, 3)
    for (let y = 0; y < 3; y += 1) {
      for (let x = 0; x < 2; x += 1) assert.deepEqual(at(out, x, y), [200, 20, 20, 255])
    }
    assert.deepEqual(input.data, before, 'a imagem de entrada não é alterada')
  })

  it('um buraco fechado dentro do boneco não é apagado (só o fundo ligado à borda sai)', () => {
    // 7 x 7 branco; anel vermelho 3 x 3 em volta de um centro branco que não toca a borda.
    const input = image(7, 7, (x, y) => {
      if (x >= 2 && x <= 4 && y >= 2 && y <= 4) return x === 3 && y === 3 ? WHITE : RED
      return WHITE
    })
    const out = cutOutSprite(input)
    assert.ok(out)
    assert.equal(out.width, 3)
    assert.equal(out.height, 3)
    assert.deepEqual(at(out, 1, 1), [255, 255, 255, 255], 'o centro branco continua opaco')
  })

  it('imagem com transparência nas bordas não tem cor removida; só corta o espaço vazio', () => {
    // 5 x 5 transparente, com um pixel branco em (1,1) e um vermelho em (3,2). Quinas transparentes: não há fundo a remover.
    const input = image(5, 5, (x, y) => (x === 1 && y === 1 ? WHITE : x === 3 && y === 2 ? RED : CLEAR))
    const out = cutOutSprite(input)
    assert.ok(out)
    assert.equal(out.width, 3)
    assert.equal(out.height, 2)
    assert.deepEqual(at(out, 0, 0), [255, 255, 255, 255], 'o branco do boneco fica')
    assert.deepEqual(at(out, 2, 1), [200, 20, 20, 255], 'o vermelho fica')
  })

  it('fundo verde-chave (#00FF00 da geração) com variação entre as quinas é removido', () => {
    // 6 x 6: verde com pequenas variações nas quinas, e um bloco roxo no meio.
    const green = (x: number, y: number): Pixel => {
      const shift = (x === 0 && y === 0) ? 12 : (x === 5 && y === 5) ? 20 : 0
      return [shift, 255 - shift, shift, 255]
    }
    const input = image(6, 6, (x, y) => (x >= 2 && x <= 3 && y >= 1 && y <= 3 ? [120, 60, 160, 255] : green(x, y)))
    const out = cutOutSprite(input)
    assert.ok(out, 'o boneco existe')
    assert.equal(out.width, 2)
    assert.equal(out.height, 3)
  })

  it('quinas de cores diferentes não são tratadas como fundo: nada é removido', () => {
    const input = image(4, 4, (x, y) => [x * 60, y * 60, 100, 255])
    const out = cutOutSprite(input)
    assert.ok(out)
    assert.equal(out.width, 4)
    assert.equal(out.height, 4)
    assert.deepEqual(at(out, 0, 0), [0, 0, 100, 255])
  })

  it('imagem só com fundo não gera boneco (null)', () => {
    assert.equal(cutOutSprite(image(4, 4, () => WHITE)), null)
  })
})
