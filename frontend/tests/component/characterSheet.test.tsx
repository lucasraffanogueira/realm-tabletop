// Testes de componente da Character Sheet (COMANDO 075): leitura, criação de seções e campos com nomes livres, salvamento
// e recarga, cancelamento com confirmação, aviso de alterações não salvas, conflito de versão, Ctrl+S, validação,
// histórico com restauração e o estado indisponível sem a migração 0008.
// Servidor simulado com as mesmas regras da API: versão, 409, revisões imutáveis e restauração como nova versão.
// Executar, dentro de frontend/: npm run test:component
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { CharacterSheetPanel } from '../../src/components/CharacterSheetPanel'
import { installFetch, json, type RecordedCall, type Route } from './fetchMock.ts'

const CAMPAIGN = 'bb8d3ade-5a8d-46c0-9f72-e07d685c867e'

const LIMITS = {
  maxSections: 200,
  maxFieldsPerSection: 200,
  maxFieldsTotal: 2000,
  sectionTitleMax: 200,
  fieldLabelMax: 200,
  textValueMax: 2000,
  longTextValueMax: 20000,
  numberValueMax: 40,
  bodyLimitBytes: 2 * 1024 * 1024,
}

interface StoredField {
  id: string
  label: string
  fieldType: 'text' | 'longText' | 'number' | 'boolean'
  value: string
  sortOrder: number
}

interface StoredSection {
  id: string
  title: string
  sortOrder: number
  fields: StoredField[]
}

// Servidor simulado: guarda a ficha, as versões e responde como a API real.
class FakeSheetServer {
  version = 0
  sections: StoredSection[] = []
  revisions: Array<{ version: number; origin: 'save' | 'restore'; sections: StoredSection[] }> = []
  private nextId = 1
  unavailable = false

  seed(sections: Array<{ title: string; fields: Array<{ label: string; fieldType: StoredField['fieldType']; value: string }> }>) {
    this.sections = []
    this.version = 0
    this.revisions = []
    this.commit(sections, 'save')
  }

  // Simula outra janela gravando antes desta.
  bumpFromOtherWindow() {
    this.commit([{ title: 'Alterada em outra janela', fields: [] }], 'save')
  }

  private id(): string {
    this.nextId += 1
    return `id-${this.nextId}`
  }

  private commit(input: Array<{ id?: string; title: string; fields: Array<{ id?: string; label: string; fieldType: StoredField['fieldType']; value: string }> }>, origin: 'save' | 'restore') {
    const previous = new Map<string, true>()
    const collect = (sections: StoredSection[]) => sections.forEach((s) => (previous.set(s.id, true), s.fields.forEach((f) => previous.set(f.id, true))))
    collect(this.sections)
    const used = new Set<string>()
    const pick = (candidate?: string) => {
      if (candidate && previous.has(candidate) && !used.has(candidate)) {
        used.add(candidate)
        return candidate
      }
      const fresh = this.id()
      used.add(fresh)
      return fresh
    }
    this.sections = input.map((section, sIndex) => ({
      id: pick(section.id),
      title: section.title.trim(),
      sortOrder: sIndex,
      fields: section.fields.map((field, fIndex) => ({
        id: pick(field.id),
        label: field.label.trim(),
        fieldType: field.fieldType,
        value: field.value,
        sortOrder: fIndex,
      })),
    }))
    this.version += 1
    this.revisions.push({ version: this.version, origin, sections: structuredClone(this.sections) })
  }

  canonical(sections: Array<{ title: string; fields: Array<{ label: string; fieldType: string; value: string }> }>) {
    return JSON.stringify(sections.map((s) => ({ title: s.title.trim(), fields: s.fields.map((f) => ({ label: f.label.trim(), fieldType: f.fieldType, value: f.value })) })))
  }

  sheet() {
    return { campaignId: CAMPAIGN, version: this.version, updatedAt: this.version ? '2026-11-21T12:00:00.000Z' : null, sections: structuredClone(this.sections) }
  }

  put(body: { expectedVersion: number; sections: Array<{ id?: string; title: string; fields: Array<{ id?: string; label: string; fieldType: StoredField['fieldType']; value: string }> }> }) {
    if (body.expectedVersion !== this.version) {
      return json(409, { error: 'Esta ficha foi alterada em outra janela.', code: 'character_sheet_conflict', currentVersion: this.version })
    }
    const same = this.canonical(body.sections) === this.canonical(this.sections)
    if (!same) this.commit(body.sections, 'save')
    return json(200, { sheet: this.sheet(), changed: !same })
  }

