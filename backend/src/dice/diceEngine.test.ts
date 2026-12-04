// Motor de dados oficial (COMANDO 079, itens 13-14): validação estrita, faixas, vantagem/desvantagem e distribuição.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DiceSpecError, parseRollSpec, rollDice, type RandomInt } from './diceEngine.js'

// Gerador determinístico para testes de cálculo: devolve sempre o valor pedido pela sequência.
function sequence(values: number[]): RandomInt {
  let index = 0
  return (min, max) => {
    const value = values[index++]
    assert.ok(value !== undefined, 'sorteio além do previsto')
    assert.ok(value >= min && value <= max, `valor ${value} fora de [${min}, ${max}]`)
    return value
  }
}

describe('parseRollSpec: validação antes de qualquer sorteio', () => {
  it('aceita os tipos oficiais e recusa outros', () => {
    for (const faces of [4, 6, 8, 10, 12, 20, 100]) assert.equal(parseRollSpec({ faces, count: 1 }).faces, faces)
    for (const faces of [2, 7, 13, 1000, '20', null]) assert.throws(() => parseRollSpec({ faces }), DiceSpecError)
  })

  it('limita quantidade de 1 a 20 e exige inteiro', () => {
    assert.equal(parseRollSpec({ faces: 6, count: 20 }).count, 20)
    for (const count of [0, 21, 1.5, -1, '3']) assert.throws(() => parseRollSpec({ faces: 6, count }), DiceSpecError)
  })

  it('limita o modificador a -99..99 e exige inteiro', () => {
    assert.equal(parseRollSpec({ faces: 20, modifier: -99 }).modifier, -99)
    for (const modifier of [100, -100, 2.5, 'x']) assert.throws(() => parseRollSpec({ faces: 20, modifier }), DiceSpecError)
  })

  it('vantagem e desvantagem valem somente para um d20 único', () => {
    assert.equal(parseRollSpec({ faces: 20, count: 1, mode: 'advantage' }).mode, 'advantage')
    assert.throws(() => parseRollSpec({ faces: 6, count: 1, mode: 'advantage' }), DiceSpecError)
    assert.throws(() => parseRollSpec({ faces: 20, count: 2, mode: 'disadvantage' }), DiceSpecError)
    assert.throws(() => parseRollSpec({ faces: 20, mode: 'reroll' }), DiceSpecError)
  })
})

describe('rollDice: cálculo a partir dos valores sorteados', () => {
  it('soma cada dado individual e aplica o modificador', () => {
    const result = rollDice(parseRollSpec({ faces: 6, count: 3, modifier: 2 }), sequence([6, 1, 4]))
    assert.deepEqual(result.dice, [6, 1, 4])
    assert.deepEqual(result.kept, [6, 1, 4])
    assert.equal(result.total, 13)
  })

  it('vantagem mantém o maior dos dois d20 e desvantagem o menor', () => {
    const adv = rollDice(parseRollSpec({ faces: 20, mode: 'advantage', modifier: 3 }), sequence([7, 15]))
    assert.deepEqual(adv.dice, [7, 15])
    assert.deepEqual(adv.kept, [15])
    assert.equal(adv.total, 18)
    const dis = rollDice(parseRollSpec({ faces: 20, mode: 'disadvantage' }), sequence([7, 15]))
    assert.deepEqual(dis.kept, [7])
    assert.equal(dis.total, 7)
  })

  it('d100 sorteia de 1 a 100 diretamente (sem zero e sem somar dois d10)', () => {
    const calls: Array<[number, number]> = []
    const spy: RandomInt = (min, max) => {
      calls.push([min, max])
      return max - 1 // maior face válida: 100 para d100
    }
    const result = rollDice(parseRollSpec({ faces: 100, count: 2 }), spy)
    // randomInt(min, max) tem máximo exclusivo: (1, 101) produz exatamente 1..100.
    assert.deepEqual(calls, [[1, 101], [1, 101]])
    assert.deepEqual(result.dice, [100, 100])
  })
})

describe('rollDice com o gerador real (crypto.randomInt)', () => {
  it('todos os valores ficam dentro das faces e nunca são zero', () => {
    for (const faces of [4, 6, 8, 10, 12, 20, 100] as const) {
      for (let i = 0; i < 2000; i++) {
        const result = rollDice(parseRollSpec({ faces, count: 3 }))
        for (const value of result.dice) assert.ok(value >= 1 && value <= faces, `d${faces} produziu ${value}`)
      }
    }
  })

  it('distribuição sem viés aparente em 100.000 lançamentos de d20 (faixa larga, sem prova estatística)', () => {
    const counts = new Array<number>(21).fill(0)
    const spec = parseRollSpec({ faces: 20 })
    for (let i = 0; i < 100_000; i++) counts[rollDice(spec).dice[0]]++
    // Esperado: 5.000 por face (σ ≈ 70). Faixa de ±5% fica a mais de 3,5σ do esperado.
    for (let face = 1; face <= 20; face++) {
      assert.ok(counts[face] >= 4750 && counts[face] <= 5250, `face ${face} apareceu ${counts[face]} vezes`)
    }
  })

  it('d100 cobre toda a faixa 1..100 sem faltar extremos em 100.000 lançamentos', () => {
    const seen = new Set<number>()
    const spec = parseRollSpec({ faces: 100 })
    for (let i = 0; i < 100_000; i++) seen.add(rollDice(spec).dice[0])
    assert.equal(seen.size, 100)
    assert.ok(seen.has(1) && seen.has(100))
  })

  it('o módulo não usa Math.random para sorteio oficial', () => {
    const source = readFileSync(new URL('./diceEngine.ts', import.meta.url), 'utf8')
    assert.equal(source.includes('Math.random'), false)
    assert.ok(source.includes("from 'node:crypto'"))
  })
})
