// Validação das NPC Cards (COMANDO 074): recusas com mensagem clara, limites sem corte, cor hexadecimal e formas do corpo.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { NPC_COLOR_PALETTE, normalizeNpcColor, pickDefaultNpcColor } from './npcCardColors.js'
import {
  NPC_TAG_MAX,
  NPC_TAGS_MAX,
  parseCreateNpcCard,
  parseNpcCardId,
  parseNpcCardOrder,
  parseNpcCardState,
  parseNpcDeleteConfirmation,
  parseNpcRestoreRequest,
  parseNpcRevisionVersion,
  parsePatchNpcCard,
} from './npcCardInput.js'

describe('cores: formato canônico #RRGGBB', () => {
  it('aceita #RGB e #RRGGBB em qualquer caixa e devolve #RRGGBB em maiúsculas', () => {
    assert.equal(normalizeNpcColor('#abc'), '#AABBCC')
    assert.equal(normalizeNpcColor('#A1b2C3'), '#A1B2C3')
    assert.equal(normalizeNpcColor('#e0b25a'), '#E0B25A')
  })

  it('recusa qualquer texto que não seja hexadecimal (nome de cor, rgb(), sem #, tamanhos errados)', () => {
    for (const bad of ['red', 'rgb(1,2,3)', 'E0B25A', '#E0B25', '#E0B25AA', '#GGGGGG', '#', '', ' #E0B25A', 'url(x)']) {
      assert.equal(normalizeNpcColor(bad), null, `deveria recusar ${JSON.stringify(bad)}`)
    }
  })

  it('a cor ausente no cadastro é escolhida pelo servidor; a cor informada é respeitada', () => {
    const parsed = parseCreateNpcCard({ name: 'Guarda' })
    assert.equal(parsed.ok, true)
    if (parsed.ok) assert.equal(parsed.value.color, null)
    const withColor = parseCreateNpcCard({ name: 'Guarda', color: '#56ccf2' })
    assert.equal(withColor.ok && withColor.value.color, '#56CCF2')
  })

  it('cor inválida no cadastro é recusada com mensagem, sem gravar nada', () => {
    const parsed = parseCreateNpcCard({ name: 'Guarda', color: 'azul' })
    assert.equal(parsed.ok, false)
    if (!parsed.ok) assert.match(parsed.error, /hexadecimal/)
  })

  it('a alteração não aceita cor nula (apagar a cor não é uma operação prevista)', () => {
    const parsed = parsePatchNpcCard({ expectedVersion: 1, color: null })
    assert.equal(parsed.ok, false)
  })
})

describe('escolha automática da cor', () => {
  it('usa a primeira cor da paleta que ainda não está em uso na campanha', () => {
    assert.equal(pickDefaultNpcColor([]), NPC_COLOR_PALETTE[0])
    assert.equal(pickDefaultNpcColor([NPC_COLOR_PALETTE[0]]), NPC_COLOR_PALETTE[1])
    assert.equal(pickDefaultNpcColor([NPC_COLOR_PALETTE[0], NPC_COLOR_PALETTE[2]]), NPC_COLOR_PALETTE[1])
  })

  it('compara sem diferenciar maiúsculas e, com a paleta esgotada, repete a paleta em ordem', () => {
    assert.equal(pickDefaultNpcColor([NPC_COLOR_PALETTE[0].toLowerCase()]), NPC_COLOR_PALETTE[1])
    const all = [...NPC_COLOR_PALETTE]
    assert.equal(pickDefaultNpcColor(all), NPC_COLOR_PALETTE[all.length % NPC_COLOR_PALETTE.length])
  })

  it('a paleta contém apenas cores hexadecimais válidas e sem repetição', () => {
    for (const color of NPC_COLOR_PALETTE) assert.equal(normalizeNpcColor(color), color)
    assert.equal(new Set(NPC_COLOR_PALETTE).size, NPC_COLOR_PALETTE.length)
  })
})

