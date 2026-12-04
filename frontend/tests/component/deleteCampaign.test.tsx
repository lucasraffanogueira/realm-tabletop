// Testes de componente da exclusão de campanha: histórico narrativo (COMANDO 071) e GM Guides (COMANDO 073-P):
// aviso com quantidade, confirmação com nome exato e quantidade, cancelamento sem requisição, quantidade alterada no
// servidor, histórico narrativo levado junto (decisão de 22/11/2026), migração 0010 pendente, falha na verificação e
// confirmação incompleta.
// Executar com npm run test:component.
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { DeleteCampaignDialog } from '../../src/components/DeleteCampaignDialog'
import type { RealCampaign } from '../../src/hooks/useCampaigns'
import { installFetch, json, type RecordedCall, type Route } from './fetchMock.ts'

const ID = 'bb8d3ade-5a8d-46c0-9f72-e07d685c867e'
const campaign: RealCampaign = {
  id: ID,
  name: 'Campanha de teste',
  description: null,
  createdAt: '2026-11-21T00:00:00.000Z',
  updatedAt: '2026-11-21T00:00:00.000Z',
}

const restorers: Array<() => void> = []

afterEach(() => {
  cleanup()
  while (restorers.length > 0) restorers.pop()?.()
})

// Histórico narrativo: mensagens e rodadas. migrationApplied=false simula um banco sem a migração 0010.
const NO_HISTORY = { messages: 0, turns: 0 }
const previewOf = (total: number, archived = 0, narrative = NO_HISTORY, migrationApplied = true) => ({
  campaignId: ID,
  name: campaign.name,
  gmGuides: { total, archived },
  narrative,
  migrationApplied,
})

function previewRoute(data: unknown, status = 200): Route {
  return { method: 'GET', pattern: new RegExp(`/campaigns/${ID}/deletion-preview$`), respond: () => json(status, data) }
}

function deleteRoute(status: number, body?: unknown): Route {
  return {
    method: 'DELETE',
    pattern: new RegExp(`/campaigns/${ID}$`),
    respond: () => (status === 204 ? new Response(null, { status: 204 }) : json(status, body)),
  }
}

function mount(routes: Route[]): { calls: RecordedCall[] } {
  const mock = installFetch(routes)
  restorers.push(mock.restore)
  return mock
}

function renderDialog(onDeleted: (id: string) => void, onClose: () => void = () => undefined) {
  return render(<DeleteCampaignDialog campaign={campaign} onClose={onClose} onDeleted={onDeleted} returnFocusRef={{ current: null }} />)
}

const nameInput = () => screen.getByLabelText(/Para confirmar/) as HTMLInputElement
const submitButton = () => screen.getByRole('button', { name: /Excluir/ }) as HTMLButtonElement

// Confirmação pela interface: digita o nome exato e espera o botão ser liberado (depende da verificação prévia).
async function typeNameAndWait() {
  fireEvent.change(nameInput(), { target: { value: campaign.name } })
  await waitFor(() => assert.equal(submitButton().disabled, false))
}

const deletes = (calls: RecordedCall[]) => calls.filter((c) => c.method === 'DELETE')

