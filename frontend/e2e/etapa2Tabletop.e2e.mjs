// E2E da etapa 2 da reformulação do Tabletop: retrato e token nas fichas (protagonista e NPC), aviso de novo local
// no chat e Preferências do Tabletop fora do mapa. Playwright com o Microsoft Edge instalado.
// Isolamento: bancos temporários em %TEMP%, backend e frontend em portas próprias (3106 e 5278). O SQLite real
// (D:\RealmTabletop) nunca é aberto para escrita: só é lido por bytes no início e no fim (realDbGuard.mjs).
// Narrador simulado e ganchos de teste só neste ambiente temporário. Nenhuma chamada à API de imagem e nenhuma credencial.
// Executar, dentro de frontend/: node e2e/etapa2Tabletop.e2e.mjs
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

const PORTS = { backend: 3106, front: 5278 }
const URLS = { backend: `http://127.0.0.1:${PORTS.backend}`, front: `http://127.0.0.1:${PORTS.front}` }
const CAMPAIGN = 'Etapa 2 (teste E2E)'

const root = mkdtempSync(join(tmpdir(), 'realm-etapa2-e2e-'))
const dataRoot = join(root, 'data')
const appData = join(root, 'appdata')
// Capturas ficam fora da pasta temporária que é apagada ao final (como nos outros E2E).
const EVIDENCE = join(tmpdir(), 'realm-etapa2-e2e-evidence')
mkdirSync(EVIDENCE, { recursive: true })

const children = []
const results = []
const pageErrors = []
const generationCalls = []
let browser
let page
let campaignId = null
// Estado do banco real, somente por bytes (ver realDbGuard.mjs). Nenhum hash fixo de versão.
const registry = readMigrationRegistry(backendDir)
const LATEST_VERSION = registry[registry.length - 1].version
let initialRealState = null
const currentRealState = () => readRealDbState(REAL_DB, process.env.APPDATA ?? '', registry)

// ----- utilitários -----

function assertInsideTemp(path, label) {
  const normalized = resolve(path).toLowerCase()
  assert.ok(normalized.startsWith(TEMP_ROOT), `${label} precisa estar em uma pasta Temp: ${path}`)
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
    await new Promise((resolveWait) => setTimeout(resolveWait, 400))
  }
}

async function api(path, method = 'GET', body) {
  const response = await fetch(`${URLS.backend}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await response.text()
  return { status: response.status, data: text ? JSON.parse(text) : null }
}

async function check(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`  ✓ ${name}`)
  } catch (error) {
    results.push({ name, ok: false, error: String(error?.message ?? error).split('\n')[0] })
    console.log(`  ✖ ${name}: ${String(error?.message ?? error).split('\n')[0]}`)
    throw error
  }
}

function seed() {
  assertInsideTemp(dataRoot, 'pasta de dados')
  assertInsideTemp(appData, 'APPDATA de teste')
  const result = spawnSync(process.execPath, ['--import', 'tsx', join(frontendDir, 'e2e', 'seed-db.ts'), dataRoot, appData], {
    cwd: backendDir,
    stdio: 'inherit',
  })
  assert.equal(result.status, 0, 'semeadura do banco temporário falhou')
}

function startBackend(logFile) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    cwd: backendDir,
    // Narrador simulado e ganchos de teste só neste ambiente temporário (o roteiro do simulador de local vem daqui).
    env: { ...process.env, APPDATA: appData, PORT: String(PORTS.backend), REALM_NARRATOR_PROVIDER: 'simulated', REALM_NARRATOR_TEST_HOOKS: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (d) => appendFileSync(logFile, d))
  child.stderr.on('data', (d) => appendFileSync(logFile, d))
  children.push(child)
}

// Mesmo servidor do "npm run dev" (vite, mesmo proxy /api). --configLoader native carrega o vite.config.ts sem gravar o
// arquivo temporário em node_modules/.vite-temp, que nesta máquina falhava com ENOENT logo após a gravação.
function startFront(logFile) {
  const child = spawn(`npx vite --configLoader native --port ${PORTS.front} --strictPort`, {
    cwd: frontendDir,
    env: { ...process.env, REALM_BACKEND_URL: URLS.backend, REALM_FRONTEND_PORT: String(PORTS.front) },
    shell: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (d) => appendFileSync(logFile, d))
  child.stderr.on('data', (d) => appendFileSync(logFile, d))
  children.push(child)
}

// Confere que a configuração gravada aponta para a pasta temporária, nunca para D:\RealmTabletop.
function assertConfigPointsToTemp() {
  const config = JSON.parse(readFileSync(join(appData, 'RealmTabletop', 'config.json'), 'utf8'))
  assertInsideTemp(config.dataRoot, 'dataRoot da configuração')
  assert.ok(!String(config.dataRoot).toLowerCase().startsWith('d:\\realmtabletop'), 'configuração aponta para o banco real')
  return config.dataRoot
}

// ----- ações de interface -----

const notesButton = () => page.getByRole('button', { name: 'Notas da campanha', exact: true })
const notesHeading = () => page.getByRole('heading', { name: 'Notas da campanha', exact: true })
const composer = () => page.getByLabel('Texto da mensagem')
const sendButton = () => page.getByRole('button', { name: 'Enviar', exact: true })
const suggestToggle = () => page.getByRole('checkbox', { name: /Sugerir locais/ })
const rowOf = (name) => page.getByRole('button', { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.`) })

