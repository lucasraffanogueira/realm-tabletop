// Ensaio de interrupção abrupta da migração 0006 (COMANDO 073-P, fase 3). Somente bancos temporários.
//
// Instrumentação segura e determinística: um processo filho aplica a migração 0006 e pausa DENTRO da transação,
// logo depois de criar as tabelas, índices e gatilhos e antes do COMMIT (ponto `afterUp`). Nesse ponto o filho
// grava um marcador e bloqueia de forma síncrona. O processo pai espera o marcador e encerra o filho com SIGKILL
// (término abrupto, sem COMMIT, sem fechar a conexão). Depois, o pai verifica o banco.
//
// Limitações (não reproduzidas aqui): queda de energia, falta de disco e falha de hardware não são simuladas;
// a interrupção acontece entre as instruções já executadas da transação, não no meio de uma instrução SQL.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, describe, it } from 'node:test'
import { createCampaign } from './campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './connection.js'
import { checkMigrationCompatibilityReadOnly } from './migrationCompatibility.js'
import { migrations, runMigrations } from './migrations.js'
import { createTestSandbox } from './writeGuard.js'

const tempDir = createTestSandbox('realm-tabletop-migration-interruption-test-')
const backendSrc = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const backendRoot = resolve(backendSrc, '..')

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

type Db = ReturnType<typeof openDatabase>

const DATA_TABLES = [
  'campaigns',
  'character_data_sections',
  'campaign_summaries',
  'campaign_summary_revisions',
  'narrative_messages',
  'narrative_message_revisions',
  'database_identity',
]

// Assinatura dos dados de cada tabela anterior à 0006: qualquer alteração aparece aqui.
function dataSignature(db: Db): Record<string, string> {
  const out: Record<string, string> = {}
  for (const table of DATA_TABLES) {
    const exists = db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
    if (!exists) {
      out[table] = 'ausente'
      continue
    }
    // A coluna folderId (0011) é aditiva: o conteúdo anterior é o que precisa permanecer idêntico.
    const rows = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map((row) => { const { folderId: _folderId, ...rest } = row as Record<string, unknown>; return rest })
    out[table] = createHash('sha256').update(JSON.stringify(rows)).digest('hex')
  }
  return out
}

function gmStructures(db: Db): string[] {
  return (
    db
      .prepare("SELECT type || ':' || name AS item FROM sqlite_master WHERE name LIKE 'gm_%' OR name LIKE 'idx_gm_%' ORDER BY name")
      .all() as { item: string }[]
  ).map((row) => row.item)
}

// Filho: aplica a 0006 com pausa instrumentada dentro da transação. Escrito em arquivo temporário e executado com tsx.
function writeChildScript(dir: string): string {
  const path = join(dir, 'interrupted-migration-child.mts')
  const modulesDir = join(backendSrc, 'db').replace(/\\/g, '/')
  const source = `
import { writeFileSync } from 'node:fs'
import { openDatabase } from 'file:///${modulesDir}/connection.ts'
import { migrations, runMigrations } from 'file:///${modulesDir}/migrations.ts'
const [dbPath, marker] = process.argv.slice(2)
// Recusa qualquer caminho fora da pasta temporária do ensaio (segunda barreira, no próprio filho).
if (!dbPath || !dbPath.includes('realm-tabletop-migration-interruption-test-') || dbPath.toLowerCase().includes('realmtabletop')) {
  console.error('recusado: caminho fora da pasta temporária do ensaio')
  process.exit(3)
}
const db = openDatabase(dbPath)
const instrumented = migrations.map((m) =>
  m.version === 6
    ? {
        ...m,
        afterUp: () => {
          writeFileSync(marker, 'dentro-da-transacao')
          // Pausa síncrona: o processo fica parado aqui até ser encerrado pelo pai.
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120000)
        },
      }
    : m,
)
runMigrations(db, instrumented)
console.log('concluiu sem interrupção (não deveria acontecer)')
`
  writeFileSync(path, source, 'utf8')
  return path
}

function waitForFile(path: string, timeoutMs: number): Promise<void> {
  const started = Date.now()
  return new Promise((resolveWait, rejectWait) => {
    const tick = () => {
      if (existsSync(path)) return resolveWait()
      if (Date.now() - started > timeoutMs) return rejectWait(new Error(`marcador não apareceu em ${timeoutMs} ms`))
      setTimeout(tick, 100)
    }
    tick()
  })
}

