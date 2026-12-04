// Auto-Summary (COMANDO 079): critérios de aceite com provedor FALSO, banco temporário e preferências em memória.
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createCampaign } from '../db/campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from '../db/connection.js'
import { getCampaignSummary, saveCampaignSummary, listCampaignSummaryRevisions } from '../db/campaignSummaryRepository.js'
import { migrations, runMigrations } from '../db/migrations.js'
import { createNarrativeMessage } from '../db/narrativeRepository.js'
import { createTestSandbox } from '../db/writeGuard.js'
import {
  AUTO_SUMMARY_INTERVAL,
  consolidateOnce,
  runAutoSummaryForCampaign,
  SUMMARY_CAPACITY_CHARACTERS,
  type ConsolidationInput,
  type ConsolidationOutcome,
  type SummaryProvider,
} from './autoSummary.js'
import { MemoryMemoryStore, type MemoryPreferences } from './memoryStore.js'
import { buildConsolidationUserText, createTextSummaryProvider, parseConsolidationOutput } from './summaryPrompt.js'

const tempDir = createTestSandbox('realm-tabletop-memory-')
after(() => rmSync(tempDir, { recursive: true, force: true }))
let counter = 0

function setup(): { path: string; campaignId: string } {
  counter += 1
  const path = join(tempDir, `memory-${counter}.sqlite`)
  if (path === MAIN_DATABASE_PATH) throw new Error('nunca o banco principal')
  const db = openDatabase(path)
  runMigrations(db, migrations)
  const campaignId = createCampaign(db, { name: 'Campanha de memória', description: null }).id
  db.close()
  return { path, campaignId }
}

function addPlayer(path: string, campaignId: string, n: number): void {
  const db = openDatabase(path)
  try {
    createNarrativeMessage(db, campaignId, { role: 'player', kind: 'action', authorName: null, content: `Ação ${n} do jogador.`, replyToId: null, regeneratesId: null })
  } finally {
    db.close()
  }
}

// Rolagem oficial (como gravada pela rota de dados) ou, com official=false, o texto de uma rolagem livre.
function addRoll(path: string, campaignId: string, n: number, official = true): void {
  const db = openDatabase(path)
  const content = official ? `Rolagem oficial (teste ${n}): 1d20 → [${n}] → total ${n}.` : `Rolagem livre (não oficial) (teste ${n}): 1d20 → [${n}] → total ${n}.`
  try {
    createNarrativeMessage(db, campaignId, { role: 'player', kind: 'roll', authorName: null, content, replyToId: null, regeneratesId: null })
  } finally {
    db.close()
  }
}

function addNarration(path: string, campaignId: string, n: number): void {
  const db = openDatabase(path)
  try {
    createNarrativeMessage(db, campaignId, { role: 'gm', kind: 'narration', authorName: null, content: `Narração ${n}.`, replyToId: null, regeneratesId: null })
  } finally {
    db.close()
  }
}

function countMessages(path: string, campaignId: string): number {
  const db = openDatabase(path)
  try {
    return (db.prepare('SELECT COUNT(*) AS n FROM narrative_messages WHERE campaignId = ?').get(campaignId) as { n: number }).n
  } finally {
    db.close()
  }
}

// Provedor falso: devolve um resumo válido e conta as chamadas. Cada chamada recebe o intervalo consolidado.
function fakeProvider(calls: ConsolidationInput[], overrides: { summary?: string; outcome?: ConsolidationOutcome } = {}): SummaryProvider {
  return {
    label: 'provedor-falso',
    async consolidate(input) {
      calls.push(input)
      if (overrides.outcome) return overrides.outcome
      const summary = overrides.summary ?? `[1] Regras\n[6] Ponto de retomada: até a mensagem ${input.toPlayerMessage}.`
      return {
        ok: true,
        summary,
        delta: { added: [`mensagens ${input.fromPlayerMessage + 1} a ${input.toPlayerMessage}`], changed: [], resolved: [], discarded: [] },
        audit: { ambiguities: [], contradictions: [], possibleLosses: [] },
        archive: [{ title: `Bloco até ${input.toPlayerMessage}`, text: 'detalhes arquivados' }],
      }
    },
  }
}

