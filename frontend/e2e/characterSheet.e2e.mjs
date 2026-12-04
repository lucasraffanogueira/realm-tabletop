// E2E da Character Sheet (COMANDO 075), com Playwright e o Microsoft Edge instalado.
// Isolamento obrigatório: bancos temporários em %TEMP% (um na versão atual, com a ficha; outro na 0007, para provar o estado
// indisponível). Backends e frontends em portas próprias. O SQLite real nunca é aberto: só os bytes do arquivo são lidos
// (realDbGuard.mjs), para provar que nada mudou. Nenhuma chamada à API Gemini e nenhuma credencial é usada.
// Executar, dentro de frontend/: npm run test:e2e:sheet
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

const PORTS = { backend: 3106, front: 5278, pendingBackend: 3107, pendingFront: 5279 }
const URLS = {
  backend: `http://127.0.0.1:${PORTS.backend}`,
  front: `http://127.0.0.1:${PORTS.front}`,
  pendingBackend: `http://127.0.0.1:${PORTS.pendingBackend}`,
  pendingFront: `http://127.0.0.1:${PORTS.pendingFront}`,
}

const root = mkdtempSync(join(tmpdir(), 'realm-sheet-e2e-'))
const mainData = join(root, 'main-data')
const mainAppData = join(root, 'main-appdata')
const pendingData = join(root, 'pending-data')
const pendingAppData = join(root, 'pending-appdata')
// Capturas ficam no repositório, em docs/evidencias/COMANDO_075 (evidência de homologação visual).
const EVIDENCE = resolve(frontendDir, '..', 'docs', 'evidencias', 'COMANDO_075')
mkdirSync(EVIDENCE, { recursive: true })

const children = []
const results = []
const pageErrors = []
let browser
let page
let pendingPage
let initialRealState = null

// Banco real: registro de migrações e estado inicial (somente bytes).
const registry = readMigrationRegistry(backendDir)
const LATEST_VERSION = registry[registry.length - 1].version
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

async function campaignIdByName(name, base = URLS.backend) {
  const reply = await apiAt(base, '/campaigns')
  assert.equal(reply.status, 200, `listagem de campanhas falhou: ${reply.status}`)
  const found = reply.body.campaigns.find((c) => c.name === name)
  assert.ok(found, `campanha "${name}" não está gravada`)
  return found.id
}

async function sheetOf(campaignId) {
  const reply = await api(`/campaigns/${campaignId}/character-sheet`)
  assert.equal(reply.status, 200, `leitura da ficha falhou: ${reply.status}`)
  return reply.body.sheet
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
      // Diagnóstico da falha: captura e texto do painel da ficha, para ver o estado real da tela.
      const panelText = await page
        .evaluate(() => (document.querySelector('.sheet-panel')?.textContent ?? '(painel da ficha ausente)').slice(0, 600))
        .catch(() => '(não foi possível ler o painel)')
      console.log(`    painel: ${panelText}`)
      await page.screenshot({ path: join(EVIDENCE, `erro-${results.length + 1}.png`) }).catch(() => undefined)
    }
    throw error
  }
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

function assertConfigPointsToTemp(appData) {
  const config = JSON.parse(readFileSync(join(appData, 'RealmTabletop', 'config.json'), 'utf8'))
  assertInsideTemp(config.dataRoot, 'dataRoot da configuração')
  assert.ok(!String(config.dataRoot).toLowerCase().startsWith('d:\\realmtabletop'), 'configuração aponta para o banco real')
  return config.dataRoot
}

// ----- ações de interface -----

const notesButton = () => page.getByRole('button', { name: 'Notas da campanha', exact: true })
const notesHeading = () => page.getByRole('heading', { name: 'Notas da campanha', exact: true })
const sheetHeading = () => page.getByRole('heading', { name: 'Ficha do protagonista', exact: true })
const alertDialog = () => page.getByRole('alertdialog')
const editButton = () => page.getByRole('button', { name: 'Editar ficha', exact: true })
const saveButton = () => page.getByRole('button', { name: 'Salvar ficha', exact: true })
const cancelButton = () => page.getByRole('button', { name: 'Cancelar alterações', exact: true })

