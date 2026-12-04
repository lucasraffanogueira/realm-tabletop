// E2E da etapa 3 da reformulação do Tabletop: criação com poucos cliques. Um novo local aparece no chat; "Criar cenário" abre
// a planta visual com detalhes técnicos recolhidos; um personagem e um objeto são ajustados arrastando e com setas; a aprovação
// cria o cenário e os tokens aparecem no mapa sem reconfiguração manual. Capturas compacta (1366x768) e expandida (1920x1080).
// Isolamento: bancos temporários em %TEMP%, backend 3107 e frontend 5279. O SQLite real (D:\RealmTabletop) só é lido por bytes
// no início e no fim (realDbGuard.mjs). Narrador simulado e ganchos de teste só neste ambiente. Nenhuma chamada de imagem.
// Executar, dentro de frontend/: node e2e/etapa3Criacao.e2e.mjs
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

const PORTS = { backend: 3107, front: 5279 }
const URLS = { backend: `http://127.0.0.1:${PORTS.backend}`, front: `http://127.0.0.1:${PORTS.front}` }
const CAMPAIGN = 'Etapa 3 (teste E2E)'
// Geometria da planta (igual à do componente): casa de 26 px e margem de 6 px.
const CELL = 26
const PAD = 6
const COLS = 12
const ROWS = 10
const VIEW_W = COLS * CELL + PAD * 2

const root = mkdtempSync(join(tmpdir(), 'realm-etapa3-e2e-'))
const dataRoot = join(root, 'data')
const appData = join(root, 'appdata')
// Capturas ficam fora da pasta temporária que é apagada ao final.
const EVIDENCE = join(tmpdir(), 'realm-etapa3-e2e-evidence')
mkdirSync(EVIDENCE, { recursive: true })

const children = []
const results = []
const pageErrors = []
const generationCalls = []
let browser
let page
let campaignId = null
let liaId = null
let brennId = null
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
    env: { ...process.env, APPDATA: appData, PORT: String(PORTS.backend), REALM_NARRATOR_PROVIDER: 'simulated', REALM_NARRATOR_TEST_HOOKS: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (d) => appendFileSync(logFile, d))
  child.stderr.on('data', (d) => appendFileSync(logFile, d))
  children.push(child)
}

// Mesmo servidor do "npm run dev", com o carregamento nativo do config (ver docs/PROJECT_HANDOFF.md, etapa 2).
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

function assertConfigPointsToTemp() {
  const config = JSON.parse(readFileSync(join(appData, 'RealmTabletop', 'config.json'), 'utf8'))
  assertInsideTemp(config.dataRoot, 'dataRoot da configuração')
  assert.ok(!String(config.dataRoot).toLowerCase().startsWith('d:\\realmtabletop'), 'configuração aponta para o banco real')
  return config.dataRoot
}

// ----- ações de interface -----

const composer = () => page.getByLabel('Texto da mensagem')
const sendButton = () => page.getByRole('button', { name: 'Enviar', exact: true })
const suggestToggle = () => page.getByRole('checkbox', { name: /Sugerir locais/ })
const reviewDialog = () => page.getByRole('dialog', { name: 'Revisar cenário proposto' })
const plan = () => page.getByRole('group', { name: 'Planta do cenário proposto' })
const planSvg = () => page.getByTestId('plan-svg')

async function openCampaign() {
  await page.goto(URLS.front, { waitUntil: 'networkidle' })
  const toggle = page.locator('.sidebar-toggle')
  if ((await toggle.count()) > 0 && (await toggle.first().getAttribute('aria-expanded')) === 'false') await toggle.first().click()
  await page.locator('.campaign-item', { hasText: CAMPAIGN }).first().click()
}

// Espera uma condição que depende de resposta do servidor (o controle só muda depois dela).
async function waitUntil(condition, timeoutMs = 15000) {
  const started = Date.now()
  for (;;) {
    if (await condition()) return
    if (Date.now() - started > timeoutMs) throw new Error('condição não ocorreu no prazo')
    await new Promise((resolveWait) => setTimeout(resolveWait, 200))
  }
}

async function shotOf(locator, name) {
  await locator.screenshot({ path: join(EVIDENCE, `${name}.png`) })
}

async function shot(name) {
  await page.screenshot({ path: join(EVIDENCE, `${name}.png`) })
}