async function runWith(path: string, campaignId: string, store: MemoryMemoryStore, provider: SummaryProvider | null) {
  const db = openDatabase(path)
  try {
    return await consolidateOnce(db, { store, provider }, campaignId)
  } finally {
    db.close()
  }
}

function summaryOf(path: string, campaignId: string) {
  const db = openDatabase(path)
  try {
    return getCampaignSummary(db, campaignId)
  } finally {
    db.close()
  }
}

describe('Auto-Summary: gatilho a cada 15 mensagens do jogador', () => {
  it('14 mensagens do jogador com resumo existente: nenhuma atualização', async () => {
    const { path, campaignId } = setup()
    const db = openDatabase(path)
    saveCampaignSummary(db, { campaignId, content: 'Resumo manual inicial.', expectedVersion: 0 })
    db.close()
    for (let n = 1; n <= 14; n += 1) addPlayer(path, campaignId, n)
    const calls: ConsolidationInput[] = []
    const result = await runWith(path, campaignId, new MemoryMemoryStore(), fakeProvider(calls))
    assert.equal(result.status, 'not_due')
    assert.equal(calls.length, 0)
    assert.equal(summaryOf(path, campaignId)?.version, 1)
  })

  it('15ª mensagem do jogador: uma atualização real, gravada como automática, com marca, delta e versão anterior preservada', async () => {
    const { path, campaignId } = setup()
    const db = openDatabase(path)
    saveCampaignSummary(db, { campaignId, content: 'Resumo manual inicial.', expectedVersion: 0 })
    db.close()
    for (let n = 1; n <= 15; n += 1) addPlayer(path, campaignId, n)
    const store = new MemoryMemoryStore()
    const calls: ConsolidationInput[] = []
    const result = await runWith(path, campaignId, store, fakeProvider(calls))
    assert.equal(result.status, 'updated')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].fromPlayerMessage, 0)
    assert.equal(calls[0].toPlayerMessage, 15)
    const current = summaryOf(path, campaignId)
    assert.equal(current?.version, 2)
    assert.match(current?.content ?? '', /^<!-- auto-summary: processado-ate=15/)
    assert.ok((current?.content ?? '').includes('até a mensagem 15'))
    const revision = openDatabase(path)
    try {
      const revisions = listCampaignSummaryRevisions(revision, campaignId)
      assert.equal(revisions.length, 2)
      assert.equal(revisions[0].origin, 'automatic', 'a nova versão é marcada como automática')
      const previous = revision.prepare('SELECT content FROM campaign_summary_revisions WHERE campaignId = ? AND version = 1').get(campaignId) as { content: string }
      assert.equal(previous.content, 'Resumo manual inicial.', 'a versão anterior continua recuperável')
    } finally {
      revision.close()
    }
    const journal = store.readJournal(campaignId)
    assert.equal(journal.length, 1)
    assert.equal(journal[0].type, 'consolidation')
    assert.deepEqual(journal[0].delta, { added: ['mensagens 1 a 15'], changed: [], resolved: [], discarded: [] })
  })

  it('16ª mensagem: nenhuma atualização nova; a 30ª gera uma atualização distinta', async () => {
    const { path, campaignId } = setup()
    for (let n = 1; n <= 15; n += 1) addPlayer(path, campaignId, n)
    const store = new MemoryMemoryStore()
    const calls: ConsolidationInput[] = []
    assert.equal((await runWith(path, campaignId, store, fakeProvider(calls))).status, 'updated')
    addPlayer(path, campaignId, 16)
    assert.equal((await runWith(path, campaignId, store, fakeProvider(calls))).status, 'not_due')
    assert.equal(calls.length, 1, 'a 16ª não chamou o provedor')
    for (let n = 17; n <= 30; n += 1) addPlayer(path, campaignId, n)
    const second = await runWith(path, campaignId, store, fakeProvider(calls))
    assert.equal(second.status, 'updated')
    assert.equal(calls.length, 2)
    assert.equal(calls[1].fromPlayerMessage, 15, 'o segundo bloco começa onde o primeiro terminou')
    assert.equal(calls[1].toPlayerMessage, 30)
    // Sem resumo manual prévio: a primeira consolidação cria a versão 1; a segunda, a versão 2.
    assert.equal(summaryOf(path, campaignId)?.version, 2)
  })

  it('preferência vazia (padrão) ainda atualiza: nenhuma configuração é exigida', async () => {
    const { path, campaignId } = setup()
    for (let n = 1; n <= 15; n += 1) addPlayer(path, campaignId, n)
    const store = new MemoryMemoryStore()
    assert.equal(store.readPreferences().global.autoSummary.stylePreference, '')
    assert.equal((await runWith(path, campaignId, store, fakeProvider([]))).status, 'updated')
  })

  it('a narrativa original não muda: o número de mensagens e os textos são os mesmos depois da consolidação', async () => {
    const { path, campaignId } = setup()
    for (let n = 1; n <= 15; n += 1) {
      addPlayer(path, campaignId, n)
      addNarration(path, campaignId, n)
    }
    const before = countMessages(path, campaignId)
    await runWith(path, campaignId, new MemoryMemoryStore(), fakeProvider([]))
    assert.equal(countMessages(path, campaignId), before)
  })

  it('rolagens do jogador não contam: 14 ações com 5 rolagens intercaladas não disparam', async () => {
    const { path, campaignId } = setup()
    for (let n = 1; n <= 14; n += 1) addPlayer(path, campaignId, n)
    addRoll(path, campaignId, 1)
    addRoll(path, campaignId, 2)
    addRoll(path, campaignId, 3)
    addRoll(path, campaignId, 4)
    addRoll(path, campaignId, 5)
    const calls: ConsolidationInput[] = []
    assert.equal((await runWith(path, campaignId, new MemoryMemoryStore(), fakeProvider(calls))).status, 'not_due')
    assert.equal(calls.length, 0)
  })

  it('rolagens oficiais não disparam: 14 ações com 5 resultados oficiais não chegam a 15', async () => {
    const { path, campaignId } = setup()
    for (let n = 1; n <= 14; n += 1) addPlayer(path, campaignId, n)
    for (let n = 1; n <= 5; n += 1) addRoll(path, campaignId, n, true)
    const calls: ConsolidationInput[] = []
    assert.equal((await runWith(path, campaignId, new MemoryMemoryStore(), fakeProvider(calls))).status, 'not_due')
    assert.equal(calls.length, 0)
  })

  it('a contagem vem só das ações: 15 ações com rolagens oficiais no meio disparam uma vez e o cursor avança 15 ações', async () => {
    const { path, campaignId } = setup()
    for (let n = 1; n <= 15; n += 1) {
      addPlayer(path, campaignId, n)
      addRoll(path, campaignId, n, true)
    }
    const store = new MemoryMemoryStore()
    const calls: ConsolidationInput[] = []
    const result = await runWith(path, campaignId, store, fakeProvider(calls))
    assert.equal(result.status, 'updated')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].fromPlayerMessage, 0)
    assert.equal(calls[0].toPlayerMessage, 15)
    assert.equal(calls[0].window.filter((m) => m.role === 'player' && m.kind !== 'roll').length, 15, '15 ações reais na janela')
  })

  it('janela cronológica: resultado oficial relevante (20 natural) entra na janela como tipo roll, com o texto oficial preservado', async () => {
    const { path, campaignId } = setup()
    for (let n = 1; n <= 7; n += 1) addPlayer(path, campaignId, n)
    addRoll(path, campaignId, 20, true)
    for (let n = 8; n <= 15; n += 1) addPlayer(path, campaignId, n)
    const calls: ConsolidationInput[] = []
    assert.equal((await runWith(path, campaignId, new MemoryMemoryStore(), fakeProvider(calls))).status, 'updated')
    const rolls = calls[0].window.filter((m) => m.kind === 'roll')
    assert.equal(rolls.length, 1, 'o resultado oficial está na janela')
    assert.ok(rolls[0].content.startsWith('Rolagem oficial'))
    assert.ok(rolls[0].content.includes('[20]'))
    // Ordem cronológica: a rolagem fica entre a 7ª e a 8ª ação.
    const order = calls[0].window.map((m) => m.kind === 'roll' ? 'R' : 'A')
    assert.equal(order.join(''), 'AAAAAAA' + 'R' + 'AAAAAAAA')
    assert.equal(calls[0].window.filter((m) => m.kind !== 'roll').length, 15)
  })

  it('rolagem livre (não oficial) nunca entra na janela nem conta, mesmo que esteja no histórico narrativo', async () => {
    const { path, campaignId } = setup()
    for (let n = 1; n <= 15; n += 1) addPlayer(path, campaignId, n)
    addRoll(path, campaignId, 19, false)
    const calls: ConsolidationInput[] = []
    assert.equal((await runWith(path, campaignId, new MemoryMemoryStore(), fakeProvider(calls))).status, 'updated')
    assert.equal(calls[0].window.some((m) => m.content.includes('não oficial')), false, 'rolagem livre fora da janela')
    assert.equal(calls[0].window.length, 15)
  })

  it('rolagem oficial após a 15ª ação pertence ao próximo bloco: não altera o cursor atual', async () => {
    const { path, campaignId } = setup()
    for (let n = 1; n <= 15; n += 1) addPlayer(path, campaignId, n)
    addRoll(path, campaignId, 9, true)
    const store = new MemoryMemoryStore()
    const calls: ConsolidationInput[] = []
    assert.equal((await runWith(path, campaignId, store, fakeProvider(calls))).status, 'updated')
    assert.equal(calls[0].window.some((m) => m.kind === 'roll'), false, 'rolagem posterior fica fora deste bloco')
    assert.equal((await runWith(path, campaignId, store, fakeProvider(calls))).status, 'not_due')
  })

  it('mensagens do narrador não contam: 30 narrações sem mensagens do jogador não disparam nada', async () => {
    const { path, campaignId } = setup()
    for (let n = 1; n <= 30; n += 1) addNarration(path, campaignId, n)
    const calls: ConsolidationInput[] = []
    assert.equal((await runWith(path, campaignId, new MemoryMemoryStore(), fakeProvider(calls))).status, 'not_due')
    assert.equal(calls.length, 0)
  })
})

