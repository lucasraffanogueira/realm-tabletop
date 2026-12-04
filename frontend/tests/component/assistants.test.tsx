// Janela dos assistentes de IA: instruções → prévia → confirmar/cancelar. Servidor simulado (nenhuma chamada real ao modelo).
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createRef } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { AssistantDialog } from '../../src/components/AssistantDialog'
import { installFetch, json, type RecordedCall } from './fetchMock.ts'

const CAMPAIGN = '2f4c1a9e-7b3d-4e5f-8a6b-1c2d3e4f5a6b'
const restorers: Array<() => void> = []
afterEach(() => {
  cleanup()
  while (restorers.length > 0) restorers.pop()?.()
})

const planBody = {
  provider: 'modelo-falso',
  durationMs: 1200,
  items: [
    { index: 0, status: 'ok', reason: null, summary: 'Criar pasta "Aliados"', op: { op: 'create_folder', title: 'Aliados' }, before: null, after: null },
    { index: 1, status: 'ok', reason: null, summary: 'Atualizar seção "Perfil" (acrescentar texto)', op: {}, before: { title: 'Perfil', content: 'Nome: Kael' }, after: { title: 'Perfil', content: 'Nome: Kael\nIdade: 25' } },
    { index: 2, status: 'rejected', reason: 'já existe uma seção "Zoro" (duplicata)', summary: 'Criar seção "Zoro"', op: null, before: null, after: null },
  ],
  operations: [{ op: 'create_folder', title: 'Aliados' }, { op: 'update_section' }],
  expected: { folders: {}, sections: { s1: 1 } },
}

function mount(kind: 'character-data' | 'npc', routes: Parameters<typeof installFetch>[0]) {
  const mock = installFetch(routes)
  restorers.push(mock.restore)
  const events = { closed: 0, applied: 0 }
  render(<AssistantDialog campaignId={CAMPAIGN} kind={kind} returnFocusRef={createRef()} onClose={() => (events.closed += 1)} onApplied={() => (events.applied += 1)} />)
  return { calls: mock.calls as RecordedCall[], events }
}