describe('ensaio de interrupção da migração 0006 (processo encerrado no meio da transação)', () => {
  it('encerramento abrupto dentro da 0006: nada parcial persiste, o banco reabre íntegro e a migração recomeça do zero', async () => {
    const dbPath = join(tempDir, 'interrupcao-0006.sqlite')
    assert.notEqual(dbPath, MAIN_DATABASE_PATH, 'O ensaio nunca pode usar o banco principal')
    const marker = join(tempDir, 'marcador-0006.txt')

    // 1) Banco na versão 0005, com dados reais de teste.
    const setup: Db = openDatabase(dbPath)
    runMigrations(setup, migrations.slice(0, 5))
    createCampaign(setup, { name: 'Campanha do ensaio', description: 'Dados que não podem mudar' })
    createCampaign(setup, { name: 'Segunda campanha', description: null })
    const before = dataSignature(setup)
    const identityBefore = (setup.prepare('SELECT identityId FROM database_identity').get() as { identityId: string }).identityId
    assert.deepEqual(
      (setup.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: number }[]).map((r) => r.version),
      [1, 2, 3, 4, 5],
    )
    setup.close()

    // 2) Filho aplica a 0006 e é encerrado abruptamente dentro da transação.
    // O filho não é um teste: removemos NODE_TEST_CONTEXT do ambiente dele, para que a proteção de escrita do
    // processo de teste não o impeça de gravar no banco temporário. A segurança passa a estar em dois pontos:
    // o pai só passa caminhos dentro da pasta temporária do ensaio (asserção acima) e o próprio filho recusa
    // qualquer caminho que não esteja nessa pasta (verificação no script filho).
    const childEnv: NodeJS.ProcessEnv = { ...process.env }
    delete childEnv.NODE_TEST_CONTEXT
    const child = spawn(process.execPath, ['--import', 'tsx', writeChildScript(tempDir), dbPath, marker], {
      cwd: backendRoot,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    child.stderr.on('data', (d) => (stderr += d))
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) =>
      child.on('exit', (code, signal) => resolveExit({ code, signal })),
    )
    // Se o filho terminar antes da pausa, o erro dele aparece aqui (sem esperar o tempo limite às cegas).
    const reached = waitForFile(marker, 60000).then(() => 'marcador' as const)
    const ended = exited.then((o) => ({ encerrou: o }))
    const first = await Promise.race([reached, ended])
    if (first !== 'marcador') {
      throw new Error(`o filho terminou antes da pausa: ${JSON.stringify(first.encerrou)} ${stderr.slice(0, 800)}`)
    }
    assert.equal(readFileSync(marker, 'utf8'), 'dentro-da-transacao', 'o marcador precisa indicar que a pausa ocorreu dentro da transação')
    child.kill('SIGKILL')
    const outcome = await exited
    assert.ok(outcome.signal === 'SIGKILL' || outcome.code !== 0, `o processo precisa ter sido encerrado abruptamente (${JSON.stringify(outcome)}) ${stderr.slice(0, 200)}`)

    // 3) Reabertura: integridade, atomicidade e registro de migrações.
    // Evidências do ensaio (registradas no log do teste): como o filho terminou, se havia WAL pendente e o que restou.
    console.log(`EVIDENCIA ensaio: filho encerrado com signal=${outcome.signal} code=${outcome.code}; -wal presente=${existsSync(dbPath + '-wal')}`)
    const after1: Db = openDatabase(dbPath)
    try {
      console.log(`EVIDENCIA ensaio: estruturas da 0006 encontradas após a queda = ${JSON.stringify(gmStructures(after1))}`)
      assert.equal((after1.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok')
      assert.equal(after1.prepare('PRAGMA foreign_key_check').all().length, 0)
      assert.deepEqual(gmStructures(after1), [], 'nenhuma tabela, índice ou gatilho da 0006 pode ter ficado parcialmente aplicado')
      assert.deepEqual(
        (after1.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: number }[]).map((r) => r.version),
        [1, 2, 3, 4, 5],
        'o registro de migrações não pode mostrar a 0006 aplicada',
      )
      assert.deepEqual(dataSignature(after1), before, 'os dados das tabelas anteriores não podem mudar com a interrupção')
      assert.equal((after1.prepare('SELECT identityId FROM database_identity').get() as { identityId: string }).identityId, identityBefore)
    } finally {
      after1.close()
    }

    // 4) Comportamento ao reiniciar: o código atual reconhece a 0006 como pendente e não bloqueia a inicialização.
    const compat = checkMigrationCompatibilityReadOnly(dbPath, migrations)
    assert.equal(compat.status, 'ok')
    if (compat.status === 'ok') assert.deepEqual(compat.pending.map((m) => m.version), [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18])

    // 5) Recuperação: aplicar de novo, sem interrupção, conclui a 0006 de forma completa.
    const recover: Db = openDatabase(dbPath)
    try {
      assert.deepEqual(runMigrations(recover), ['0006_create_gm_guides', '0007_create_npc_cards', '0008_create_character_sheets', '0009_create_narrative_turns', '0010_allow_campaign_deletion_with_history', '0011_character_data_folders', '0012_create_tabletop', '0013_create_tabletop_terrain', '0014_tabletop_scenarios', '0015_tabletop_images_and_snapshots', '0016_tabletop_location_suggestions', '0017_tabletop_token_scale_and_appearance', '0018_tabletop_token_back_image'])
      assert.equal((recover.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok')
      assert.deepEqual(gmStructures(recover).length > 0, true, 'a 0006 precisa estar completa após a recuperação')
      assert.ok(gmStructures(recover).includes('table:gm_guides'))
      assert.ok(gmStructures(recover).includes('table:gm_guide_revisions'))
      assert.ok(gmStructures(recover).includes('index:idx_gm_guides_campaign_order'))
      assert.equal(gmStructures(recover).filter((s) => s.startsWith('trigger:')).length, 4)
      assert.deepEqual(dataSignature(recover), before, 'a recuperação não pode alterar os dados anteriores')
      assert.deepEqual(runMigrations(recover), [], 'uma nova execução não aplica nada')
    } finally {
      recover.close()
    }
  })
})
