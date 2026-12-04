import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { DESCRIPTION_MAX_LENGTH, NAME_MAX_LENGTH, isValidCampaignId, parseNewCampaign } from './campaignInput.js'

describe('validação de criação de campanha', () => {
  it('aceita nome válido e remove espaços das extremidades', () => {
    const r = parseNewCampaign({ name: '   A Coroa de Cinzas  ' })
    assert.deepEqual(r, { ok: true, data: { name: 'A Coroa de Cinzas', description: null } })
  })

  it('descrição omitida vira null', () => {
    const r = parseNewCampaign({ name: 'Campanha' })
    assert.equal(r.ok && r.data.description, null)
  })

  it('descrição só com espaços vira null', () => {
    const r = parseNewCampaign({ name: 'Campanha', description: '   ' })
    assert.equal(r.ok && r.data.description, null)
  })

  it('rejeita nome vazio e nome só com espaços', () => {
    assert.equal(parseNewCampaign({ name: '' }).ok, false)
    assert.equal(parseNewCampaign({ name: '   \t  ' }).ok, false)
  })

  it('rejeita nome ausente', () => {
    const r = parseNewCampaign({ description: 'sem nome' })
    assert.equal(r.ok, false)
  })

  it('rejeita tipos inválidos', () => {
    assert.equal(parseNewCampaign({ name: 123 }).ok, false)
    assert.equal(parseNewCampaign({ name: null }).ok, false)
    assert.equal(parseNewCampaign({ name: ['x'] }).ok, false)
    assert.equal(parseNewCampaign({ name: 'ok', description: 42 }).ok, false)
    assert.equal(parseNewCampaign({ name: 'ok', description: { a: 1 } }).ok, false)
    assert.equal(parseNewCampaign(null).ok, false)
    assert.equal(parseNewCampaign('texto').ok, false)
    assert.equal(parseNewCampaign([{ name: 'x' }]).ok, false)
    assert.equal(parseNewCampaign(undefined).ok, false)
  })

  it('rejeita campos desconhecidos', () => {
    assert.equal(parseNewCampaign({ name: 'ok', id: 'meu-id' }).ok, false)
    assert.equal(parseNewCampaign({ name: 'ok', createdAt: '2020-01-01' }).ok, false)
  })

  it('aceita nome com exatamente 150 caracteres e rejeita 151', () => {
    assert.equal(parseNewCampaign({ name: 'a'.repeat(NAME_MAX_LENGTH) }).ok, true)
    assert.equal(parseNewCampaign({ name: 'a'.repeat(NAME_MAX_LENGTH + 1) }).ok, false)
  })

  it('conta caracteres e não unidades UTF-16 (emoji conta como um caractere)', () => {
    const name = '🎲'.repeat(NAME_MAX_LENGTH)
    assert.equal(parseNewCampaign({ name }).ok, true)
    assert.equal(parseNewCampaign({ name: name + '🎲' }).ok, false)
  })

  it('aceita descrição com exatamente 10.000 caracteres e rejeita 10.001', () => {
    assert.equal(parseNewCampaign({ name: 'ok', description: 'd'.repeat(DESCRIPTION_MAX_LENGTH) }).ok, true)
    assert.equal(parseNewCampaign({ name: 'ok', description: 'd'.repeat(DESCRIPTION_MAX_LENGTH + 1) }).ok, false)
  })
})

describe('validação de identificador de campanha', () => {
  it('aceita UUID válido em minúsculas e maiúsculas', () => {
    assert.equal(isValidCampaignId('c5613263-1af6-46d1-98a3-a03b8b571caa'), true)
    assert.equal(isValidCampaignId('C5613263-1AF6-46D1-98A3-A03B8B571CAA'), true)
  })

  it('rejeita formatos inválidos, tipos errados e texto com SQL', () => {
    assert.equal(isValidCampaignId('abc'), false)
    assert.equal(isValidCampaignId(''), false)
    assert.equal(isValidCampaignId("1' OR '1'='1"), false)
    assert.equal(isValidCampaignId('c5613263-1af6-46d1-98a3-a03b8b571ca'), false)
    assert.equal(isValidCampaignId(' c5613263-1af6-46d1-98a3-a03b8b571caa'), false)
    assert.equal(isValidCampaignId(undefined), false)
    assert.equal(isValidCampaignId(123), false)
  })
})