// Centro, na tela, da casa (x, y) dentro do SVG da planta. O desenho usa "meet": pode sobrar margem centralizada.
async function screenOfCell(x, y) {
  const box = await planSvg().boundingBox()
  const viewH = ROWS * CELL + PAD * 2
  const scale = Math.min(box.width / VIEW_W, box.height / viewH)
  const offsetX = (box.width - VIEW_W * scale) / 2
  const offsetY = (box.height - viewH * scale) / 2
  return { x: box.x + offsetX + (PAD + x * CELL + CELL / 2) * scale, y: box.y + offsetY + (PAD + y * CELL + CELL / 2) * scale }
}

// Arrasta um item da planta (token ou objeto) até a casa indicada, com o mouse de verdade.
async function dragTo(itemLocator, cell) {
  await itemLocator.scrollIntoViewIfNeeded()
  await planSvg().scrollIntoViewIfNeeded()
  const box = await itemLocator.boundingBox()
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  const to = await screenOfCell(cell.x, cell.y)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 8 })
  await page.mouse.up()
}

// Nome acessível do item: começa pelo nome e traz a casa (ex.: "Brenn, I8.").
const itemLabel = (locator) => locator.getAttribute('aria-label')

const detection = (locationName, extra = {}) => ({
  locationChanged: true,
  locationName,
  narrativeLocation: 'Vila Brume, rua do porto',
  matchScenarioId: null,
  environment: 'interior',
  reason: `Os personagens chegaram a ${locationName}.`,
  ...extra,
})

// Proposta do narrador (roteiro do simulador): Lia sugerida em B2, Brenn em F6, uma porta em A4 e uma parede em C3.
const proposalFor = (name, lia, brenn) => ({
  name,
  description: 'Taverna escura, lareira acesa e mesas de madeira.',
  narrativeLocation: 'Vila Brume, rua do porto',
  environment: 'interior',
  preset: 'masmorra',
  cols: COLS,
  rows: ROWS,
  metersPerCell: 1.5,
  diagonalRule: 'uniform',
  features: [
    { kind: 'wall', x: 2, y: 2, label: '' },
    { kind: 'door', x: 0, y: 3, label: '' },
    { kind: 'tree', x: 9, y: 1, label: '' },
  ],
  placements: [
    { characterId: lia, x: 1, y: 1 },
    { characterId: brenn, x: 5, y: 5 },
  ],
  narrativeElements: [],
  visualPrompt: 'Taverna ao anoitecer, lareira acesa, mesas de madeira.',
})

// ----- execução -----

console.log(`Pasta temporária do E2E da etapa 3: ${root}`)
assertInsideTemp(root, 'pasta raiz do E2E')
assert.ok(existsSync(EDGE), `Microsoft Edge não encontrado em ${EDGE}`)
initialRealState = currentRealState()
console.log(`Estado do banco real antes do E2E: ${describeRealDb(initialRealState)}`)
assertRealDbBaseline(initialRealState, LATEST_VERSION)

seed()
console.log(`Configuração aponta para: ${assertConfigPointsToTemp()}`)
startBackend(join(root, 'backend.log'))
startFront(join(root, 'vite.log'))

const overall = setTimeout(() => {
  console.error('Tempo máximo do E2E da etapa 3 excedido.')
  process.exit(2)
}, 25 * 60 * 1000)

