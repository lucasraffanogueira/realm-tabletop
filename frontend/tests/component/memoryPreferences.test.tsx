// Preferências de Auto-Summary (COMANDO 079): carregam da API, salvam só alterações válidas e não fingem as partes pendentes.
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createRef } from 'react'
import { MemoryPreferencesDialog } from '../../src/components/MemoryPreferencesDialog'
import { installFetch, json, type RecordedCall, type Route } from './fetchMock.ts'

const CAMPAIGN = { id: '2f4c1a9e-7b3d-4e5f-8a6b-1c2d3e4f5a6b', name: 'D&D (teste)' }

const prefs = (overrides: Record<string, unknown> = {}) => ({
  global: { autoSummary: { enabled: true, stylePreference: '' } },
  campaigns: {},
  ...overrides,
})

const statusRoute: Route = {
  method: 'GET',
  pattern: /\/memory\/status$/,
  respond: () => json(200, { interval: 15, playerMessages: 14, processedThrough: 0, nextCheckpoint: 15, pending: false, enabled: true, summaryVersion: 0, capacityCharacters: 160000, providerAvailable: true, lastEntry: null }),
}

const restorers: Array<() => void> = []
afterEach(() => {
  cleanup()
  while (restorers.length > 0) restorers.pop()?.()
})

function mount(routes: Route[], campaign: { id: string; name: string } | null = CAMPAIGN): RecordedCall[] {
  const mock = installFetch(routes)
  restorers.push(mock.restore)
  render(<MemoryPreferencesDialog campaign={campaign} onClose={() => undefined} returnFocusRef={createRef<HTMLElement>()} />)
  return mock.calls
}

// Espera o rascunho ser copiado das preferências salvas. O efeito que faz essa cópia roda depois do render em que o
// carregamento termina; interagir antes disso pode ser sobrescrito pela cópia. "Nada a salvar" só aparece depois dela.
async function waitForPreferences() {
  await screen.findByRole('button', { name: 'Nada a salvar' })
}

