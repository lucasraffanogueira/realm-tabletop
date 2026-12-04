// E2E do ciclo narrativo (COMANDO 076), com Playwright e o Microsoft Edge instalado.
// Banco temporário em %TEMP%, backend e frontend em portas próprias, narrador SIMULADO (sem chamadas externas).
// O banco real é só lido por bytes (realDbGuard.mjs), no início e no fim, para provar que não mudou.
// Executar, dentro de frontend/: npm run test:e2e:cycle
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { assertRealDbBaseline, assertRealDbUnchanged, describeRealDb, readMigrationRegistry, readRealDbState } from './realDbGuard.mjs'

const frontendDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const backendDir = join(frontendDir, '..', 'backend')
const EDGE = process.env.REALM_E2E_BROWSER ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const REAL_DB = 'D:\\RealmTabletop\\database\\realm-tabletop.sqlite'
const TEMP_ROOT = resolve(tmpdir()).toLowerCase()
const PORTS = { backend: 3108, front: 5280 }
const URLS = { backend: `http://127.0.0.1:${PORTS.backend}`, front: `http://127.0.0.1:${PORTS.front}` }
const TIMEOUT_TEST_MS = 1500
const EVIDENCE = resolve(frontendDir, '..', 'docs', 'evidencias', 'COMANDO_076')
mkdirSync(EVIDENCE, { recursive: true })

const root = mkdtempSync(join(tmpdir(), 'realm-cycle-e2e-'))
const dataRoot = join(root, 'data')
const appData = join(root, 'appdata')
const backendLog = join(root, 'backend.log')
const children = []
const results = []
const pageErrors = []
let browser
let page
let backendChild = null
let frontChild = null
let initialRealState = null

const registry = readMigrationRegistry(backendDir)
const LATEST_VERSION = registry[registry.length - 1].version
const currentRealState = () => readRealDbState(REAL_DB, process.env.APPDATA ?? '', registry)

function assertInsideTemp(path, label) {
  assert.ok(resolve(path).toLowerCase().startsWith(TEMP_ROOT), `${label} precisa estar em uma pasta Temp: ${path}`)
}
function stopTree(child) {
  if (!child || child.exitCode !== null || child.pid === undefined) return
  spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
}
async function waitUrl(url, label, timeoutMs = 90000) {
  const started = Date.now()
  for (;;) {
    try {
      const response = await fetch(url)
      if (response.status < 500) return response
    } catch {
      // ainda não subiu
    }
    if (Date.now() - started > timeoutMs) throw new Error(`${label} não respondeu em ${timeoutMs} ms (${url})`)
    await new Promise((r) => setTimeout(r, 400))
  }
}
async function api(path, init) {
  const response = await fetch(`${URLS.backend}${path}`, init)
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) : null }
}
const jsonInit = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
async function campaignIdByName(name) {
  const reply = await api('/campaigns')
  const found = reply.body.campaigns.find((c) => c.name === name)
  assert.ok(found, `campanha "${name}" não está gravada`)
  return found.id
}
async function messagesOf(campaignId) {
  const reply = await api(`/campaigns/${campaignId}/narrative/messages?latest=true&limit=500`)
  assert.equal(reply.status, 200)
  return reply.body.messages
}
async function check(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`  ✓ ${name}`)
  } catch (error) {
    results.push({ name, ok: false, error: String(error?.message ?? error).split('\n')[0] })
    console.log(`  ✖ ${name}: ${String(error?.message ?? error).split('\n')[0]}`)
    if (page) {
      const alerts = await page.evaluate(() => [...document.querySelectorAll('[role=alert]')].map((el) => (el.textContent ?? '').trim().slice(0, 160))).catch(() => [])
      console.log(`    pagina: ${page.url()} | alertas: ${JSON.stringify(alerts)}`)
      await page.screenshot({ path: join(EVIDENCE, `erro-${results.length}.png`) }).catch(() => undefined)
    }
    throw error
  }
}

