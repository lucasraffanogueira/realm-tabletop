// Armazenamento das rolagens (COMANDO 079, itens 13-14). Um arquivo JSON por campanha em %APPDATA%\RealmTabletop\dice:
// pedidos de rolagem (roll_request) e registros de rolagem, com escrita atômica (temporário e troca).
// Toda operação que muda estado é síncrona: no processo local, dois cliques ou duas abas não interleavam a leitura e a gravação.
// Regras:
// - Pedido oficial é consumido na PRIMEIRA rolagem válida. Repetir a mesma rolagem devolve o registro já existente (sem novo sorteio).
// - Tipo de dado errado é recusado ANTES de sortear; o pedido continua aberto.
// - Pedido ignorado não pode mais ser rolado; a narrativa segue sem o resultado.
// - Rolagem livre é registrada como NÃO OFICIAL e não consome nem cumpre pedido algum.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { rollDice, type RandomInt, type RollResult, type RollSpec } from './diceEngine.js'

export const DICE_PURPOSE_MAX_CHARACTERS = 200
export const DICE_DC_MIN = 1
export const DICE_DC_MAX = 60
const CAMPAIGN_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface RollRequest {
  id: string
  campaignId: string
  turnId: string | null
  purpose: string
  dc: number | null
  spec: RollSpec
  status: 'open' | 'rolled' | 'ignored'
  rollId: string | null
  createdAt: string
  resolvedAt: string | null
}

export interface RollRecord {
  id: string
  campaignId: string
  kind: 'official' | 'free'
  requestId: string | null
  at: string
  spec: RollSpec
  dice: number[]
  kept: number[]
  total: number
}

interface CampaignDice {
  requests: RollRequest[]
  rolls: RollRecord[]
}

export type RollAttempt =
  | { status: 'rolled'; request: RollRequest; roll: RollRecord; replayed: boolean }
  | { status: 'not_found' }
  | { status: 'ignored' }
  | { status: 'mismatch'; expected: RollSpec }

export class DiceStore {
  // Diretório null = somente memória (testes).
  private readonly memory = new Map<string, CampaignDice>()

  constructor(private readonly directory: string | null) {}

  private load(campaignId: string): CampaignDice {
    const id = campaignId.toLowerCase()
    if (!CAMPAIGN_ID_PATTERN.test(id)) throw new Error('identificador de campanha inválido')
    if (this.directory === null) return this.memory.get(id) ?? { requests: [], rolls: [] }
    const path = join(this.directory, `dice-${id}.json`)
    if (!existsSync(path)) return { requests: [], rolls: [] }
    try {
      const data = JSON.parse(readFileSync(path, 'utf8')) as Partial<CampaignDice>
      return { requests: Array.isArray(data.requests) ? data.requests : [], rolls: Array.isArray(data.rolls) ? data.rolls : [] }
    } catch {
      // Arquivo ilegível: não é apagado e não é sobrescrito por um estado vazio; a operação falha de forma explícita.
      throw new Error('arquivo de rolagens ilegível')
    }
  }

  private save(campaignId: string, data: CampaignDice): void {
    const id = campaignId.toLowerCase()
    if (this.directory === null) {
      this.memory.set(id, data)
      return
    }
    mkdirSync(this.directory, { recursive: true })
    const path = join(this.directory, `dice-${id}.json`)
    const temp = `${path}.tmp-${process.pid}`
    writeFileSync(temp, JSON.stringify(data, null, 2), 'utf8')
    renameSync(temp, path)
  }

  createRequest(campaignId: string, input: { spec: RollSpec; purpose: string; dc: number | null; turnId: string | null }): RollRequest {
    const data = this.load(campaignId)
    const request: RollRequest = {
      id: randomUUID(),
      campaignId: campaignId.toLowerCase(),
      turnId: input.turnId,
      purpose: input.purpose.slice(0, DICE_PURPOSE_MAX_CHARACTERS),
      dc: input.dc,
      spec: input.spec,
      status: 'open',
      rollId: null,
      createdAt: new Date().toISOString(),
      resolvedAt: null,
    }
    data.requests.push(request)
    this.save(campaignId, data)
    return request
  }