// Decisão de 22/11/2026: excluir a campanha leva o histórico dela junto. Nada de bloqueio por histórico.
describe('exclusão de campanha com histórico narrativo', () => {
  it('campanha com histórico: o aviso mostra mensagens e rodadas, e a exclusão confirmada leva tudo (204)', async () => {
    const mock = mount([previewRoute(previewOf(0, 0, { messages: 3, turns: 2 })), deleteRoute(204)])
    let deleted: string | null = null
    renderDialog((id) => {
      deleted = id
    })
    const warning = await screen.findByTestId('narrative-warning')
    assert.match(warning.textContent ?? '', /3 mensagem\(ns\) de histórico narrativo e 2 rodada\(s\)/)
    assert.ok(screen.getByRole('button', { name: 'Excluir campanha e histórico narrativo' }))
    await typeNameAndWait()
    fireEvent.click(submitButton())
    await waitFor(() => assert.equal(deleted, ID))
    const sent = deletes(mock.calls)
    assert.equal(sent.length, 1)
    assert.deepEqual(sent[0].body, { confirmName: campaign.name }, 'o nome exato vai ao servidor')
  })

  it('banco sem a migração 0010 com histórico: o botão fica bloqueado, explica o motivo e nada é enviado', async () => {
    const mock = mount([previewRoute(previewOf(0, 0, { messages: 3, turns: 0 }, false)), deleteRoute(204)])
    renderDialog(() => undefined)
    const blocked = await screen.findByTestId('migration-blocked')
    assert.match(blocked.textContent ?? '', /migração 0010/)
    assert.match(blocked.textContent ?? '', /Nada foi excluído/)
    fireEvent.change(nameInput(), { target: { value: campaign.name } })
    assert.equal(submitButton().disabled, true, 'sem a migração, o botão não é liberado')
    assert.equal(deletes(mock.calls).length, 0)
  })

  it('servidor recusa por migração pendente (409 deletion_migration_pending): mostra o motivo e não tenta de novo sozinha', async () => {
    const mock = mount([
      previewRoute(previewOf(0, 0, { messages: 1, turns: 0 })),
      deleteRoute(409, { error: 'Esta campanha tem histórico narrativo. Para excluí-la por completo, o banco precisa da migração 0010.', code: 'deletion_migration_pending' }),
    ])
    let deleted: string | null = null
    renderDialog((id) => {
      deleted = id
    })
    await typeNameAndWait()
    fireEvent.click(submitButton())
    const alert = await screen.findByRole('alert')
    assert.match(alert.textContent ?? '', /migração 0010/)
    assert.equal(deleted, null, 'a campanha não pode sair da lista')
    assert.equal(deletes(mock.calls).length, 1, 'nenhuma nova tentativa automática')
  })

  it('servidor pede o nome (409 name_confirmation_required): mostra o motivo e não exclui', async () => {
    mount([previewRoute(previewOf(0, 0, { messages: 1, turns: 0 })), deleteRoute(409, { error: 'Para excluir a campanha, digite o nome exato.', code: 'name_confirmation_required' })])
    let deleted: string | null = null
    renderDialog((id) => {
      deleted = id
    })
    await typeNameAndWait()
    fireEvent.click(submitButton())
    const alert = await screen.findByRole('alert')
    assert.match(alert.textContent ?? '', /digite o nome exato/i)
    assert.equal(deleted, null)
  })

  it('campanha sem histórico nem guias (204): exclusão concluída e a campanha é informada como removida', async () => {
    const mock = mount([previewRoute(previewOf(0)), deleteRoute(204)])
    let deleted: string | null = null
    renderDialog((id) => {
      deleted = id
    })
    await typeNameAndWait()
    fireEvent.click(submitButton())
    await waitFor(() => assert.equal(deleted, ID))
    assert.equal(deletes(mock.calls)[0].body, undefined, 'sem GM Guides, a exclusão segue sem corpo, como antes')
  })

  it('erro interno (500): mensagem genérica, sem detalhes técnicos', async () => {
    mount([previewRoute(previewOf(0)), deleteRoute(500, { error: 'Erro interno ao consultar campanhas.' })])
    renderDialog(() => undefined)
    await typeNameAndWait()
    fireEvent.click(submitButton())
    const alert = await screen.findByRole('alert')
    assert.match(alert.textContent ?? '', /Ocorreu um erro ao excluir a campanha/)
    assert.doesNotMatch(alert.textContent ?? '', /consultar campanhas/)
  })
})