function seed() {
  assertInsideTemp(dataRoot, 'pasta de dados')
  assertInsideTemp(appData, 'APPDATA de teste')
  const result = spawnSync(process.execPath, ['--import', 'tsx', join(frontendDir, 'e2e', 'seed-db.ts'), dataRoot, appData], { cwd: backendDir, stdio: 'inherit' })
  assert.equal(result.status, 0, 'semeadura do banco temporário falhou')
}
function startBackend() {
  backendChild = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    cwd: backendDir,
    // Simulador só porque é explícito e o banco é temporário e isolado (COMANDO 076-S). Sem isso, não há narrador.
    env: { ...process.env, APPDATA: appData, PORT: String(PORTS.backend), REALM_NARRATOR_PROVIDER: 'simulated', REALM_NARRATOR_TEST_HOOKS: '1', REALM_NARRATOR_TIMEOUT_MS: String(TIMEOUT_TEST_MS) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  backendChild.stdout.on('data', (d) => appendFileSync(backendLog, d))
  backendChild.stderr.on('data', (d) => appendFileSync(backendLog, d))
  children.push(backendChild)
}
function startFront() {
  frontChild = spawn('npm.cmd', ['run', 'dev'], {
    cwd: frontendDir,
    env: { ...process.env, REALM_BACKEND_URL: URLS.backend, REALM_FRONTEND_PORT: String(PORTS.front) },
    shell: true,
    stdio: ['ignore', 'ignore', 'ignore'],
  })
  children.push(frontChild)
}
async function restartApplication() {
  stopTree(frontChild)
  stopTree(backendChild)
  await new Promise((r) => setTimeout(r, 1500))
  startBackend()
  startFront()
  await waitUrl(`${URLS.backend}/campaigns`, 'backend reiniciado')
  await waitUrl(`${URLS.front}/api/campaigns`, 'frontend reiniciado')
}

const composer = () => page.getByLabel('Texto da mensagem')
async function openCampaign(name) {
  await page.locator('.campaign-item', { hasText: name }).first().click()
  await page.getByLabel('Texto da mensagem').waitFor({ timeout: 20000 })
  await page.locator('.narrator-badge').waitFor({ timeout: 20000 })
}
async function sendAction(text) {
  await composer().fill(text)
  await page.getByRole('button', { name: 'Enviar', exact: true }).click()
}
async function shot(name) {
  await page.screenshot({ path: join(EVIDENCE, `${name}.png`) })
}

// ----- ambiente -----
console.log(`Pasta temporária do E2E do ciclo narrativo: ${root}`)
assertInsideTemp(root, 'pasta raiz do E2E')
assert.ok(existsSync(EDGE), `Microsoft Edge não encontrado em ${EDGE}`)
initialRealState = currentRealState()
console.log(`Estado do banco real antes do E2E: ${describeRealDb(initialRealState)}`)
assertRealDbBaseline(initialRealState, LATEST_VERSION)
seed()
const dataRootConfig = JSON.parse(readFileSync(join(appData, 'RealmTabletop', 'config.json'), 'utf8')).dataRoot
assertInsideTemp(dataRootConfig, 'dataRoot da configuração')
startBackend()
startFront()

const overall = setTimeout(() => {
  console.error('Tempo máximo do E2E do ciclo narrativo excedido.')
  process.exit(2)
}, 25 * 60 * 1000)

let failed = false
try {
  await waitUrl(`${URLS.backend}/campaigns`, 'backend')
  await waitUrl(`${URLS.front}/api/campaigns`, 'frontend (proxy)')
  browser = await chromium.launch({ executablePath: EDGE, headless: true })
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'pt-BR' })
  page = await context.newPage()
  page.on('pageerror', (error) => pageErrors.push(String(error?.message ?? error)))
  console.log('Fluxo do ciclo narrativo:')

  await check('1. ambiente isolado: configuração no Temp, narrador simulado e banco real sem alteração até aqui', async () => {
    assert.ok(dataRootConfig.toLowerCase().includes('\\temp\\'))
    const status = await api('/narrator/status')
    assert.equal(status.body.provider.simulated, true)
    assert.equal(status.body.integration, null, 'nenhuma integração real é configurada no E2E')
    if (initialRealState.exists) assertRealDbUnchanged(initialRealState, currentRealState())
  })

  await check('2. campanha de teste criada pela interface e aberta', async () => {
    await page.goto(URLS.front)
    await page.locator('.campaign-item, .narrative-empty').first().waitFor()
    await page.getByRole('button', { name: /Nova campanha/ }).click()
    await page.getByLabel('Nome da campanha').fill('Campanha Ciclo A')
    await page.getByRole('button', { name: 'Criar campanha' }).click()
    await page.locator('.campaign-item', { hasText: 'Campanha Ciclo A' }).waitFor()
    await openCampaign('Campanha Ciclo A')
  })

  let campaignA
  await check('3. Character Sheet, NPC e GM Guide ativos preparados (via API) para o contexto', async () => {
    campaignA = await campaignIdByName('Campanha Ciclo A')
    const sheet = await api(`/campaigns/${campaignA}/character-sheet`, jsonInit('PUT', {
      expectedVersion: 0,
      sections: [{ title: 'Minhas coisas', fields: [{ label: 'Cor do chapéu', fieldType: 'text', value: 'Verde-musgo' }, { label: 'Pontos de heroísmo', fieldType: 'number', value: '12' }] }],
    }))
    assert.equal(sheet.status, 200)
    const npc = await api(`/campaigns/${campaignA}/npc-cards`, jsonInit('POST', { name: 'Mira', color: '#56CCF2', role: 'Guarda do porto' }))
    assert.equal(npc.status, 201)
    const guide = await api(`/campaigns/${campaignA}/gm-guides`, jsonInit('POST', { title: 'Tom da narração', description: '', content: 'Narre com tom sombrio e objetivo.', tags: [], enabled: true, origin: 'manual', sourceFileName: null }))
    assert.equal(guide.status, 201)
  })

  await check('4. primeira ação enviada pelo chat; a resposta do narrador aparece renderizada', async () => {
    await page.reload()
    await openCampaign('Campanha Ciclo A')
    await sendAction('Eu entro na taverna e procuro a Mira.')
    await page.getByText(/Narração simulada, rodada 1/).waitFor({ timeout: 20000 })
    // A resposta automática conta como rodada completa: a contagem da tela acompanha sem recarregar a página.
    await page.getByText('1 rodada completa').waitFor({ timeout: 10000 })
    await shot('01-primeira-rodada')
  })

  await check('5. contexto enviado ao provedor simulado: guia, ficha, NPC com cor, ação e instruções', async () => {
    const hook = await api('/narrator/test/last-request')
    const request = hook.body.request
    assert.ok(request.userText.includes('Narre com tom sombrio e objetivo.'), 'guia ativo no contexto')
    assert.ok(request.userText.includes('Cor do chapéu: Verde-musgo'), 'ficha com nomes e valores do jogador')
    assert.ok(request.userText.includes('nome="Mira" cor=#56CCF2'), 'NPC com a cor cadastrada')
    assert.ok(request.userText.includes('Eu entro na taverna e procuro a Mira.'), 'ação atual')
    assert.ok(request.systemText.includes('Os blocos marcados como dados da campanha'), 'instruções do narrador')
    assert.equal(request.previousNarration, null, 'primeira rodada não tem narração anterior')
  })

  await check('6. segunda ação considera a primeira rodada (narração anterior no contexto e rodada 2 na tela)', async () => {
    const firstNarration = (await messagesOf(campaignA)).find((m) => m.role === 'gm').content
    await sendAction('Pergunto à Mira sobre o navio do porto.')
    await page.getByText(/Narração simulada, rodada 2/).waitFor({ timeout: 20000 })
    await page.getByText('2 rodadas completas').waitFor({ timeout: 10000 })
    const hook = await api('/narrator/test/last-request')
    assert.equal(hook.body.request.previousNarration, firstNarration, 'a narração anterior foi enviada')
    assert.equal(hook.body.request.roundNumber, 2)
    await shot('02-segunda-rodada')
  })

  await check('7. persistência após reiniciar a aplicação: backend e frontend reiniciados; o histórico reabre', async () => {
    await restartApplication()
    await page.goto(URLS.front)
    await openCampaign('Campanha Ciclo A')
    await page.getByText(/Narração simulada, rodada 2/).waitFor({ timeout: 20000 })
    assert.ok(await page.getByText('Eu entro na taverna e procuro a Mira.', { exact: false }).first().isVisible())
  })

  await check('8. histórico original preservado: sequência contínua, conteúdo exato e nenhuma mensagem apagada', async () => {
    const messages = await messagesOf(campaignA)
    assert.equal(messages.length, 4)
    assert.deepEqual(messages.map((m) => m.sequence), [1, 2, 3, 4])
    assert.equal(messages[0].content, 'Eu entro na taverna e procuro a Mira.')
    assert.equal(messages[0].role, 'player')
    assert.equal(messages[1].replyToId, messages[0].id, 'a resposta aponta para a ação')
  })

  let campaignB
  await check('9. isolamento entre campanhas: a campanha B não recebe mensagens nem rodadas da A', async () => {
    const created = await api('/campaigns', jsonInit('POST', { name: 'Campanha Ciclo B', description: null }))
    assert.equal(created.status, 201)
    campaignB = await campaignIdByName('Campanha Ciclo B')
    assert.equal((await messagesOf(campaignB)).length, 0)
    assert.equal((await api(`/campaigns/${campaignB}/narrative/turns`)).body.turns.length, 0)
  })

  await check('10. falha simulada do provedor: a ação fica guardada e a interface mostra o motivo', async () => {
    assert.equal((await api('/narrator/test/script', jsonInit('POST', { steps: ['error'] }))).status, 200)
    await sendAction('Eu grito por ajuda na praça.')
    await page.getByText(/O narrador falhou ao gerar a resposta/).waitFor({ timeout: 20000 })
    const players = (await messagesOf(campaignA)).filter((m) => m.role === 'player')
    assert.equal(players.length, 3, 'a ação com falha foi guardada')
    await shot('03-falha-do-provedor')
  })

  await check('11. timeout: o narrador não responde no prazo, a rodada termina como falha e a ação continua guardada', async () => {
    assert.equal((await api('/narrator/test/script', jsonInit('POST', { steps: ['timeout'] }))).status, 200)
    await sendAction('Espero o narrador responder.')
    await page.getByText(/não respondeu a tempo/).waitFor({ timeout: 20000 })
    assert.equal((await messagesOf(campaignA)).filter((m) => m.role === 'player').length, 4)
  })

  await check('12. recuperação sem duplicação: "Repetir resposta" gera uma única resposta e a repetição do envio não cria ação', async () => {
    const before = await messagesOf(campaignA)
    await page.getByRole('button', { name: 'Repetir resposta', exact: true }).click()
    await page.getByText(/Narração simulada, rodada 3/).waitFor({ timeout: 20000 })
    const after = await messagesOf(campaignA)
    assert.equal(after.length, before.length + 1, 'apenas a resposta foi acrescentada')
    const turns = (await api(`/campaigns/${campaignA}/narrative/turns?limit=50`)).body.turns
    const completed = turns.find((t) => t.status === 'completed' && t.attempts >= 2)
    assert.ok(completed, 'o turno foi concluído na segunda tentativa')
    const again = await api(`/campaigns/${campaignA}/narrative/turns`, jsonInit('POST', { clientRequestId: completed.clientRequestId, content: 'texto que não será gravado' }))
    assert.equal(again.status, 200, 'a repetição com o mesmo identificador devolve o turno existente')
    assert.equal((await messagesOf(campaignA)).length, after.length, 'nada foi duplicado')
  })

  await check('12b. envio incerto de ação: a conexão cai no envio, o texto continua no campo e "Repetir envio" grava a ação uma única vez', async () => {
    const turnsBefore = (await api(`/campaigns/${campaignA}/narrative/turns?limit=50`)).body.turns.length
    // Derruba só o primeiro envio do turno; a repetição passa normalmente.
    let dropped = false
    // COMANDO 079: o envio usa o endpoint de streaming (/turns/stream); a interceptação cobre os dois.
    const turnsRoute = (url) => url.pathname.endsWith(`/api/campaigns/${campaignA}/narrative/turns`) || url.pathname.endsWith(`/api/campaigns/${campaignA}/narrative/turns/stream`)
    await page.route(turnsRoute, (route) => {
      if (route.request().method() === 'POST' && !dropped) {
        dropped = true
        return route.abort('failed')
      }
      return route.continue()
    })
    await sendAction('Ação com conexão perdida.')
    await page.getByRole('button', { name: 'Repetir envio', exact: true }).waitFor({ timeout: 15000 })
    await page.unroute(turnsRoute)
    assert.equal(await composer().inputValue(), 'Ação com conexão perdida.', 'o texto digitado continua no campo')
    await page.getByRole('button', { name: 'Repetir envio', exact: true }).click()
    await page.getByText(/Narração simulada, rodada 4/).waitFor({ timeout: 20000 })
    assert.equal(await composer().inputValue(), '', 'o campo é limpo depois da confirmação')
    const gravadas = (await messagesOf(campaignA)).filter((m) => m.role === 'player' && m.content === 'Ação com conexão perdida.')
    assert.equal(gravadas.length, 1, 'a ação foi gravada uma única vez')
    const turnsAfter = (await api(`/campaigns/${campaignA}/narrative/turns?limit=50`)).body.turns.length
    assert.equal(turnsAfter, turnsBefore + 1, 'um único turno novo, mesmo com o envio repetido')
  })

  await check('13. resposta com HTML malicioso: o texto aparece como texto e nenhum elemento HTML é criado', async () => {
    assert.equal((await api('/narrator/test/script', jsonInit('POST', { steps: ['html'] }))).status, 200)
    await sendAction('Examino a sala com cuidado.')
    // COMANDO 078: o PhotoPlayer tem botões com "do narrador"; a busca fica no texto da narração.
    await page.locator('.narrative-text', { hasText: /do narrador/ }).last().waitFor({ timeout: 20000 })
    assert.equal(await page.locator('.narrative-text img').count(), 0, 'nenhuma imagem criada pelo texto do narrador')
    // A captura mostra a resposta com HTML, não o trecho anterior da conversa.
    await page.locator('.narrative-text', { hasText: /do narrador/ }).last().scrollIntoViewIfNeeded()
    await shot('04-html-bloqueado')
  })

  await check('14. ausência de chamadas externas: o narrador é o simulado e o log do backend não contém hosts de provedor', async () => {
    const log = existsSync(backendLog) ? readFileSync(backendLog, 'utf8') : ''
    assert.equal(log.includes('generativelanguage'), false, 'nenhuma referência a host de provedor no log')
    const status = await api('/narrator/status')
    assert.equal(status.body.provider.label, 'Narrador simulado (teste)')
  })

  await check('15. campanha com dados vazios: a rodada funciona com o contexto mínimo e sem avisos de corte', async () => {
    const created = await api('/campaigns', jsonInit('POST', { name: 'Campanha Vazia', description: null }))
    assert.equal(created.status, 201)
    const empty = await campaignIdByName('Campanha Vazia')
    const reply = await api(`/campaigns/${empty}/narrative/turns`, jsonInit('POST', { clientRequestId: 'req-campanha-vazia-1', content: 'Chego à cidade vazia.' }))
    assert.equal(reply.status, 201)
    assert.equal(reply.body.turn.status, 'completed')
    assert.deepEqual(reply.body.notices, [])
  })

  await check('16. contexto extenso: histórico longo e guia grande; o envio respeita o orçamento e avisa o que ficou de fora', async () => {
    const created = await api('/campaigns', jsonInit('POST', { name: 'Campanha Extensa', description: null }))
    assert.equal(created.status, 201)
    const long = await campaignIdByName('Campanha Extensa')
    assert.equal((await api(`/campaigns/${long}/gm-guides`, jsonInit('POST', { title: 'Guia longo', description: '', content: 'g'.repeat(20_000), tags: [], enabled: true, origin: 'manual', sourceFileName: null }))).status, 201)
    for (let index = 0; index < 45; index += 1) {
      const message = await api(`/campaigns/${long}/narrative/messages`, jsonInit('POST', { role: 'gm', kind: 'narration', content: `Narração antiga ${index + 1}.` }))
      assert.equal(message.status, 201)
    }
    const reply = await api(`/campaigns/${long}/narrative/turns`, jsonInit('POST', { clientRequestId: 'req-campanha-extensa-1', content: 'Retomo a história.' }))
    assert.equal(reply.status, 201)
    assert.equal(reply.body.turn.status, 'completed')
    assert.ok(reply.body.context.historyOmitted > 0, 'mensagens antigas foram omitidas do envio')
    assert.ok(reply.body.notices.some((text) => text.includes('não foram enviadas')), 'aviso explícito ao jogador')
    assert.equal((await messagesOf(long)).length, 47, 'o histórico original continua inteiro (45 narrações, a ação e a resposta)')
  })

  await check('17. regressão das áreas de campanha: Character Sheet, NPC Cards, GM Guides e Character Data continuam funcionando', async () => {
    assert.equal((await api(`/campaigns/${campaignA}/character-sheet`)).status, 200)
    assert.equal((await api(`/campaigns/${campaignA}/npc-cards`)).status, 200)
    assert.equal((await api(`/campaigns/${campaignA}/gm-guides`)).status, 200)
    assert.equal((await api(`/campaigns/${campaignA}/character-data-sections`)).status, 200)
    await page.getByRole('button', { name: 'Notas da campanha', exact: true }).click()
    await page.getByRole('tab', { name: 'Character Sheet', exact: true }).click()
    await page.getByRole('heading', { name: 'Ficha do protagonista', exact: true }).waitFor({ timeout: 15000 })
    await page.getByRole('button', { name: 'Fechar notas da campanha', exact: true }).click()
  })

  await check('18. celular (375 px): a faixa e a conversa cabem na tela, sem rolagem horizontal', async () => {
    await page.setViewportSize({ width: 375, height: 812 })
    await page.waitForTimeout(300)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    assert.equal(overflow, 0, `a página rola na horizontal em 375 px (${overflow}px)`)
    // A captura mostra a faixa do narrador e o campo de envio, que são o que precisa caber no celular.
    await page.locator('.narrator-banner').scrollIntoViewIfNeeded()
    // Os itens do histórico usam content-visibility: auto; a pintura só é concluída alguns quadros depois de rolar.
    await page.waitForTimeout(400)
    await shot('05-celular-375')
    await page.setViewportSize({ width: 1366, height: 768 })
  })

  await check('19. banco real intacto ao final e nenhum erro não tratado na aplicação', async () => {
    if (initialRealState.exists) assertRealDbUnchanged(initialRealState, currentRealState())
    assert.equal(pageErrors.length, 0, `erros não tratados na página: ${pageErrors.join(' | ')}`)
  })
} catch (error) {
  failed = true
  console.error(error)
} finally {
  clearTimeout(overall)
  if (browser) await browser.close().catch(() => undefined)
  for (const child of children) stopTree(child)
  const passed = results.filter((r) => r.ok).length
  console.log(`\nE2E do ciclo narrativo: ${passed}/${results.length} verificações passaram.`)
  console.log(`Evidências (capturas): ${EVIDENCE}`)
  if (initialRealState?.exists) {
    const finalState = currentRealState()
    console.log(`Estado do banco real depois do E2E: ${describeRealDb(finalState)}`)
    if (finalState.sha256 !== initialRealState.sha256 || finalState.bytes !== initialRealState.bytes) {
      console.error('ERRO: o banco real mudou durante o E2E.')
      failed = true
    }
  }
  assertInsideTemp(root, 'pasta raiz do E2E')
  try {
    rmSync(root, { recursive: true, force: true })
  } catch {
    console.log(`Não foi possível apagar a pasta temporária agora: ${root}`)
  }
  process.exit(!failed && results.length > 0 && results.every((r) => r.ok) ? 0 : 1)
}