describe('assistente de IA: janela', () => {
  it('gera a prévia (ok e recusadas com motivo), cancelar não grava nada e fecha', async () => {
    const { calls, events } = mount('character-data', [{ method: 'POST', pattern: /assistants\/character-data\/plan$/, respond: () => json(200, planBody) }])
    assert.equal((screen.getByRole('button', { name: 'Gerar prévia' }) as HTMLButtonElement).disabled, true, 'sem instrução não gera')
    fireEvent.change(screen.getByLabelText('Instruções'), { target: { value: 'crie a pasta Aliados' } })
    fireEvent.click(screen.getByRole('button', { name: 'Gerar prévia' }))
    await screen.findByText(/2 operações válidas, 1 recusada/)
    assert.ok(screen.getByText('Criar pasta "Aliados"'))
    assert.match(screen.getByText(/Motivo: já existe uma seção/).textContent ?? '', /duplicata/)
    assert.ok(screen.getByText('content — antes'))
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancelar' })[0])
    assert.equal(events.closed, 1)
    assert.equal(calls.filter((c) => c.url.endsWith('/apply')).length, 0, 'cancelar não chama aplicar')
    assert.deepEqual(calls[0].body, { instruction: 'crie a pasta Aliados' })
  })

  it('aplicar exige confirmação em dois passos e envia só as operações validadas com confirm:true', async () => {
    const { calls, events } = mount('character-data', [
      { method: 'POST', pattern: /character-data\/plan$/, respond: () => json(200, planBody) },
      { method: 'POST', pattern: /character-data\/apply$/, respond: () => json(200, { applied: 2 }) },
    ])
    fireEvent.change(screen.getByLabelText('Instruções'), { target: { value: 'x' } })
    fireEvent.click(screen.getByRole('button', { name: 'Gerar prévia' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Aplicar 2 operações' }))
    const confirm = screen.getByRole('group', { name: 'Confirmar aplicação' })
    assert.equal(calls.filter((c) => c.url.endsWith('/apply')).length, 0, 'ainda nada foi enviado')
    fireEvent.click(within(confirm).getByRole('button', { name: 'Confirmar e aplicar' }))
    await waitFor(() => assert.equal(events.applied, 1))
    const apply = calls.find((c) => c.url.endsWith('/apply'))!
    assert.deepEqual(apply.body, { operations: planBody.operations, expected: planBody.expected, confirm: true })
    assert.equal(events.closed, 1)
  })

  it('plano velho (409): mostra o erro, não fecha, descarta a prévia e permite gerar de novo', async () => {
    const { events } = mount('character-data', [
      { method: 'POST', pattern: /character-data\/plan$/, respond: () => json(200, planBody) },
      { method: 'POST', pattern: /character-data\/apply$/, respond: () => json(409, { error: 'Uma seção mudou depois da prévia. Gere o plano de novo.', code: 'plan_stale' }) },
    ])
    fireEvent.change(screen.getByLabelText('Instruções'), { target: { value: 'x' } })
    fireEvent.click(screen.getByRole('button', { name: 'Gerar prévia' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Aplicar 2 operações' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar e aplicar' }))
    assert.match((await screen.findByRole('alert')).textContent ?? '', /Gere o plano de novo/)
    assert.equal(events.applied, 0)
    assert.equal(events.closed, 0)
    assert.equal(screen.queryByRole('region', { name: 'Prévia do plano' }), null)
    assert.ok(screen.getByRole('button', { name: 'Gerar prévia' }))
  })

  it('narrador indisponível: mensagem clara e nada de prévia', async () => {
    mount('character-data', [{ method: 'POST', pattern: /plan$/, respond: () => json(409, { error: 'O assistente precisa do narrador (Gemini) configurado.', code: 'assistant_unavailable' }) }])
    fireEvent.change(screen.getByLabelText('Instruções'), { target: { value: 'x' } })
    fireEvent.click(screen.getByRole('button', { name: 'Gerar prévia' }))
    assert.match((await screen.findByRole('alert')).textContent ?? '', /narrador/)
  })

  it('NPC: modos, contexto da campanha, e inferências aparecem separadas dos fatos', async () => {
    const npcPlan = {
      provider: 'modelo-falso',
      durationMs: 900,
      items: [{ index: 0, status: 'ok', reason: null, summary: 'Criar ficha "Garp"', op: {}, before: null, after: { name: 'Garp', description: 'Vice-almirante.' }, inferences: ['Provavelmente é muito forte'] }],
      operations: [{ op: 'create_npc' }],
      expected: { cards: {} },
    }
    const { calls } = mount('npc', [{ method: 'POST', pattern: /assistants\/npc\/plan$/, respond: () => json(200, npcPlan) }])
    fireEvent.click(screen.getByLabelText(/Atualizar NPC\(s\) existentes/))
    fireEvent.click(screen.getByLabelText(/Usar o contexto da campanha/))
    assert.equal((screen.getByRole('button', { name: 'Gerar prévia' }) as HTMLButtonElement).disabled, false, 'contexto basta no modo atualizar')
    fireEvent.click(screen.getByLabelText(/Criar NPC/))
    fireEvent.change(screen.getByLabelText(/Ficha colada ou texto-fonte/), { target: { value: 'Garp: vice-almirante.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Gerar prévia' }))
    await screen.findByText(/Inferências do modelo/)
    assert.ok(screen.getByText('Provavelmente é muito forte'))
    assert.deepEqual(calls[0].body, { mode: 'create', instruction: '', sourceText: 'Garp: vice-almirante.', useCampaignContext: false })
    assert.ok(screen.getByText('description'), 'o fato aparece no campo, a inferência fica à parte')
  })
})