async function openCampaign(name) {
  // COMANDO 078: em tela estreita a barra lateral começa recolhida (gaveta); abre antes de escolher.
  const toggle = page.locator('.sidebar-toggle')
  if ((await toggle.count()) > 0 && (await toggle.first().getAttribute('aria-expanded')) === 'false') await toggle.first().click()
  await page.locator('.campaign-item', { hasText: name }).first().click()
}

async function openSheetTab() {
  if (!(await notesHeading().isVisible())) await notesButton().click()
  await page.getByRole('tab', { name: 'Character Sheet', exact: true }).click()
  await sheetHeading().waitFor()
}

async function closeNotes() {
  await page.getByRole('button', { name: 'Fechar notas da campanha', exact: true }).click()
  await notesHeading().waitFor({ state: 'hidden' })
}

async function addSectionUi(title) {
  await page.getByLabel('Nome da nova seção', { exact: true }).fill(title)
  await page.getByRole('button', { name: 'Adicionar seção', exact: true }).click()
  // A lista de campos de uma seção nova está vazia (altura zero): a espera é por existência no DOM, não por visibilidade.
  await page.locator(`ol[aria-label="Campos de ${title}"]`).waitFor({ state: 'attached' })
}

// Adiciona um campo na seção e preenche nome, tipo e valor pela interface.
async function addFieldUi(sectionTitle, { name, type = 'Texto curto', value = '' }) {
  await page.getByRole('button', { name: `Adicionar campo em ${sectionTitle}`, exact: true }).click()
  const list = page.getByRole('list', { name: `Campos de ${sectionTitle}`, exact: true })
  await list.getByLabel(/^Nome do campo \d+$/).last().fill(name)
  await page.getByLabel(`Tipo de ${name}`, { exact: true }).selectOption({ label: type })
  if (value !== '') {
    const valueControl = page.getByLabel(`Valor de ${name}`, { exact: true })
    if (type === 'Sim/não') await valueControl.selectOption({ label: value })
    else await valueControl.fill(value)
  }
}

async function shot(name, { fullPage = false } = {}) {
  await page.screenshot({ path: join(EVIDENCE, `${name}.png`), fullPage })
}

async function noHorizontalOverflow() {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
}

// Pastas e configuração antes de qualquer ação.
console.log(`Pasta temporária do E2E da Character Sheet: ${root}`)
assertInsideTemp(root, 'pasta raiz do E2E')
assert.ok(existsSync(EDGE), `Microsoft Edge não encontrado em ${EDGE}`)
initialRealState = currentRealState()
console.log(`Estado do banco real antes do E2E: ${describeRealDb(initialRealState)}`)
assertRealDbBaseline(initialRealState, LATEST_VERSION)

seed(mainData, mainAppData)
seed(pendingData, pendingAppData, 7)
const mainDataRoot = assertConfigPointsToTemp(mainAppData)
const pendingDataRoot = assertConfigPointsToTemp(pendingAppData)
console.log(`Configuração principal (versão atual) aponta para: ${mainDataRoot}`)
console.log(`Configuração pendente (0007, sem a Character Sheet) aponta para: ${pendingDataRoot}`)

startBackend(PORTS.backend, mainAppData, join(root, 'backend.log'))
startBackend(PORTS.pendingBackend, pendingAppData, join(root, 'backend-pending.log'))
startFront(PORTS.front, PORTS.backend, join(root, 'vite.log'))
startFront(PORTS.pendingFront, PORTS.pendingBackend, join(root, 'vite-pending.log'))

const overall = setTimeout(() => {
  console.error('Tempo máximo do E2E da Character Sheet excedido.')
  process.exit(2)
}, 30 * 60 * 1000)

