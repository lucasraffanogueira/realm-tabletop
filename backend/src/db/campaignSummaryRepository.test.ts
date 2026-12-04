import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { after, describe, it } from 'node:test'
import { createCampaign } from './campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './connection.js'
import {
  CampaignSummaryConsistencyError,
  getCampaignSummary,
  getCampaignSummaryRevision,
  listCampaignSummaryRevisions,
  restoreCampaignSummaryRevision,
  saveCampaignSummary,
  type RestoreCampaignSummaryResult,
  type SaveCampaignSummaryResult,
} from './campaignSummaryRepository.js'
import { runMigrations } from './migrations.js'
import type { CampaignSummaryRecord } from './schema.js'
import { createTestSandbox } from './writeGuard.js'

// Todos os testes usam bancos temporários criados pela pasta protegida de testes, nunca o banco principal.
const tempDir = createTestSandbox('realm-tabletop-summary-repo-test-')
let counter = 0

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

function freshDb(): DatabaseSync {
  counter += 1
  const path = join(tempDir, `repo-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH, 'O teste nunca pode usar o banco principal')
  const db = openDatabase(path)
  runMigrations(db)
  return db
}

function newCampaign(db: DatabaseSync, name: string): string {
  return createCampaign(db, { name, description: null }).id
}

function revisionCount(db: DatabaseSync, campaignId: string): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM campaign_summary_revisions WHERE campaignId = ?').get(campaignId) as { n: number }).n
}

function rowCounts(db: DatabaseSync, campaignId: string): { summaries: number; revisions: number } {
  const summaries = (db.prepare('SELECT COUNT(*) AS n FROM campaign_summaries WHERE campaignId = ?').get(campaignId) as { n: number }).n
  return { summaries, revisions: revisionCount(db, campaignId) }
}

// Extrai o Summary de um resultado que o tenha (criação, atualização, restauração ou sem alteração).
function summaryOf(result: SaveCampaignSummaryResult | RestoreCampaignSummaryResult): CampaignSummaryRecord {
  assert.ok('summary' in result, `o resultado não tem Summary (status: ${result.status})`)
  return result.summary
}

// Markdown de teste com português e Unicode, com pelo menos `minChars` caracteres (contados como caracteres, não bytes).
function longMarkdown(minChars: number): string {
  const paragraph =
    'Ação e reação: a guardiã Ísis cruzou a ponte de Vhal ao amanhecer, ouviu o sino da torre e anotou “não esqueça” no diário. ' +
    'Acentos: ç, ã, õ, é, ü, ß, İ, ı. Emojis: 🌙✨👩🏽‍🚀. Matemática: 𝒜𝔅ℂ.\n\n'
  const parts = ['# Campaign Summary de teste longo\n\n']
  let total = Array.from(parts[0]).length
  let index = 0
  while (total < minChars) {
    index += 1
    const block = `## Ato ${index}\n\n${paragraph}`
    parts.push(block)
    total += Array.from(block).length
  }
  parts.push(`\nFIM-DO-RESUMO-${index}\n`)
  return parts.join('')
}

describe('Campaign Summary (repositório): leitura inicial e primeiro salvamento', () => {
  it('campanha sem Summary: leitura vazia e nenhuma revisão', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Sem resumo')
    const summary = getCampaignSummary(db, campaignId)
    const revisions = listCampaignSummaryRevisions(db, campaignId)
    db.close()

    assert.equal(summary, null)
    assert.deepEqual(revisions, [])
  })

  it('o primeiro salvamento cria a versão 1 e a revisão manual correspondente', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Primeiro resumo')
    const result = saveCampaignSummary(db, { campaignId, content: 'Primeiro texto', expectedVersion: 0 })
    const revisions = listCampaignSummaryRevisions(db, campaignId)
    db.close()

    assert.equal(result.status, 'created')
    const summary = summaryOf(result)
    assert.equal(summary.version, 1)
    assert.equal(summary.content, 'Primeiro texto')
    assert.equal(summary.campaignId, campaignId)
    assert.deepEqual(
      revisions.map((r) => [r.version, r.origin]),
      [[1, 'manual']],
    )
  })

  it('criar com versão esperada diferente de 0 quando não há Summary devolve conflito e não grava', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Conflito inicial')
    const result = saveCampaignSummary(db, { campaignId, content: 'Texto', expectedVersion: 3 })
    const counts = rowCounts(db, campaignId)
    db.close()

    assert.deepEqual(result, { status: 'version_conflict', currentVersion: 0 })
    assert.deepEqual(counts, { summaries: 0, revisions: 0 })
  })
})