  listRequests(campaignId: string): RollRequest[] {
    return this.load(campaignId).requests
  }

  listRolls(campaignId: string, limit: number): RollRecord[] {
    return this.load(campaignId).rolls.slice(-limit)
  }

  // Rolagem oficial de um pedido. Síncrona do início ao fim: o sorteio acontece uma vez, aqui.
  rollRequest(campaignId: string, requestId: string, expectedSpec: RollSpec, random?: RandomInt): RollAttempt {
    const data = this.load(campaignId)
    const request = data.requests.find((item) => item.id === requestId && item.campaignId === campaignId.toLowerCase())
    if (!request) return { status: 'not_found' }
    if (request.status === 'ignored') return { status: 'ignored' }
    if (request.status === 'rolled') {
      const roll = data.rolls.find((item) => item.id === request.rollId)
      if (roll) return { status: 'rolled', request, roll, replayed: true }
    }
    // Tipo, quantidade ou modo diferentes do pedido: recusado antes de qualquer sorteio.
    const s = request.spec
    if (s.faces !== expectedSpec.faces || s.count !== expectedSpec.count || s.mode !== expectedSpec.mode) return { status: 'mismatch', expected: s }
    const result: RollResult = rollDice(s, random)
    const roll: RollRecord = { id: randomUUID(), campaignId: request.campaignId, kind: 'official', requestId: request.id, at: new Date().toISOString(), spec: s, dice: result.dice, kept: result.kept, total: result.total }
    request.status = 'rolled'
    request.rollId = roll.id
    request.resolvedAt = roll.at
    data.rolls.push(roll)
    this.save(campaignId, data)
    return { status: 'rolled', request, roll, replayed: false }
  }

  ignoreRequest(campaignId: string, requestId: string): { status: 'ignored' | 'not_found' | 'already_rolled' } {
    const data = this.load(campaignId)
    const request = data.requests.find((item) => item.id === requestId && item.campaignId === campaignId.toLowerCase())
    if (!request) return { status: 'not_found' }
    if (request.status === 'rolled') return { status: 'already_rolled' }
    if (request.status === 'open') {
      request.status = 'ignored'
      request.resolvedAt = new Date().toISOString()
      this.save(campaignId, data)
    }
    return { status: 'ignored' }
  }

  // Rolagem livre: NÃO OFICIAL. Não altera pedidos nem é contada como cumprimento de solicitação.
  freeRoll(campaignId: string, spec: RollSpec, random?: RandomInt): RollRecord {
    const data = this.load(campaignId)
    const result = rollDice(spec, random)
    const roll: RollRecord = { id: randomUUID(), campaignId: campaignId.toLowerCase(), kind: 'free', requestId: null, at: new Date().toISOString(), spec, dice: result.dice, kept: result.kept, total: result.total }
    data.rolls.push(roll)
    this.save(campaignId, data)
    return roll
  }
}

// Texto curto da rolagem para o histórico (o narrador recebe o resultado factual). Não inclui nada além do pedido e dos valores.
// Rótulos gravados no histórico. A consolidação identifica rolagens oficiais por OFFICIAL_ROLL_LABEL.
export const OFFICIAL_ROLL_LABEL = 'Rolagem oficial'
export const FREE_ROLL_LABEL = 'Rolagem livre (não oficial)'

export function describeRoll(roll: RollRecord, purpose: string | null): string {
  const s = roll.spec
  const dice = s.mode === 'normal' ? `${s.count}d${s.faces}` : `d${s.faces} (${s.mode === 'advantage' ? 'vantagem' : 'desvantagem'})`
  const values = roll.dice.join(', ')
  const modifier = s.modifier === 0 ? '' : ` ${s.modifier > 0 ? '+' : '−'} ${Math.abs(s.modifier)}`
  const label = roll.kind === 'official' ? OFFICIAL_ROLL_LABEL : FREE_ROLL_LABEL
  return `${label}${purpose ? ` (${purpose})` : ''}: ${dice} → [${values}] → total ${roll.total}${modifier !== '' ? ` (inclui${modifier})` : ''}.`
}