let failed = false
try {
  await waitUrl(`${URLS.backend}/campaigns`, 'backend principal')
  await waitUrl(`${URLS.pendingBackend}/campaigns`, 'backend 0007')
  await waitUrl(`${URLS.front}/api/campaigns`, 'frontend principal (proxy)')
  await waitUrl(`${URLS.pendingFront}/api/campaigns`, 'frontend 0007 (proxy)')

  browser = await chromium.launch({ executablePath: EDGE, headless: true })
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'pt-BR' })
  page = await context.newPage()
  page.on('pageerror', (error) => pageErrors.push(String(error?.message ?? error)))

  console.log('Fluxo da Character Sheet:')

  await check('1. ambiente isolado: configuração no Temp e banco real sem alteração até aqui', async () => {
    assert.ok(mainDataRoot.toLowerCase().includes('\\temp\\'), 'dados principais fora do Temp')
    assert.ok(pendingDataRoot.toLowerCase().includes('\\temp\\'), 'dados pendentes fora do Temp')
    if (initialRealState.exists) assertRealDbUnchanged(initialRealState, currentRealState())
  })

  await check('2. campanha de teste criada pela interface e aberta', async () => {
    await page.goto(URLS.front)
    await page.locator('.campaign-item, .narrative-empty').first().waitFor()
    await page.getByRole('button', { name: /Nova campanha/ }).click()
    await page.getByLabel('Nome da campanha').fill('Campanha Ficha A')
    await page.getByRole('button', { name: 'Criar campanha' }).click()
    await page.locator('.campaign-item', { hasText: 'Campanha Ficha A' }).waitFor()
    await openCampaign('Campanha Ficha A')
  })

  await check('3. aba Character Sheet: ficha ainda não criada, com orientação e botão Editar ficha', async () => {
    await openSheetTab()
    await page.getByText('A ficha ainda não foi criada', { exact: false }).waitFor()
    assert.equal(await editButton().isDisabled(), false)
    await shot('01-estado-vazio')
  })

  await check('4. criar a estrutura pela interface: seções e campos com nomes e tipos livres, e salvar (versão 1)', async () => {
    await editButton().click()
    await addSectionUi('Aparência')
    await addSectionUi('Recursos')
    await addFieldUi('Aparência', { name: 'Cor do cabelo', type: 'Texto curto', value: 'Ruivo' })
    await addFieldUi('Recursos', { name: 'Pontos de heroísmo', type: 'Número', value: '12' })
    await addFieldUi('Recursos', { name: 'Ativo?', type: 'Sim/não', value: 'Sim' })
    await addFieldUi('Recursos', { name: 'Histórico', type: 'Texto longo', value: '# Origem\n\n- órfã de guerra' })
    await shot('02-editor-preenchido')
    await saveButton().click()
    await page.getByText('Ficha salva na versão 1.', { exact: true }).waitFor()
    await shot('03-ficha-salva-v1')
  })

  let campaignA
  await check('5. conteúdo gravado exatamente como digitado (nomes, tipos, valores e Markdown literal)', async () => {
    campaignA = await campaignIdByName('Campanha Ficha A')
    const sheet = await sheetOf(campaignA)
    assert.equal(sheet.version, 1)
    assert.deepEqual(
      sheet.sections.map((s) => s.title),
      ['Aparência', 'Recursos'],
    )
    const recursos = sheet.sections[1].fields
    assert.deepEqual(
      recursos.map((f) => [f.label, f.fieldType, f.value]),
      [
        ['Pontos de heroísmo', 'number', '12'],
        ['Ativo?', 'boolean', 'true'],
        ['Histórico', 'longText', '# Origem\n\n- órfã de guerra'],
      ],
    )
    assert.equal(sheet.sections[0].fields[0].label, 'Cor do cabelo')
  })

  await check('6. reordenar seções e campos pela interface e salvar com o teclado (Ctrl+S, versão 2)', async () => {
    await editButton().click()
    await page.getByRole('button', { name: 'Mover Recursos para cima', exact: true }).click()
    await page.getByRole('button', { name: 'Mover Pontos de heroísmo para baixo', exact: true }).click()
    await page.keyboard.press('Control+S')
    await page.getByText('Ficha salva na versão 2.', { exact: true }).waitFor()
    const sheet = await sheetOf(campaignA)
    assert.deepEqual(
      sheet.sections.map((s) => s.title),
      ['Recursos', 'Aparência'],
    )
    assert.deepEqual(
      sheet.sections[0].fields.map((f) => f.label),
      ['Ativo?', 'Pontos de heroísmo', 'Histórico'],
    )
  })

  await check('7. editar um valor mantém os identificadores dos demais itens (versão 3)', async () => {
    const before = await sheetOf(campaignA)
    const idOfHistory = before.sections[0].fields[2].id
    await editButton().click()
    await page.getByLabel('Valor de Pontos de heroísmo', { exact: true }).fill('13')
    await saveButton().click()
    await page.getByText('Ficha salva na versão 3.', { exact: true }).waitFor()
    const after = await sheetOf(campaignA)
    assert.equal(after.sections[0].fields[1].value, '13')
    assert.equal(after.sections[0].fields[2].id, idOfHistory)
  })

  await check('8. cancelar uma alteração sem perder a ficha salva (pede confirmação; nada é gravado)', async () => {
    await editButton().click()
    await page.getByLabel('Título da seção 2', { exact: true }).fill('Rascunho descartável')
    await cancelButton().click()
    await alertDialog().waitFor()
    await alertDialog().getByRole('button', { name: 'Descartar alterações', exact: true }).click()
    await page.getByRole('heading', { name: 'Aparência', exact: true }).waitFor()
    assert.equal((await sheetOf(campaignA)).version, 3, 'cancelar não grava')
  })

  await check('9. alterações não salvas são protegidas ao trocar de aba', async () => {
    await editButton().click()
    await page.getByLabel('Valor de Pontos de heroísmo', { exact: true }).fill('99')
    await page.getByRole('tab', { name: 'NPC Cards', exact: true }).click()
    await alertDialog().getByText(/alterações não salvas na ficha/).waitFor()
    await alertDialog().getByRole('button', { name: 'Continuar editando', exact: true }).click()
    await page.getByRole('button', { name: 'Cancelar alterações', exact: true }).click()
    await alertDialog().getByRole('button', { name: 'Descartar alterações', exact: true }).click()
    await sheetHeading().waitFor()
    assert.equal((await sheetOf(campaignA)).sections[0].fields[1].value, '13', 'a ficha salva continua com 13')
  })

  await check('10. reiniciar a interface: a ficha salva reabre com todos os dados', async () => {
    await page.reload()
    await page.locator('.campaign-item, .narrative-empty').first().waitFor()
    await openCampaign('Campanha Ficha A')
    await openSheetTab()
    await page.getByText('Pontos de heroísmo', { exact: true }).waitFor()
    assert.ok(await page.getByText('13', { exact: true }).first().isVisible())
    assert.ok(await page.getByText('Sim', { exact: true }).first().isVisible())
    await shot('04-ficha-reaberta-apos-recarregar')
  })

  await check('11. conflito de versão: outra janela grava antes, e a interface mostra o aviso sem perder o rascunho', async () => {
    await editButton().click()
    await page.getByLabel('Valor de Pontos de heroísmo', { exact: true }).fill('50')
    const current = await sheetOf(campaignA)
    const otherWindow = {
      expectedVersion: current.version,
      sections: current.sections.map((s) => ({
        id: s.id,
        title: s.title === 'Recursos' ? 'Recursos (outra janela)' : s.title,
        fields: s.fields.map((f) => ({ id: f.id, label: f.label, fieldType: f.fieldType, value: f.value })),
      })),
    }
    const bumped = await api(`/campaigns/${campaignA}/character-sheet`, jsonInit('PUT', otherWindow))
    assert.equal(bumped.status, 200)
    await saveButton().click()
    await page.getByText(/alterada em outra janela \(versão atual 4\)/).waitFor()
    assert.equal(await page.getByLabel('Valor de Pontos de heroísmo', { exact: true }).inputValue(), '50', 'o rascunho continua na tela')
    await page.getByRole('button', { name: 'Recarregar ficha', exact: true }).click()
    await alertDialog().getByRole('button', { name: 'Descartar alterações', exact: true }).click()
    await page.getByRole('heading', { name: 'Recursos (outra janela)', exact: true }).waitFor()
    await shot('05-conflito-resolvido-com-recarga')
  })

  await check('12. histórico: lista as versões e restaura a versão 1 como nova versão (versão 5)', async () => {
    await page.getByRole('button', { name: 'Histórico', exact: true }).click()
    const list = page.getByRole('list', { name: 'Versões salvas', exact: true })
    await list.getByRole('button', { name: /Versão 1/ }).click()
    const detail = page.getByRole('region', { name: 'Conteúdo da versão 1', exact: true })
    await detail.getByRole('heading', { name: 'Aparência', exact: true }).waitFor()
    await detail.getByRole('button', { name: 'Restaurar esta versão', exact: true }).click()
    await detail.getByRole('button', { name: 'Confirmar restauração', exact: true }).click()
    await page.getByText('Versão 1 restaurada. A ficha agora está na versão 5.', { exact: true }).waitFor()
    const restored = await sheetOf(campaignA)
    assert.equal(restored.version, 5)
    assert.deepEqual(
      restored.sections.map((s) => s.title),
      ['Aparência', 'Recursos'],
    )
    assert.equal(restored.sections[1].fields[0].value, '12', 'a versão 1 tinha 12 em pontos de heroísmo')
    await shot('06-historico-restaurado')
  })

  await check('13. texto muito longo cabe na tela (sem rolagem horizontal) e aparece por completo', async () => {
    await editButton().click()
    const long = `${'Parágrafo de teste com palavras longas sem quebra '.repeat(40)}fim`
    await addFieldUi('Aparência', { name: 'Biografia', type: 'Texto longo', value: long })
    await saveButton().click()
    await page.getByText('Ficha salva na versão 6.', { exact: true }).waitFor()
    assert.equal(await noHorizontalOverflow(), 0, 'a página rola na horizontal com texto longo')
    assert.equal((await sheetOf(campaignA)).sections[0].fields.at(-1).value, long)
  })

  await check('14. campanha B isolada: a ficha da campanha A não aparece nela', async () => {
    await closeNotes()
    await page.getByRole('button', { name: /Nova campanha/ }).click()
    await page.getByLabel('Nome da campanha').fill('Campanha Ficha B')
    await page.getByRole('button', { name: 'Criar campanha' }).click()
    await page.locator('.campaign-item', { hasText: 'Campanha Ficha B' }).waitFor()
    await openCampaign('Campanha Ficha B')
    await openSheetTab()
    await page.getByText('A ficha ainda não foi criada', { exact: false }).waitFor()
    assert.equal(await page.getByRole('heading', { name: 'Aparência', exact: true }).count(), 0)
  })

  await check('15. NPC Cards e Character Data continuam funcionando na mesma campanha', async () => {
    await page.getByRole('tab', { name: 'NPC Cards', exact: true }).click()
    await page.getByRole('heading', { name: 'NPC Cards', exact: true }).waitFor()
    await page.getByRole('tab', { name: 'Character Data', exact: true }).click()
    await page.getByRole('tab', { name: 'Character Data', exact: true }).waitFor()
    assert.equal(await page.locator('[role=alert]').count(), 0, 'nenhum aviso de erro nas abas')
  })

  await check('16. prévia da exclusão conta os itens da ficha (a campanha A tem itens)', async () => {
    const id = await campaignIdByName('Campanha Ficha A')
    const preview = await api(`/campaigns/${id}/deletion-preview`)
    assert.equal(preview.status, 200)
    assert.ok(preview.body.characterSheet.sections >= 2, 'seções contadas')
    assert.ok(preview.body.characterSheet.fields >= 4, 'campos contados')
    const emptyId = await campaignIdByName('Campanha Ficha B')
    const emptyPreview = await api(`/campaigns/${emptyId}/deletion-preview`)
    assert.deepEqual(emptyPreview.body.characterSheet, { sections: 0, fields: 0 })
  })

  await check('17. celular (375 px): a aba fica em uma coluna, sem rolagem horizontal', async () => {
    await closeNotes()
    await openCampaign('Campanha Ficha A')
    await page.setViewportSize({ width: 375, height: 812 })
    await openSheetTab()
    await page.waitForTimeout(300)
    assert.equal(await noHorizontalOverflow(), 0, 'a página rola na horizontal em 375 px')
    await shot('07-celular-375')
    await page.setViewportSize({ width: 1366, height: 768 })
  })

  await check('18. banco real intacto ao final e nenhum erro não tratado na aplicação', async () => {
    if (initialRealState.exists) assertRealDbUnchanged(initialRealState, currentRealState())
    assert.equal(pageErrors.length, 0, `erros não tratados na página: ${pageErrors.join(' | ')}`)
  })

  await check('19. versão 0007 (sem a migração 0008): a aba mostra o estado indisponível e nada é criado', async () => {
    const created = await apiAt(URLS.pendingBackend, '/campaigns', jsonInit('POST', { name: 'Campanha 0007', description: null }))
    assert.equal(created.status, 201, `criação na versão 0007 falhou: ${created.status}`)
    const pendingCampaignId = await campaignIdByName('Campanha 0007', URLS.pendingBackend)
    const pendingContext = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'pt-BR' })
    pendingPage = await pendingContext.newPage()
    await pendingPage.goto(URLS.pendingFront)
    await pendingPage.locator('.campaign-item', { hasText: 'Campanha 0007' }).first().click()
    await pendingPage.getByRole('button', { name: 'Notas da campanha', exact: true }).click()
    await pendingPage.getByRole('tab', { name: 'Character Sheet', exact: true }).click()
    await pendingPage.getByText(/migração 0008 pendente/).waitFor()
    assert.equal(await pendingPage.getByRole('button', { name: 'Editar ficha', exact: true }).count(), 0)
    const sheet = await apiAt(URLS.pendingBackend, `/campaigns/${pendingCampaignId}/character-sheet`)
    assert.equal(sheet.status, 503)
    assert.equal(sheet.body.code, 'character_sheet_migration_pending')
    await pendingPage.screenshot({ path: join(EVIDENCE, '08-estado-indisponivel-0007.png') })
    await pendingContext.close()
  })
} catch (error) {
  failed = true
  console.error(error)
} finally {
  clearTimeout(overall)
  if (browser) await browser.close().catch(() => undefined)
  for (const child of children) stopTree(child)
  const passed = results.filter((r) => r.ok).length
  console.log(`\nE2E da Character Sheet: ${passed}/${results.length} verificações passaram.`)
  console.log(`Evidências (capturas): ${EVIDENCE}`)
  if (initialRealState?.exists) {
    const finalState = currentRealState()
    console.log(`Estado do banco real depois do E2E: ${describeRealDb(finalState)}`)
    if (finalState.sha256 !== initialRealState.sha256 || finalState.bytes !== initialRealState.bytes) {
      console.error('ERRO: o banco real mudou durante o E2E.')
      failed = true
    }
  }
  // Limpeza: só a pasta temporária criada por este E2E.
  assertInsideTemp(root, 'pasta raiz do E2E')
  try {
    rmSync(root, { recursive: true, force: true })
  } catch {
    console.log(`Não foi possível apagar a pasta temporária agora: ${root}`)
  }
  if (!failed && results.length > 0 && results.every((r) => r.ok)) {
    console.log('Resultado: aprovado.')
    process.exit(0)
  }
  console.log('Resultado: reprovado.')
  process.exit(1)
}
