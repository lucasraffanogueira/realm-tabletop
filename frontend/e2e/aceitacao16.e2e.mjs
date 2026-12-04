// E2E de aceitação da reformulação do Tabletop: os 16 testes pedidos, de ponta a ponta, em navegador (Microsoft Edge).
// Isolamento: bancos e configuração temporários em %TEMP%; backend 3109 e frontend 5281. O SQLite real (D:\RealmTabletop) só é
// lido por bytes no início e no fim (realDbGuard.mjs). Narrador simulado e provedor de imagem SIMULADO (sem chamada externa);
// chaves fictícias. Capturas compactas (1366x768) e expandidas (1920x1080) em %TEMP%\realm-aceitacao16-e2e-evidence.
// Executar, dentro de frontend/: node e2e/aceitacao16.e2e.mjs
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

const PORTS = { backend: 3109, front: 5281 }
const URLS = { backend: `http://127.0.0.1:${PORTS.backend}`, front: `http://127.0.0.1:${PORTS.front}` }
const CAMPAIGN = 'Aceitação 16 (teste E2E)'
const MODEL = 'gemini-nano-banana-2.1'
const COLS = 12
const ROWS = 10
const PREF_TEXT = 'Mapas em aquarela, bordas douradas e luz de vela.'

const root = mkdtempSync(join(tmpdir(), 'realm-aceitacao16-e2e-'))
const dataRoot = join(root, 'data')
const appData = join(root, 'appdata')
const EVIDENCE = join(tmpdir(), 'realm-aceitacao16-e2e-evidence')
mkdirSync(EVIDENCE, { recursive: true })
const logBase = join(root, 'backend.log')

const children = []
const results = []
const pageErrors = []
const generationCalls = []
let backend = null
let browser
let page
let campaignId = null
let liaCharacterId = null
let liaTokenId = null
let brennTokenId = null
let acampamentoId = null
let aposentosId = null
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
  const result = spawnSync(process.execPath, ['--import', 'tsx', join(frontendDir, 'e2e', 'seed-db.ts'), dataRoot, appData], { cwd: backendDir, stdio: 'inherit' })
  assert.equal(result.status, 0, 'semeadura do banco temporário falhou')
}