describe('nome, textos e etiquetas', () => {
  it('o nome é obrigatório, sem quebras de linha e com até 120 caracteres', () => {
    assert.equal(parseCreateNpcCard({}).ok, false)
    assert.equal(parseCreateNpcCard({ name: '   ' }).ok, false)
    assert.equal(parseCreateNpcCard({ name: 'linha\nquebrada' }).ok, false)
    assert.equal(parseCreateNpcCard({ name: 'a'.repeat(121) }).ok, false)
    const ok = parseCreateNpcCard({ name: '  Capitã Mira  ' })
    assert.equal(ok.ok && ok.value.name, 'Capitã Mira')
  })

  it('texto acima do limite é recusado, nunca cortado', () => {
    const parsed = parseCreateNpcCard({ name: 'X', notes: 'n'.repeat(20001) })
    assert.equal(parsed.ok, false)
    if (!parsed.ok) assert.match(parsed.error, /Notas livres.*20\.000.*não é cortado/)
  })

  it('campos de texto ausentes viram vazio; caracteres de controle binários são recusados', () => {
    const parsed = parseCreateNpcCard({ name: 'X', role: 'Guarda da ponte' })
    assert.equal(parsed.ok && parsed.value.role, 'Guarda da ponte')
    assert.equal(parsed.ok && parsed.value.appearance, '')
    assert.equal(parseCreateNpcCard({ name: 'X', notes: 'texto\u0000' }).ok, false)
  })

  it('etiquetas: sem repetição, até 10, até 40 caracteres cada; excesso é recusado', () => {
    const repeated = parseCreateNpcCard({ name: 'X', tags: ['guarda', ' guarda ', 'ponte'] })
    assert.deepEqual(repeated.ok && repeated.value.tags, ['guarda', 'ponte'])
    const many = Array.from({ length: NPC_TAGS_MAX + 1 }, (_, i) => `t${i}`)
    assert.equal(parseCreateNpcCard({ name: 'X', tags: many }).ok, false)
    assert.equal(parseCreateNpcCard({ name: 'X', tags: ['t'.repeat(NPC_TAG_MAX + 1)] }).ok, false)
  })

  it('enabled precisa ser verdadeiro ou falso', () => {
    assert.equal(parseCreateNpcCard({ name: 'X', enabled: 'sim' }).ok, false)
    const disabled = parseCreateNpcCard({ name: 'X', enabled: false })
    assert.equal(disabled.ok, true)
    if (disabled.ok) assert.equal(disabled.value.enabled, false)
  })
})

describe('alteração: versão obrigatória e pelo menos um campo', () => {
  it('exige expectedVersion inteiro e positivo', () => {
    assert.equal(parsePatchNpcCard({ name: 'X' }).ok, false)
    assert.equal(parsePatchNpcCard({ expectedVersion: 0, name: 'X' }).ok, false)
    assert.equal(parsePatchNpcCard({ expectedVersion: 1.5, name: 'X' }).ok, false)
    assert.equal(parsePatchNpcCard({ expectedVersion: '1', name: 'X' }).ok, false)
  })

  it('sem nenhum campo para alterar, recusa', () => {
    const parsed = parsePatchNpcCard({ expectedVersion: 2 })
    assert.equal(parsed.ok, false)
  })

  it('um campo válido passa e só ele entra no patch', () => {
    const parsed = parsePatchNpcCard({ expectedVersion: 3, personality: 'Desconfiada' })
    assert.equal(parsed.ok, true)
    if (parsed.ok) assert.deepEqual(parsed.value.patch, { personality: 'Desconfiada' })
  })
})

describe('estado, ordem, confirmação de exclusão e restauração', () => {
  it('estado exige enabled ou archived booleanos', () => {
    assert.equal(parseNpcCardState({}).ok, false)
    assert.equal(parseNpcCardState({ enabled: 'x' }).ok, false)
    assert.equal(parseNpcCardState({ archived: true }).ok, true)
  })

  it('ordem: lista de identificadores de fichas, sem repetição', () => {
    const id = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f'
    assert.equal(parseNpcCardOrder({ orderedIds: [id] }).ok, true)
    assert.equal(parseNpcCardOrder({ orderedIds: [id, id] }).ok, false)
    assert.equal(parseNpcCardOrder({ orderedIds: ['nao-e-id'] }).ok, false)
    assert.equal(parseNpcCardOrder({}).ok, false)
  })

  it('exclusão exige o campo confirmName (o nome é conferido depois, no servidor)', () => {
    assert.equal(parseNpcDeleteConfirmation(undefined).ok, false)
    assert.equal(parseNpcDeleteConfirmation({}).ok, false)
    assert.equal(parseNpcDeleteConfirmation({ confirmName: 'Mira' }).ok, true)
  })

  it('restauração exige expectedVersion; versões e identificadores têm formato estrito', () => {
    assert.equal(parseNpcRestoreRequest({}).ok, false)
    assert.equal(parseNpcRestoreRequest({ expectedVersion: 4 }).ok, true)
    assert.equal(parseNpcRevisionVersion('0').ok, false)
    assert.equal(parseNpcRevisionVersion('3').ok, true)
    assert.equal(parseNpcCardId('../../etc').ok, false)
  })
})