  restore(version: number, expectedVersion: number) {
    if (expectedVersion !== this.version) return json(409, { error: 'conflito', code: 'character_sheet_conflict', currentVersion: this.version })
    const revision = this.revisions.find((r) => r.version === version)
    if (!revision) return json(404, { error: 'Versão não encontrada para esta ficha.' })
    this.commit(revision.sections, 'restore')
    return json(200, { sheet: this.sheet(), changed: true, restoredFromVersion: version })
  }

  routes(): Route[] {
    const unavailable = () => json(503, { error: 'indisponível', code: 'character_sheet_migration_pending' })
    return [
      {
        method: 'GET',
        pattern: /\/character-sheet\/revisions\/(\d+)$/,
        respond: (url) => {
          if (this.unavailable) return unavailable()
          const version = Number(url.match(/revisions\/(\d+)$/)?.[1])
          const revision = this.revisions.find((r) => r.version === version)
          return revision ? json(200, { revision: { version, origin: revision.origin, createdAt: '2026-11-21T12:00:00.000Z', sections: revision.sections } }) : json(404, { error: 'não encontrada' })
        },
      },
      {
        method: 'GET',
        pattern: /\/character-sheet\/revisions$/,
        respond: () => {
          if (this.unavailable) return unavailable()
          const revisions = [...this.revisions]
            .reverse()
            .map((r) => ({
              version: r.version,
              origin: r.origin,
              createdAt: '2026-11-21T12:00:00.000Z',
              sectionCount: r.sections.length,
              fieldCount: r.sections.reduce((n, s) => n + s.fields.length, 0),
            }))
          return json(200, { revisions })
        },
      },
      {
        method: 'POST',
        pattern: /\/character-sheet\/revisions\/(\d+)\/restore$/,
        respond: (url, body) => {
          const version = Number(url.match(/revisions\/(\d+)\/restore$/)?.[1])
          return this.restore(version, (body as { expectedVersion: number }).expectedVersion)
        },
      },
      {
        method: 'PUT',
        pattern: /\/character-sheet$/,
        respond: (_url, body) => {
          if (this.unavailable) return unavailable()
          return this.put(body as Parameters<FakeSheetServer['put']>[0])
        },
      },
      {
        method: 'GET',
        pattern: /\/character-sheet$/,
        respond: () => {
          if (this.unavailable) return unavailable()
          return json(200, { sheet: this.sheet(), limits: LIMITS })
        },
      },
    ]
  }
}

let restoreFetch: (() => void) | null = null

afterEach(() => {
  cleanup()
  restoreFetch?.()
  restoreFetch = null
})

function setup(server: FakeSheetServer, onUnsaved?: (dirty: boolean) => void) {
  const fetched = installFetch(server.routes())
  restoreFetch = fetched.restore
  const unsaved = onUnsaved ?? (() => undefined)
  render(<CharacterSheetPanel campaignId={CAMPAIGN} onUnsavedChange={unsaved} onBusyChange={() => undefined} />)
  return fetched.calls
}

function putCalls(calls: RecordedCall[]) {
  return calls.filter((call) => call.method === 'PUT')
}

async function startEditing() {
  fireEvent.click(await screen.findByRole('button', { name: 'Editar ficha' }))
}

describe('leitura da ficha', () => {
  it('mostra seções, campos e valores definidos pelo jogador, sem campos obrigatórios', async () => {
    const server = new FakeSheetServer()
    server.seed([
      { title: 'Minhas coisas', fields: [{ label: 'Apelido', fieldType: 'text', value: 'Pinta' }, { label: 'Ativo', fieldType: 'boolean', value: 'false' }] },
      { title: 'Vazia', fields: [] },
    ])
    setup(server)
    assert.ok(await screen.findByText('Minhas coisas'))
    assert.ok(screen.getByText('Apelido'))
    assert.ok(screen.getByText('Pinta'))
    assert.ok(screen.getByText('Não'))
    assert.ok(screen.getByText('Esta seção ainda não tem campos.'))
    assert.ok(screen.getByText(/Versão 1 salva em/))
  })

  it('ficha vazia orienta a criar a estrutura', async () => {
    const server = new FakeSheetServer()
    setup(server)
    assert.ok(await screen.findByText(/Esta ficha ainda não tem seções/))
    assert.ok(screen.getByText('A ficha ainda não foi criada. Use “Editar ficha” para começar.'))
  })

  it('sem a migração 0008, mostra o estado indisponível e não tenta gravar', async () => {
    const server = new FakeSheetServer()
    server.unavailable = true
    const calls = setup(server)
    assert.ok(await screen.findByText(/migração 0008 pendente/))
    assert.equal(screen.queryByRole('button', { name: 'Editar ficha' }), null)
    assert.equal(putCalls(calls).length, 0)
  })
})