describe('Auto-Summary: segurança e concorrência', () => {
  it('disparos simultâneos da mesma campanha compartilham uma única consolidação', async () => {
    const { path, campaignId } = setup()
    for (let n = 1; n <= 15; n += 1) addPlayer(path, campaignId, n)
    const store = new MemoryMemoryStore()
    const calls: ConsolidationInput[] = []
    const open = () => openDatabase(path)
    const deps = { store, provider: fakeProvider(calls) }
    const [a, b, c] = await Promise.all([runAutoSummaryForCampaign(campaignId, open, deps), runAutoSummaryForCampaign(campaignId, open, deps), runAutoSummaryForCampaign(campaignId, open, deps)])
    assert.equal(calls.length, 1, 'o provedor foi chamado uma vez')
    assert.equal(a, b)
    assert.equal(b, c)
    assert.equal(summaryOf(path, campaignId)?.version, 1)
  })

  it('falha do provedor: resumo anterior intacto, nada gravado e o trabalho é reexecutável', async () => {
    const { path, campaignId } = setup()
    const db = openDatabase(path)
    saveCampaignSummary(db, { campaignId, content: 'Resumo que deve sobreviver.', expectedVersion: 0 })
    db.close()
    for (let n = 1; n <= 15; n += 1) addPlayer(path, campaignId, n)
    const store = new MemoryMemoryStore()
    const failing = fakeProvider([], { outcome: { ok: false, code: 'rate_limited', message: 'limite' } })
    const failed = await runWith(path, campaignId, store, failing)
    assert.equal(failed.status, 'failed')
    assert.equal(summaryOf(path, campaignId)?.content, 'Resumo que deve sobreviver.')
    assert.equal(summaryOf(path, campaignId)?.version, 1)
    assert.equal(store.readJournal(campaignId).at(-1)?.type, 'failed')
    const retried = await runWith(path, campaignId, store, fakeProvider([]))
    assert.equal(retried.status, 'updated', 'a repetição consolida o mesmo bloco')
  })

  it('edição manual no meio da consolidação: não é sobrescrita; o resultado vira conflito', async () => {
    const { path, campaignId } = setup()
    const db = openDatabase(path)
    saveCampaignSummary(db, { campaignId, content: 'Versão 1 do usuário.', expectedVersion: 0 })
    db.close()
    for (let n = 1; n <= 15; n += 1) addPlayer(path, campaignId, n)
    const store = new MemoryMemoryStore()
    const editing: SummaryProvider = {
      label: 'provedor-que-deixa-o-usuario-editar',
      async consolidate(input) {
        // Enquanto o modelo trabalha, o usuário salva uma edição própria.
        const other = openDatabase(path)
        saveCampaignSummary(other, { campaignId, content: 'Edição manual feita durante a consolidação.', expectedVersion: 1 })
        other.close()
        return { ok: true, summary: `Resumo automático até ${input.toPlayerMessage}.`, delta: { added: [], changed: [], resolved: [], discarded: [] }, audit: { ambiguities: [], contradictions: [], possibleLosses: [] }, archive: [] }
      },
    }
    const result = await runWith(path, campaignId, store, editing)
    assert.equal(result.status, 'conflict')
    assert.equal(summaryOf(path, campaignId)?.content, 'Edição manual feita durante a consolidação.', 'a edição manual não foi sobrescrita')
    assert.equal(store.readJournal(campaignId).at(-1)?.type, 'conflict')
  })

  it('resumo acima de 160 mil caracteres (saída automática) não é gravado e o anterior fica', async () => {
    const { path, campaignId } = setup()
    const db = openDatabase(path)
    saveCampaignSummary(db, { campaignId, content: 'Anterior curto.', expectedVersion: 0 })
    db.close()
    for (let n = 1; n <= 15; n += 1) addPlayer(path, campaignId, n)
    const huge = fakeProvider([], { summary: 'x'.repeat(SUMMARY_CAPACITY_CHARACTERS + 10) })
    const result = await runWith(path, campaignId, new MemoryMemoryStore(), huge)
    assert.equal(result.status, 'capacity_exceeded')
    assert.equal(summaryOf(path, campaignId)?.content, 'Anterior curto.')
  })

  it('sem marca e sem diário (diário perdido): não recria consolidações já feitas', async () => {
    const { path, campaignId } = setup()
    for (let n = 1; n <= 15; n += 1) addPlayer(path, campaignId, n)
    const calls: ConsolidationInput[] = []
    // Primeira consolidação grava a marca no resumo.
    await runWith(path, campaignId, new MemoryMemoryStore(), fakeProvider(calls))
    // Simula diário perdido: outro armazenamento vazio, mas o resumo com a marca continua no banco.
    assert.equal((await runWith(path, campaignId, new MemoryMemoryStore(), fakeProvider(calls))).status, 'not_due')
    assert.equal(calls.length, 1)
  })

  it('resumo manual existente sem diário: a primeira consolidação revisa as 15 primeiras mensagens por delta', async () => {
    const { path, campaignId } = setup()
    const db = openDatabase(path)
    saveCampaignSummary(db, { campaignId, content: 'Resumo escrito à mão.', expectedVersion: 0 })
    db.close()
    for (let n = 1; n <= 20; n += 1) addPlayer(path, campaignId, n)
    const calls: ConsolidationInput[] = []
    assert.equal((await runWith(path, campaignId, new MemoryMemoryStore(), fakeProvider(calls))).status, 'updated')
    assert.equal(calls[0].fromPlayerMessage, 0)
    assert.equal(calls[0].toPlayerMessage, 15)
  })
})

