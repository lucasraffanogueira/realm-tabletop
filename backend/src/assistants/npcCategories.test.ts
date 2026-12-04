// Assistente de NPC: as categorias que o usuário escreve são mantidas. O modelo recebe a regra (categoria que combina com um
// campo vai nele; as demais viram "## Título" nas notas) e o plano aceita seções em Markdown nas notas. Sem chamada real.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { NPC_SYSTEM_TEXT, planNpcOperations } from './npcAssistant.js'

describe('assistente de NPC: categorias do usuário', () => {
  it('o texto de regras manda manter as categorias e transformar as que não têm campo em seções com título nas notas', () => {
    assert.match(NPC_SYSTEM_TEXT, /CATEGORIAS DO USUÁRIO/)
    assert.match(NPC_SYSTEM_TEXT, /"## Título"/)
    assert.match(NPC_SYSTEM_TEXT, /Não descarte categoria/)
  })

  it('criar ficha com seções em Markdown nas notas é aceito e as seções chegam inteiras ao plano', () => {
    const notes = '## Habilidades\nLâmina curva, passo silencioso.\n\n## Equipamento\nCapa cinza e adaga de osso.\n'
    const plan = planNpcOperations([], [{ op: 'create_npc', fields: { name: 'Nalmira Qiral', appearance: 'Alta, olhos âmbar.', notes }, inferences: [] }])
    assert.equal(plan.items[0].status, 'ok', plan.items[0].reason ?? '')
    const after = plan.items[0].after as { notes?: string; appearance?: string }
    assert.equal(after.appearance, 'Alta, olhos âmbar.')
    assert.match(after.notes ?? '', /## Habilidades\nLâmina curva/)
    assert.match(after.notes ?? '', /## Equipamento\nCapa cinza/)
  })
})
