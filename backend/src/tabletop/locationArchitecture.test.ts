// Arquitetura da proposta (etapa 4): uma afirmação só é "confirmada" com um id de fonte que existe. Sem fonte válida, vira
// inferência e é contada como rebaixada. Lacunas viram perguntas. O prompt numera as fontes e manda citar o id.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildProposalPrompt, readArchitecture, readProposal, type ContextSource } from './locationAi.js'

const SOURCE_IDS = new Set(['S1', 'S2'])

describe('arquitetura: confirmado só com fonte', () => {
  it('afirmação com id de fonte existente fica confirmada, com a fonte citada', () => {
    const reading = readArchitecture({ confirmed: [{ text: 'O palácio tem três andares.', source: 'S2' }] }, SOURCE_IDS)
    assert.deepEqual(reading.confirmed, [{ text: 'O palácio tem três andares.', source: 'S2' }])
    assert.equal(reading.demoted, 0)
    assert.deepEqual(reading.inferred, [])
  })

  it('afirmação com fonte inexistente vira inferência e conta como rebaixada', () => {
    const reading = readArchitecture({ confirmed: [{ text: 'Há uma cripta.', source: 'S9' }] }, SOURCE_IDS)
    assert.deepEqual(reading.confirmed, [])
    assert.deepEqual(reading.inferred, [{ text: 'Há uma cripta.' }])
    assert.equal(reading.demoted, 1)
  })

  it('afirmação marcada como confirmada sem fonte nenhuma também vira inferência', () => {
    const reading = readArchitecture({ confirmed: [{ text: 'A sala tem lareira.' }] }, SOURCE_IDS)
    assert.deepEqual(reading.confirmed, [])
    assert.equal(reading.demoted, 1)
    assert.deepEqual(reading.inferred, [{ text: 'A sala tem lareira.' }])
  })

  it('inferências aceitam texto puro ou objeto; lacunas viram perguntas', () => {
    const reading = readArchitecture(
      { inferred: ['Porta de serviço nos fundos', { text: 'Escada de acesso ao telhado' }], gaps: [{ question: 'Há um segundo andar?' }, 'Quantas janelas?'] },
      SOURCE_IDS,
    )
    assert.deepEqual(reading.inferred, [{ text: 'Porta de serviço nos fundos' }, { text: 'Escada de acesso ao telhado' }])
    assert.deepEqual(reading.gaps, ['Há um segundo andar?', 'Quantas janelas?'])
  })

  it('listas longas são limitadas e entradas inválidas são descartadas sem erro', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ text: `Item ${i + 1}`, source: 'S1' }))
    const reading = readArchitecture({ confirmed: [...many, null, 42, { text: '', source: 'S1' }] }, SOURCE_IDS)
    assert.equal(reading.confirmed.length, 12, 'no máximo 12 confirmados')
    assert.deepEqual(readArchitecture('lixo', SOURCE_IDS), { confirmed: [], inferred: [], gaps: [], demoted: 0 })
  })

  it('a leitura do rascunho avisa quando alguma afirmação foi rebaixada', () => {
    const reading = readProposal({ architecture: { confirmed: [{ text: 'Há uma cripta.', source: 'S9' }] } }, { characterIds: new Set(), existingNames: [], sourceIds: SOURCE_IDS }, false)
    assert.equal(reading.architecture.demoted, 1)
    assert.ok(reading.notices.some((n) => n.includes('não têm fonte na campanha') && n.includes('inferência')), 'aviso de rebaixamento')
  })
})

describe('prompt: fontes numeradas e regra de citação', () => {
  const sources: ContextSource[] = [{ id: 'S1', kind: 'memoria', label: 'Memória da campanha', text: 'O reino de Alinor tem capital no palácio.' }]
  const base = { campaignName: 'Alinor', detectedName: 'Aposentos de Liander', detectedLocation: 'Palácio de Alinor', environment: 'interior' as const, excerpt: 'Lia entra.', existingNames: [], characters: [], mapPrompt: '' }

  it('lista as fontes com o id, o tipo e o texto, e manda citar o id para o que é confirmado', () => {
    const prompt = buildProposalPrompt({ ...base, sources })
    assert.ok(prompt.user.includes('[S1] (Memória da campanha) O reino de Alinor tem capital no palácio.'))
    assert.ok(prompt.system.includes('"confirmed"') && prompt.system.includes('"source"'))
    assert.ok(prompt.system.includes('não afirme como confirmado') || prompt.system.includes('Não afirme como confirmado'))
  })

  it('sem fontes, o prompt diz que não há informação estabelecida', () => {
    const prompt = buildProposalPrompt({ ...base, sources: [] })
    assert.ok(prompt.user.includes('(nenhuma fonte: não há informação estabelecida sobre este lugar)'))
  })
})
