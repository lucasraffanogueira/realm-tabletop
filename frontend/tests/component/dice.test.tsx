// Bandeja de dados (COMANDO 079, itens 13-14): pedido, dado errado recusado antes de rolar, rolagem oficial única,
// ignorar e rolagem livre não oficial. Servidor simulado; nenhum sorteio acontece no frontend.
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { DiceTray } from '../../src/components/DiceTray'
import { installFetch, json, type RecordedCall, type Route } from './fetchMock.ts'

const CAMPAIGN = '2f4c1a9e-7b3d-4e5f-8a6b-1c2d3e4f5a6b'
const BASE = `/campaigns/${CAMPAIGN}/dice`

const openRequest = {
  id: 'req-1',
  purpose: 'Furtividade',
  dc: 14,
  spec: { faces: 20, count: 1, modifier: 3, mode: 'normal' },
  status: 'open',
  rollId: null,
}

const restorers: Array<() => void> = []
afterEach(() => {
  cleanup()
  while (restorers.length > 0) restorers.pop()?.()
})

function mount(routes: Route[]): RecordedCall[] {
  const mock = installFetch(routes)
  restorers.push(mock.restore)
  render(<DiceTray campaignId={CAMPAIGN} />)
  return mock.calls
}

const listRoute: Route = { method: 'GET', pattern: new RegExp(`${BASE}$`), respond: () => json(200, { requests: [openRequest], rolls: [] }) }

describe('Bandeja de dados (COMANDO 079)', () => {
  it('mostra o pedido aberto e recusa o dado errado ANTES de chamar o servidor', async () => {
    const calls = mount([listRoute])
    await screen.findByText('Furtividade')
    fireEvent.click(screen.getByLabelText('d6'))
    fireEvent.click(screen.getByRole('button', { name: 'Rolar teste Furtividade' }))
    assert.ok(await screen.findByText(/Este teste pede 1d20\. Escolha o dado indicado/))
    assert.equal(calls.filter((c) => c.method === 'POST').length, 0, 'nenhuma rolagem foi enviada')
  })

  it('rolagem oficial é enviada uma vez, com o tipo confirmado e o resultado do servidor', async () => {
    const calls = mount([
      listRoute,
      {
        method: 'POST',
        pattern: new RegExp(`${BASE}/requests/req-1/roll$`),
        respond: () =>
          json(200, {
            request: { ...openRequest, status: 'rolled', rollId: 'roll-1' },
            roll: { id: 'roll-1', kind: 'official', requestId: 'req-1', spec: openRequest.spec, dice: [12], kept: [12], total: 15 },
            replayed: false,
          }),
      },
    ])
    await screen.findByText('Furtividade')
    fireEvent.click(screen.getByRole('button', { name: 'Rolar teste Furtividade' }))
    assert.ok(await screen.findByText(/Rolagem oficial registrada/))
    const posts = calls.filter((c) => c.method === 'POST')
    assert.equal(posts.length, 1)
    assert.deepEqual(posts[0].body, { faces: 20, count: 1, mode: 'normal' })
    assert.ok(screen.getByText('15', { selector: 'strong' }))
    assert.ok(screen.getByText('Oficial'))
  })

  it('ignorar pede ao servidor e avisa que a narrativa segue sem a rolagem', async () => {
    const calls = mount([
      listRoute,
      { method: 'POST', pattern: new RegExp(`${BASE}/requests/req-1/ignore$`), respond: () => json(200, { status: 'ignored' }) },
    ])
    await screen.findByText('Furtividade')
    fireEvent.click(screen.getByRole('button', { name: 'Ignorar teste Furtividade' }))
    assert.ok(await screen.findByText(/Pedido ignorado\. A narrativa segue sem essa rolagem/))
    assert.equal(calls.filter((c) => c.method === 'POST').length, 1)
  })

  it('d20 → ROLL → resultado na lateral → REROLL, sem painel superior', async () => {
    let n = 0
    const calls = mount([
      listRoute,
      {
        method: 'POST',
        pattern: new RegExp(`${BASE}/free$`),
        respond: () => {
          n += 1
          const v = n === 1 ? 7 : 18
          return json(201, { roll: { id: `free-${n}`, kind: 'free', requestId: null, spec: { faces: 20, count: 1, modifier: 0, mode: 'normal' }, dice: [v], kept: [v], total: v } })
        },
      },
    ])
    await screen.findByText('Furtividade')
    assert.equal(document.querySelector('details.dice-panel'), null, 'não há painel superior')
    fireEvent.click(screen.getByRole('button', { name: 'ROLL 1d20' }))
    assert.ok(await screen.findByText('7', { selector: 'strong' }))
    fireEvent.click(await screen.findByRole('button', { name: 'REROLL 1d20' }))
    assert.ok(await screen.findByText('18', { selector: 'strong' }))
    assert.equal(calls.filter((c) => c.method === 'POST').length, 2)
  })

  it('rolagem livre é marcada como NÃO OFICIAL e chama só o endpoint livre', async () => {
    const calls = mount([
      listRoute,
      {
        method: 'POST',
        pattern: new RegExp(`${BASE}/free$`),
        respond: () => json(201, { roll: { id: 'free-1', kind: 'free', requestId: null, spec: { faces: 20, count: 1, modifier: 0, mode: 'normal' }, dice: [4], kept: [4], total: 4 } }),
      },
    ])
    await screen.findByText('Furtividade')
    fireEvent.click(screen.getByRole('button', { name: /^ROLL 1d20/ }))
    const status = await screen.findByRole('status')
    assert.match(status.textContent ?? '', /NÃO OFICIAL/)
    assert.ok(calls.some((c) => c.url.endsWith('/dice/free')))
    assert.ok(!calls.some((c) => c.url.includes('/requests/req-1/roll')), 'a rolagem livre não cumpre o pedido')
  })
})

