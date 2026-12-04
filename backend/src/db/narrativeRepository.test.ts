// Testes do repositório do histórico narrativo em bancos temporários criados pela pasta protegida de testes.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { after, describe, it } from 'node:test'
import { createCampaign } from './campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './connection.js'
import { runMigrations } from './migrations.js'
import {
  appendNarrativeEdit,
  countCompletedNarrativeRounds,
  createNarrativeMessage,
  getNarrativeMessage,
  getNarrativeTextAtEdit,
  listNarrativeMessages,
  NARRATIVE_SUMMARY_ROUND_INTERVAL,
  readNarrativePage,
  type NewNarrativeMessage,
} from './narrativeRepository.js'
import type { NarrativeMessageRecord } from './schema.js'
import { createTestSandbox } from './writeGuard.js'

const tempDir = createTestSandbox('realm-tabletop-narrative-repo-test-')
let counter = 0

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

function newPath(): string {
  counter += 1
  const path = join(tempDir, `repo-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH, 'O teste nunca pode usar o banco principal')
  return path
}

function freshDbAt(path: string): DatabaseSync {
  const db = openDatabase(path)
  runMigrations(db)
  return db
}

function freshDb(): DatabaseSync {
  return freshDbAt(newPath())
}

function newCampaign(db: DatabaseSync, name = 'Campanha narrativa'): string {
  return createCampaign(db, { name, description: null }).id
}

function draft(partial: Partial<NewNarrativeMessage> & { content: string }): NewNarrativeMessage {
  return { role: 'player', kind: 'action', authorName: null, replyToId: null, regeneratesId: null, ...partial }
}

// Cria uma mensagem e devolve o registro. Falha o teste se a criação não tiver sido concluída.
function add(db: DatabaseSync, campaignId: string, partial: Partial<NewNarrativeMessage> & { content: string }): NarrativeMessageRecord {
  const result = createNarrativeMessage(db, campaignId, draft(partial))
  if (result.status !== 'created') throw new Error(`esperado created, veio ${result.status}`)
  return result.message
}

function readAll(db: DatabaseSync, campaignId: string, pageSize: number): NarrativeMessageRecord[] {
  const all: NarrativeMessageRecord[] = []
  let after = 0
  for (;;) {
    const page = listNarrativeMessages(db, campaignId, after, pageSize)
    all.push(...page.messages)
    if (!page.hasMore) break
    if (page.nextAfterSequence === null) throw new Error('página com mais itens sem cursor')
    after = page.nextAfterSequence
  }
  return all
}

describe('histórico narrativo: criação e leitura', () => {
  it('registra mensagens com sequência 1, 2, 3 e preserva todos os campos', () => {
    const db = freshDb()
    const c = newCampaign(db)
    const first = add(db, c, { content: 'Abro a porta devagar.', authorName: 'Aldric', kind: 'action' })
    const second = add(db, c, { role: 'gm', kind: 'narration', content: 'A dobradiça range.' })
    const third = add(db, c, { content: 'Olho ao redor.', kind: 'note' })
    const list = readAll(db, c, 10)
    db.close()
    assert.deepEqual([first.sequence, second.sequence, third.sequence], [1, 2, 3])
    assert.equal(first.authorName, 'Aldric')
    assert.equal(first.role, 'player')
    assert.equal(second.role, 'gm')
    assert.equal(second.kind, 'narration')
    assert.equal(third.kind, 'note')
    assert.deepEqual(list.map((m) => m.id), [first.id, second.id, third.id])
    assert.ok(first.createdAt.length > 0)
  })

  it('a sequência é independente por campanha: cada uma começa em 1', () => {
    const db = freshDb()
    const a = newCampaign(db, 'A')
    const b = newCampaign(db, 'B')
    add(db, a, { content: 'a1' })
    add(db, a, { content: 'a2' })
    const firstOfB = add(db, b, { content: 'b1' })
    db.close()
    assert.equal(firstOfB.sequence, 1)
  })

  it('persiste após fechar e reabrir o banco', () => {
    const path = newPath()
    const db1 = freshDbAt(path)
    const c = newCampaign(db1)
    const created = add(db1, c, { content: 'Persistente: ação, consequência e retomada.' })
    db1.close()
    const db2 = openDatabase(path)
    const back = getNarrativeMessage(db2, c, created.id)
    db2.close()
    assert.ok(back)
    assert.equal(back.message.content, 'Persistente: ação, consequência e retomada.')
    assert.equal(back.message.sequence, 1)
  })
})

describe('histórico narrativo: ordem, paginação e volume', () => {
  it('pagina 3000 mensagens sem perder nem repetir nenhuma, em ordem de sequência', () => {
    const db = freshDb()
    const c = newCampaign(db)
    const other = newCampaign(db, 'Outra')
    for (let i = 1; i <= 3000; i += 1) add(db, c, { content: `Mensagem ${i}`, role: i % 2 === 0 ? 'gm' : 'player', kind: 'dialogue' })
    add(db, other, { content: 'não deve aparecer' })
    const all = readAll(db, c, 250)
    db.close()
    assert.equal(all.length, 3000)
    assert.deepEqual(
      all.map((m) => m.sequence),
      Array.from({ length: 3000 }, (_, i) => i + 1),
    )
    assert.equal(all[2999].content, 'Mensagem 3000')
    assert.ok(all.every((m) => m.campaignId === c))
  })

  it('a última página não traz cursor e um cursor além do fim devolve página vazia', () => {
    const db = freshDb()
    const c = newCampaign(db)
    for (let i = 1; i <= 5; i += 1) add(db, c, { content: `m${i}` })
    const exact = listNarrativeMessages(db, c, 0, 5)
    const beyond = listNarrativeMessages(db, c, 5, 5)
    db.close()
    assert.equal(exact.messages.length, 5)
    assert.equal(exact.hasMore, false)
    assert.equal(exact.nextAfterSequence, null)
    assert.deepEqual(beyond.messages, [])
    assert.equal(beyond.hasMore, false)
  })

  it('texto extenso e Unicode são guardados integralmente, sem truncamento', () => {
    const db = freshDb()
    const c = newCampaign(db)
    const chunk = 'Ação 🌙 “citação” ç ã õ, quebra\n\tTabulação e combinação: é.\n'
    const big = chunk.repeat(6000)
    const huge = 'x'.repeat(1_200_000)
    const first = add(db, c, { content: big, role: 'gm', kind: 'narration' })
    add(db, c, { content: huge })
    const back = getNarrativeMessage(db, c, first.id)
    const page = listNarrativeMessages(db, c, 0, 10)
    db.close()
    assert.ok(back?.message.content === big, 'o texto grande volta idêntico')
    assert.equal(page.messages[1].content.length, 1_200_000, 'o texto de 1,2 milhão de caracteres não é truncado')
  })
})

describe('histórico narrativo: isolamento entre campanhas', () => {
  it('a listagem de uma campanha não traz mensagens de outra', () => {
    const db = freshDb()
    const a = newCampaign(db, 'A')
    const b = newCampaign(db, 'B')
    add(db, a, { content: 'só de A' })
    add(db, b, { content: 'só de B' })
    const onlyA = readAll(db, a, 10)
    db.close()
    assert.deepEqual(onlyA.map((m) => m.content), ['só de A'])
  })

  it('uma mensagem de outra campanha não pode ser lida, editada ou usada como resposta', () => {
    const db = freshDb()
    const a = newCampaign(db, 'A')
    const b = newCampaign(db, 'B')
    const playerA = add(db, a, { content: 'ação de A' })
    const readFromB = getNarrativeMessage(db, b, playerA.id)
    const editFromB = appendNarrativeEdit(db, b, playerA.id, { content: 'tentativa', expectedEditCount: 0 })
    const replyFromB = createNarrativeMessage(db, b, draft({ role: 'gm', kind: 'narration', content: 'x', replyToId: playerA.id }))
    db.close()
    assert.equal(readFromB, null)
    assert.deepEqual(editFromB, { status: 'not_found' })
    assert.deepEqual(replyFromB, { status: 'reply_target_not_found' })
  })

  it('a contagem de rodadas de uma campanha ignora as rodadas de outra', () => {
    const db = freshDb()
    const a = newCampaign(db, 'A')
    const b = newCampaign(db, 'B')
    const p = add(db, a, { content: 'jogador A' })
    add(db, a, { role: 'gm', kind: 'narration', content: 'narrador A', replyToId: p.id })
    add(db, b, { content: 'jogador B sem resposta' })
    const roundsA = countCompletedNarrativeRounds(db, a)
    const roundsB = countCompletedNarrativeRounds(db, b)
    db.close()
    assert.equal(roundsA, 1)
    assert.equal(roundsB, 0)
  })
})

describe('histórico narrativo: imutabilidade e revisões', () => {
  it('o banco impede alterar uma mensagem original (UPDATE bloqueado) e o texto continua igual', () => {
    const db = freshDb()
    const c = newCampaign(db)
    const m = add(db, c, { content: 'Texto original.' })
    assert.throws(
      () => db.prepare('UPDATE narrative_messages SET content = ? WHERE id = ?').run('alterado', m.id),
      /imutáveis/,
    )
    const back = getNarrativeMessage(db, c, m.id)
    db.close()
    assert.equal(back?.message.content, 'Texto original.')
  })

  it('o banco impede alterar uma revisão (UPDATE bloqueado)', () => {
    const db = freshDb()
    const c = newCampaign(db)
    const m = add(db, c, { content: 'original' })
    appendNarrativeEdit(db, c, m.id, { content: 'editada', expectedEditCount: 0 })
    assert.throws(() => db.prepare('UPDATE narrative_message_revisions SET content = ?').run('x'), /imutáveis/)
    db.close()
  })

  it('editar acrescenta revisões; o original permanece; o texto atual é o da última revisão', () => {
    const db = freshDb()
    const c = newCampaign(db)
    const m = add(db, c, { content: 'v0 original' })
    const e1 = appendNarrativeEdit(db, c, m.id, { content: 'v1', expectedEditCount: 0 })
    const e2 = appendNarrativeEdit(db, c, m.id, { content: 'v2', expectedEditCount: 1 })
    const detail = getNarrativeMessage(db, c, m.id)
    db.close()
    assert.equal(e1.status, 'edited')
    assert.equal(e2.status, 'edited')
    if (e1.status === 'edited') assert.equal(e1.revision.editNumber, 1)
    if (e2.status === 'edited') assert.equal(e2.revision.editNumber, 2)
    assert.ok(detail)
    assert.equal(detail.message.content, 'v0 original')
    assert.equal(detail.editCount, 2)
    assert.equal(detail.currentContent, 'v2')
    assert.deepEqual(detail.revisions.map((r) => r.content), ['v1', 'v2'])
  })

  it('edição com contagem desatualizada é recusada e não grava nada', () => {
    const db = freshDb()
    const c = newCampaign(db)
    const m = add(db, c, { content: 'base' })
    appendNarrativeEdit(db, c, m.id, { content: 'um', expectedEditCount: 0 })
    const stale = appendNarrativeEdit(db, c, m.id, { content: 'dois', expectedEditCount: 0 })
    const detail = getNarrativeMessage(db, c, m.id)
    db.close()
    assert.deepEqual(stale, { status: 'edit_count_conflict', currentEditCount: 1 })
    assert.equal(detail?.editCount, 1)
    assert.equal(detail?.currentContent, 'um')
  })

  it('texto igual ao atual não cria revisão', () => {
    const db = freshDb()
    const c = newCampaign(db)
    const m = add(db, c, { content: 'igual' })
    const same = appendNarrativeEdit(db, c, m.id, { content: 'igual', expectedEditCount: 0 })
    const detail = getNarrativeMessage(db, c, m.id)
    db.close()
    assert.deepEqual(same, { status: 'unchanged', editCount: 0, currentContent: 'igual' })
    assert.equal(detail?.editCount, 0)
  })

  it('reconstrói o texto de qualquer estado anterior sem apagar nada', () => {
    const db = freshDb()
    const c = newCampaign(db)
    const m = add(db, c, { content: 'estado 0' })
    appendNarrativeEdit(db, c, m.id, { content: 'estado 1', expectedEditCount: 0 })
    appendNarrativeEdit(db, c, m.id, { content: 'estado 2', expectedEditCount: 1 })
    const at0 = getNarrativeTextAtEdit(db, c, m.id, 0)
    const at1 = getNarrativeTextAtEdit(db, c, m.id, 1)
    const at2 = getNarrativeTextAtEdit(db, c, m.id, 2)
    const at3 = getNarrativeTextAtEdit(db, c, m.id, 3)
    db.close()
    assert.equal(at0, 'estado 0')
    assert.equal(at1, 'estado 1')
    assert.equal(at2, 'estado 2')
    assert.equal(at3, null)
  })
})

describe('histórico narrativo: rodadas completas', () => {
  it('só jogador, mensagens isoladas e narrador sem jogador não contam como rodada', () => {
    const db = freshDb()
    const c = newCampaign(db)
    add(db, c, { content: 'jogador sem resposta' })
    add(db, c, { role: 'gm', kind: 'narration', content: 'narração de abertura' })
    add(db, c, { content: 'outro jogador sem resposta' })
    const rounds = countCompletedNarrativeRounds(db, c)
    db.close()
    assert.equal(rounds, 0)
  })

  it('jogador com resposta ativa do narrador conta uma rodada completa', () => {
    const db = freshDb()
    const c = newCampaign(db)
    const p = add(db, c, { content: 'ação' })
    add(db, c, { role: 'gm', kind: 'narration', content: 'resposta', replyToId: p.id })
    const rounds = countCompletedNarrativeRounds(db, c)
    db.close()
    assert.equal(rounds, 1)
  })

  it('regenerar a resposta não cria rodada nova; edições também não alteram a contagem', () => {
    const db = freshDb()
    const c = newCampaign(db)
    const p = add(db, c, { content: 'ação' })
    const first = add(db, c, { role: 'gm', kind: 'narration', content: 'resposta 1', replyToId: p.id })
    const regen = createNarrativeMessage(db, c, draft({ role: 'gm', kind: 'narration', content: 'resposta 2', replyToId: p.id, regeneratesId: first.id }))
    if (regen.status !== 'created') throw new Error(`regeneração veio ${regen.status}`)
    appendNarrativeEdit(db, c, p.id, { content: 'ação editada', expectedEditCount: 0 })
    appendNarrativeEdit(db, c, regen.message.id, { content: 'resposta 2 editada', expectedEditCount: 0 })
    const rounds = countCompletedNarrativeRounds(db, c)
    db.close()
    assert.equal(rounds, 1)
  })

  it('cada jogador com resposta ativa é uma rodada; a contagem não se repete', () => {
    const db = freshDb()
    const c = newCampaign(db)
    for (let i = 1; i <= 4; i += 1) {
      const p = add(db, c, { content: `ação ${i}` })
      add(db, c, { role: 'gm', kind: 'narration', content: `resposta ${i}`, replyToId: p.id })
    }
    add(db, c, { content: 'ação ainda sem resposta' })
    const rounds = countCompletedNarrativeRounds(db, c)
    db.close()
    assert.equal(rounds, 4)
    assert.equal(NARRATIVE_SUMMARY_ROUND_INTERVAL, 15)
  })
})

describe('histórico narrativo: regras de resposta e regeneração', () => {
  it('segunda resposta sem regeneração é recusada e informa a resposta ativa', () => {
    const db = freshDb()
    const c = newCampaign(db)
    const p = add(db, c, { content: 'ação' })
    const first = add(db, c, { role: 'gm', kind: 'narration', content: 'primeira', replyToId: p.id })
    const second = createNarrativeMessage(db, c, draft({ role: 'gm', kind: 'narration', content: 'segunda', replyToId: p.id }))
    db.close()
    assert.deepEqual(second, { status: 'active_reply_exists', activeMessageId: first.id })
  })

  it('regeneração de resposta já substituída é recusada e informa a resposta ativa atual', () => {
    const db = freshDb()
    const c = newCampaign(db)
    const p = add(db, c, { content: 'ação' })
    const r1 = add(db, c, { role: 'gm', kind: 'narration', content: 'r1', replyToId: p.id })
    const r2 = createNarrativeMessage(db, c, draft({ role: 'gm', kind: 'narration', content: 'r2', replyToId: p.id, regeneratesId: r1.id }))
    if (r2.status !== 'created') throw new Error('r2 deveria ser criada')
    const stale = createNarrativeMessage(db, c, draft({ role: 'gm', kind: 'narration', content: 'r3', replyToId: p.id, regeneratesId: r1.id }))
    db.close()
    assert.deepEqual(stale, { status: 'regeneration_superseded', currentActiveId: r2.message.id })
  })

  it('regeneração de resposta de outro jogador é recusada como não encontrada', () => {
    const db = freshDb()
    const c = newCampaign(db)
    const p1 = add(db, c, { content: 'jogador 1' })
    const p2 = add(db, c, { content: 'jogador 2' })
    const r1 = add(db, c, { role: 'gm', kind: 'narration', content: 'resposta a 1', replyToId: p1.id })
    const wrong = createNarrativeMessage(db, c, draft({ role: 'gm', kind: 'narration', content: 'x', replyToId: p2.id, regeneratesId: r1.id }))
    db.close()
    assert.deepEqual(wrong, { status: 'regeneration_target_not_found' })
  })

  it('resposta a uma mensagem do narrador é recusada (só o jogador recebe resposta)', () => {
    const db = freshDb()
    const c = newCampaign(db)
    const gm = add(db, c, { role: 'gm', kind: 'narration', content: 'narração' })
    const bad = createNarrativeMessage(db, c, draft({ role: 'gm', kind: 'narration', content: 'x', replyToId: gm.id }))
    db.close()
    assert.deepEqual(bad, { status: 'reply_target_not_player' })
  })
})

describe('histórico narrativo: integridade no banco (sem passar pelo repositório)', () => {
  it('gatilhos recusam resposta de outra campanha, segunda resposta ativa e regeneração de resposta já substituída', () => {
    const db = freshDb()
    const a = newCampaign(db, 'A')
    const b = newCampaign(db, 'B')
    const pa = add(db, a, { content: 'ação de A' })
    const ra = add(db, a, { role: 'gm', kind: 'narration', content: 'resposta', replyToId: pa.id })
    const raw = (campaignId: string, sequence: number, role: string, replyToId: string | null, regeneratesId: string | null) =>
      db
        .prepare(
          `INSERT INTO narrative_messages (id, campaignId, sequence, role, kind, content, replyToId, regeneratesId, createdAt)
           VALUES (?, ?, ?, ?, 'narration', 'x', ?, ?, 'x')`,
        )
        .run(randomUUID(), campaignId, sequence, role, replyToId, regeneratesId)
    // Resposta para jogador de outra campanha.
    const pb = add(db, b, { content: 'jogador de B, sem respostas' })
    assert.throws(() => raw(a, 50, 'gm', pb.id, null), /mesma campanha/)
    // Segunda resposta ativa sem regeneração.
    assert.throws(() => raw(a, 9, 'gm', pa.id, null), /resposta ativa/)
    // Regeneração válida da resposta ativa: aceita.
    assert.doesNotThrow(() => raw(a, 10, 'gm', pa.id, ra.id))
    // Regeneração da mesma resposta, que agora já foi substituída: recusada.
    assert.throws(() => raw(a, 11, 'gm', pa.id, ra.id), /substituída/)
    // Regeneração apontando para uma mensagem que não é resposta do narrador: recusada.
    assert.throws(() => raw(a, 12, 'gm', pa.id, pa.id), /mesma campanha|substitu/)
    // Conteúdo vazio: bloqueado pela restrição do banco.
    assert.throws(
      () =>
        db
          .prepare("INSERT INTO narrative_messages (id, campaignId, sequence, role, kind, content, createdAt) VALUES (?, ?, 20, 'player', 'action', '', 'x')")
          .run(randomUUID(), a),
      /CHECK/,
    )
    db.close()
  })
})
describe('histórico narrativo: concorrência e transações', () => {
  it('escrita com a base travada por outra conexão é recusada sem gravar nada; depois a sequência segue sem lacunas', () => {
    const path = newPath()
    const holder = freshDbAt(path)
    const campaign = newCampaign(holder)
    const contender = openDatabase(path)
    contender.exec('PRAGMA busy_timeout = 50;')
    holder.exec('BEGIN IMMEDIATE;')
    let error: unknown = null
    try {
      createNarrativeMessage(contender, campaign, draft({ content: 'tentativa concorrente' }))
    } catch (caught) {
      error = caught
    }
    assert.ok(error instanceof Error, 'a escrita concorrente deve falhar')
    assert.match((error as Error).message, /locked|busy/i)
    holder.prepare(
      `INSERT INTO narrative_messages (id, campaignId, sequence, role, kind, content, createdAt)
       VALUES (?, ?, 1, 'player', 'action', 'primeira', 'x')`,
    ).run(randomUUID(), campaign)
    holder.exec('COMMIT;')
    const after = add(contender, campaign, { content: 'depois do bloqueio' })
    const all = readAll(contender, campaign, 10)
    holder.close()
    contender.close()
    assert.equal(after.sequence, 2)
    assert.deepEqual(all.map((m) => m.sequence), [1, 2])
    assert.equal(all[0].content, 'primeira')
  })

  it('falha no meio da gravação desfaz tudo: não há lacuna na sequência', () => {
    const db = freshDb()
    const c = newCampaign(db)
    add(db, c, { content: 'primeira' })
    db.exec("CREATE TRIGGER falha_sequencia BEFORE INSERT ON narrative_messages WHEN NEW.sequence = 2 BEGIN SELECT RAISE(ABORT, 'falha simulada na sequência 2'); END;")
    assert.throws(() => add(db, c, { content: 'segunda, falha' }), /falha simulada/)
    db.exec('DROP TRIGGER falha_sequencia;')
    const next = add(db, c, { content: 'segunda, agora' })
    const all = readAll(db, c, 10)
    db.close()
    assert.equal(next.sequence, 2)
    assert.deepEqual(all.map((m) => m.content), ['primeira', 'segunda, agora'])
  })

  it('falha ao gravar uma revisão desfaz também a leitura de contagem usada na edição', () => {
    const db = freshDb()
    const c = newCampaign(db)
    const m = add(db, c, { content: 'base' })
    db.exec("CREATE TRIGGER falha_revisao BEFORE INSERT ON narrative_message_revisions BEGIN SELECT RAISE(ABORT, 'falha simulada na revisão'); END;")
    assert.throws(() => appendNarrativeEdit(db, c, m.id, { content: 'x', expectedEditCount: 0 }), /falha simulada/)
    db.exec('DROP TRIGGER falha_revisao;')
    const detail = getNarrativeMessage(db, c, m.id)
    db.close()
    assert.equal(detail?.editCount, 0)
    assert.equal(detail?.currentContent, 'base')
  })
})

describe('histórico narrativo: janela para trás e mensagens mais recentes', () => {
  it('latest devolve as últimas mensagens em ordem, com cursor para as anteriores e a maior sequência', () => {
    const db = freshDb()
    const c = newCampaign(db)
    for (let i = 1; i <= 25; i += 1) add(db, c, { content: `m${i}` })
    const page = readNarrativePage(db, c, { kind: 'latest' }, 10)
    db.close()
    assert.deepEqual(page.messages.map((m) => m.sequence), [16, 17, 18, 19, 20, 21, 22, 23, 24, 25])
    assert.equal(page.hasMore, false)
    assert.equal(page.nextAfterSequence, null)
    assert.equal(page.hasMoreBefore, true)
    assert.equal(page.nextBeforeSequence, 16)
    assert.equal(page.latestSequence, 25)
  })

  it('caminhar para trás a partir das mais recentes cobre o histórico inteiro, sem lacunas nem repetições', () => {
    const db = freshDb()
    const c = newCampaign(db)
    for (let i = 1; i <= 1000; i += 1) add(db, c, { content: `m${i}`, role: i % 3 === 0 ? 'gm' : 'player', kind: 'dialogue' })
    let page = readNarrativePage(db, c, { kind: 'latest' }, 300)
    const collected = page.messages.map((m) => m.sequence)
    while (page.hasMoreBefore && page.nextBeforeSequence !== null) {
      page = readNarrativePage(db, c, { kind: 'before', beforeSequence: page.nextBeforeSequence }, 300)
      collected.unshift(...page.messages.map((m) => m.sequence))
    }
    db.close()
    assert.deepEqual(collected, Array.from({ length: 1000 }, (_, i) => i + 1))
    assert.equal(page.hasMoreBefore, false)
    assert.equal(page.nextBeforeSequence, null)
  })

  it('beforeSequence devolve somente as mensagens anteriores ao cursor e o cursor para frente continua sem perdas', () => {
    const db = freshDb()
    const c = newCampaign(db)
    for (let i = 1; i <= 30; i += 1) add(db, c, { content: `m${i}` })
    const before = readNarrativePage(db, c, { kind: 'before', beforeSequence: 12 }, 5)
    const forward = readNarrativePage(db, c, { kind: 'after', afterSequence: before.nextAfterSequence ?? 0 }, 100)
    db.close()
    assert.deepEqual(before.messages.map((m) => m.sequence), [7, 8, 9, 10, 11])
    assert.equal(before.hasMoreBefore, true)
    assert.equal(before.hasMore, true)
    assert.equal(before.nextAfterSequence, 11)
    assert.deepEqual(forward.messages.map((m) => m.sequence), Array.from({ length: 19 }, (_, i) => i + 12))
    assert.equal(forward.hasMore, false)
  })

  it('a leitura para frente marca mensagens mais antigas existentes (hasMoreBefore) sem perder nenhuma', () => {
    const db = freshDb()
    const c = newCampaign(db)
    for (let i = 1; i <= 8; i += 1) add(db, c, { content: `m${i}` })
    const page = readNarrativePage(db, c, { kind: 'after', afterSequence: 4 }, 2)
    db.close()
    assert.deepEqual(page.messages.map((m) => m.sequence), [5, 6])
    assert.equal(page.hasMoreBefore, true)
    assert.equal(page.nextBeforeSequence, 5)
    assert.equal(page.hasMore, true)
    assert.equal(page.nextAfterSequence, 6)
  })

  it('campanha vazia: página sem mensagens, sem cursores e com latestSequence 0', () => {
    const db = freshDb()
    const c = newCampaign(db)
    const latest = readNarrativePage(db, c, { kind: 'latest' }, 50)
    const before = readNarrativePage(db, c, { kind: 'before', beforeSequence: 1 }, 50)
    db.close()
    assert.deepEqual(latest, { messages: [], hasMore: false, nextAfterSequence: null, hasMoreBefore: false, nextBeforeSequence: null, latestSequence: 0 })
    assert.deepEqual(before.messages, [])
    assert.equal(before.nextBeforeSequence, null)
  })
})
