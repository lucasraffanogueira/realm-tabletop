// COMANDO 078: faixa de HUD da narração e validação do retrato no navegador (funções puras).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isHudLine, splitHudLine } from '../../src/utils/narrativeLayout.ts'
import { portraitFileError, PORTRAIT_MAX_BYTES } from '../../src/api/portraitsApi.ts'

describe('splitHudLine', () => {
  it('separa a primeira linha [ILWR] e preserva todo o resto', () => {
    const content = '[ILWR] 📍 Praça das Lanternas | 🕰️ Noite\n\nA névoa sobe.\nLinha 2.'
    const { hud, body } = splitHudLine(content)
    assert.equal(hud, '[ILWR] 📍 Praça das Lanternas | 🕰️ Noite')
    assert.equal(body, 'A névoa sobe.\nLinha 2.')
  })

  it('reconhece a linha de cena entre barras verticais', () => {
    assert.equal(isHudLine('| 23h29 | Domingo, 18 de Mirtul | Songfarla |'), true)
    assert.equal(isHudLine('| só uma |'), false)
  })

  it('não mexe em texto comum, nem deixa a mensagem vazia quando só há HUD', () => {
    assert.deepEqual(splitHudLine('A névoa sobe.'), { hud: null, body: 'A névoa sobe.' })
    assert.deepEqual(splitHudLine('[ILWR] só a faixa'), { hud: null, body: '[ILWR] só a faixa' })
    assert.equal(isHudLine('[ILWR] ' + 'x'.repeat(500)), false)
  })
})

describe('portraitFileError', () => {
  it('aceita PNG, JPEG e WebP dentro do limite de 20 MB; recusa SVG, vazio e excesso', () => {
    assert.equal(portraitFileError({ size: 100, type: 'image/png' }), null)
    assert.equal(portraitFileError({ size: 100, type: 'image/jpeg' }), null)
    assert.equal(portraitFileError({ size: 100, type: 'image/webp' }), null)
    assert.match(portraitFileError({ size: 100, type: 'image/svg+xml' }) ?? '', /SVG/)
    assert.ok(portraitFileError({ size: 0, type: 'image/png' }))
    assert.match(portraitFileError({ size: PORTRAIT_MAX_BYTES + 1, type: 'image/png' }) ?? '', /20 MB/)
  })
})