describe('exclusão de campanha com GM Guides (COMANDO 073-P)', () => {
  it('o aviso informa a quantidade e o botão só é liberado com o nome exato', async () => {
    mount([previewRoute(previewOf(2, 1)), deleteRoute(204)])
    renderDialog(() => undefined)
    const warning = await screen.findByTestId('gm-guides-warning')
    assert.match(warning.textContent ?? '', /Esta campanha tem 2 GM Guides, sendo 1 arquivado\(s\)/)
    assert.match(warning.textContent ?? '', /apagados permanentemente/)
    assert.equal(submitButton().disabled, true, 'sem nome digitado, o botão fica bloqueado')
    fireEvent.change(nameInput(), { target: { value: 'campanha de teste' } })
    assert.equal(submitButton().disabled, true, 'nome com diferença de maiúsculas não libera')
    fireEvent.change(nameInput(), { target: { value: campaign.name } })
    await waitFor(() => assert.equal(submitButton().disabled, false))
  })

  it('a confirmação enviada ao servidor traz o nome exato e a quantidade vista no aviso', async () => {
    const mock = mount([previewRoute(previewOf(2)), deleteRoute(204)])
    let deleted: string | null = null
    renderDialog((id) => {
      deleted = id
    })
    await screen.findByTestId('gm-guides-warning')
    await typeNameAndWait()
    fireEvent.click(submitButton())
    await waitFor(() => assert.equal(deleted, ID))
    assert.deepEqual(deletes(mock.calls)[0].body, { confirmName: campaign.name, expectedGmGuideCount: 2 })
  })

  it('cancelar não envia nenhuma exclusão e não altera nada', async () => {
    let closed = false
    const mock = mount([previewRoute(previewOf(3)), deleteRoute(204)])
    renderDialog(() => undefined, () => {
      closed = true
    })
    await screen.findByTestId('gm-guides-warning')
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    assert.equal(closed, true)
    assert.equal(deletes(mock.calls).length, 0, 'cancelar não pode enviar DELETE')
  })

  it('a quantidade mudou no servidor (409): nada é removido, o aviso é atualizado e a exclusão só volta com nova confirmação', async () => {
    let previewCalls = 0
    const dynamicPreview: Route = {
      method: 'GET',
      pattern: new RegExp(`/campaigns/${ID}/deletion-preview$`),
      respond: () => {
        previewCalls += 1
        return json(200, previewOf(previewCalls === 1 ? 2 : 3))
      },
    }
    const mock = mount([
      dynamicPreview,
      deleteRoute(409, { error: 'A quantidade mudou.', code: 'gm_guides_count_changed', currentGmGuideCount: 3 }),
    ])
    let deleted: string | null = null
    renderDialog((id) => {
      deleted = id
    })
    await screen.findByText(/Esta campanha tem 2 GM Guides/)
    await typeNameAndWait()
    fireEvent.click(submitButton())
    const alert = await screen.findByRole('alert')
    assert.match(alert.textContent ?? '', /A quantidade de GM Guides mudou desde o aviso/)
    await screen.findByText(/Esta campanha tem 3 GM Guides/)
    assert.equal(deleted, null, 'nada pode ser excluído quando a quantidade mudou')
    assert.equal(deletes(mock.calls).length, 1)
  })

  it('confirmação incompleta no servidor (409 sem quantidade) mostra o motivo e não exclui', async () => {
    mount([
      previewRoute(previewOf(1)),
      deleteRoute(409, { error: 'Esta campanha tem GM Guides.', code: 'gm_guides_confirmation_required', gmGuideCount: 1 }),
    ])
    let deleted: string | null = null
    renderDialog((id) => {
      deleted = id
    })
    await screen.findByTestId('gm-guides-warning')
    await typeNameAndWait()
    fireEvent.click(submitButton())
    const alert = await screen.findByRole('alert')
    assert.match(alert.textContent ?? '', /Confirme o nome e a quantidade de guias/)
    assert.equal(deleted, null)
  })

  it('falha ao verificar a campanha (503) bloqueia a exclusão e não envia nada', async () => {
    const mock = mount([previewRoute({ error: 'indisponível' }, 503), deleteRoute(204)])
    renderDialog(() => undefined)
    const alert = await screen.findByRole('alert')
    assert.match(alert.textContent ?? '', /Não foi possível verificar a campanha antes da exclusão/)
    fireEvent.change(nameInput(), { target: { value: campaign.name } })
    assert.equal(submitButton().disabled, true, 'sem verificação concluída, o botão não é liberado')
    assert.equal(deletes(mock.calls).length, 0)
  })
})