describe('criar estrutura, salvar e reabrir', () => {
  it('cria seção e campo com nomes livres, salva com a versão correta e mostra o resultado', async () => {
    const server = new FakeSheetServer()
    server.seed([{ title: 'Identidade', fields: [] }])
    const calls = setup(server)
    await startEditing()

    fireEvent.change(screen.getByLabelText('Nome da nova seção'), { target: { value: '  Aparência  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar seção' }))
    const list = screen.getByRole('list', { name: 'Campos de Aparência' })
    assert.equal(within(list).queryAllByRole('listitem').length, 0)

    fireEvent.click(screen.getByRole('button', { name: 'Adicionar campo em Aparência' }))
    const labelInput = within(list).getByLabelText('Nome do campo 1') as HTMLInputElement
    fireEvent.change(labelInput, { target: { value: 'Cor do chapéu' } })
    fireEvent.change(screen.getByLabelText('Tipo de Cor do chapéu'), { target: { value: 'longText' } })
    fireEvent.change(screen.getByLabelText('Valor de Cor do chapéu'), { target: { value: 'Azul\n\n# nota' } })

    fireEvent.click(screen.getByRole('button', { name: 'Salvar ficha' }))
    assert.ok(await screen.findByText('Ficha salva na versão 2.'))

    const sent = putCalls(calls)
    assert.equal(sent.length, 1)
    const body = sent[0].body as { expectedVersion: number; sections: Array<{ id?: string; title: string; fields: Array<Record<string, unknown>> }> }
    assert.equal(body.expectedVersion, 1)
    assert.equal(body.sections[0].id !== undefined, true, 'seção existente envia o identificador')
    assert.equal(body.sections[1].id, undefined, 'seção nova não envia identificador')
    assert.equal(body.sections[1].title, 'Aparência', 'título sem espaços das bordas')
    assert.deepEqual(body.sections[1].fields[0], { label: 'Cor do chapéu', fieldType: 'longText', value: 'Azul\n\n# nota' })

    assert.ok(screen.getByText('Cor do chapéu'))
    assert.ok(screen.getByText(/Azul/))
    assert.equal(screen.queryByRole('button', { name: 'Salvar ficha' }), null, 'depois de salvar, volta ao modo de leitura')
  })

  it('o texto longo é mostrado como texto puro, sem interpretar HTML ou Markdown', async () => {
    const server = new FakeSheetServer()
    server.seed([{ title: 'Notas', fields: [{ label: 'Texto', fieldType: 'longText', value: '<img src=x onerror="x">**negrito**' }] }])
    setup(server)
    const text = await screen.findByText('<img src=x onerror="x">**negrito**')
    assert.equal(text.tagName, 'P')
    // A ficha agora mostra o retrato (um <img> de verdade), então a checagem é sobre o valor: nada vira elemento filho
    // nem imagem com o src do HTML. Comparar booleanos evita que o relatório do node:test inspecione o DOM inteiro.
    assert.equal(text.children.length, 0, 'o valor não cria elementos filhos')
    assert.equal(document.querySelector('img[src="x"]') !== null, false, 'nenhuma imagem é criada a partir do HTML do valor')
  })
})

describe('cancelar, alterações não salvas e descarte', () => {
  it('cancelar com alterações pede confirmação; descartar devolve a ficha salva intacta', async () => {
    const server = new FakeSheetServer()
    server.seed([{ title: 'Identidade', fields: [{ label: 'Nome', fieldType: 'text', value: 'Ilyra' }] }])
    const reports: boolean[] = []
    const calls = setup(server, (dirty) => reports.push(dirty))
    await startEditing()

    fireEvent.change(screen.getByLabelText('Título da seção 1'), { target: { value: 'Mudei tudo' } })
    assert.equal(reports.at(-1), true, 'alteração não salva é informada ao diálogo de notas')

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar alterações' }))
    const dialog = await screen.findByRole('alertdialog')
    assert.ok(within(dialog).getByText(/alterações não salvas na ficha/))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continuar editando' }))
    assert.equal(screen.queryByRole('alertdialog'), null)
    assert.equal((screen.getByLabelText('Título da seção 1') as HTMLInputElement).value, 'Mudei tudo', 'continuar editando mantém o rascunho')

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar alterações' }))
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Descartar alterações' }))
    assert.ok(await screen.findByText('Identidade'))
    assert.equal(reports.at(-1), false, 'ao descartar, nada fica marcado como pendente')
    assert.equal(putCalls(calls).length, 0, 'cancelar nunca grava')
    assert.equal(server.version, 1, 'a ficha salva continua na versão 1')
  })

  it('o botão Salvar fica desabilitado sem alteração e com erro de validação', async () => {
    const server = new FakeSheetServer()
    server.seed([{ title: 'Identidade', fields: [] }])
    setup(server)
    await startEditing()
    const save = screen.getByRole('button', { name: 'Salvar ficha' }) as HTMLButtonElement
    assert.equal(save.disabled, true, 'sem alteração não há o que salvar')

    fireEvent.change(screen.getByLabelText('Título da seção 1'), { target: { value: '   ' } })
    assert.equal((screen.getByRole('button', { name: 'Salvar ficha' }) as HTMLButtonElement).disabled, true)
    assert.ok(screen.getByText('Informe um título para a seção.'))
  })
})