describe('Campaign Summary (repositório): versões e conflito', () => {
  it('alterar o conteúdo cria a versão seguinte e mantém a revisão anterior intacta', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Evolução')
    saveCampaignSummary(db, { campaignId, content: 'Versão A', expectedVersion: 0 })
    const second = saveCampaignSummary(db, { campaignId, content: 'Versão B', expectedVersion: 1 })
    const first = getCampaignSummaryRevision(db, campaignId, 1)
    const latest = getCampaignSummaryRevision(db, campaignId, 2)
    db.close()

    assert.equal(second.status, 'updated')
    assert.equal(summaryOf(second).version, 2)
    assert.equal(first?.content, 'Versão A')
    assert.equal(first?.origin, 'manual')
    assert.equal(latest?.content, 'Versão B')
    assert.equal(latest?.origin, 'manual')
  })

  it('salvar o mesmo conteúdo não cria versão nem revisão', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Sem alteração')
    const created = saveCampaignSummary(db, { campaignId, content: 'Texto estável', expectedVersion: 0 })
    const again = saveCampaignSummary(db, { campaignId, content: 'Texto estável', expectedVersion: 1 })
    const revisions = revisionCount(db, campaignId)
    db.close()

    assert.equal(again.status, 'unchanged')
    assert.equal(summaryOf(again).version, 1)
    assert.equal(summaryOf(again).updatedAt, summaryOf(created).updatedAt)
    assert.equal(revisions, 1)
  })

  it('versão desatualizada (duas abas) não sobrescreve o texto salvo pela outra', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Duas abas')
    saveCampaignSummary(db, { campaignId, content: 'Base', expectedVersion: 0 })
    const primeiraAba = saveCampaignSummary(db, { campaignId, content: 'Alteração da aba 1', expectedVersion: 1 })
    const segundaAba = saveCampaignSummary(db, { campaignId, content: 'Alteração da aba 2', expectedVersion: 1 })
    const stored = getCampaignSummary(db, campaignId)
    const revisions = revisionCount(db, campaignId)
    db.close()

    assert.equal(primeiraAba.status, 'updated')
    assert.deepEqual(segundaAba, { status: 'version_conflict', currentVersion: 2 })
    assert.equal(stored?.content, 'Alteração da aba 1')
    assert.equal(stored?.version, 2)
    assert.equal(revisions, 2)
  })

  it('versão desatualizada é recusada mesmo quando o texto enviado é igual ao atual', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Texto igual, versão antiga')
    saveCampaignSummary(db, { campaignId, content: 'Um', expectedVersion: 0 })
    saveCampaignSummary(db, { campaignId, content: 'Dois', expectedVersion: 1 })
    const stale = saveCampaignSummary(db, { campaignId, content: 'Dois', expectedVersion: 1 })
    db.close()

    assert.deepEqual(stale, { status: 'version_conflict', currentVersion: 2 })
  })
})

describe('Campaign Summary (repositório): isolamento e campanha inexistente', () => {
  it('o Summary de uma campanha não aparece nem é alterado em outra', () => {
    const db = freshDb()
    const a = newCampaign(db, 'Campanha A')
    const b = newCampaign(db, 'Campanha B')
    saveCampaignSummary(db, { campaignId: a, content: 'Só de A', expectedVersion: 0 })
    const summaryB = getCampaignSummary(db, b)
    const revisionsB = listCampaignSummaryRevisions(db, b)
    const summaryA = getCampaignSummary(db, a)
    db.close()

    assert.equal(summaryB, null)
    assert.deepEqual(revisionsB, [])
    assert.equal(summaryA?.content, 'Só de A')
  })

  it('campanha inexistente: gravar e restaurar devolvem campaign_not_found sem criar nada', () => {
    const db = freshDb()
    const ghost = randomUUID()
    const saved = saveCampaignSummary(db, { campaignId: ghost, content: 'Fantasma', expectedVersion: 0 })
    const restored = restoreCampaignSummaryRevision(db, { campaignId: ghost, sourceVersion: 1, expectedVersion: 0 })
    const counts = rowCounts(db, ghost)
    const read = getCampaignSummary(db, ghost)
    db.close()

    assert.deepEqual(saved, { status: 'campaign_not_found' })
    assert.deepEqual(restored, { status: 'campaign_not_found' })
    assert.deepEqual(counts, { summaries: 0, revisions: 0 })
    assert.equal(read, null)
  })
})