let failed = false
try {
  await waitUrl(`${URLS.backend}/campaigns`, 'backend')
  await waitUrl(`${URLS.front}/api/campaigns`, 'frontend (proxy)')

  // Campanha, cenário ativo e os dois personagens, criados pela API de preparação (o foco do teste é a criação de cenário).
  const created = await api('/campaigns', 'POST', { name: CAMPAIGN, description: null })
  assert.ok(created.status === 201 || created.status === 200, JSON.stringify(created.data))
  campaignId = (await api('/campaigns')).data.campaigns.find((c) => c.name === CAMPAIGN)?.id
  assert.ok(campaignId, 'campanha não encontrada depois de criada')
  const sc = await api(`/campaigns/${campaignId}/tabletop/scenarios`, 'POST', {
    name: 'Acampamento',
    environment: 'interior',
    preset: 'vazio',
    cols: COLS,
    rows: ROWS,
    metersPerCell: 1.5,
    narrativeLocation: 'Floresta do norte',
  })
  assert.equal(sc.status, 201, JSON.stringify(sc.data))
  assert.equal((await api(`/campaigns/${campaignId}/tabletop/tokens`, 'POST', { name: 'Lia', kind: 'player', x: 2, y: 3 })).status, 201)
  assert.equal((await api(`/campaigns/${campaignId}/tabletop/tokens`, 'POST', { name: 'Brenn', kind: 'npc', x: 6, y: 4 })).status, 201)
  const state = (await api(`/campaigns/${campaignId}/tabletop`)).data
  liaId = state.tokens.find((t) => t.name === 'Lia')?.characterId
  brennId = state.tokens.find((t) => t.name === 'Brenn')?.characterId
  assert.ok(liaId && brennId, 'personagens sem identificador')

  browser = await chromium.launch({ executablePath: EDGE, headless: true })
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'pt-BR' })
  page = await context.newPage()
  page.on('pageerror', (error) => pageErrors.push(String(error?.message ?? error)))
  page.on('request', (request) => {
    if (request.method() === 'POST' && /generat/i.test(request.url())) generationCalls.push(request.url())
  })

  console.log('Fluxo da etapa 3:')

  await check('0. ambiente isolado: dados no Temp e banco real sem alteração até aqui', async () => {
    assert.ok(assertConfigPointsToTemp().toLowerCase().includes('\\temp\\'), 'dados fora do Temp')
    assertRealDbUnchanged(initialRealState, currentRealState())
  })

  await check('1. novo local no chat: "Criar cenário" abre a planta visual; os detalhes técnicos vêm recolhidos', async () => {
    // O simulador devolve a detecção e a proposta na próxima leitura; a detecção fica ligada só neste ambiente temporário.
    await openCampaign()
    await suggestToggle().click()
    await waitUntil(() => suggestToggle().isChecked())
    const script = await api('/narrator/test/location-script', 'POST', {
      reset: true,
      detections: [detection('Taverna do Javali')],
      proposals: [proposalFor('Taverna do Javali', liaId, brennId)],
    })
    assert.equal(script.status, 200, JSON.stringify(script.data))
    await composer().fill('Os heróis entram na Taverna do Javali e pedem cerveja.')
    await sendButton().click()
    const card = page.getByRole('group', { name: 'Novo cenário detectado' })
    await card.waitFor({ timeout: 40000 })
    await card.getByRole('button', { name: 'Revisar antes', exact: true }).click()
    await reviewDialog().waitFor({ timeout: 40000 })
    await plan().waitFor({ timeout: 20000 })
    const details = page.locator('details.location-advanced')
    assert.equal(await details.evaluate((d) => d.open), false, 'os detalhes técnicos abriram sozinhos')
    assert.equal(await page.getByRole('textbox', { name: 'Descrição' }).isVisible(), false, 'a descrição aparece sem abrir os detalhes')
    await shot('01-planta-compacta-1366')
    await shotOf(reviewDialog(), '02-planta-dialogo-1366')
  })

  await check('2. a planta mostra os personagens sugeridos e os objetos, cada um com o nome e a casa', async () => {
    const lia = page.locator(`[data-plan-token="${liaId}"]`)
    const brenn = page.locator(`[data-plan-token="${brennId}"]`)
    assert.match((await itemLabel(lia)) ?? '', /^Lia, B2\./, 'Lia deveria estar sugerida em B2')
    assert.match((await itemLabel(lia)) ?? '', /ainda não se move/)
    assert.match((await itemLabel(brenn)) ?? '', /^Brenn, F6\./)
    assert.ok(await page.getByRole('button', { name: /^Porta, A4\./ }).isVisible(), 'a porta deveria estar em A4')
    assert.ok(await page.getByRole('button', { name: /^Parede, C3\./ }).isVisible(), 'a parede deveria estar em C3')
  })

  await check('3. ajuste com as setas: Lia anda uma casa com o foco e passa a entrar neste cenário', async () => {
    const lia = page.locator(`[data-plan-token="${liaId}"]`)
    await lia.focus()
    await page.keyboard.press('ArrowRight')
    await waitUntil(async () => ((await itemLabel(lia)) ?? '').startsWith('Lia, C2.'))
    assert.match((await itemLabel(lia)) ?? '', /Entra neste cenário ao criar/)
  })

  await check('4. ajuste arrastando: Brenn vai para I8 e a porta vai para B4, sem digitar coordenadas', async () => {
    const brenn = page.locator(`[data-plan-token="${brennId}"]`)
    await dragTo(brenn, { x: 8, y: 7 })
    await waitUntil(async () => ((await itemLabel(brenn)) ?? '').startsWith('Brenn, I8.'))
    // A porta é o segundo objeto da proposta (a parede é o primeiro, índice 0).
    const door = page.locator('[data-plan-feature="1"]')
    await dragTo(door, { x: 1, y: 3 })
    await waitUntil(async () => ((await itemLabel(door)) ?? '').startsWith('Porta, B4.'))
    // Conferência do servidor continua valendo: a aprovação segue habilitada, sem erros de geometria.
    assert.equal(await page.getByRole('alert').filter({ hasText: 'Corrija antes de criar' }).count(), 0, 'o servidor recusou o ajuste')
  })

  await check('5. expandido (1920x1080): a planta cresce com a janela e continua legível', async () => {
    await page.setViewportSize({ width: 1920, height: 1080 })
    await plan().waitFor()
    await shotOf(reviewDialog(), '03-planta-dialogo-1920')
    await page.setViewportSize({ width: 1366, height: 768 })
  })

  await check('6. "Detalhes técnicos" abre sob demanda e mostra o que estava recolhido', async () => {
    await page.locator('details.location-advanced > summary').click()
    await page.getByRole('textbox', { name: 'Descrição' }).waitFor()
    assert.ok(await page.getByText('Prompt visual do cenário', { exact: false }).isVisible(), 'o prompt visual sumiu ao abrir')
    await page.locator('details.location-advanced > summary').click()
    assert.equal(await page.locator('details.location-advanced').evaluate((d) => d.open), false)
  })

  await check('7. aprovar cria o cenário com poucos cliques e os tokens ficam nas casas escolhidas', async () => {
    await reviewDialog().getByRole('button', { name: 'Aprovar e criar', exact: true }).click()
    await page.getByText(/Cenário criado/).waitFor({ timeout: 20000 })
    const after = (await api(`/campaigns/${campaignId}/tabletop`)).data
    const lia = after.tokens.find((t) => t.name === 'Lia')
    const brenn = after.tokens.find((t) => t.name === 'Brenn')
    assert.deepEqual([lia.x, lia.y], [2, 1], 'Lia não ficou na casa escolhida')
    assert.deepEqual([brenn.x, brenn.y], [8, 7], 'Brenn não ficou na casa escolhida')
    const scenarios = (await api(`/campaigns/${campaignId}/tabletop/scenarios`)).data
    assert.ok(JSON.stringify(scenarios).includes('Taverna do Javali'), 'o cenário não foi criado')
  })

  await check('8. os tokens aparecem no mapa sem reconfiguração manual (janela compacta e expandida)', async () => {
    await page.getByRole('button', { name: 'Tabletop', exact: true }).click()
    await page.getByRole('region', { name: /^Janela: Tabletop/ }).waitFor({ timeout: 30000 })
    await page.locator('svg.tabletop-svg [data-token-id]').first().waitFor({ timeout: 20000 })
    const tokensOnMap = await page.locator('svg.tabletop-svg [data-token-id]').count()
    assert.ok(tokensOnMap >= 2, `só ${tokensOnMap} token(s) no mapa`)
    await shot('04-mapa-compacto-tokens-1366')
    await page.setViewportSize({ width: 1920, height: 1080 })
    await page.getByRole('button', { name: 'Maximizar Tabletop' }).click().catch(() => undefined)
    await page.waitForTimeout(300)
    await shot('05-mapa-expandido-tokens-1920')
    await page.setViewportSize({ width: 1366, height: 768 })
  })

  await check('9. nenhuma chamada de geração de imagem; banco real intacto; sem erro não tratado na página', async () => {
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
  console.log(`\nE2E da etapa 3: ${passed}/${results.length} verificações passaram.`)
  console.log(`Evidências (capturas): ${EVIDENCE}`)
  if (initialRealState?.exists) console.log(`Estado do banco real depois do E2E: ${describeRealDb(currentRealState())}`)
  assertInsideTemp(root, 'pasta raiz do E2E')
  const anyFailure = failed || results.some((r) => !r.ok)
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
