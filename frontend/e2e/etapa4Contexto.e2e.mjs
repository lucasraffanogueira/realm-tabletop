// E2E da etapa 4 da reformulação do Tabletop: contexto arquitetônico e geração de imagem com confirmação.
// Um local novo é detectado no chat; a revisão mostra o que a campanha confirma (com a fonte), o que é inferência e as lacunas.
// Depois da aprovação, "Gerar imagem" pede verificação do modelo e confirmação; a imagem é aplicada ao cenário sem mudar a geometria.
// Isolamento: bancos temporários em %TEMP%, backend 3108 e frontend 5280. O provedor de imagem é SIMULADO (nenhuma chamada
// externa); a chave é fictícia e fica em memória (modo de teste). O SQLite real só é lido por bytes (realDbGuard.mjs).
// Executar, dentro de frontend/: node e2e/etapa4Contexto.e2e.mjs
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
const CAMPAIGN = 'Etapa 4 (teste E2E)'
const MODEL = 'gemini-nano-banana-2.1'
// Geometria da planta (igual à do componente): casa de 26 px e margem de 6 px.
const COLS = 12
const ROWS = 10

const root = mkdtempSync(join(tmpdir(), 'realm-etapa4-e2e-'))
const dataRoot = join(root, 'data')
const appData = join(root, 'appdata')
const EVIDENCE = join(tmpdir(), 'realm-etapa4-e2e-evidence')
mkdirSync(EVIDENCE, { recursive: true })

const children = []
const results = []
const pageErrors = []
const generationCalls = []
const logBase = join(root, 'backend.log')
let browser
let page
let campaignId = null
let liaId = null
let brennId = null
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