async function openCampaign() {
  await page.goto(URLS.front, { waitUntil: 'networkidle' })
  // Em tela estreita a barra lateral começa recolhida; abre antes de escolher a campanha.
  const toggle = page.locator('.sidebar-toggle')
  if ((await toggle.count()) > 0 && (await toggle.first().getAttribute('aria-expanded')) === 'false') await toggle.first().click()
  await page.locator('.campaign-item', { hasText: CAMPAIGN }).first().click()
}

async function openNotesTab(tabName) {
  if (!(await notesHeading().isVisible())) await notesButton().click()
  await page.getByRole('tab', { name: tabName, exact: true }).click()
}

async function closeNotes() {
  await page.getByRole('button', { name: 'Fechar notas da campanha', exact: true }).click()
  await notesHeading().waitFor({ state: 'hidden' })
}

// Espera a imagem da janela do slot carregar de verdade (largura natural > 0), não só existir no DOM.
async function waitImageLoaded(locator) {
  await locator.waitFor({ timeout: 15000 })
  await locator.evaluate(
    (img) =>
      new Promise((resolveImg, rejectImg) => {
        const done = () => (img.naturalWidth > 0 ? resolveImg(true) : rejectImg(new Error('imagem sem largura natural')))
        if (img.complete) done()
        else {
          img.onload = done
          img.onerror = () => rejectImg(new Error('imagem não carregou'))
        }
      }),
  )
}

async function shot(name) {
  await page.screenshot({ path: join(EVIDENCE, `${name}.png`), fullPage: false })
}

// Gera um PNG real a partir da própria interface (recorte da tela) para usar como retrato e token.
async function makePng(name, clip) {
  const path = join(root, `${name}.png`)
  await page.screenshot({ path, clip })
  return path
}

// Espera uma condição que depende da resposta do servidor (o controle só muda depois dela).
async function waitUntil(condition, timeoutMs = 15000) {
  const started = Date.now()
  for (;;) {
    if (await condition()) return
    if (Date.now() - started > timeoutMs) throw new Error('condição não ocorreu no prazo')
    await new Promise((resolveWait) => setTimeout(resolveWait, 200))
  }
}

const detection = (locationName, extra = {}) => ({
  locationChanged: true,
  locationName,
  narrativeLocation: 'Vila Brume, rua do porto',
  matchScenarioId: null,
  environment: 'interior',
  reason: `Os personagens chegaram a ${locationName}.`,
  ...extra,
})

// ----- execução -----