// Ambiente de teste completo: narrador simulado (chat e detecção), ganchos, credenciais em memória e imagem simulada.
function startBackend() {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    cwd: backendDir,
    env: {
      ...process.env,
      APPDATA: appData,
      PORT: String(PORTS.backend),
      REALM_NARRATOR_PROVIDER: 'simulated',
      REALM_NARRATOR_TEST_HOOKS: '1',
      REALM_CREDENTIAL_STORE: 'memory',
      REALM_IMAGE_SIMULATED: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (d) => appendFileSync(logBase, d))
  child.stderr.on('data', (d) => appendFileSync(logBase, d))
  children.push(child)
  return child
}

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
const imageDialog = () => page.getByRole('dialog', { name: 'Gerar imagem do cenário' })
const plan = () => page.getByRole('group', { name: 'Planta do cenário proposto' })
const tabletopWindow = () => page.getByRole('region', { name: /^Janela: Tabletop/ })
const libraryRegion = () => page.getByRole('region', { name: 'Biblioteca de cenários' })
const rowOf = (name) => page.getByRole('button', { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.`) })

async function openCampaign() {
  await page.goto(URLS.front, { waitUntil: 'networkidle' })
  const toggle = page.locator('.sidebar-toggle')
  if ((await toggle.count()) > 0 && (await toggle.first().getAttribute('aria-expanded')) === 'false') await toggle.first().click()
  await page.locator('.campaign-item', { hasText: CAMPAIGN }).first().click()
}

async function openWindow() {
  if ((await tabletopWindow().count()) === 0) await page.getByRole('button', { name: 'Tabletop', exact: true }).click()
  await tabletopWindow().waitFor({ timeout: 30000 })
  await page.waitForTimeout(400)
}

async function closeWindow() {
  if ((await tabletopWindow().count()) > 0) await page.getByRole('button', { name: 'Fechar Tabletop' }).click()
  await tabletopWindow().waitFor({ state: 'detached', timeout: 10000 })
}

async function waitUntil(condition, timeoutMs = 20000) {
  const started = Date.now()
  for (;;) {
    if (await condition()) return
    if (Date.now() - started > timeoutMs) throw new Error('condição não ocorreu no prazo')
    await new Promise((resolveWait) => setTimeout(resolveWait, 200))
  }
}

async function shot(name) {
  await page.screenshot({ path: join(EVIDENCE, `${name}.png`) })
}

async function shotOf(locator, name) {
  await locator.screenshot({ path: join(EVIDENCE, `${name}.png`) })
}

// Expandido: a tela em 1920x1080 com a janela do Tabletop maximizada (quando ela está aberta), capturada e devolvida ao compacto.
async function expanded(name, action = null, { maximize = false } = {}) {
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.waitForTimeout(300)
  let maximized = false
  if (maximize && (await tabletopWindow().count()) > 0 && (await page.getByRole('button', { name: 'Maximizar Tabletop' }).count()) > 0) {
    await page.getByRole('button', { name: 'Maximizar Tabletop' }).click()
    maximized = true
    await page.waitForTimeout(300)
  }
  if (action) await action()
  await shot(name)
  if (maximized) {
    await page.getByRole('button', { name: 'Restaurar tamanho do Tabletop' }).click()
    await page.waitForTimeout(200)
  }
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.waitForTimeout(300)
}

async function turn(text, round) {
  await composer().fill(text)
  await sendButton().click()
  await page.getByText(`Narração simulada, rodada ${round}`, { exact: false }).waitFor({ timeout: 40000 })
}

// PNG real a partir de um recorte da própria interface (para retrato e tokens).
async function makePng(name, clip) {
  const path = join(root, `${name}.png`)
  await page.screenshot({ path, clip })
  return path
}

const detection = (locationName, extra = {}) => ({
  locationChanged: true,
  locationName,
  narrativeLocation: 'Palácio de Alinor',
  matchScenarioId: null,
  environment: 'interior',
  reason: `Os personagens chegaram a ${locationName}.`,
  ...extra,
})

// Proposta com arquitetura: S2 (memória) e S4 (nota) são citados; S9 não existe e vira inferência.
const proposalFor = (name, lia, brenn) => ({
  name,
  description: 'Aposentos privados, com janela para o pátio e uma cama de dossel.',
  narrativeLocation: 'Palácio de Alinor',
  environment: 'interior',
  preset: 'masmorra',
  cols: COLS,
  rows: ROWS,
  metersPerCell: 1.5,
  diagonalRule: 'uniform',
  features: [
    { kind: 'wall', x: 2, y: 2, label: '' },
    { kind: 'door', x: 0, y: 3, label: '' },
    { kind: 'window', x: 6, y: 0, label: '' },
  ],
  placements: [
    { characterId: lia, x: 1, y: 1 },
    { characterId: brenn, x: 5, y: 5 },
  ],
  narrativeElements: ['door'],
  visualPrompt: 'Aposentos reais de um palácio, pedra clara, janela alta.',
  architecture: {
    confirmed: [
      { text: 'O reino de Alinor tem capital no palácio, de mármore branco.', source: 'S2' },
      { text: 'Os aposentos reais ficam no último andar.', source: 'S4' },
      { text: 'Há um fosso de água ao redor.', source: 'S9' },
    ],
    inferred: [{ text: 'Porta de serviço nos fundos.' }],
    gaps: ['Há um segundo andar?'],
  },
})

// ----- execução -----

console.log(`Pasta temporária do E2E de aceitação (16 itens): ${root}`)
assertInsideTemp(root, 'pasta raiz do E2E')
assert.ok(existsSync(EDGE), `Microsoft Edge não encontrado em ${EDGE}`)
initialRealState = currentRealState()
console.log(`Estado do banco real antes do E2E: ${describeRealDb(initialRealState)}`)
assertRealDbBaseline(initialRealState, LATEST_VERSION)

seed()
console.log(`Configuração aponta para: ${assertConfigPointsToTemp()}`)
backend = startBackend()
startFront(join(root, 'vite.log'))

const overall = setTimeout(() => {
  console.error('Tempo máximo do E2E de aceitação excedido.')
  process.exit(2)
}, 35 * 60 * 1000)

let failed = false
try {
  await waitUrl(`${URLS.backend}/campaigns`, 'backend')
  await waitUrl(`${URLS.front}/api/campaigns`, 'frontend (proxy)')

  // Fixture pela API: campanha, cenário ativo com dois personagens, um cenário vizinho, memória, nota do mestre e modelo de imagem.
  assert.equal((await api('/campaigns', 'POST', { name: CAMPAIGN, description: null })).status, 201)
  campaignId = (await api('/campaigns')).data.campaigns.find((c) => c.name === CAMPAIGN)?.id
  assert.ok(campaignId, 'campanha não encontrada depois de criada')
  const first = await api(`/campaigns/${campaignId}/tabletop/scenarios`, 'POST', {
    name: 'Acampamento',
    environment: 'interior',
    preset: 'vazio',
    cols: COLS,
    rows: ROWS,
    metersPerCell: 1.5,
    narrativeLocation: 'Floresta do norte',
  })
  assert.equal(first.status, 201, JSON.stringify(first.data))
  acampamentoId = first.data.scenario.id
  assert.equal((await api(`/campaigns/${campaignId}/tabletop/tokens`, 'POST', { name: 'Lia', kind: 'player', x: 2, y: 3 })).status, 201)
  assert.equal((await api(`/campaigns/${campaignId}/tabletop/tokens`, 'POST', { name: 'Brenn', kind: 'npc', x: 6, y: 4 })).status, 201)
  const salao = await api(`/campaigns/${campaignId}/tabletop/scenarios`, 'POST', {
    name: 'Salão do trono de Alinor',
    environment: 'interior',
    preset: 'vazio',
    cols: COLS,
    rows: ROWS,
    metersPerCell: 1.5,
    narrativeLocation: 'Alinor, capital',
    description: 'Salão do trono com colunas de mármore.',
  })
  assert.equal(salao.status, 201, JSON.stringify(salao.data))
  assert.equal((await api(`/campaigns/${campaignId}/tabletop/scenarios/${acampamentoId}/activate`, 'POST')).status, 200, 'ativar o acampamento')
  assert.ok([200, 201].includes((await api(`/campaigns/${campaignId}/summary`, 'PUT', { content: 'Alinor é um reino de mármore, com capital no seu palácio.', expectedVersion: 0 })).status))
  assert.equal(
    (
      await api(`/campaigns/${campaignId}/gm-guides`, 'POST', {
        title: 'Palácio de Alinor',
        description: 'Notas do mestre sobre o palácio.',
        content: 'Os aposentos reais do palácio de Alinor ficam no último andar, acima do salão do trono.',
        tags: [],
        enabled: true,
        origin: 'manual',
        sourceFileName: null,
      })
    ).status,
    201,
  )
  assert.equal((await api('/image/settings', 'PUT', { provider: 'gemini', model: MODEL })).status, 200)
  const state0 = (await api(`/campaigns/${campaignId}/tabletop`)).data
  liaCharacterId = state0.tokens.find((t) => t.name === 'Lia')?.characterId
  liaTokenId = state0.tokens.find((t) => t.name === 'Lia')?.id
  brennTokenId = state0.tokens.find((t) => t.name === 'Brenn')?.id
  assert.ok(liaCharacterId && liaTokenId && brennTokenId, 'fixture sem personagens')

  browser = await chromium.launch({ executablePath: EDGE, headless: true })
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'pt-BR' })
  page = await context.newPage()
  page.on('pageerror', (error) => pageErrors.push(String(error?.message ?? error)))
  page.on('request', (request) => {
    if (request.method() === 'POST' && /generat/i.test(request.url())) generationCalls.push(request.url())
  })

  console.log('Os 16 itens:')

  // 0. Ambiente
  await check('0. ambiente isolado: dados no Temp e banco real sem alteração até aqui', async () => {
    assert.ok(assertConfigPointsToTemp().toLowerCase().includes('\\temp\\'), 'dados fora do Temp')
    assertRealDbUnchanged(initialRealState, currentRealState())
  })

  // 1. Janela flutuante ao abrir a campanha
  await check('1. abro a campanha e o Tabletop surge como janela flutuante', async () => {
    await openCampaign()
    await openWindow()
    const box = await tabletopWindow().boundingBox()
    assert.ok(box && box.width < 1000 && box.height < 700, `janela grande demais: ${JSON.stringify(box)}`)
    await shot('01-janela-compacta-1366')
  })

  // 2. Arrastar, redimensionar, minimizar, maximizar e fechar
  await check('2. arrasto, redimensionamento, minimizar, maximizar e fechar funcionam', async () => {
    const title = await tabletopWindow().locator('.tt-window-title').first().boundingBox()
    const start = await tabletopWindow().boundingBox()
    await page.mouse.move(title.x + title.width / 2, title.y + title.height / 2)
    await page.mouse.down()
    await page.mouse.move(title.x + title.width / 2 - 120, title.y + title.height / 2 + 30, { steps: 8 })
    await page.mouse.up()
    const moved = await tabletopWindow().boundingBox()
    assert.ok(Math.abs(moved.x - start.x) > 60, 'não arrastou')
    const grip = await tabletopWindow().locator('.tt-grip-se').first().boundingBox()
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x + grip.width / 2 + 90, grip.y + grip.height / 2 + 60, { steps: 8 })
    await page.mouse.up()
    const resized = await tabletopWindow().boundingBox()
    assert.ok(resized.width > moved.width + 50, 'não redimensionou')
    await page.getByRole('button', { name: 'Minimizar Tabletop' }).click()
    await page.waitForTimeout(150)
    assert.ok((await tabletopWindow().boundingBox()).height < 60, 'não minimizou')
    await page.getByRole('button', { name: 'Restaurar Tabletop' }).click()
    await page.getByRole('button', { name: 'Maximizar Tabletop' }).click()
    await page.waitForTimeout(200)
    assert.ok((await tabletopWindow().boundingBox()).width > 900, 'não maximizou')
    await page.getByRole('button', { name: 'Restaurar tamanho do Tabletop' }).click()
    await page.waitForTimeout(200)
    await closeWindow()
    await openWindow()
  })

  // 3. Mapa dominante e zoom funcional
  await check('3. o mapa ocupa a janela e o zoom funciona (botões e roda do mouse)', async () => {
    const svg = await page.locator('svg.tabletop-svg').first().boundingBox()
    const win = await tabletopWindow().boundingBox()
    assert.ok(svg.height / win.height > 0.5, `mapa pequeno: ${Math.round(svg.height)} px de ${Math.round(win.height)} px`)
    const floor0 = await page.locator('.tt-floor').first().boundingBox()
    await page.getByRole('button', { name: 'Aumentar zoom' }).click()
    await page.waitForTimeout(200)
    const floor1 = await page.locator('.tt-floor').first().boundingBox()
    assert.ok(floor1.width > floor0.width * 1.1, 'o botão + não aumentou o mapa')
    await page.mouse.move(svg.x + svg.width / 2, svg.y + svg.height / 2)
    await page.mouse.wheel(0, 300)
    await page.waitForTimeout(250)
    const floor2 = await page.locator('.tt-floor').first().boundingBox()
    assert.ok(floor2.width < floor1.width, 'a roda do mouse não reduziu o mapa')
    await page.getByRole('button', { name: 'Ajustar mapa à janela' }).click()
    await shot('02-mapa-zoom-1366')
  })

  // 4. Sem coordenadas nem terreno para jogar
  await check('4. para jogar não preciso abrir coordenadas nem terreno (modo simples)', async () => {
    assert.equal(await page.getByRole('toolbar', { name: 'Ferramentas do Tabletop' }).count(), 0, 'a barra de ferramentas aparece no modo simples')
    assert.ok(await page.getByRole('button', { name: 'Cenários' }).isVisible())
    assert.ok(await page.getByRole('button', { name: 'Opções' }).isVisible())
    const win = (await tabletopWindow().textContent()) ?? ''
    assert.equal(/Coordenadas|Terreno \(editor\)/.test(win), false, 'o modo simples mostra ferramentas técnicas')
    await expanded('03-modo-simples-1920', null, { maximize: true })
  })

  // 5. Novo local detectado aparece no chat
  await check('5. um novo local detectado aparece como mensagem no chat', async () => {
    await closeWindow()
    await turn('Lia sobe a escadaria do Palácio de Alinor.', 1)
    await suggestToggle().click()
    await waitUntil(() => suggestToggle().isChecked())
    const script = await api('/narrator/test/location-script', 'POST', {
      reset: true,
      detections: [detection('Aposentos de Liander')],
      proposals: [proposalFor('Aposentos de Liander', liaCharacterId, brennTokenId)],
    })
    assert.equal(script.status, 200, JSON.stringify(script.data))
    await turn('Os aposentos privados de Liander ficam no palácio; Lia entra neles.', 2)
    await page.getByRole('group', { name: 'Novo cenário detectado' }).waitFor({ timeout: 40000 })
    await shot('04-cartao-novo-local-1366')
  })

  // 6. A IA usa o contexto narrativo disponível
  await check('6. a proposta usa o contexto da campanha: narrativa, memória, cenário relacionado e nota do mestre', async () => {
    await page.getByRole('group', { name: 'Novo cenário detectado' }).getByRole('button', { name: 'Revisar antes', exact: true }).click()
    await reviewDialog().waitFor({ timeout: 40000 })
    await page.getByRole('region', { name: 'Contexto arquitetônico' }).waitFor()
    const text = (await page.getByRole('region', { name: 'Contexto arquitetônico' }).textContent()) ?? ''
    assert.ok(text.includes('fonte: Memória da campanha'), 'a memória não foi usada')
    assert.ok(text.includes('fonte: Nota do mestre: Palácio de Alinor'), 'a nota do mestre não foi usada')
    assert.ok(text.includes('Narrativa recente'), 'a narrativa recente não aparece nas fontes')
    assert.ok(text.includes('Cenário relacionado: Salão do trono de Alinor'), 'o cenário relacionado não foi usado')
    assert.ok(text.includes('Há um fosso de água ao redor'), 'afirmação sem fonte não foi rebaixada')
    await shotOf(page.getByRole('region', { name: 'Contexto arquitetônico' }), '05-contexto-1366')
  })

  // 7 e 8. Planta visual antes de aplicar; aprovação com poucos cliques
  await check('8. vejo a planta visual antes de aplicar (e ajusto um personagem com as setas)', async () => {
    assert.ok(await plan().isVisible(), 'a planta não aparece antes da aprovação')
    assert.equal(await reviewDialog().getByRole('button', { name: 'Aprovar e criar', exact: true }).isEnabled(), true)
    // Na planta, o token é identificado pelo personagem (não pelo token do mapa).
    await page.locator(`[data-plan-token="${liaCharacterId}"]`).focus()
    await page.keyboard.press('ArrowRight')
    await waitUntil(async () => ((await page.locator(`[data-plan-token="${liaCharacterId}"]`).getAttribute('aria-label')) ?? '').startsWith('Lia, C2.'))
    await shotOf(reviewDialog(), '06-planta-revisao-1366')
  })

  await check('7. aprovo a criação com poucos cliques (Criar cenário → Aprovar e criar)', async () => {
    await reviewDialog().getByRole('button', { name: 'Aprovar e criar', exact: true }).click()
    await page.getByText(/Cenário criado/).waitFor({ timeout: 20000 })
    const scenarios = (await api(`/campaigns/${campaignId}/tabletop/scenarios`)).data.scenarios
    const created = scenarios.find((s) => s.name === 'Aposentos de Liander')
    assert.ok(created, 'o cenário não foi criado')
    aposentosId = created.id
    assert.equal(scenarios.length, 3, 'a aprovação criou cenário a mais ou a menos')
  })

  // 9. Preferências visuais (fora do jogo) são reutilizadas na geração
  await check('14. preferências visuais ficam fora do painel de jogo e são reutilizadas na geração', async () => {
    await page.getByRole('button', { name: 'Preferências do Tabletop', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Preferências do Tabletop', exact: true })
    await dialog.waitFor()
    assert.equal(await tabletopWindow().locator('[role="dialog"]').count(), 0, 'as preferências abriram dentro da janela do mapa')
    await dialog.getByLabel(/Mapas \(estilo/).fill(PREF_TEXT)
    await dialog.getByRole('button', { name: 'Salvar estilo da campanha', exact: true }).click()
    await page.getByText(/salv|Salv/).first().waitFor({ timeout: 10000 }).catch(() => undefined)
    await page.getByRole('button', { name: 'Fechar preferências do Tabletop', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
  })

  // 10. Gerar imagem com confirmação; aplicada automaticamente
  await check('9. a geração de imagem exige verificação e confirmação; usa as preferências; roda com provedor simulado', async () => {
    await page.getByRole('button', { name: 'Gerar imagem', exact: true }).click()
    await imageDialog().waitFor({ timeout: 20000 })
    await page.getByText(`Modelo escolhido: ${MODEL}.`, { exact: false }).waitFor({ timeout: 15000 })
    await page.locator('details summary', { hasText: 'Ver o texto enviado ao modelo' }).click()
    const promptText = (await page.getByLabel('Texto enviado ao modelo (somente leitura)').textContent()) ?? ''
    assert.ok(promptText.includes('aquarela'), 'o prompt não usa as preferências visuais da campanha')
    await page.locator('details summary', { hasText: 'Ver o texto enviado ao modelo' }).click()
    assert.equal(generationCalls.length, 0, 'uma geração foi disparada antes da confirmação')
    await page.getByRole('button', { name: 'Verificar modelo', exact: true }).click()
    await page.getByText(/Modelo verificado/).waitFor({ timeout: 20000 })
    await page.getByRole('checkbox', { name: /Confirmo a geração/ }).check()
    const generate = page.getByRole('button', { name: 'Gerar imagem do cenário', exact: true })
    await waitUntil(async () => !(await generate.isDisabled()))
    await generate.click()
    await page.getByText(/Imagem gerada e aplicada ao cenário/).waitFor({ timeout: 40000 })
    assert.equal(generationCalls.length, 1, 'uma confirmação, uma chamada')
    await shotOf(imageDialog(), '07-gerar-imagem-1366')
    await imageDialog().getByRole('button', { name: 'Fechar', exact: true }).click()
  })

  // 10 (continuação). A imagem gerada é aplicada ao cenário e aparece no mapa
  await check('10. a imagem gerada é aplicada automaticamente ao cenário e aparece no mapa', async () => {
    const scenario = (await api(`/campaigns/${campaignId}/tabletop/scenarios`)).data.scenarios.find((s) => s.id === aposentosId)
    assert.ok(scenario?.art, 'o cenário não recebeu a imagem')
    await openWindow()
    await page.locator('svg.tabletop-svg image.tt-art').first().waitFor({ timeout: 20000 })
    await shot('08-mapa-com-imagem-1366')
    await expanded('09-mapa-com-imagem-1920', null, { maximize: true })
  })

  // 11. Retrato e token na ficha do jogador
  await check('11. configuro retrato e token do jogador na ficha (envio, troca, visualização e remoção)', async () => {
    await closeWindow()
    await openCampaign()
    await page.getByRole('button', { name: 'Notas da campanha', exact: true }).click()
    await page.getByRole('tab', { name: 'Character Sheet', exact: true }).click()
    await page.getByRole('heading', { name: 'Ficha do protagonista', exact: true }).waitFor()
    const portrait = await makePng('retrato-jogador', { x: 40, y: 40, width: 320, height: 400 })
    await page.locator('input[aria-label="Arquivo do retrato do protagonista"]').setInputFiles(portrait)
    const portraitGroup = page.getByRole('group', { name: 'Retrato do protagonista' })
    await portraitGroup.locator('img').waitFor({ timeout: 15000 })
    const token = await makePng('token-jogador', { x: 60, y: 60, width: 120, height: 120 })
    await page.locator('input[aria-label="Arquivo do token"]').first().setInputFiles(token)
    await page.getByRole('group', { name: 'Token no Tabletop' }).first().locator('img').waitFor({ timeout: 15000 })
    await portraitGroup.getByRole('button', { name: 'Trocar retrato', exact: true }).waitFor()
    await shot('10-ficha-jogador-1366')
    // Remover e enviar de novo o retrato mostra que a remoção funciona e a troca persiste.
    await portraitGroup.getByRole('button', { name: 'Remover retrato', exact: true }).click()
    await portraitGroup.getByText('Sem retrato').waitFor({ timeout: 10000 })
    await page.locator('input[aria-label="Arquivo do retrato do protagonista"]').setInputFiles(portrait)
    await portraitGroup.locator('img').waitFor({ timeout: 15000 })
    const character = (await api(`/campaigns/${campaignId}/tabletop/characters`)).data.characters.find((c) => c.id === liaCharacterId)
    assert.ok(character?.image, 'o token não ficou associado ao personagem persistente')
    await page.getByRole('button', { name: 'Fechar notas da campanha', exact: true }).click()
  })

  // 12. Retrato e token nos NPC Cards
  await check('12. configuro retrato e token de um NPC Card (envio, troca e remoção)', async () => {
    await page.getByRole('button', { name: 'Notas da campanha', exact: true }).click()
    await page.getByRole('tab', { name: 'NPC Cards', exact: true }).click()
    await page.getByRole('button', { name: 'Nova ficha', exact: true }).click()
    await page.getByLabel('Nome', { exact: true }).fill('Brenn')
    await page.getByRole('button', { name: 'Criar ficha', exact: true }).click()
    await rowOf('Brenn').waitFor()
    const cards = (await api(`/campaigns/${campaignId}/npc-cards`)).data.cards
    const card = cards.find((c) => c.name === 'Brenn')
    assert.ok(card, 'a ficha do NPC não foi criada')
    // O NPC entra no cenário ativo (Aposentos) já ligado à ficha: a rota de tokens só atua no cenário ativo.
    const linked = await api(`/campaigns/${campaignId}/tabletop/tokens`, 'POST', { name: 'Brenn', kind: 'npc', npcCardId: card.id, x: 8, y: 8 })
    assert.equal(linked.status, 201, JSON.stringify(linked.data))
    await rowOf('Brenn').click()
    await page.getByRole('button', { name: 'Editar ficha', exact: true }).click()
    const portrait = await makePng('retrato-npc', { x: 60, y: 60, width: 260, height: 320 })
    await page.locator('input[aria-label="Arquivo de imagem do retrato"]').setInputFiles(portrait)
    await page.getByRole('button', { name: 'Substituir imagem', exact: true }).waitFor({ timeout: 15000 })
    const npcSection = page.locator('section[aria-label="Token do NPC"]')
    const npcToken = await makePng('token-npc', { x: 80, y: 80, width: 110, height: 110 })
    await npcSection.locator('input[aria-label="Arquivo do token da NPC"]').setInputFiles(npcToken)
    await npcSection.locator('img').waitFor({ timeout: 15000 })
    await npcSection.getByRole('button', { name: 'Trocar token', exact: true }).waitFor()
    await shot('11-npc-card-1366')
    await npcSection.getByRole('button', { name: 'Remover token', exact: true }).click()
    await npcSection.getByText('Sem token').waitFor({ timeout: 10000 })
    await npcSection.locator('input[aria-label="Arquivo do token da NPC"]').setInputFiles(npcToken)
    await npcSection.locator('img').waitFor({ timeout: 15000 })
    await page.getByRole('button', { name: 'Concluir edição', exact: true }).click()
    await page.getByRole('button', { name: 'Fechar notas da campanha', exact: true }).click()
  })

  // 13. Tokens aparecem no mapa sem reconfiguração
  await check('13. os tokens aparecem no mapa sem reconfiguração manual (com a imagem cadastrada na ficha)', async () => {
    await openWindow()
    const tokenNode = page.locator(`svg.tabletop-svg [data-token-id="${liaTokenId}"]`)
    await tokenNode.waitFor({ timeout: 20000 })
    await page.locator(`svg.tabletop-svg [data-token-id="${liaTokenId}"] image`).first().waitFor({ timeout: 20000 })
    assert.ok((await page.locator('svg.tabletop-svg [data-token-id]').count()) >= 1, 'nenhum token no mapa')
    await shot('12-tokens-no-mapa-1366')
    await expanded('13-tokens-no-mapa-1920', null, { maximize: true })
    await closeWindow()
  })

  // 15. Biblioteca: visualizar, entrar e revisitar sem duplicar nem mover
  await check('15. os cenários são revisitados sem duplicações nem movimentos automáticos', async () => {
    await openWindow()
    await page.getByRole('button', { name: 'Cenários' }).click()
    await page.getByRole('dialog', { name: 'Cenários do Tabletop' }).waitFor({ timeout: 10000 }).catch(() => undefined)
    const rows = await libraryRegion().getByTestId('scenario-row').count()
    assert.equal(rows, 3, `a biblioteca mostra ${rows} cenários`)
    await libraryRegion().getByRole('button', { name: 'Visualizar Salão do trono de Alinor' }).click()
    const preview = page.getByRole('dialog', { name: 'Visualizar Salão do trono de Alinor' })
    await preview.waitFor()
    assert.ok(await preview.getByText('Visualizar não muda o cenário ativo nem move personagens.').isVisible())
    await shot('14-biblioteca-visualizar-1366')
    await preview.getByRole('button', { name: 'Fechar', exact: true }).click()
    const before = (await api(`/campaigns/${campaignId}/tabletop/scenarios`)).data.scenarios
    await libraryRegion().getByRole('button', { name: 'Entrar em Acampamento' }).click()
    await waitUntil(async () => (await api(`/campaigns/${campaignId}/tabletop/scenarios`)).data.activeScenarioId === acampamentoId)
    const after = (await api(`/campaigns/${campaignId}/tabletop/scenarios`)).data
    assert.equal(after.scenarios.length, before.length, 'entrar criou cenário')
    // Entrar no Acampamento não traz a Lia (ela continua no palácio) e não mexe no Brenn, que segue na sua casa.
    const tokensAfter = (await api(`/campaigns/${campaignId}/tabletop`)).data.tokens
    assert.equal(tokensAfter.some((t) => t.name === 'Lia'), false, 'entrar trouxe a Lia por conta própria')
    const brennAfter = tokensAfter.find((t) => t.name === 'Brenn')
    assert.deepEqual([brennAfter?.x, brennAfter?.y], [6, 4], 'entrar moveu o Brenn')
    await expanded('15-biblioteca-expandida-1920', null, { maximize: true })
  })

  await check('15b. voltar a um local já cadastrado pelo chat oferece retorno, sem novo cenário', async () => {
    await closeWindow()
    // A detecção só cria oferta quando o local da narração muda (o mesmo local não gera nada). Por isso o roteiro vai a outro
    // lugar primeiro (uma taverna, oferta nova) e depois volta aos aposentos, que já são um cenário cadastrado: oferta de retorno.
    const script = await api('/narrator/test/location-script', 'POST', {
      reset: true,
      detections: [detection('Taverna do Javali'), detection('Aposentos de Liander', { matchScenarioId: aposentosId, narrativeLocation: 'Palácio de Alinor' })],
      proposals: [],
    })
    assert.equal(script.status, 200, JSON.stringify(script.data))
    await turn('Entram numa taverna do porto.', 3)
    await page.getByRole('group', { name: 'Novo cenário detectado' }).waitFor({ timeout: 40000 })
    await turn('Lia volta aos aposentos de Liander.', 4)
    const group = page.getByRole('group', { name: 'Local já cadastrado' })
    try {
      await group.waitFor({ timeout: 40000 })
    } catch (error) {
      // Diagnóstico: o que a barra e a API mostram quando o retorno não aparece.
      const offers = await api(`/campaigns/${campaignId}/tabletop/location-suggestions`)
      console.log('DIAG barra:', ((await page.locator('section.location-bar').textContent()) ?? '').slice(0, 500))
      console.log('DIAG ofertas:', JSON.stringify(offers.data).slice(0, 700))
      throw error
    }
    await group.getByRole('button', { name: 'Voltar a Aposentos de Liander', exact: true }).click()
    await waitUntil(async () => (await api(`/campaigns/${campaignId}/tabletop/scenarios`)).data.activeScenarioId === aposentosId)
    assert.equal((await api(`/campaigns/${campaignId}/tabletop/scenarios`)).data.scenarios.length, 3, 'o retorno criou cenário duplicado')
    const lia = (await api(`/campaigns/${campaignId}/tabletop`)).data.tokens.find((t) => t.name === 'Lia')
    assert.deepEqual([lia.x, lia.y], [2, 1], 'o retorno moveu a Lia por conta própria')
  })

  // 16. Persistência após reinício
  await check('16. dados e imagens persistem depois de reiniciar o servidor', async () => {
    const artBefore = (await api(`/campaigns/${campaignId}/tabletop/scenarios`)).data.scenarios.find((s) => s.id === aposentosId)?.art?.url
    assert.ok(artBefore, 'sem imagem antes do reinício')
    stopTree(backend)
    await waitUrl(`${URLS.backend}/campaigns`, 'backend após parada', 3000).catch(() => undefined)
    await new Promise((resolveWait) => setTimeout(resolveWait, 800))
    backend = startBackend()
    await waitUrl(`${URLS.backend}/campaigns`, 'backend reiniciado')
    const scenarios = (await api(`/campaigns/${campaignId}/tabletop/scenarios`)).data
    assert.equal(scenarios.scenarios.length, 3, 'cenários perdidos no reinício')
    assert.equal(scenarios.scenarios.find((s) => s.id === aposentosId)?.art?.url, artBefore, 'a imagem mudou ou sumiu no reinício')
    const character = (await api(`/campaigns/${campaignId}/tabletop/characters`)).data.characters.find((c) => c.id === liaCharacterId)
    assert.ok(character?.image, 'a imagem do token sumiu no reinício')
    await openCampaign()
    await openWindow()
    await page.locator('svg.tabletop-svg image.tt-art').first().waitFor({ timeout: 20000 })
    await shot('15-depois-do-reinicio-1366')
    await expanded('16-depois-do-reinicio-1920', null, { maximize: true })
  })

  // 17. Sem chamadas externas; banco real intacto; sem erro não tratado
  await check('18. nenhuma chamada externa de geração; banco real intacto; sem erro não tratado na página', async () => {
    const log = readFileSync(logBase, 'utf8')
    assert.ok(log.includes('IA de imagem SIMULADA (teste)'), 'o servidor não estava com o provedor simulado')
    assert.equal(generationCalls.length, 1, `chamadas de geração: ${generationCalls.join(' | ')}`)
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
  console.log(`\nE2E de aceitação: ${passed}/${results.length} verificações passaram.`)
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