// Ambiente de teste: narrador simulado, ganchos, credenciais em memória e provedor de imagem SIMULADO (só aqui).
function startBackend(logFile) {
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
  child.stdout.on('data', (d) => appendFileSync(logFile, d))
  child.stderr.on('data', (d) => appendFileSync(logFile, d))
  children.push(child)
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
const contextRegion = () => page.getByRole('region', { name: 'Contexto arquitetônico' })

async function openCampaign() {
  await page.goto(URLS.front, { waitUntil: 'networkidle' })
  const toggle = page.locator('.sidebar-toggle')
  if ((await toggle.count()) > 0 && (await toggle.first().getAttribute('aria-expanded')) === 'false') await toggle.first().click()
  await page.locator('.campaign-item', { hasText: CAMPAIGN }).first().click()
}

async function waitUntil(condition, timeoutMs = 20000) {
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

const detection = (locationName, extra = {}) => ({
  locationChanged: true,
  locationName,
  narrativeLocation: 'Palácio de Alinor',
  matchScenarioId: null,
  environment: 'interior',
  reason: `Os personagens chegaram a ${locationName}.`,
  ...extra,
})

// Proposta do simulador com arquitetura: S2 (memória) e S4 (nota) existem e são citados; S9 não existe e é rebaixado.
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

console.log(`Pasta temporária do E2E da etapa 4: ${root}`)
assertInsideTemp(root, 'pasta raiz do E2E')
assert.ok(existsSync(EDGE), `Microsoft Edge não encontrado em ${EDGE}`)
initialRealState = currentRealState()
console.log(`Estado do banco real antes do E2E: ${describeRealDb(initialRealState)}`)
assertRealDbBaseline(initialRealState, LATEST_VERSION)

seed()
console.log(`Configuração aponta para: ${assertConfigPointsToTemp()}`)
startBackend(logBase)
startFront(join(root, 'vite.log'))

const overall = setTimeout(() => {
  console.error('Tempo máximo do E2E da etapa 4 excedido.')
  process.exit(2)
}, 25 * 60 * 1000)

let failed = false
try {
  await waitUrl(`${URLS.backend}/campaigns`, 'backend')
  await waitUrl(`${URLS.front}/api/campaigns`, 'frontend (proxy)')

  // Preparação pela API (fixture): campanha, personagens, cenário já cadastrado do palácio, memória e nota do mestre.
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
  const palace = await api(`/campaigns/${campaignId}/tabletop/scenarios`, 'POST', {
    name: 'Salão do trono de Alinor',
    environment: 'interior',
    preset: 'vazio',
    cols: COLS,
    rows: ROWS,
    metersPerCell: 1.5,
    narrativeLocation: 'Alinor, capital',
    description: 'Salão do trono com colunas de mármore.',
  })
  assert.equal(palace.status, 201, JSON.stringify(palace.data))
  const memory = await api(`/campaigns/${campaignId}/summary`, 'PUT', { content: 'Alinor é um reino de mármore, com capital no seu palácio.', expectedVersion: 0 })
  assert.ok(memory.status === 200 || memory.status === 201, JSON.stringify(memory.data))
  const guide = await api(`/campaigns/${campaignId}/gm-guides`, 'POST', {
    title: 'Palácio de Alinor',
    description: 'Notas do mestre sobre o palácio.',
    content: 'Os aposentos reais do palácio de Alinor ficam no último andar, acima do salão do trono.',
    tags: [],
    enabled: true,
    origin: 'manual',
    sourceFileName: null,
  })
  assert.equal(guide.status, 201, JSON.stringify(guide.data))
  const state = (await api(`/campaigns/${campaignId}/tabletop`)).data
  liaId = state.tokens.find((t) => t.name === 'Lia')?.characterId
  brennId = state.tokens.find((t) => t.name === 'Brenn')?.characterId
  assert.ok(liaId && brennId, 'personagens sem identificador')
  // Modelo de imagem escolhido (a chave do provedor simulado já vem do ambiente de teste). Nada é verificado aqui: a verificação é do usuário.
  assert.equal((await api('/image/settings', 'PUT', { provider: 'gemini', model: MODEL })).status, 200)

  browser = await chromium.launch({ executablePath: EDGE, headless: true })
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'pt-BR' })
  page = await context.newPage()
  page.on('pageerror', (error) => pageErrors.push(String(error?.message ?? error)))
  page.on('request', (request) => {
    if (request.method() === 'POST' && /generat/i.test(request.url())) generationCalls.push(request.url())
  })

  console.log('Fluxo da etapa 4:')

  await check('0. ambiente isolado: dados no Temp e banco real sem alteração até aqui', async () => {
    assert.ok(assertConfigPointsToTemp().toLowerCase().includes('\\temp\\'), 'dados fora do Temp')
    assertRealDbUnchanged(initialRealState, currentRealState())
  })

  await check('1. contexto: duas falas no chat dão à narrativa recente o que é dito sobre o palácio', async () => {
    await openCampaign()
    await composer().fill('Lia sobe a escadaria do Palácio de Alinor.')
    await sendButton().click()
    await page.getByText('Narração simulada, rodada 1', { exact: false }).waitFor({ timeout: 40000 })
  })

  await check('2. aprovação: a revisão separa confirmado (com fonte), inferência e lacunas; o confirmado sem fonte vira inferência', async () => {
    await suggestToggle().click()
    await waitUntil(() => suggestToggle().isChecked())
    const script = await api('/narrator/test/location-script', 'POST', {
      reset: true,
      detections: [detection('Aposentos de Liander')],
      proposals: [proposalFor('Aposentos de Liander', liaId, brennId)],
    })
    assert.equal(script.status, 200, JSON.stringify(script.data))
    await composer().fill('Os aposentos privados de Liander ficam no palácio; Lia entra neles.')
    await sendButton().click()
    const card = page.getByRole('group', { name: 'Novo cenário detectado' })
    try {
      await card.waitFor({ timeout: 40000 })
    } catch (error) {
      // Diagnóstico: o que a barra e a API mostram quando o cartão não aparece.
      const offers = await api(`/campaigns/${campaignId}/tabletop/location-suggestions`)
      console.log('DIAG barra:', ((await page.locator('section.location-bar').textContent()) ?? '').slice(0, 400))
      console.log('DIAG ofertas:', JSON.stringify(offers.data).slice(0, 600))
      throw error
    }
    await card.getByRole('button', { name: 'Revisar antes', exact: true }).click()
    await reviewDialog().waitFor({ timeout: 40000 })
    const context = contextRegion()
    await context.waitFor()
    const text = (await context.textContent()) ?? ''
    assert.ok(text.includes('O reino de Alinor tem capital no palácio'), 'confirmado com fonte de memória ausente')
    assert.ok(text.includes('fonte: Memória da campanha'), 'fonte da memória não citada')
    assert.ok(text.includes('Os aposentos reais ficam no último andar'), 'confirmado com fonte de nota ausente')
    assert.ok(text.includes('fonte: Nota do mestre: Palácio de Alinor'), 'fonte da nota não citada')
    assert.ok(text.includes('Há um fosso de água ao redor'), 'afirmação sem fonte não aparece')
    assert.ok(text.includes('Porta de serviço nos fundos'), 'inferência ausente')
    assert.ok(text.includes('Há um segundo andar?'), 'lacuna ausente')
    // A afirmação sem fonte válida está na coluna de inferência, não na de confirmados.
    const confirmedCol = await page.locator('.location-context-col.is-confirmed').textContent()
    assert.equal(confirmedCol?.includes('fosso'), false, 'fosso ficou como confirmado sem fonte')
    const inferredCol = await page.locator('.location-context-col.is-inferred').textContent()
    assert.ok(inferredCol?.includes('fosso'), 'fosso rebaixado não está em inferência')
    await shotOf(reviewDialog(), '01-contexto-revisao-1366')
    // A seção de contexto fica abaixo da planta: a captura dela mostra o que o usuário lê antes de aprovar.
    await shotOf(context, '01b-contexto-secao-1366')
  })

  await check('3. aprovar cria o cenário com a planta revisada, e o botão "Gerar imagem" aparece na barra do chat', async () => {
    await reviewDialog().getByRole('button', { name: 'Aprovar e criar', exact: true }).click()
    await page.getByText(/Cenário criado/).waitFor({ timeout: 20000 })
    const scenarios = (await api(`/campaigns/${campaignId}/tabletop/scenarios`)).data.scenarios
    assert.ok(scenarios.some((s) => s.name === 'Aposentos de Liander'), 'o cenário não foi criado')
  })

  let geometryBefore = null
  await check('4. gerar imagem: nada é gerado ao abrir; o modelo precisa ser verificado; a confirmação libera o botão', async () => {
    geometryBefore = (await api(`/campaigns/${campaignId}/tabletop`)).data
    await page.getByRole('button', { name: 'Gerar imagem', exact: true }).click()
    await imageDialog().waitFor({ timeout: 20000 })
    await page.getByText(`Modelo escolhido: ${MODEL}.`, { exact: false }).waitFor({ timeout: 15000 })
    const generate = page.getByRole('button', { name: 'Gerar imagem do cenário', exact: true })
    assert.equal(await generate.isDisabled(), true, 'a geração abriu sem verificação')
    assert.equal(generationCalls.length, 0, 'uma geração foi disparada ao abrir')
    await page.locator('details summary', { hasText: 'Ver o texto enviado ao modelo' }).click()
    await page.getByLabel('Texto enviado ao modelo (somente leitura)').waitFor()
    await page.locator('details summary', { hasText: 'Ver o texto enviado ao modelo' }).click()
    await shotOf(imageDialog(), '02-gerar-imagem-antes-1366')
  })

  await check('5. verificar o modelo (só metadados) e confirmar: a imagem é gerada e aplicada ao cenário sem mudar a geometria', async () => {
    await page.getByRole('button', { name: 'Verificar modelo', exact: true }).click()
    await page.getByText(/Modelo verificado/).waitFor({ timeout: 20000 })
    assert.equal(generationCalls.length, 0, 'verificar não gera imagem')
    const generate = page.getByRole('button', { name: 'Gerar imagem do cenário', exact: true })
    assert.equal(await generate.isDisabled(), true, 'a geração não deve liberar sem a caixa de confirmação')
    await page.getByRole('checkbox', { name: /Confirmo a geração/ }).check()
    await waitUntil(async () => !(await generate.isDisabled()))
    await generate.click()
    await page.getByText(/Imagem gerada e aplicada ao cenário/).waitFor({ timeout: 40000 })
    assert.equal(generationCalls.length, 1, 'uma confirmação, uma chamada')
    await shotOf(imageDialog(), '03-gerar-imagem-depois-1366')
  })

  await check('6. a imagem está no cenário (API) e a geometria, as presenças e as casas ficaram iguais', async () => {
    const scenarios = (await api(`/campaigns/${campaignId}/tabletop/scenarios`)).data.scenarios
    const created = scenarios.find((s) => s.name === 'Aposentos de Liander')
    assert.ok(created?.art, 'o cenário não recebeu a imagem')
    const after = (await api(`/campaigns/${campaignId}/tabletop`)).data
    assert.equal(after.map?.cols, geometryBefore.map?.cols, 'colunas mudaram')
    assert.equal(after.map?.rows, geometryBefore.map?.rows, 'linhas mudaram')
    const key = (tokens) => JSON.stringify(tokens.map((t) => [t.name, t.x, t.y]).sort())
    assert.equal(key(after.tokens), key(geometryBefore.tokens), 'as presenças mudaram com a imagem')
    assert.equal(after.cells?.length, geometryBefore.cells?.length, 'as células mudaram')
  })

  await check('7. o mapa mostra a imagem como camada visual (modo simples), com a grade por cima', async () => {
    if ((await imageDialog().count()) > 0) await imageDialog().getByRole('button', { name: 'Fechar', exact: true }).click()
    if ((await page.getByRole('region', { name: /^Janela: Tabletop/ }).count()) === 0) await page.getByRole('button', { name: 'Tabletop', exact: true }).click()
    await page.getByRole('region', { name: /^Janela: Tabletop/ }).waitFor({ timeout: 30000 })
    await page.locator('svg.tabletop-svg image.tt-art').first().waitFor({ timeout: 20000 })
    assert.ok((await page.locator('svg.tabletop-svg image.tt-art').count()) >= 1, 'a imagem não aparece no mapa')
    // A grade do piso continua por cima da imagem (ela é só uma camada visual; a grade é a autoridade da geometria).
    assert.ok((await page.locator('svg.tabletop-svg polygon.tt-cell').count()) > 0, 'a grade sumiu com a imagem')
    await shot('04-mapa-com-imagem-1366')
  })

  await check('8. nenhuma chamada externa de imagem: provedor simulado e registro do servidor confirmam; banco real intacto', async () => {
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
  console.log(`\nE2E da etapa 4: ${passed}/${results.length} verificações passaram.`)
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
