// E2E das NPC Cards (COMANDO 074), com Playwright e o Microsoft Edge instalado.
// Isolamento obrigatório: dois bancos temporários em %TEMP% (um na 0007, com o recurso; outro na 0006, o estado real de hoje,
// para provar o estado indisponível). Backends e frontends em portas próprias. O SQLite real (D:\RealmTabletop) nunca é
// aberto: só o hash do arquivo é lido, para provar que não mudou. Nenhuma chamada à API Gemini e nenhuma credencial é usada.
// Executar, dentro de frontend/: npm run test:e2e:npc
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

const PORTS = { backend: 3104, front: 5276, pendingBackend: 3105, pendingFront: 5277 }
const URLS = {
  backend: `http://127.0.0.1:${PORTS.backend}`,
  front: `http://127.0.0.1:${PORTS.front}`,
  pendingBackend: `http://127.0.0.1:${PORTS.pendingBackend}`,
  pendingFront: `http://127.0.0.1:${PORTS.pendingFront}`,
}

const root = mkdtempSync(join(tmpdir(), 'realm-npc-e2e-'))
const mainData = join(root, 'main-data')
const mainAppData = join(root, 'main-appdata')
const pendingData = join(root, 'pending-data')
const pendingAppData = join(root, 'pending-appdata')
// Capturas ficam fora da pasta temporária que é apagada ao final (como nos outros E2E).
const EVIDENCE = join(tmpdir(), 'realm-npc-e2e-evidence')
mkdirSync(EVIDENCE, { recursive: true })

const children = []
const results = []
const pageErrors = []
let browser
let page
let pendingPage
// Estado do banco real, somente por bytes (ver realDbGuard.mjs). Nenhum hash fixo de versão.
const registry = readMigrationRegistry(backendDir)
const LATEST_VERSION = registry[registry.length - 1].version
let initialRealState = null
function currentRealState() {
  return readRealDbState(REAL_DB, process.env.APPDATA ?? '', registry)
}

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

async function apiAt(base, path, init) {
  const response = await fetch(`${base}${path}`, init)
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) : null }
}

const api = (path, init) => apiAt(URLS.backend, path, init)
const jsonInit = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

async function campaignIdByName(name) {
  const reply = await api('/campaigns')
  assert.equal(reply.status, 200, `listagem de campanhas falhou: ${reply.status}`)
  const found = reply.body.campaigns.find((c) => c.name === name)
  assert.ok(found, `campanha "${name}" não está gravada`)
  return found.id
}

async function cardsOf(campaignId) {
  const reply = await api(`/campaigns/${campaignId}/npc-cards`)
  assert.equal(reply.status, 200, `listagem de fichas falhou: ${reply.status}`)
  return reply.body.cards
}

// Devolve a ficha completa (com os campos de texto): a listagem traz só o resumo.
async function cardNamed(campaignId, name) {
  const found = (await cardsOf(campaignId)).find((card) => card.name === name)
  assert.ok(found, `ficha "${name}" não está gravada na campanha`)
  return fullCard(campaignId, found.id)
}

async function fullCard(campaignId, cardId) {
  const reply = await api(`/campaigns/${campaignId}/npc-cards/${cardId}`)
  assert.equal(reply.status, 200, `consulta da ficha falhou: ${reply.status}`)
  return reply.body.card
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
      const alerts = await page
        .evaluate(() => [...document.querySelectorAll('[role=alert]')].map((el) => (el.textContent ?? '').trim().slice(0, 160)))
        .catch(() => [])
      console.log(`    pagina: ${page.url()} | alertas: ${JSON.stringify(alerts)}`)
    }
    throw error
  }
}