describe('Campaign Summary (repositório): restauração', () => {
  it('restaurar cria uma nova versão com origem restore e mantém todas as anteriores', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Restauração')
    saveCampaignSummary(db, { campaignId, content: 'Um', expectedVersion: 0 })
    saveCampaignSummary(db, { campaignId, content: 'Dois', expectedVersion: 1 })
    saveCampaignSummary(db, { campaignId, content: 'Três', expectedVersion: 2 })
    const restored = restoreCampaignSummaryRevision(db, { campaignId, sourceVersion: 1, expectedVersion: 3 })
    const history = listCampaignSummaryRevisions(db, campaignId)
    const current = getCampaignSummary(db, campaignId)
    const v2 = getCampaignSummaryRevision(db, campaignId, 2)
    const v3 = getCampaignSummaryRevision(db, campaignId, 3)
    const v4 = getCampaignSummaryRevision(db, campaignId, 4)
    db.close()

    assert.ok(restored.status === 'restored')
    assert.equal(restored.restoredFromVersion, 1)
    assert.equal(current?.version, 4)
    assert.equal(current?.content, 'Um')
    assert.deepEqual(
      history.map((r) => [r.version, r.origin]),
      [
        [4, 'restore'],
        [3, 'manual'],
        [2, 'manual'],
        [1, 'manual'],
      ],
    )
    assert.equal(v2?.content, 'Dois')
    assert.equal(v3?.content, 'Três')
    assert.equal(v4?.content, 'Um')
  })

  it('restaurar o texto que já está atual não cria versão', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Restaurar o atual')
    saveCampaignSummary(db, { campaignId, content: 'Único', expectedVersion: 0 })
    const result = restoreCampaignSummaryRevision(db, { campaignId, sourceVersion: 1, expectedVersion: 1 })
    const revisions = revisionCount(db, campaignId)
    db.close()

    assert.equal(result.status, 'unchanged')
    assert.equal(revisions, 1)
  })

  it('restaurar com versão desatualizada é recusado e não altera o Summary', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Restauração desatualizada')
    saveCampaignSummary(db, { campaignId, content: 'Um', expectedVersion: 0 })
    saveCampaignSummary(db, { campaignId, content: 'Dois', expectedVersion: 1 })
    const result = restoreCampaignSummaryRevision(db, { campaignId, sourceVersion: 1, expectedVersion: 1 })
    const current = getCampaignSummary(db, campaignId)
    const revisions = revisionCount(db, campaignId)
    db.close()

    assert.deepEqual(result, { status: 'version_conflict', currentVersion: 2 })
    assert.equal(current?.content, 'Dois')
    assert.equal(current?.version, 2)
    assert.equal(revisions, 2)
  })

  it('restaurar uma versão inexistente, ou em campanha sem Summary, devolve revision_not_found', () => {
    const db = freshDb()
    const semResumo = newCampaign(db, 'Sem resumo para restaurar')
    const comResumo = newCampaign(db, 'Com resumo')
    saveCampaignSummary(db, { campaignId: comResumo, content: 'Um', expectedVersion: 0 })
    const absent = restoreCampaignSummaryRevision(db, { campaignId: semResumo, sourceVersion: 1, expectedVersion: 0 })
    const missingVersion = restoreCampaignSummaryRevision(db, { campaignId: comResumo, sourceVersion: 9, expectedVersion: 1 })
    db.close()

    assert.deepEqual(absent, { status: 'revision_not_found' })
    assert.deepEqual(missingVersion, { status: 'revision_not_found' })
  })
})

describe('Campaign Summary (repositório): histórico', () => {
  it('listar revisões traz metadados sem o conteúdo, da mais nova para a mais antiga', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Lista de revisões')
    saveCampaignSummary(db, { campaignId, content: 'Um', expectedVersion: 0 })
    saveCampaignSummary(db, { campaignId, content: 'Dois', expectedVersion: 1 })
    const history = listCampaignSummaryRevisions(db, campaignId)
    db.close()

    assert.deepEqual(
      history.map((r) => r.version),
      [2, 1],
    )
    assert.ok(history.every((r) => !('content' in r)), 'a lista não deve trazer o conteúdo')
  })

  it('ler uma revisão traz o conteúdo completo; versão inexistente devolve nulo', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Leitura de revisão')
    saveCampaignSummary(db, { campaignId, content: 'Conteúdo da versão 1', expectedVersion: 0 })
    const found = getCampaignSummaryRevision(db, campaignId, 1)
    const missing = getCampaignSummaryRevision(db, campaignId, 7)
    db.close()

    assert.equal(found?.content, 'Conteúdo da versão 1')
    assert.equal(missing, null)
  })
})