describe('conflito de versão e Ctrl+S', () => {
  it('gravação com versão antiga mostra o aviso de conflito e mantém o rascunho', async () => {
    const server = new FakeSheetServer()
    server.seed([{ title: 'Identidade', fields: [] }])
    const calls = setup(server)
    await startEditing()
    fireEvent.change(screen.getByLabelText('Título da seção 1'), { target: { value: 'Minha versão' } })

    server.bumpFromOtherWindow()
    fireEvent.click(screen.getByRole('button', { name: 'Salvar ficha' }))

    assert.ok(await screen.findByText(/alterada em outra janela \(versão atual 2\)/))
    assert.ok(screen.getByRole('button', { name: 'Recarregar ficha' }))
    assert.equal((screen.getByLabelText('Título da seção 1') as HTMLInputElement).value, 'Minha versão', 'o rascunho continua na tela')
    assert.equal(putCalls(calls).length, 1)
  })

  it('Ctrl+S grava a ficha em modo de edição', async () => {
    const server = new FakeSheetServer()
    server.seed([{ title: 'Identidade', fields: [] }])
    const calls = setup(server)
    await startEditing()
    fireEvent.change(screen.getByLabelText('Título da seção 1'), { target: { value: 'Pelo atalho' } })
    fireEvent.keyDown(screen.getByRole('heading', { name: 'Ficha do protagonista' }).closest('section') as HTMLElement, { key: 's', ctrlKey: true })
    assert.ok(await screen.findByText('Ficha salva na versão 2.'))
    assert.equal(putCalls(calls).length, 1)
  })
})

describe('histórico de versões', () => {
  it('lista as versões, mostra uma versão antiga em leitura e restaura como nova versão', async () => {
    const server = new FakeSheetServer()
    server.seed([{ title: 'Versão original', fields: [] }])
    setup(server)
    await startEditing()
    fireEvent.change(screen.getByLabelText('Título da seção 1'), { target: { value: 'Versão nova' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar ficha' }))
    await screen.findByText('Ficha salva na versão 2.')

    fireEvent.click(screen.getByRole('button', { name: 'Histórico' }))
    const list = await screen.findByRole('list', { name: 'Versões salvas' })
    assert.ok(within(list).getByText(/Versão 2 \(atual\)/))
    fireEvent.click(within(list).getByRole('button', { pressed: false, name: /Versão 1/ }))

    const detail = await screen.findByRole('region', { name: 'Conteúdo da versão 1' })
    assert.ok(within(detail).getByText('Versão original'))
    fireEvent.click(within(detail).getByRole('button', { name: 'Restaurar esta versão' }))
    fireEvent.click(within(detail).getByRole('button', { name: 'Confirmar restauração' }))

    assert.ok(await screen.findByText('Versão 1 restaurada. A ficha agora está na versão 3.'))
    assert.ok(screen.getByText('Versão original'))
    assert.ok(await screen.findByText(/Versão 3 salva em/))
  })

  it('versão atual não oferece restauração', async () => {
    const server = new FakeSheetServer()
    server.seed([{ title: 'Só uma', fields: [] }])
    setup(server)
    fireEvent.click(await screen.findByRole('button', { name: 'Histórico' }))
    const list = await screen.findByRole('list', { name: 'Versões salvas' })
    fireEvent.click(within(list).getByRole('button', { name: /Versão 1/ }))
    const detail = await screen.findByRole('region', { name: 'Conteúdo da versão 1' })
    assert.ok(within(detail).getByText('Esta é a versão atual. Não há o que restaurar.'))
    assert.equal(within(detail).queryByRole('button', { name: 'Restaurar esta versão' }), null)
  })
})