// COMANDO 074: a proteção da exclusão passa a considerar as NPC Cards, com as mesmas regras de confirmação.
describe('exclusão de campanha com NPC Cards (COMANDO 074)', () => {
  const npcPreview = (gm: number, npc: number, npcArchived = 0) => ({
    campaignId: ID,
    name: campaign.name,
    gmGuides: { total: gm, archived: 0 },
    npcCards: { total: npc, archived: npcArchived },
    narrative: NO_HISTORY,
    migrationApplied: true,
  })

  it('o aviso informa as fichas, inclusive as arquivadas, e o botão só é liberado com o nome exato', async () => {
    mount([previewRoute(npcPreview(0, 2, 1)), deleteRoute(204)])
    renderDialog(() => undefined)
    const warning = await screen.findByTestId('npc-cards-warning')
    assert.match(warning.textContent ?? '', /Esta campanha tem 2 NPC Cards, sendo 1 arquivada\(s\)/)
    assert.match(warning.textContent ?? '', /fichas e o histórico de versões delas serão apagados permanentemente/)
    assert.equal(submitButton().disabled, true, 'sem nome digitado, o botão fica bloqueado')
    assert.ok(screen.getByRole('button', { name: 'Excluir campanha e 2 NPC Cards' }))
  })

  it('a confirmação envia o nome exato e a quantidade de fichas, sem a chave de guias', async () => {
    const mock = mount([previewRoute(npcPreview(0, 2)), deleteRoute(204)])
    let deleted: string | null = null
    renderDialog((id) => {
      deleted = id
    })
    await screen.findByTestId('npc-cards-warning')
    await typeNameAndWait()
    fireEvent.click(submitButton())
    await waitFor(() => assert.equal(deleted, ID))
    assert.deepEqual(deletes(mock.calls)[0].body, { confirmName: campaign.name, expectedNpcCardCount: 2 })
  })

  it('com guias e fichas, o botão descreve os dois e a confirmação envia as duas quantidades', async () => {
    const mock = mount([previewRoute(npcPreview(1, 2)), deleteRoute(204)])
    let deleted: string | null = null
    renderDialog((id) => {
      deleted = id
    })
    await screen.findByTestId('npc-cards-warning')
    await typeNameAndWait()
    assert.ok(screen.getByRole('button', { name: 'Excluir campanha e 1 GM Guide e 2 NPC Cards' }))
    fireEvent.click(submitButton())
    await waitFor(() => assert.equal(deleted, ID))
    assert.deepEqual(deletes(mock.calls)[0].body, { confirmName: campaign.name, expectedGmGuideCount: 1, expectedNpcCardCount: 2 })
  })

  it('409 npc_cards_confirmation_required: mostra o motivo e não exclui', async () => {
    mount([
      previewRoute(npcPreview(0, 1)),
      deleteRoute(409, { error: 'Esta campanha tem NPC Cards.', code: 'npc_cards_confirmation_required', npcCardCount: 1 }),
    ])
    let deleted: string | null = null
    renderDialog((id) => {
      deleted = id
    })
    await screen.findByTestId('npc-cards-warning')
    await typeNameAndWait()
    fireEvent.click(submitButton())
    const alert = await screen.findByRole('alert')
    assert.match(alert.textContent ?? '', /Esta campanha tem NPC Cards\. Confirme o nome e a quantidade de fichas/)
    assert.equal(deleted, null)
  })

  it('409 npc_cards_count_changed: nada é removido e o aviso é atualizado com a quantidade atual', async () => {
    let previewCalls = 0
    const dynamicPreview: Route = {
      method: 'GET',
      pattern: new RegExp(`/campaigns/${ID}/deletion-preview$`),
      respond: () => {
        previewCalls += 1
        return json(200, npcPreview(0, previewCalls === 1 ? 2 : 3))
      },
    }
    mount([dynamicPreview, deleteRoute(409, { error: 'A quantidade mudou.', code: 'npc_cards_count_changed', currentNpcCardCount: 3 })])
    let deleted: string | null = null
    renderDialog((id) => {
      deleted = id
    })
    await screen.findByText(/Esta campanha tem 2 NPC Cards/)
    await typeNameAndWait()
    fireEvent.click(submitButton())
    const alert = await screen.findByRole('alert')
    assert.match(alert.textContent ?? '', /A quantidade de NPC Cards mudou desde o aviso/)
    await screen.findByText(/Esta campanha tem 3 NPC Cards/)
    assert.equal(deleted, null)
  })
})
