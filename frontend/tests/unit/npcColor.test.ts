// Testes unitários das cores das NPC Cards: formato hexadecimal, contraste WCAG, paleta igual à do servidor e sugestão.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import {
  contrastRatio,
  formatContrast,
  isReadableOnText,
  MIN_READABLE_CONTRAST,
  NPC_COLOR_PALETTE,
  NPC_TEXT_BACKGROUND,
  normalizeHexColor,
  relativeLuminance,
  suggestNpcColor,
} from '../../src/utils/npcColor.ts'

describe('formato hexadecimal', () => {
  it('aceita #RGB e #RRGGBB em qualquer caixa e devolve #RRGGBB em maiúsculas', () => {
    assert.equal(normalizeHexColor('#abc'), '#AABBCC')
    assert.equal(normalizeHexColor('  #e0b25a '), '#E0B25A')
    assert.equal(normalizeHexColor('#A1b2C3'), '#A1B2C3')
  })

  it('recusa nomes de cor, funções CSS, falta do #, tamanhos errados e caracteres fora de hexadecimal', () => {
    for (const bad of ['red', 'rgb(1,2,3)', 'E0B25A', '#E0B25', '#E0B25AA', '#GGGGGG', '#', '', 'url(x)', '#12 34']) {
      assert.equal(normalizeHexColor(bad), null, `deveria recusar ${JSON.stringify(bad)}`)
    }
  })
})

describe('contraste (WCAG)', () => {
  it('preto sobre branco dá a razão máxima, 21:1, e a mesma cor dá 1:1', () => {
    assert.equal(Math.round(contrastRatio('#000000', '#FFFFFF')), 21)
    assert.equal(contrastRatio('#808080', '#808080'), 1)
  })

  it('luminância relativa segue a fórmula do WCAG (branco = 1, preto = 0)', () => {
    assert.equal(relativeLuminance('#FFFFFF'), 1)
    assert.equal(relativeLuminance('#000000'), 0)
  })

  it('a razão é formatada no padrão brasileiro com uma casa decimal', () => {
    assert.equal(formatContrast(7.23), '7,2:1')
    assert.equal(formatContrast(21), '21,0:1')
  })

  it('uma cor escura sobre o fundo do texto não é legível; uma cor clara é', () => {
    assert.equal(isReadableOnText('#222222'), false)
    assert.equal(isReadableOnText('#E0B25A'), true)
    assert.ok(MIN_READABLE_CONTRAST === 4.5)
  })
})

describe('paleta', () => {
  it('é idêntica à lista do servidor (backend/src/npcCardColors.ts), na mesma ordem', () => {
    const source = readFileSync(new URL('../../../backend/src/npcCardColors.ts', import.meta.url), 'utf8')
    const block = source.match(/NPC_COLOR_PALETTE = \[([^\]]+)\]/)
    assert.ok(block, 'o servidor precisa declarar NPC_COLOR_PALETTE')
    const serverColors = [...block[1].matchAll(/'(#[0-9A-Fa-f]{6})'/g)].map((match) => match[1].toUpperCase())
    assert.deepEqual([...NPC_COLOR_PALETTE], serverColors)
  })

  it('toda cor da paleta é legível sobre o fundo de texto e sobre os fundos escuros da interface', () => {
    for (const color of NPC_COLOR_PALETTE) {
      assert.ok(contrastRatio(color, NPC_TEXT_BACKGROUND) >= MIN_READABLE_CONTRAST, `${color} sobre ${NPC_TEXT_BACKGROUND}`)
      assert.ok(contrastRatio(color, '#141821') >= MIN_READABLE_CONTRAST, `${color} sobre --surface`)
      assert.ok(contrastRatio(color, '#0c0e13') >= MIN_READABLE_CONTRAST, `${color} sobre --bg`)
    }
  })
})

describe('sugestão de cor (mesmo critério do servidor)', () => {
  it('sugere a primeira cor livre; com a paleta esgotada, repete a paleta em ordem', () => {
    assert.equal(suggestNpcColor([]), NPC_COLOR_PALETTE[0])
    assert.equal(suggestNpcColor([NPC_COLOR_PALETTE[0].toLowerCase()]), NPC_COLOR_PALETTE[1])
    const all = [...NPC_COLOR_PALETTE]
    assert.equal(suggestNpcColor(all), NPC_COLOR_PALETTE[all.length % NPC_COLOR_PALETTE.length])
  })
})