describe('Campaign Summary (repositório): texto grande e Unicode', () => {
  it('guarda 300 mil caracteres ou mais, sem perdas, no Summary e na revisão', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Texto longo')
    const first = longMarkdown(300_000)
    assert.ok(Array.from(first).length >= 300_000, 'o texto de teste deve ter pelo menos 300 mil caracteres')
    assert.ok(Buffer.byteLength(first, 'utf8') > 300_000, 'o texto de teste deve ocupar mais de 300 mil bytes')
    saveCampaignSummary(db, { campaignId, content: first, expectedVersion: 0 })

    const second = first + '\nAcréscimo final: ação 🌙.\n'
    const updated = saveCampaignSummary(db, { campaignId, content: second, expectedVersion: 1 })
    const stored = getCampaignSummary(db, campaignId)
    const revision1 = getCampaignSummaryRevision(db, campaignId, 1)
    const revision2 = getCampaignSummaryRevision(db, campaignId, 2)
    db.close()

    assert.equal(updated.status, 'updated')
    assert.ok(stored?.content === second, 'o Summary atual deve voltar idêntico ao gravado')
    assert.ok(revision1?.content === first, 'a revisão 1 deve voltar idêntica ao gravado')
    assert.ok(revision2?.content === second, 'a revisão 2 deve voltar idêntica ao gravado')
  })

  it('preserva quebras de linha, tabulações, emojis e combinações Unicode', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Acentos e símbolos')
    const text =
      'Linha um\r\nLinha dois\n\tTabulada\n# Título “citado” — ç ã õ é ü ß İ ı\n' +
      '€ 中文 日本語 한국어\n🌙✨👩🏽‍🚀 𝒜𝔅ℂ\n' +
      'café (e + acento combinante: é)\n' +
      '"aspas" \'simples\' \\ barra % _ ; -- /* */\n'
    saveCampaignSummary(db, { campaignId, content: text, expectedVersion: 0 })
    const stored = getCampaignSummary(db, campaignId)
    const revision = getCampaignSummaryRevision(db, campaignId, 1)
    db.close()

    assert.ok(stored?.content === text)
    assert.ok(revision?.content === text)
  })
})

describe('Campaign Summary (repositório): transação e integridade', () => {
  it('falha ao gravar a revisão desfaz também a atualização do Summary', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Falha na gravação')
    saveCampaignSummary(db, { campaignId, content: 'Original', expectedVersion: 0 })
    db.exec(
      "CREATE TRIGGER falha_revisao BEFORE INSERT ON campaign_summary_revisions WHEN NEW.version = 2 BEGIN SELECT RAISE(ABORT, 'falha simulada na revisão'); END;",
    )

    assert.throws(
      () => saveCampaignSummary(db, { campaignId, content: 'Novo texto', expectedVersion: 1 }),
      /falha simulada na revisão/,
    )
    const stored = getCampaignSummary(db, campaignId)
    const counts = revisionCount(db, campaignId)

    // Sem transação pendente: após remover o gatilho, a mesma gravação passa.
    db.exec('DROP TRIGGER falha_revisao;')
    const retry = saveCampaignSummary(db, { campaignId, content: 'Novo texto', expectedVersion: 1 })
    db.close()

    assert.equal(stored?.content, 'Original')
    assert.equal(stored?.version, 1)
    assert.equal(counts, 1)
    assert.equal(retry.status, 'updated')
  })

  it('falha ao restaurar não deixa versão parcial', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Falha na restauração')
    saveCampaignSummary(db, { campaignId, content: 'A', expectedVersion: 0 })
    saveCampaignSummary(db, { campaignId, content: 'B', expectedVersion: 1 })
    db.exec(
      "CREATE TRIGGER falha_restauracao BEFORE INSERT ON campaign_summary_revisions WHEN NEW.version = 3 BEGIN SELECT RAISE(ABORT, 'falha simulada na restauração'); END;",
    )

    assert.throws(
      () => restoreCampaignSummaryRevision(db, { campaignId, sourceVersion: 1, expectedVersion: 2 }),
      /falha simulada na restauração/,
    )
    const stored = getCampaignSummary(db, campaignId)
    const counts = revisionCount(db, campaignId)

    db.exec('DROP TRIGGER falha_restauracao;')
    const retry = restoreCampaignSummaryRevision(db, { campaignId, sourceVersion: 1, expectedVersion: 2 })
    db.close()

    assert.equal(stored?.content, 'B')
    assert.equal(stored?.version, 2)
    assert.equal(counts, 2)
    assert.equal(retry.status, 'restored')
  })

  it('histórico inconsistente bloqueia a gravação e não altera nada', () => {
    const db = freshDb()
    const campaignId = newCampaign(db, 'Histórico quebrado')
    const now = new Date().toISOString()
    db.prepare(
      'INSERT INTO campaign_summaries (id, campaignId, content, version, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(randomUUID(), campaignId, 'Sem revisão', 2, now, now)

    assert.throws(
      () => saveCampaignSummary(db, { campaignId, content: 'Tentativa', expectedVersion: 2 }),
      CampaignSummaryConsistencyError,
    )
    const stored = getCampaignSummary(db, campaignId)
    const counts = rowCounts(db, campaignId)
    db.close()

    assert.equal(stored?.content, 'Sem revisão')
    assert.equal(stored?.version, 2)
    assert.deepEqual(counts, { summaries: 1, revisions: 0 })
  })
})