describe('Preferências de Auto-Summary (COMANDO 079)', () => {
  it('carrega a preferência global; o botão de salvar começa desabilitado porque nada mudou', async () => {
    mount([
      { method: 'GET', pattern: /\/memory\/preferences$/, respond: () => json(200, prefs()) },
      statusRoute,
    ])
    await waitForPreferences()
    assert.equal((screen.getByRole('checkbox', { name: 'Atualização automática do resumo ligada' }) as HTMLInputElement).checked, true)
    assert.equal((screen.getByRole('button', { name: 'Nada a salvar' }) as HTMLButtonElement).disabled, true)
  })

  it('mostra o estado real da campanha (checkpoint e pendências) e não finge os painéis pendentes', async () => {
    mount([
      { method: 'GET', pattern: /\/memory\/preferences$/, respond: () => json(200, prefs()) },
      statusRoute,
    ])
    await screen.findByText(/Próxima atualização na mensagem 15/)
    assert.ok(screen.getByText('Auto-Update da ficha'))
    assert.ok(screen.getByText('Nomenclaturas do mundo'))
  })

  it('salvar envia só o escopo global com o estilo escrito, e grava a resposta', async () => {
    const calls = mount([
      { method: 'GET', pattern: /\/memory\/preferences$/, respond: () => json(200, prefs()) },
      { method: 'PUT', pattern: /\/memory\/preferences$/, respond: (_url, body) => json(200, prefs({ global: { autoSummary: { enabled: true, stylePreference: (body as { stylePreference: string }).stylePreference } } })) },
      statusRoute,
    ])
    await waitForPreferences()
    fireEvent.change(screen.getByLabelText('Estilo do resumo (opcional)'), { target: { value: 'Foque nas relações entre facções.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar alterações' }))
    await waitFor(() => assert.ok(calls.some((c) => c.method === 'PUT')))
    const put = calls.find((c) => c.method === 'PUT')
    assert.deepEqual(put?.body, { scope: 'global', enabled: true, stylePreference: 'Foque nas relações entre facções.' })
    assert.ok(await screen.findByText('Preferência salva.'))
  })

  it('estilo longo (20 mil caracteres) não tem teto: o botão é liberado e o texto vai inteiro ao servidor', async () => {
    const calls = mount([
      { method: 'GET', pattern: /\/memory\/preferences$/, respond: () => json(200, prefs()) },
      { method: 'PUT', pattern: /\/memory\/preferences$/, respond: (_url, body) => json(200, prefs({ global: { autoSummary: { enabled: true, stylePreference: (body as { stylePreference: string }).stylePreference } } })) },
      statusRoute,
    ])
    await waitForPreferences()
    const long = 'x'.repeat(20000)
    fireEvent.change(screen.getByLabelText('Estilo do resumo (opcional)'), { target: { value: long } })
    const button = screen.getByRole('button', { name: 'Salvar alterações' }) as HTMLButtonElement
    assert.equal(button.disabled, false)
    fireEvent.click(button)
    await waitFor(() => assert.ok(calls.some((c) => c.method === 'PUT')))
    assert.equal((calls.find((c) => c.method === 'PUT')!.body as { stylePreference: string }).stylePreference, long)
  })

  it('sem campanha selecionada, a aba "Esta campanha" fica desabilitada', async () => {
    mount([{ method: 'GET', pattern: /\/memory\/preferences$/, respond: () => json(200, prefs()) }], null)
    await waitForPreferences()
    assert.equal((screen.getByRole('tab', { name: 'Esta campanha' }) as HTMLButtonElement).disabled, true)
  })
  it('Auto-Update: desligar e salvar envia a seção certa com o foco, no escopo global', async () => {
    // Foco salvo não vazio: o campo só mostra esse valor depois que as preferências foram copiadas para o rascunho.
    const withFocus = prefs({ global: { autoSummary: { enabled: true, stylePreference: '' }, autoUpdate: { enabled: true, focus: 'Ouro e mapas' } } })
    const calls = mount([
      { method: 'GET', pattern: /\/memory\/preferences$/, respond: () => json(200, withFocus) },
      { method: 'PUT', pattern: /\/memory\/preferences$/, respond: () => json(200, withFocus) },
      statusRoute,
    ])
    await waitForPreferences()
    await waitFor(() => assert.equal((screen.getByLabelText('Áreas de atenção (opcional)') as HTMLTextAreaElement).value, 'Ouro e mapas'))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Atualização automática da ficha ligada' }))
    fireEvent.change(screen.getByLabelText('Áreas de atenção (opcional)'), { target: { value: 'dinheiro e inventário' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar Auto-Update' }))
    await waitFor(() => assert.ok(calls.some((c) => c.method === 'PUT')))
    const put = calls.find((c) => c.method === 'PUT')
    assert.deepEqual(put?.body, { section: 'autoUpdate', scope: 'global', enabled: false, focus: 'dinheiro e inventário' })
  })

  it('Nomenclaturas: listas limpas (sem vazios nem repetidos) e salvamento só por campanha', async () => {
    const calls = mount([
      { method: 'GET', pattern: /\/memory\/preferences$/, respond: () => json(200, prefs()) },
      { method: 'PUT', pattern: /\/memory\/preferences$/, respond: () => json(200, prefs()) },
      statusRoute,
    ])
    await waitForPreferences()
    // No escopo global, as nomenclaturas não são editáveis.
    assert.ok(screen.queryByLabelText('Nomes proibidos (um por linha)') === null)
    fireEvent.click(screen.getByRole('tab', { name: 'Esta campanha' }))
    fireEvent.change(screen.getByLabelText('Nomes proibidos (um por linha)'), { target: { value: 'Ana\nana\n\nBento' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar nomenclaturas' }))
    await waitFor(() => assert.ok(calls.some((c) => c.method === 'PUT')))
    const put = calls.find((c) => c.method === 'PUT')
    assert.equal((put!.body as { section: string }).section, 'nomenclature')
    assert.deepEqual((put!.body as { bannedNames: string[] }).bannedNames, ['Ana', 'Bento'])
    assert.equal((put!.body as { scope: string }).scope, 'campaign')
  })
})