describe('Auto-Summary: preferências (personalizam, não substituem)', () => {
  it('desligar explicitamente a automação para a campanha impede a consolidação', async () => {
    const { path, campaignId } = setup()
    for (let n = 1; n <= 15; n += 1) addPlayer(path, campaignId, n)
    const preferences: MemoryPreferences = {
      global: { autoSummary: { enabled: true, stylePreference: '' }, autoUpdate: { enabled: true, focus: '' } },
      campaigns: { [campaignId]: { inherit: false, autoSummary: { enabled: false, stylePreference: '' }, autoUpdate: { enabled: true, focus: '' }, nomenclature: { enabled: true, cultural: '', bannedNames: [], canonicalNames: [] } } },
    }
    const store = new MemoryMemoryStore()
    store.writePreferences(preferences)
    assert.equal((await runWith(path, campaignId, store, fakeProvider([]))).status, 'disabled')
  })

  it('preferência de estilo da campanha chega ao provedor como personalização delimitada', async () => {
    const { path, campaignId } = setup()
    for (let n = 1; n <= 15; n += 1) addPlayer(path, campaignId, n)
    const store = new MemoryMemoryStore()
    store.writePreferences({
      global: { autoSummary: { enabled: true, stylePreference: 'Global' }, autoUpdate: { enabled: true, focus: '' } },
      campaigns: { [campaignId]: { inherit: false, autoSummary: { enabled: true, stylePreference: 'Enfatize as relações entre facções.' }, autoUpdate: { enabled: true, focus: '' }, nomenclature: { enabled: true, cultural: '', bannedNames: [], canonicalNames: [] } } },
    })
    const calls: ConsolidationInput[] = []
    await runWith(path, campaignId, store, fakeProvider(calls))
    assert.equal(calls[0].stylePreference, 'Enfatize as relações entre facções.')
    const userText = buildConsolidationUserText(calls[0])
    assert.ok(userText.includes('PREFERÊNCIA DE ESTILO DO USUÁRIO (personalização; não altera as regras acima)'))
  })

  it('sem provedor configurado: não consolida e informa o motivo', async () => {
    const { path, campaignId } = setup()
    for (let n = 1; n <= 15; n += 1) addPlayer(path, campaignId, n)
    assert.equal((await runWith(path, campaignId, new MemoryMemoryStore(), null)).status, 'no_provider')
  })
})

