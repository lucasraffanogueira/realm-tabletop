// Funções puras da biblioteca de cenários: texto de pesquisa, escala e área em metros, geometria da imagem.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { areaLabel, artRect, clampOpacity, clampScale, defaultOrigin, fileSizeLabel, fitScaleToMap, formatMeters, nudgeOrigin, normalizeText, scaleLabel, UNIT_PER_CELL_SIDE } from '../../src/utils/tabletopScenarios.ts'

describe('pesquisa e textos', () => {
  it('pesquisa ignora acento e caixa; decimais usam vírgula', () => {
    assert.equal(normalizeText('Estalagem Pôr-do-Sol'), 'estalagem por-do-sol')
    assert.equal(normalizeText('  VILA de Brumas '), 'vila de brumas')
    assert.equal(formatMeters(1.5), '1,5 m')
    assert.equal(formatMeters(3), '3 m')
    assert.equal(scaleLabel(1.5), '1 casa = 1,5 m')
    assert.equal(areaLabel(12, 10, 1.5), '18 m × 15 m')
  })

  it('tamanho do arquivo em KB ou MB, com vírgula', () => {
    assert.equal(fileSizeLabel(2.4 * 1024 * 1024), '2,4 MB')
    assert.equal(fileSizeLabel(300 * 1024), '300 KB')
  })
})

describe('geometria da imagem (camada visual)', () => {
  it('o retângulo da imagem é a largura e a altura em pixels vezes a escala, a partir da origem', () => {
    assert.deepEqual(artRect({ pixelWidth: 800, pixelHeight: 600, originX: -10, originY: 4, scale: 0.5 }), { x: -10, y: 4, width: 400, height: 300 })
  })

  it('"ajustar à largura" faz a imagem cobrir (colunas + linhas) × 32 unidades, e a escala fica dentro do limite', () => {
    const scale = fitScaleToMap(1000, 12, 10)
    assert.equal(scale, ((12 + 10) * UNIT_PER_CELL_SIDE) / 1000)
    assert.ok(artRect({ pixelWidth: 1000, pixelHeight: 500, originX: 0, originY: 0, scale }).width > 0)
    assert.equal(clampScale(0), 0.01, 'escala mínima')
    assert.equal(clampScale(1e9), 100, 'escala máxima')
    assert.equal(clampScale(Number.NaN), 1)
  })

  it('origem padrão fica no canto esquerdo do losango do mapa; ajuste fino anda em unidades do mapa', () => {
    assert.deepEqual(defaultOrigin(10), { x: -320, y: 0 })
    assert.deepEqual(nudgeOrigin({ x: 1, y: 2 }, -1, 0), { x: 0, y: 2 })
    assert.deepEqual(nudgeOrigin({ x: 1, y: 2 }, 0, 1, 0.5), { x: 1, y: 2.5 })
  })

  it('opacidade fica entre 0 e 1, arredondada em centésimos', () => {
    assert.equal(clampOpacity(1.7), 1)
    assert.equal(clampOpacity(-3), 0)
    assert.equal(clampOpacity(0.456), 0.46)
    assert.equal(clampOpacity(Number.NaN), 0.85)
  })
})
