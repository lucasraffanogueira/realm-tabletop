// Estrutura hierárquica da Character Data: montagem, mover, reordenar, busca e corpo do PUT de ordem.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { CharacterDataFolder, CharacterDataSection } from '../../src/api/characterDataApi.ts'
import { buildLayout, filterLayout, layoutToOrder, moveFolderBefore, moveSection, shiftFolder, shiftSection } from '../../src/utils/characterDataTree.ts'

const NOW = '2026-11-22T00:00:00.000Z'
const folder = (id: string, sortOrder: number, title = id): CharacterDataFolder => ({ id, campaignId: 'c', title, sortOrder, enabled: true, version: 1, createdAt: NOW, updatedAt: NOW })
const section = (id: string, sortOrder: number, folderId: string | null, content = ''): CharacterDataSection => ({ id, campaignId: 'c', title: id, content, sortOrder, enabled: true, version: 1, createdAt: NOW, updatedAt: NOW, folderId })

const base = () => buildLayout([folder('f2', 1), folder('f1', 0)], [section('c', 1, 'f1'), section('a', 0, 'f1'), section('b', 0, 'f2'), section('solta', 0, null), section('orfa', 1, 'inexistente')])

describe('árvore da Character Data', () => {
  it('ordena pastas e seções e trata pasta inexistente como solta', () => {
    const layout = base()
    assert.deepEqual(layout.folders.map((n) => n.folder.id), ['f1', 'f2'])
    assert.deepEqual(layout.folders[0].sections.map((s) => s.id), ['a', 'c'])
    assert.deepEqual(layout.loose.map((s) => s.id), ['solta', 'orfa'])
  })

  it('mover entre pastas e para fora, na posição pedida', () => {
    const moved = moveSection(base(), 'a', 'f2', 0)
    assert.deepEqual(moved.folders[1].sections.map((s) => s.id), ['a', 'b'])
    assert.deepEqual(moved.folders[0].sections.map((s) => s.id), ['c'])
    const out = moveSection(moved, 'a', null, 99)
    assert.deepEqual(out.loose.map((s) => s.id), ['solta', 'orfa', 'a'])
    assert.equal(out.loose[2].folderId, null)
    assert.equal(moveSection(base(), 'nao-existe', 'f1', 0).folders[0].sections.length, 2)
  })

  it('subir/descer respeita os limites do grupo; pastas também', () => {
    const layout = base()
    assert.equal(shiftSection(layout, 'a', -1), layout)
    assert.deepEqual(shiftSection(layout, 'a', 1).folders[0].sections.map((s) => s.id), ['c', 'a'])
    assert.equal(shiftFolder(layout, 'f1', -1), layout)
    assert.deepEqual(shiftFolder(layout, 'f1', 1).folders.map((n) => n.folder.id), ['f2', 'f1'])
    assert.deepEqual(moveFolderBefore(layout, 'f2', 'f1').folders.map((n) => n.folder.id), ['f2', 'f1'])
  })

  it('o corpo do PUT de ordem traz todas as pastas (inclusive vazias) e as soltas', () => {
    const order = layoutToOrder(moveSection(buildLayout([folder('f1', 0), folder('vazia', 1)], [section('a', 0, 'f1')]), 'a', null, 0))
    assert.deepEqual(order.folders, ['f1', 'vazia'])
    assert.deepEqual(order.groups, [
      { folderId: 'f1', sectionIds: [] },
      { folderId: 'vazia', sectionIds: [] },
      { folderId: null, sectionIds: ['a'] },
    ])
  })

  it('busca por título e conteúdo, sem acento nem caixa; pasta aparece pelo nome ou por seção que bate', () => {
    const layout = buildLayout([folder('f1', 0, 'Protagonista'), folder('f2', 1, 'Vilões')], [section('a', 0, 'f1', 'Cicatriz no olho'), section('b', 0, 'f2', 'nada'), section('solta', 0, null, 'CICATRIZ antiga')])
    const found = filterLayout(layout, 'cicatriz')
    assert.deepEqual(found.folders.map((n) => n.folder.id), ['f1'])
    assert.deepEqual(found.loose.map((s) => s.id), ['solta'])
    assert.deepEqual(filterLayout(layout, 'viloes').folders[0].sections.map((s) => s.id), ['b'])
    assert.equal(filterLayout(layout, '  '), layout)
  })
})
