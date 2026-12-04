// Motor de dados oficial (COMANDO 079, itens 13-14). O sorteio acontece somente aqui, no backend,
// com crypto.randomInt, que é uniforme por face. Nada no frontend decide ou altera um resultado.
import { randomInt } from 'node:crypto'

export const DIE_FACES = [4, 6, 8, 10, 12, 20, 100] as const
export type DieFaces = (typeof DIE_FACES)[number]
export const MAX_DICE_PER_ROLL = 20
export const MAX_MODIFIER = 99
export type RollMode = 'normal' | 'advantage' | 'disadvantage'

export interface RollSpec {
  faces: DieFaces
  count: number
  modifier: number
  mode: RollMode
}

export interface RollResult {
  spec: RollSpec
  // Valores individuais de cada dado, na ordem do sorteio. Em vantagem/desvantagem, são os dois d20 lançados.
  dice: number[]
  // Valores que entram no total (um por dado; em vantagem/desvantagem, o escolhido entre os dois).
  kept: number[]
  total: number
}

export type RandomInt = (min: number, max: number) => number

export class DiceSpecError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DiceSpecError'
  }
}

// Valida a solicitação. Qualquer valor fora da faixa é recusado antes de qualquer sorteio.
export function parseRollSpec(input: { faces?: unknown; count?: unknown; modifier?: unknown; mode?: unknown }): RollSpec {
  const faces = input.faces
  if (typeof faces !== 'number' || !(DIE_FACES as readonly number[]).includes(faces)) {
    throw new DiceSpecError('Tipo de dado inválido. Use d4, d6, d8, d10, d12, d20 ou d100.')
  }
  const count = input.count === undefined ? 1 : input.count
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > MAX_DICE_PER_ROLL) {
    throw new DiceSpecError(`Quantidade de dados inválida. Use de 1 a ${MAX_DICE_PER_ROLL}.`)
  }
  const modifier = input.modifier === undefined ? 0 : input.modifier
  if (typeof modifier !== 'number' || !Number.isInteger(modifier) || Math.abs(modifier) > MAX_MODIFIER) {
    throw new DiceSpecError(`Modificador inválido. Use um inteiro entre -${MAX_MODIFIER} e ${MAX_MODIFIER}.`)
  }
  const mode = input.mode === undefined ? 'normal' : input.mode
  if (mode !== 'normal' && mode !== 'advantage' && mode !== 'disadvantage') {
    throw new DiceSpecError('Modo inválido. Use normal, advantage ou disadvantage.')
  }
  // Vantagem e desvantagem são regras de teste de d20 único (D&D 5e 2014); não se aplicam a lotes nem a outros dados.
  if (mode !== 'normal' && (faces !== 20 || count !== 1)) {
    throw new DiceSpecError('Vantagem e desvantagem valem apenas para um d20.')
  }
  return { faces: faces as DieFaces, count, modifier, mode }
}

// Sorteia uma face uniforme entre 1 e `faces`. d100 usa 1..100 diretamente, sem somar dois d10 (sem viés nem zero).
function rollOne(faces: number, random: RandomInt): number {
  return random(1, faces + 1)
}

export function rollDice(spec: RollSpec, random: RandomInt = randomInt): RollResult {
  if (spec.mode === 'normal') {
    const dice = Array.from({ length: spec.count }, () => rollOne(spec.faces, random))
    const total = dice.reduce((sum, value) => sum + value, 0) + spec.modifier
    return { spec, dice, kept: dice, total }
  }
  // Dois d20; mantém o maior (vantagem) ou o menor (desvantagem).
  const first = rollOne(20, random)
  const second = rollOne(20, random)
  const chosen = spec.mode === 'advantage' ? Math.max(first, second) : Math.min(first, second)
  return { spec, dice: [first, second], kept: [chosen], total: chosen + spec.modifier }
}