function escapeRe(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// ----- ambiente isolado -----

function seed(dataRoot, appData, maxVersion) {
  assertInsideTemp(dataRoot, 'pasta de dados')
  assertInsideTemp(appData, 'APPDATA de teste')
  const args = ['--import', 'tsx', join(frontendDir, 'e2e', 'seed-db.ts'), dataRoot, appData]
  if (maxVersion) args.push(String(maxVersion))
  const result = spawnSync(process.execPath, args, { cwd: backendDir, stdio: 'inherit' })
  assert.equal(result.status, 0, 'semeadura do banco temporário falhou')
}

function startBackend(port, appData, logFile) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    cwd: backendDir,
    env: { ...process.env, APPDATA: appData, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (d) => appendFileSync(logFile, d))
  child.stderr.on('data', (d) => appendFileSync(logFile, d))
  children.push(child)
  return child
}

function startFront(port, backendPort, logFile) {
  const child = spawn('npm.cmd', ['run', 'dev'], {
    cwd: frontendDir,
    env: { ...process.env, REALM_BACKEND_URL: `http://127.0.0.1:${backendPort}`, REALM_FRONTEND_PORT: String(port) },
    shell: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (d) => appendFileSync(logFile, d))
  child.stderr.on('data', (d) => appendFileSync(logFile, d))
  children.push(child)
  return child
}

// Confere que a configuração gravada aponta para a pasta temporária, nunca para D:\RealmTabletop.
function assertConfigPointsToTemp(appData) {
  const config = JSON.parse(readFileSync(join(appData, 'RealmTabletop', 'config.json'), 'utf8'))
  assertInsideTemp(config.dataRoot, 'dataRoot da configuração')
  assert.ok(!String(config.dataRoot).toLowerCase().startsWith('d:\\realmtabletop'), 'configuração aponta para o banco real')
  return config.dataRoot
}

// ----- ações de interface -----

const notesButton = () => page.getByRole('button', { name: 'Notas da campanha', exact: true })
const notesHeading = () => page.getByRole('heading', { name: 'Notas da campanha', exact: true })
const panelHeading = () => page.getByRole('heading', { name: 'NPC Cards', exact: true })
const alertDialog = () => page.getByRole('alertdialog')
const rowOf = (name) => page.getByRole('button', { name: new RegExp(`^${escapeRe(name)}\\.`) })
const articleOf = (name) => page.getByRole('article', { name: `Ficha de ${name}`, exact: true })
const saveButton = () => page.getByRole('button', { name: 'Salvar alterações', exact: true })
const hexInput = () => page.getByLabel('Cor em hexadecimal', { exact: true })

async function openCampaign(name) {
  // COMANDO 078: em tela estreita a barra lateral começa recolhida (gaveta); abre antes de escolher.
  const toggle = page.locator('.sidebar-toggle')
  if ((await toggle.count()) > 0 && (await toggle.first().getAttribute('aria-expanded')) === 'false') await toggle.first().click()
  await page.locator('.campaign-item', { hasText: name }).first().click()
}

async function openNpcTab() {
  if (!(await notesHeading().isVisible())) await notesButton().click()
  await page.getByRole('tab', { name: 'NPC Cards', exact: true }).click()
  await panelHeading().waitFor()
}

async function closeNotes() {
  await page.getByRole('button', { name: 'Fechar notas da campanha', exact: true }).click()
  await notesHeading().waitFor({ state: 'hidden' })
}

async function createCardByUi(name, { role = '', hex = null } = {}) {
  await page.getByRole('button', { name: 'Nova ficha', exact: true }).click()
  await page.getByLabel('Nome', { exact: true }).fill(name)
  if (hex) await hexInput().fill(hex)
  if (role) await page.getByLabel('Papel na história (opcional)', { exact: true }).fill(role)
  await page.getByRole('button', { name: 'Criar ficha', exact: true }).click()
  await rowOf(name).waitFor()
}

async function shot(name, { fullPage = false } = {}) {
  await page.screenshot({ path: join(EVIDENCE, `${name}.png`), fullPage })
}

// Pastas e configuração antes de qualquer ação.
console.log(`Pasta temporária do E2E de NPC Cards: ${root}`)
assertInsideTemp(root, 'pasta raiz do E2E')
assert.ok(existsSync(EDGE), `Microsoft Edge não encontrado em ${EDGE}`)
initialRealState = currentRealState()
console.log(`Estado do banco real antes do E2E: ${describeRealDb(initialRealState)}`)
assertRealDbBaseline(initialRealState, LATEST_VERSION)

seed(mainData, mainAppData)
seed(pendingData, pendingAppData, 6)
const mainDataRoot = assertConfigPointsToTemp(mainAppData)
const pendingDataRoot = assertConfigPointsToTemp(pendingAppData)
console.log(`Configuração principal (0007) aponta para: ${mainDataRoot}`)
console.log(`Configuração de estado real (0006) aponta para: ${pendingDataRoot}`)

startBackend(PORTS.backend, mainAppData, join(root, 'backend.log'))
startBackend(PORTS.pendingBackend, pendingAppData, join(root, 'backend-pending.log'))
startFront(PORTS.front, PORTS.backend, join(root, 'vite.log'))
startFront(PORTS.pendingFront, PORTS.pendingBackend, join(root, 'vite-pending.log'))

const overall = setTimeout(() => {
  console.error('Tempo máximo do E2E de NPC Cards excedido.')
  process.exit(2)
}, 25 * 60 * 1000)

let failed = false
try {
  await waitUrl(`${URLS.backend}/campaigns`, 'backend principal')
  await waitUrl(`${URLS.pendingBackend}/campaigns`, 'backend 0006')
  await waitUrl(`${URLS.front}/api/campaigns`, 'frontend principal (proxy)')
  await waitUrl(`${URLS.pendingFront}/api/campaigns`, 'frontend 0006 (proxy)')

  browser = await chromium.launch({ executablePath: EDGE, headless: true })
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'pt-BR' })
  page = await context.newPage()
  page.on('pageerror', (error) => pageErrors.push(String(error?.message ?? error)))

  console.log('Fluxo de NPC Cards:')

  await check('1. ambiente isolado: configuração no Temp e banco real sem alteração', async () => {
    assert.ok(mainDataRoot.toLowerCase().includes('\\temp\\'), 'dados principais fora do Temp')
    assert.ok(pendingDataRoot.toLowerCase().includes('\\temp\\'), 'dados do estado real fora do Temp')
    if (initialRealState.exists) assertRealDbUnchanged(initialRealState, currentRealState())
  })

  await check('2. campanha de teste criada pela interface e aberta', async () => {
    await page.goto(URLS.front)
    await page.locator('.campaign-item, .narrative-empty').first().waitFor()
    await page.getByRole('button', { name: /Nova campanha/ }).click()
    await page.getByLabel('Nome da campanha').fill('Campanha NPC A')
    await page.getByRole('button', { name: 'Criar campanha' }).click()
    await page.locator('.campaign-item', { hasText: 'Campanha NPC A' }).waitFor()
    await openCampaign('Campanha NPC A')
  })

  await check('3. aba NPC Cards: estado vazio claro e botão Nova ficha disponível', async () => {
    await openNpcTab()
    await page.getByText('Nenhuma ficha ainda', { exact: false }).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Nova ficha', exact: true }).isDisabled(), false)
    await shot('01-estado-vazio')
  })

  let mainCampaignId
  await check('4. criar NPC pela interface: nome, cor digitada em hexadecimal e papel na história', async () => {
    await createCardByUi('Capitã Mira', { role: 'Guarda do porto', hex: '#56ccf2' })
    mainCampaignId = await campaignIdByName('Campanha NPC A')
    const card = await cardNamed(mainCampaignId, 'Capitã Mira')
    assert.equal(card.color, '#56CCF2', 'a cor digitada em minúsculas é gravada em #RRGGBB')
    assert.equal(card.role, 'Guarda do porto')
    assert.equal(card.version, 1)
    assert.equal(card.enabled, true)
  })

  await check('5. visualizar a ficha: seções organizadas, cor e prévia da fala', async () => {
    await rowOf('Capitã Mira').click()
    const article = articleOf('Capitã Mira')
    await article.waitFor()
    assert.ok((await article.textContent())?.includes('Guarda do porto'), 'papel na história não aparece na ficha')
    assert.ok((await article.textContent())?.includes('#56CCF2'), 'a cor não aparece na ficha')
    await page.getByRole('region', { name: 'Prévia da cor na narração' }).waitFor()
    await shot('02-ficha-visualizacao')
  })

  await check('6. editar: escolher cor pela paleta e preencher aparência, personalidade, relações e notas; salvar', async () => {
    await page.getByRole('button', { name: 'Editar ficha', exact: true }).click()
    await shot('03a-editor-cor-topo')
    await page.getByRole('button', { name: 'Usar a cor #F28B82', exact: true }).click()
    await page.getByLabel('Aparência', { exact: true }).fill('Cicatriz no queixo e capa verde')
    await page.getByLabel('Personalidade', { exact: true }).fill('Desconfiada, mas leal')
    await page.getByLabel('Relações', { exact: true }).fill('Deve um favor ao tabernário')
    await page.getByLabel('Notas livres', { exact: true }).fill('Conhece a passagem secreta sob o porto.')
    await shot('03-editor-com-cor')
    await saveButton().click()
    await page.getByText(/Alterações salvas\. Versão 2\./).waitFor()
    const card = await cardNamed(mainCampaignId, 'Capitã Mira')
    assert.equal(card.color, '#F28B82')
    assert.equal(card.personality, 'Desconfiada, mas leal')
    assert.equal(card.version, 2)
  })

  await check('7. recarregar a aplicação: a ficha, a cor e os campos continuam salvos', async () => {
    await page.reload()
    await page.locator('.campaign-item, .narrative-empty').first().waitFor()
    await openCampaign('Campanha NPC A')
    await openNpcTab()
    await rowOf('Capitã Mira').click()
    const article = articleOf('Capitã Mira')
    await article.waitFor()
    const text = (await article.textContent()) ?? ''
    assert.ok(text.includes('Desconfiada, mas leal'), 'personalidade não persistiu após recarregar')
    assert.ok(text.includes('#F28B82'), 'cor não persistiu após recarregar')
  })

  await check('8. proteção de alterações não salvas: trocar de ficha pede confirmação; continuar editando mantém o texto', async () => {
    await createCardByUi('Torin')
    await rowOf('Capitã Mira').click()
    await page.getByRole('button', { name: 'Editar ficha', exact: true }).click()
    await page.getByLabel('Personalidade', { exact: true }).fill('Alterada sem salvar')
    await rowOf('Torin').click()
    await alertDialog().waitFor()
    await shot('04-alteracoes-nao-salvas')
    await alertDialog().getByRole('button', { name: 'Continuar editando', exact: true }).click()
    assert.equal(await page.getByLabel('Personalidade', { exact: true }).inputValue(), 'Alterada sem salvar')
    await rowOf('Torin').click()
    await alertDialog().getByRole('button', { name: 'Descartar alterações', exact: true }).click()
    await articleOf('Torin').waitFor()
    const mira = await cardNamed(mainCampaignId, 'Capitã Mira')
    assert.equal(mira.personality, 'Desconfiada, mas leal', 'o descarte não pode gravar nada')
  })

  await check('9. conflito de versão: alteração de outra operação gera 409 com o texto preservado e opção de recarregar', async () => {
    await rowOf('Capitã Mira').click()
    await page.getByRole('button', { name: 'Editar ficha', exact: true }).click()
    await page.getByLabel('Relações', { exact: true }).fill('Texto digitado que não pode sumir')
    // Outra operação (por exemplo, outra aba) altera a ficha antes deste salvamento.
    const current = await cardNamed(mainCampaignId, 'Capitã Mira')
    const other = await api(`/campaigns/${mainCampaignId}/npc-cards/${current.id}`, jsonInit('PATCH', { expectedVersion: current.version, role: 'Alterado pela outra aba' }))
    assert.equal(other.status, 200, 'a alteração concorrente precisa ser aceita pelo servidor')
    await saveButton().click()
    await page.getByRole('alert').filter({ hasText: 'alterada em outra operação' }).waitFor()
    await shot('05-conflito-versao')
    assert.equal(await page.getByLabel('Relações', { exact: true }).inputValue(), 'Texto digitado que não pode sumir', 'o texto digitado foi perdido')
    await page.getByRole('button', { name: 'Recarregar versão atual', exact: true }).click()
    await alertDialog().getByRole('button', { name: 'Descartar alterações', exact: true }).click()
    await page.getByText('Alterado pela outra aba').waitFor()
  })

  let otherCampaignId
  let otherCardId
  await check('10. isolamento entre campanhas: a campanha B tem a própria ficha e não vaza para a A', async () => {
    await closeNotes()
    await page.getByRole('button', { name: /Nova campanha/ }).click()
    await page.getByLabel('Nome da campanha').fill('Campanha NPC B')
    await page.getByRole('button', { name: 'Criar campanha' }).click()
    await page.locator('.campaign-item', { hasText: 'Campanha NPC B' }).waitFor()
    otherCampaignId = await campaignIdByName('Campanha NPC B')
    const created = await api(`/campaigns/${otherCampaignId}/npc-cards`, jsonInit('POST', { name: 'Da B', color: null, description: '', role: '', appearance: '', personality: '', relations: '', notes: '', tags: [], enabled: true }))
    assert.equal(created.status, 201)
    otherCardId = created.body.card.id
    await openCampaign('Campanha NPC A')
    await openNpcTab()
    await rowOf('Capitã Mira').waitFor()
    assert.equal(await rowOf('Da B').count(), 0, 'a ficha da campanha B apareceu na campanha A')
    const crossRead = await api(`/campaigns/${mainCampaignId}/npc-cards/${otherCardId}`)
    assert.equal(crossRead.status, 404, 'a API entregou a ficha de outra campanha')
    const crossWrite = await api(`/campaigns/${mainCampaignId}/npc-cards/${otherCardId}`, jsonInit('PATCH', { expectedVersion: 1, role: 'X' }))
    assert.equal(crossWrite.status, 404, 'a API alterou a ficha de outra campanha')
  })

  await check('11. arquivar e recuperar: a versão não muda e a ficha volta ao conjunto', async () => {
    const before = await cardNamed(mainCampaignId, 'Torin')
    await rowOf('Torin').click()
    await page.getByRole('button', { name: 'Editar ficha', exact: true }).click()
    await page.getByRole('button', { name: 'Arquivar ficha', exact: true }).click()
    await page.getByRole('button', { name: 'Sim, arquivar', exact: true }).click()
    await page.getByRole('button', { name: 'Recuperar ficha', exact: true }).waitFor()
    const archived = await cardNamed(mainCampaignId, 'Torin')
    assert.ok(archived.archived, 'a ficha não ficou arquivada')
    assert.equal(archived.version, before.version, 'arquivar não pode criar versão')
    await page.getByRole('button', { name: 'Recuperar ficha', exact: true }).click()
    await page.getByText('Ativa', { exact: true }).first().waitFor()
    const back = await cardNamed(mainCampaignId, 'Torin')
    assert.equal(back.archived, false)
    assert.equal(back.version, before.version)
    // Volta à visualização, como faria o usuário ao terminar de editar.
    await page.getByRole('button', { name: 'Concluir edição', exact: true }).click()
    await page.getByRole('button', { name: 'Editar ficha', exact: true }).waitFor()
  })

  await check('12. exclusão definitiva: nome errado não libera; cancelar não apaga; nome exato apaga', async () => {
    await rowOf('Torin').click()
    await page.getByRole('button', { name: 'Editar ficha', exact: true }).click()
    await page.getByRole('button', { name: 'Arquivar ficha', exact: true }).click()
    await page.getByRole('button', { name: 'Sim, arquivar', exact: true }).click()
    await page.getByRole('button', { name: 'Excluir definitivamente…', exact: true }).click()
    const confirm = page.getByRole('button', { name: 'Excluir definitivamente', exact: true })
    await page.getByLabel('Nome da ficha', { exact: true }).fill('torin')
    assert.equal(await confirm.isDisabled(), true, 'nome com outra caixa liberou a exclusão')
    await page.getByRole('button', { name: 'Cancelar', exact: true }).click()
    assert.ok(await cardNamed(mainCampaignId, 'Torin'), 'cancelar não pode apagar a ficha')
    await page.getByRole('button', { name: 'Excluir definitivamente…', exact: true }).click()
    await page.getByLabel('Nome da ficha', { exact: true }).fill('Torin')
    await confirm.scrollIntoViewIfNeeded()
    await shot('06-exclusao-confirmacao')
    await confirm.click()
    await rowOf('Torin').waitFor({ state: 'detached' })
    assert.equal((await cardsOf(mainCampaignId)).some((card) => card.name === 'Torin'), false, 'a ficha excluída ainda existe')
  })

  await check('13. exclusão da campanha com fichas: aviso com a quantidade, cancelar não apaga, confirmação apaga só a campanha B', async () => {
    await closeNotes()
    await page.getByRole('button', { name: 'Excluir campanha Campanha NPC B', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Excluir campanha' })
    await dialog.waitFor()
    assert.match((await dialog.getByTestId('npc-cards-warning').textContent()) ?? '', /Esta campanha tem 1 NPC Card/)
    await shot('07-exclusao-campanha-com-fichas')
    await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click()
    await page.locator('.campaign-item', { hasText: 'Campanha NPC B' }).waitFor()
    assert.ok(await cardNamed(otherCampaignId, 'Da B'), 'cancelar removeu a ficha da campanha B')
    await page.getByRole('button', { name: 'Excluir campanha Campanha NPC B', exact: true }).click()
    await dialog.getByLabel(/Para confirmar/).fill('Campanha NPC B')
    await dialog.getByRole('button', { name: 'Excluir campanha e 1 NPC Card', exact: true }).click()
    await page.locator('.campaign-item', { hasText: 'Campanha NPC B' }).waitFor({ state: 'detached' })
    assert.equal((await api('/campaigns')).body.campaigns.some((c) => c.id === otherCampaignId), false, 'a campanha B continuou no banco')
    // Campanha removida: a listagem das fichas dela responde 404, pois a campanha não existe mais (as fichas saíram em cascata).
    assert.equal((await api(`/campaigns/${otherCampaignId}/npc-cards`)).status, 404, 'a campanha B ainda responde às fichas')
    assert.ok(await cardNamed(mainCampaignId, 'Capitã Mira'), 'a campanha A foi afetada pela exclusão da B')
  })

  await check('14. estados de erro: falha de conexão com Tentar novamente, cor inválida e nome vazio', async () => {
    await openCampaign('Campanha NPC A')
    const isCards = (url) => url.pathname.endsWith('/npc-cards') && url.search === ''
    await page.route(isCards, (route) => route.abort('failed'))
    await openNpcTab()
    await page.getByText('Não foi possível conectar ao servidor local', { exact: false }).waitFor()
    await page.unroute(isCards)
    await page.getByRole('button', { name: 'Tentar novamente', exact: true }).first().click()
    await rowOf('Capitã Mira').waitFor()
    await page.getByRole('button', { name: 'Nova ficha', exact: true }).click()
    await hexInput().fill('azul')
    await page.getByRole('alert').filter({ hasText: '#RRGGBB' }).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Criar ficha', exact: true }).isDisabled(), true, 'ficha sem nome pode ser criada')
    // Cor válida, porém escura demais para a leitura sobre o fundo: aviso de legibilidade.
    await hexInput().fill('#222222')
    await page.getByText(/Contraste baixo: a fala pode ficar difícil de ler/).waitFor()
    await shot('10-cor-contraste-baixo')
    await page.getByRole('button', { name: 'Cancelar', exact: true }).click()
  })

  await check('15. Character Data, GM Guides e narrativa continuam funcionando', async () => {
    await openNpcTab()
    await page.getByRole('tab', { name: 'GM Guides', exact: true }).click()
    await page.getByRole('heading', { name: 'GM Guides', exact: true }).waitFor()
    await page.getByRole('button', { name: 'Novo guia', exact: true }).click()
    await page.getByLabel('Título', { exact: true }).fill('Guia de teste do E2E')
    await page.getByLabel('Conteúdo integral', { exact: true }).fill('Conteúdo do guia de teste.')
    await page.getByRole('button', { name: 'Criar guia', exact: true }).click()
    await page.locator('.gm-row-title', { hasText: 'Guia de teste do E2E' }).waitFor()
    await page.getByRole('tab', { name: 'Character Data', exact: true }).click()
    // A campanha de teste não tem seções: o painel mostra o estado vazio dele.
    await page.getByRole('heading', { name: 'Nenhuma seção ainda', exact: true }).waitFor()
    await closeNotes()
    await page.getByRole('textbox').first().waitFor()
    assert.equal(pageErrors.length, 0, `erros não tratados na página: ${pageErrors.join(' | ')}`)
  })

  await check('16. estado real (banco 0006): NPC Cards indisponíveis com mensagem clara; GM Guides continuam operando', async () => {
    // Campanha criada no banco 0006 pela API (o teste só precisa de uma campanha para abrir as abas).
    const created = await apiAt(URLS.pendingBackend, '/campaigns', jsonInit('POST', { name: 'Campanha 0006', description: null }))
    assert.equal(created.status, 201, 'não foi possível criar a campanha no banco 0006')
    pendingPage = await context.newPage()
    await pendingPage.goto(URLS.pendingFront)
    await pendingPage.locator('.campaign-item', { hasText: 'Campanha 0006' }).first().waitFor()
    await pendingPage.locator('.campaign-item', { hasText: 'Campanha 0006' }).first().click()
    await pendingPage.getByRole('button', { name: 'Notas da campanha', exact: true }).click()
    await pendingPage.getByRole('tab', { name: 'NPC Cards', exact: true }).click()
    await pendingPage.getByRole('heading', { name: 'NPC Cards indisponíveis neste banco', exact: true }).waitFor()
    assert.equal(await pendingPage.getByRole('button', { name: 'Nova ficha', exact: true }).isDisabled(), true)
    // Captura da página da instância 0006 (a função shot() usa a página principal).
    await pendingPage.screenshot({ path: join(EVIDENCE, '08-estado-real-0006-indisponivel.png') })
    await pendingPage.getByRole('tab', { name: 'GM Guides', exact: true }).click()
    await pendingPage.getByRole('button', { name: 'Novo guia', exact: true }).waitFor()
    assert.equal(await pendingPage.getByRole('button', { name: 'Novo guia', exact: true }).isDisabled(), false, 'os GM Guides deixaram de funcionar na 0006')
    await pendingPage.close()
  })

  await check('17. responsividade em 375 px: sem rolagem horizontal da página e painel em uma coluna', async () => {
    await page.setViewportSize({ width: 375, height: 812 })
    await page.reload()
    // COMANDO 078: em 375 px a lista de campanhas fica na gaveta recolhida; openCampaign a abre.
    await page.locator('.sidebar').first().waitFor()
    await openCampaign('Campanha NPC A')
    await openNpcTab()
    await rowOf('Capitã Mira').waitFor()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    assert.ok(overflow <= 1, `a página rola na horizontal em 375 px (excesso de ${overflow}px)`)
    await shot('09-celular-375')
    await page.setViewportSize({ width: 1366, height: 768 })
  })

  await check('18. banco real intacto ao final e nenhum erro não tratado na aplicação', async () => {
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
  console.log(`\nE2E de NPC Cards: ${passed}/${results.length} verificações passaram.`)
  console.log(`Evidências (capturas): ${EVIDENCE}`)
  if (initialRealState?.exists) console.log(`Estado do banco real depois do E2E: ${describeRealDb(currentRealState())}`)
  // Limpeza: só a pasta temporária criada por este E2E.
  assertInsideTemp(root, 'pasta raiz do E2E')
  try {
    rmSync(root, { recursive: true, force: true })
  } catch {
    console.log(`Pasta temporária mantida para diagnóstico: ${root}`)
  }
  process.exit(failed || results.some((r) => !r.ok) ? 1 : 0)
}