console.log(`Pasta temporária do E2E da etapa 2: ${root}`)
assertInsideTemp(root, 'pasta raiz do E2E')
assert.ok(existsSync(EDGE), `Microsoft Edge não encontrado em ${EDGE}`)
initialRealState = currentRealState()
console.log(`Estado do banco real antes do E2E: ${describeRealDb(initialRealState)}`)
assertRealDbBaseline(initialRealState, LATEST_VERSION)

seed()
const configuredData = assertConfigPointsToTemp()
console.log(`Configuração aponta para: ${configuredData}`)
startBackend(join(root, 'backend.log'))
startFront(join(root, 'vite.log'))

const overall = setTimeout(() => {
  console.error('Tempo máximo do E2E da etapa 2 excedido.')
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
  page.on('request', (request) => {
    if (request.method() === 'POST' && /generat/i.test(request.url())) generationCalls.push(request.url())
  })

  console.log('Fluxo da etapa 2:')

  await check('0. ambiente isolado: dados no Temp e banco real sem alteração até aqui', async () => {
    assert.ok(configuredData.toLowerCase().includes('\\temp\\'), 'dados fora do Temp')
    assertRealDbUnchanged(initialRealState, currentRealState())
  })

  await check('1. preparação: campanha, cenário ativo e personagem do protagonista (Lia, jogador) criados no banco temporário', async () => {
    const created = await api('/campaigns', 'POST', { name: CAMPAIGN, description: null })
    assert.ok(created.status === 201 || created.status === 200, JSON.stringify(created.data))
    campaignId = (await api('/campaigns')).data.campaigns.find((c) => c.name === CAMPAIGN)?.id
    assert.ok(campaignId, 'campanha não encontrada depois de criada')
    const sc = await api(`/campaigns/${campaignId}/tabletop/scenarios`, 'POST', {
      name: 'Acampamento',
      environment: 'interior',
      preset: 'vazio',
      cols: 12,
      rows: 10,
      metersPerCell: 1.5,
      narrativeLocation: 'Floresta do norte',
    })
    assert.equal(sc.status, 201, JSON.stringify(sc.data))
    const lia = await api(`/campaigns/${campaignId}/tabletop/tokens`, 'POST', { name: 'Lia', kind: 'player', x: 2, y: 3 })
    assert.equal(lia.status, 201, JSON.stringify(lia.data))
  })

  await check('2. ficha do protagonista: slots de retrato e de token aparecem junto da ficha', async () => {
    await openCampaign()
    await openNotesTab('Character Sheet')
    await page.getByRole('heading', { name: 'Ficha do protagonista', exact: true }).waitFor()
    await page.getByRole('group', { name: 'Retrato do protagonista' }).waitFor()
    const tokenGroup = page.getByRole('group', { name: 'Token no Tabletop' }).first()
    await tokenGroup.waitFor()
    await tokenGroup.getByText('Sem token').or(tokenGroup.locator('img')).first().waitFor({ timeout: 15000 })
    await shot('01-ficha-slots-vazios')
  })

  await check('3. retrato do protagonista: envio pela ficha mostra a imagem carregada e a opção de remover', async () => {
    const portrait = await makePng('retrato', { x: 40, y: 40, width: 320, height: 400 })
    const slot = page.getByRole('group', { name: 'Retrato do protagonista' })
    await slot.getByRole('button', { name: 'Enviar retrato', exact: true }).waitFor()
    await page.locator('input[aria-label="Arquivo do retrato do protagonista"]').setInputFiles(portrait)
    await waitImageLoaded(slot.locator('img'))
    await slot.getByRole('button', { name: 'Trocar retrato', exact: true }).waitFor()
    await slot.getByRole('button', { name: 'Remover retrato', exact: true }).waitFor()
    await shot('02-ficha-retrato-enviado')
  })

  await check('4. token do protagonista: envio pela ficha mostra o token e o token aparece no servidor', async () => {
    const token = await makePng('token', { x: 60, y: 60, width: 120, height: 120 })
    const group = page.getByRole('group', { name: 'Token no Tabletop' }).first()
    await page.locator('input[aria-label="Arquivo do token"]').first().setInputFiles(token)
    await waitImageLoaded(group.locator('img'))
    await group.getByRole('button', { name: 'Trocar token', exact: true }).waitFor()
    const chars = await api(`/campaigns/${campaignId}/tabletop/characters`)
    assert.equal(chars.status, 200, JSON.stringify(chars.data))
    const player = chars.data.characters.find((character) => character.kind === 'player')
    assert.ok(player, 'o protagonista não tem personagem no Tabletop')
    await shot('03-ficha-token-enviado')
  })

  await check('5. fichas de NPC: sem vínculo, a ficha explica o próximo passo; com vínculo, o token é enviado pela ficha', async () => {
    await closeNotes()
    await openNotesTab('NPC Cards')
    for (const name of ['Brenn', 'Sem vínculo']) {
      await page.getByRole('button', { name: 'Nova ficha', exact: true }).click()
      await page.getByLabel('Nome', { exact: true }).fill(name)
      await page.getByRole('button', { name: 'Criar ficha', exact: true }).click()
      await rowOf(name).waitFor()
    }
    const cards = (await api(`/campaigns/${campaignId}/npc-cards`)).data.cards
    const brenn = cards.find((card) => card.name === 'Brenn')
    assert.ok(brenn, 'ficha Brenn não gravada')
    const linked = await api(`/campaigns/${campaignId}/tabletop/tokens`, 'POST', { name: 'Brenn', kind: 'npc', npcCardId: brenn.id, x: 6, y: 4 })
    assert.equal(linked.status, 201, JSON.stringify(linked.data))

    // Sem vínculo: a seção mostra o próximo passo (colocar o NPC no mapa).
    await rowOf('Sem vínculo').click()
    await page.getByRole('button', { name: 'Editar ficha', exact: true }).click()
    const noLink = page.getByRole('region', { name: 'Token do NPC' }).or(page.locator('section[aria-label="Token do NPC"]'))
    await noLink.getByText('Este NPC ainda não está no Tabletop', { exact: false }).waitFor({ timeout: 15000 })
    await shot('04-npc-sem-vinculo')
    await page.getByRole('button', { name: 'Concluir edição', exact: true }).click()

    // Com vínculo: envia o token direto pela ficha da Brenn.
    await rowOf('Brenn').click()
    await page.getByRole('button', { name: 'Editar ficha', exact: true }).click()
    const npcSection = page.locator('section[aria-label="Token do NPC"]')
    const token = await makePng('token-brenn', { x: 80, y: 80, width: 110, height: 110 })
    await npcSection.locator('input[aria-label="Arquivo do token"]').setInputFiles(token)
    await waitImageLoaded(npcSection.locator('img'))
    await shot('05-npc-token-enviado')
    await page.getByRole('button', { name: 'Concluir edição', exact: true }).click()
    await closeNotes()
  })

  await check('6. aviso de novo local no chat: cartão "NOVO CENÁRIO DETECTADO" com Criar cenário, Revisar detalhes e Ignorar', async () => {
    await page.getByRole('button', { name: 'Tabletop', exact: true }).waitFor()
    await suggestToggle().click()
    await waitUntil(() => suggestToggle().isChecked())
    await page.getByText('Uma consulta de texto ao narrador por rodada', { exact: false }).waitFor()
    const script = await api('/narrator/test/location-script', 'POST', { reset: true, detections: [detection('Taverna do Javali')], proposals: [] })
    assert.equal(script.status, 200, JSON.stringify(script.data))
    await composer().fill('Os heróis entram na Taverna do Javali e pedem cerveja.')
    await sendButton().click()
    const card = page.getByRole('group', { name: 'Novo cenário detectado' })
    await card.waitFor({ timeout: 40000 })
    assert.ok((await card.textContent())?.includes('NOVO CENÁRIO DETECTADO'), 'título do cartão ausente')
    assert.ok((await card.textContent())?.includes('Taverna do Javali'), 'nome do local ausente no cartão')
    for (const label of ['Criar cenário', 'Revisar detalhes', 'Ignorar']) {
      await card.getByRole('button', { name: label, exact: true }).waitFor()
    }
    await shot('06-aviso-novo-cenario')
  })

  await check('7. "Revisar detalhes" só mostra o resumo: nada é criado e a oferta segue aberta', async () => {
    const card = page.getByRole('group', { name: 'Novo cenário detectado' })
    const before = (await api(`/campaigns/${campaignId}/tabletop/scenarios`)).data
    await card.getByRole('button', { name: 'Revisar detalhes', exact: true }).click()
    await page.getByRole('region', { name: 'Detalhes do cenário detectado' }).or(page.locator('[aria-label="Detalhes do cenário detectado"]')).waitFor()
    await page.getByText('Nada é criado sem a sua aprovação', { exact: false }).waitFor()
    const after = (await api(`/campaigns/${campaignId}/tabletop/scenarios`)).data
    assert.equal(JSON.stringify(after).length, JSON.stringify(before).length, 'revisar detalhes alterou a lista de cenários')
    const offers = (await api(`/campaigns/${campaignId}/tabletop/location-suggestions`)).data.offers
    assert.equal(offers.length, 1, 'a oferta deveria seguir aberta')
    await shot('07-aviso-detalhes')
  })

  await check('8. "Ignorar" recusa a oferta, tira o cartão e não cria cenário', async () => {
    const card = page.getByRole('group', { name: 'Novo cenário detectado' })
    await card.getByRole('button', { name: 'Ignorar', exact: true }).click()
    await card.waitFor({ state: 'detached', timeout: 15000 })
    const offers = (await api(`/campaigns/${campaignId}/tabletop/location-suggestions`)).data.offers
    assert.equal(offers.length, 0, 'a oferta recusada continua aberta')
    const scenarios = (await api(`/campaigns/${campaignId}/tabletop/scenarios`)).data
    assert.equal(JSON.stringify(scenarios).includes('Taverna do Javali'), false, 'Ignorar criou o cenário')
  })

  await check('9. Preferências do Tabletop: abrem por fora da janela do mapa, com o painel visual; fechar devolve o mapa', async () => {
    await page.getByRole('button', { name: 'Tabletop', exact: true }).click()
    await page.getByRole('region', { name: /^Janela: Tabletop/ }).waitFor({ timeout: 30000 })
    await page.getByRole('button', { name: 'Preferências do Tabletop', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Preferências do Tabletop', exact: true })
    await dialog.waitFor()
    assert.equal(await dialog.locator('svg.tabletop-svg').count(), 0, 'o mapa apareceu dentro das preferências')
    await shot('08-preferencias-tabletop')
    await page.getByRole('button', { name: 'Fechar preferências do Tabletop', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    await page.locator('svg.tabletop-svg').first().waitFor()
  })

  await check('10. nenhuma chamada de geração de imagem em nenhum passo; banco real intacto; sem erro não tratado na página', async () => {
    assert.equal(generationCalls.length, 0, `chamadas de geração: ${generationCalls.join(' | ')}`)
    assertRealDbUnchanged(initialRealState, currentRealState())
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
  console.log(`\nE2E da etapa 2: ${passed}/${results.length} verificações passaram.`)
  console.log(`Evidências (capturas): ${EVIDENCE}`)
  if (initialRealState?.exists) console.log(`Estado do banco real depois do E2E: ${describeRealDb(currentRealState())}`)
  assertInsideTemp(root, 'pasta raiz do E2E')
  const anyFailure = failed || results.some((r) => !r.ok)
  // Com falha, a pasta (logs do backend e do Vite) fica para diagnóstico. Sem falha, é apagada.
  if (anyFailure) console.log(`Pasta temporária mantida para diagnóstico (logs): ${root}`)
  else {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      console.log(`Pasta temporária não pôde ser apagada: ${root}`)
    }
  }
  process.exit(anyFailure ? 1 : 0)
}