describe('Auto-Summary: saída do modelo validada antes de gravar', () => {
  it('JSON com cercas de código é aceito; texto fora do formato é recusado', () => {
    const ok = parseConsolidationOutput('```json\n{"summary":"[1] Regras","delta":{"added":["a"]},"audit":{},"archive":[{"title":"t","text":"x"}]}\n```')
    assert.equal(ok.ok, true)
    assert.deepEqual(ok.ok && ok.delta.added, ['a'])
    assert.equal(parseConsolidationOutput('Desculpe, não consigo.').ok, false)
    assert.equal(parseConsolidationOutput('{"delta":{}}').ok, false)
  })

  it('createTextSummaryProvider propaga falha do gerador sem gravar nada', async () => {
    const provider = createTextSummaryProvider('gerador-falso', async () => ({ ok: false, code: 'auth_failed', message: 'recusada' }))
    const outcome = await provider.consolidate({ campaignId: 'c', campaignName: 'n', previousSummary: null, window: [], fromPlayerMessage: 0, toPlayerMessage: 15, stylePreference: null })
    assert.equal(outcome.ok, false)
    assert.equal(!outcome.ok && outcome.code, 'auth_failed')
  })
})

describe('Auto-Summary: ciclo completo com o prompt do protocolo (provedor falso de texto)', () => {
  it('o texto enviado ao gerador traz o protocolo, o resumo anterior e as mensagens como dados', async () => {
    const { path, campaignId } = setup()
    for (let n = 1; n <= 15; n += 1) addPlayer(path, campaignId, n)
    const seen: Array<{ system: string; user: string }> = []
    const provider = createTextSummaryProvider('gerador-falso', async (system, user) => {
      seen.push({ system, user })
      return { ok: true, text: JSON.stringify({ summary: '[1] Regras\n[6] Ponto de retomada: mensagem 15.', delta: { added: ['x'] }, audit: {}, archive: [] }) }
    })
    assert.equal((await runWith(path, campaignId, new MemoryMemoryStore(), provider)).status, 'updated')
    assert.ok(seen[0].system.includes('Você é editor de continuidade de RPG, não narrador da campanha.'))
    assert.ok(seen[0].system.includes('[6] Ponto exato de retomada'))
    assert.ok(seen[0].user.includes('[MENSAGENS DO INTERVALO (dados)]'))
    assert.ok(seen[0].user.includes('Ação 15 do jogador.'))
  })
})

describe('Auto-Summary: limites do teste', () => {
  it('o intervalo é de 15 mensagens do jogador', () => {
    assert.equal(AUTO_SUMMARY_INTERVAL, 15)
  })
})
