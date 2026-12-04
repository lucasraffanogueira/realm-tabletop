// E2E COMPLETO dos GM Guides (COMANDO 073-F), com Playwright e o Microsoft Edge instalado.
// Isolamento obrigatório: dois bancos temporários criados em %TEMP% (um na 0006, outro na 0005 para testar a migração
// pendente). Backends e frontends em portas próprias. O SQLite real (D:\RealmTabletop) nunca é aberto: só é lido o
// hash do arquivo, para provar que não mudou. Nenhuma chamada à API Gemini e nenhuma credencial é usada.
// Executar, dentro de frontend/: npm run test:e2e:gm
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
// Estado esperado do banco real antes do E2E: versão 0006 (migração ativada no COMANDO 073-M, SHA-256 registrado no handoff).
const TEMP_ROOT = resolve(tmpdir()).toLowerCase()

const PORTS = { backend: 3102, front: 5274, pendingBackend: 3103, pendingFront: 5275 }
const URLS = {
  backend: `http://127.0.0.1:${PORTS.backend}`,
  front: `http://127.0.0.1:${PORTS.front}`,
  pendingBackend: `http://127.0.0.1:${PORTS.pendingBackend}`,
  pendingFront: `http://127.0.0.1:${PORTS.pendingFront}`,
}

const root = mkdtempSync(join(tmpdir(), 'realm-gm-e2e-'))
const mainData = join(root, 'main-data')
const mainAppData = join(root, 'main-appdata')
const pendingData = join(root, 'pending-data')
const pendingAppData = join(root, 'pending-appdata')
// Capturas ficam em pasta própria, fora da pasta temporária que é apagada ao final (como no E2E de narrativa).
const EVIDENCE = join(tmpdir(), 'realm-gm-e2e-evidence')
mkdirSync(EVIDENCE, { recursive: true })

const children = []
const results = []
const pageErrors = []
let browser
let page
let pendingPage
let backendMain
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

async function guidesOf(campaignId) {
  const reply = await api(`/campaigns/${campaignId}/gm-guides`)
  assert.equal(reply.status, 200, `listagem de guias falhou: ${reply.status}`)
  return reply.body.guides
}

async function guideOf(campaignId, guideId) {
  const reply = await api(`/campaigns/${campaignId}/gm-guides/${guideId}`)
  assert.equal(reply.status, 200, `consulta de guia falhou: ${reply.status}`)
  return reply.body.guide
}

async function titledGuide(campaignId, title) {
  const found = (await guidesOf(campaignId)).find((g) => g.title === title)
  assert.ok(found, `guia "${title}" não está gravado na campanha`)
  return found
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
const titleInput = () => page.getByLabel('Título', { exact: true })
const bodyArea = () => page.getByLabel('Conteúdo integral do guia', { exact: true })
const saveButton = () => page.getByRole('button', { name: 'Salvar alterações', exact: true })
const alertDialog = () => page.getByRole('alertdialog')
const rowOf = (title) => page.getByRole('button', { name: new RegExp(`^${escapeRe(title)}\\.`) })
const rowTitles = () => page.locator('.gm-row-title').allTextContents()

async function openCampaign(name) {
  // COMANDO 078: em tela estreita a barra lateral começa recolhida (gaveta); abre antes de escolher.
  const toggle = page.locator('.sidebar-toggle')
  if ((await toggle.count()) > 0 && (await toggle.first().getAttribute('aria-expanded')) === 'false') await toggle.first().click()
  await page.locator('.campaign-item', { hasText: name }).first().click()
}

async function openGuidesTab() {
  if (!(await notesHeading().isVisible())) await notesButton().click()
  await page.getByRole('tab', { name: 'GM Guides', exact: true }).click()
  await page.getByRole('heading', { name: 'GM Guides', exact: true }).waitFor()
}

async function closeNotes() {
  await page.getByRole('button', { name: 'Fechar notas da campanha', exact: true }).click()
  await notesHeading().waitFor({ state: 'hidden' })
}

async function createGuideByUi(title, content) {
  await page.getByRole('button', { name: 'Novo guia', exact: true }).click()
  await page.getByLabel('Título', { exact: true }).fill(title)
  await page.getByLabel('Conteúdo integral', { exact: true }).fill(content)
  await page.getByRole('button', { name: 'Criar guia', exact: true }).click()
  await bodyArea().waitFor()
}

async function importFiles(files) {
  await page.locator('input[type="file"][accept*=".txt"]').setInputFiles(files)
}

async function shot(name) {
  await page.screenshot({ path: join(EVIDENCE, `${name}.png`), fullPage: false })
}

const MD_TEXT = '# Regras da magia\n\nMagia **custa** vida. Ação com acentos ç ã e 🌙.\n\n- Limite diário\n- Consequências visíveis'
const MD_EDIT = `${MD_TEXT}\n\n- Exceção: magia de cura.`
// Tabulação, espaços repetidos, aspas, acentos, emoji e CRLF: tudo deve chegar ao banco sem alteração.
const CENARIO_TEXT = 'Capítulo 1\r\n\r\n\tA torre  "silenciosa" çãõ 🌙\r\nFim.'
const CENARIO_BUFFER = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(CENARIO_TEXT, 'utf8')])
const MD_FILE = Buffer.from('# Mundo\n\nO sol **nunca** se põe.\n', 'utf8')
// Conteúdo hostil misturado a Markdown: script, imagem externa com evento e link javascript:. Nada disso pode executar ou aparecer.
const PREVIEW_TEXT = '**Forte** e <script>window.__gm_e2e_pwned = true</script><img src="https://exemplo.invalido/x.png" onerror="window.__gm_e2e_pwned = true"> <a href="javascript:alert(1)">link falso</a> fim do preview'

// Pastas e configuração antes de qualquer ação.
console.log(`Pasta temporária do E2E de GM Guides: ${root}`)
assertInsideTemp(root, 'pasta raiz do E2E')
assert.ok(existsSync(EDGE), `Microsoft Edge não encontrado em ${EDGE}`)
initialRealState = currentRealState()
console.log(`Estado do banco real antes do E2E: ${describeRealDb(initialRealState)}`)
assertRealDbBaseline(initialRealState, LATEST_VERSION)

seed(mainData, mainAppData)
seed(pendingData, pendingAppData, 5)
const mainDataRoot = assertConfigPointsToTemp(mainAppData)
const pendingDataRoot = assertConfigPointsToTemp(pendingAppData)
assert.notEqual(resolve(mainDataRoot).toLowerCase(), resolve(REAL_DB).toLowerCase())
console.log(`Configuração principal aponta para: ${mainDataRoot}`)
console.log(`Configuração pendente (0005) aponta para: ${pendingDataRoot}`)

backendMain = startBackend(PORTS.backend, mainAppData, join(root, 'backend.log'))
startBackend(PORTS.pendingBackend, pendingAppData, join(root, 'backend-pending.log'))
startFront(PORTS.front, PORTS.backend, join(root, 'vite.log'))
startFront(PORTS.pendingFront, PORTS.pendingBackend, join(root, 'vite-pending.log'))

const overall = setTimeout(() => {
  console.error('Tempo máximo do E2E de GM Guides excedido.')
  process.exit(2)
}, 20 * 60 * 1000)

let failed = false
try {
  await waitUrl(`${URLS.backend}/campaigns`, 'backend principal')
  await waitUrl(`${URLS.pendingBackend}/campaigns`, 'backend pendente (0005)')
  await waitUrl(`${URLS.front}/api/campaigns`, 'frontend principal (proxy)')
  await waitUrl(`${URLS.pendingFront}/api/campaigns`, 'frontend pendente (proxy)')

  browser = await chromium.launch({ executablePath: EDGE, headless: true })
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'pt-BR' })
  page = await context.newPage()
  page.on('pageerror', (error) => pageErrors.push(String(error?.message ?? error)))

  let campaignA
  let campaignB
  let regrasId
  let cenarioId
  let previewId
  let pendingCampaignId

  console.log('Fluxo de GM Guides:')

  await check('1. ambiente isolado: configuração no Temp e banco real sem alterações até aqui', async () => {
    assert.ok(mainDataRoot.toLowerCase().includes('\\temp\\'), 'dados principais fora do Temp')
    assert.ok(pendingDataRoot.toLowerCase().includes('\\temp\\'), 'dados pendentes fora do Temp')
    if (initialRealState.exists) assertRealDbUnchanged(initialRealState, currentRealState())
  })

  await check('2. campanha temporária criada pela interface e aberta', async () => {
    await page.goto(URLS.front)
    await page.locator('.campaign-item, .narrative-empty').first().waitFor()
    await page.getByRole('button', { name: /Nova campanha/ }).click()
    await page.getByLabel('Nome da campanha').fill('Campanha GM A')
    await page.getByRole('button', { name: 'Criar campanha' }).click()
    await page.locator('.campaign-item', { hasText: 'Campanha GM A' }).waitFor()
    const listed = (await api('/campaigns')).body.campaigns
    campaignA = listed.find((c) => c.name === 'Campanha GM A').id
    assert.ok(campaignA, 'campanha A não gravada')
    await openCampaign('Campanha GM A')
  })

  await check('3. aba GM Guides vazia explica o estado e permite criar', async () => {
    await openGuidesTab()
    await page.getByText('Nenhum guia ainda.').waitFor()
    assert.equal(await page.getByRole('button', { name: 'Novo guia', exact: true }).isEnabled(), true)
    await shot('01-lista-vazia')
  })

  await check('4. criar guia manual: o texto integral é gravado exatamente como digitado', async () => {
    await createGuideByUi('Regras da magia', MD_TEXT)
    assert.equal(await bodyArea().inputValue(), MD_TEXT)
    const saved = await titledGuide(campaignA, 'Regras da magia')
    regrasId = saved.id
    assert.equal((await guideOf(campaignA, regrasId)).content, MD_TEXT)
  })

  await check('5. editar título e conteúdo e salvar: nova versão confirmada na tela', async () => {
    await titleInput().fill('Regras da magia (revisão 1)')
    await bodyArea().fill(MD_EDIT)
    await saveButton().click()
    await page.getByText('Alterações salvas. Versão 2.').waitFor()
    const guide = await guideOf(campaignA, regrasId)
    assert.equal(guide.version, 2)
    assert.equal(guide.content, MD_EDIT)
    await shot('02-editor-guia-salvo')
  })

  await check('6. persistência: após recarregar a página, título e texto continuam os mesmos', async () => {
    await page.reload()
    await openCampaign('Campanha GM A')
    await openGuidesTab()
    await rowOf('Regras da magia (revisão 1)').click()
    await bodyArea().waitFor()
    assert.equal(await bodyArea().inputValue(), MD_EDIT)
  })

  await check('7. importar .txt com BOM e CRLF: BOM retirado e informado, CRLF preservado', async () => {
    await importFiles([{ name: 'Cenário - Torre.txt', mimeType: 'text/plain', buffer: CENARIO_BUFFER }])
    await page.getByText('Importado como "Cenário - Torre"').waitFor()
    await page.getByText('BOM UTF-8 retirado').waitFor()
    const imported = await titledGuide(campaignA, 'Cenário - Torre')
    cenarioId = imported.id
    const guide = await guideOf(campaignA, cenarioId)
    assert.equal(guide.content, CENARIO_TEXT, 'o texto deve ser gravado sem BOM e com CRLF preservado')
    assert.equal(guide.origin, 'import_txt')
    assert.equal(guide.sourceFileName, 'Cenário - Torre.txt')
  })

  await check('8. importar .md: origem registrada e título sugerido pelo nome do arquivo', async () => {
    await importFiles([{ name: 'regras-do-mundo.md', mimeType: 'text/markdown', buffer: MD_FILE }])
    await page.getByText('Importado como "regras-do-mundo"').waitFor()
    await page.getByText('Importado de .md: regras-do-mundo.md').waitFor()
    const imported = await titledGuide(campaignA, 'regras-do-mundo')
    assert.equal(imported.origin, 'import_md')
  })

  await check('9. arquivos inválidos são recusados com explicação e nada é criado', async () => {
    const before = (await guidesOf(campaignA)).length
    await importFiles([
      { name: 'planilha.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.from('x') },
      { name: 'binario.txt', mimeType: 'text/plain', buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01]) },
      { name: 'ruim.txt', mimeType: 'text/plain', buffer: Buffer.from([0x61, 0xff, 0xfe, 0x62]) },
    ])
    await page.getByText('Formato não aceito').waitFor()
    await page.getByText('parece binário').waitFor()
    await page.getByText('não está em UTF-8 válido').waitFor()
    await shot('03-importacao-erros')
    assert.equal((await guidesOf(campaignA)).length, before, 'arquivo inválido não pode criar guia')
  })

  await check('10. pré-visualização segura: formatação aparece, script não executa e o texto original fica intacto', async () => {
    await createGuideByUi('Preview hostil', PREVIEW_TEXT)
    previewId = (await titledGuide(campaignA, 'Preview hostil')).id
    await page.getByRole('button', { name: 'Pré-visualizar', exact: true }).click()
    const region = page.getByRole('region', { name: 'Pré-visualização do guia' })
    await region.locator('strong', { hasText: 'Forte' }).waitFor()
    assert.equal(await region.locator('script').count(), 0, 'script apareceu na pré-visualização')
    assert.equal(await region.locator('img').count(), 0, 'imagem externa apareceu na pré-visualização')
    assert.equal(await region.locator('a[href^="javascript"]').count(), 0, 'link javascript: apareceu na pré-visualização')
    assert.equal(await page.evaluate(() => window.__gm_e2e_pwned === true), false, 'script executou')
    await shot('04-preview-seguro')
    await page.getByRole('button', { name: 'Editar texto original', exact: true }).click()
    assert.equal(await bodyArea().inputValue(), PREVIEW_TEXT, 'o texto original precisa voltar intacto')
    assert.equal((await guideOf(campaignA, previewId)).content, PREVIEW_TEXT)
  })

  await check('11. prioridade: subir um guia muda a ordem na lista e a ordem persiste após recarregar', async () => {
    assert.deepEqual(await rowTitles(), ['Regras da magia (revisão 1)', 'Cenário - Torre', 'regras-do-mundo', 'Preview hostil'])
    for (let step = 0; step < 3; step += 1) {
      await Promise.all([
        page.waitForResponse((r) => r.url().endsWith('/order') && r.request().method() === 'PUT'),
        page.getByRole('button', { name: 'Subir prioridade de Preview hostil', exact: true }).click(),
      ])
    }
    const expected = ['Preview hostil', 'Regras da magia (revisão 1)', 'Cenário - Torre', 'regras-do-mundo']
    assert.deepEqual(await rowTitles(), expected)
    await page.reload()
    await openCampaign('Campanha GM A')
    await openGuidesTab()
    await page.getByText('Preview hostil').first().waitFor()
    assert.deepEqual(await rowTitles(), expected, 'a ordem precisa persistir')
    const apiOrder = (await guidesOf(campaignA)).map((g) => g.title)
    assert.deepEqual(apiOrder, expected)
    await shot('05-ordenacao-lista')
  })

  await check('12. ativar e desativar: o conjunto ativo muda e respeita a prioridade', async () => {
    // O estado do checkbox só muda depois da confirmação do servidor (controle controlado pelo React):
    // por isso o clique e a espera da resposta acontecem juntos, e só então o estado é verificado.
    const toggle = page.getByRole('checkbox', { name: 'Ativar Cenário - Torre no conjunto', exact: true })
    await Promise.all([page.waitForResponse((r) => r.url().endsWith('/state') && r.request().method() === 'PATCH'), toggle.click()])
    await page.waitForFunction(() => {
      const box = [...document.querySelectorAll('input[type=checkbox]')].find((el) => el.getAttribute('aria-label') === 'Ativar Cenário - Torre no conjunto')
      return box && box.checked === false
    })
    await page.getByRole('button', { name: 'Conjunto ativo (3)', exact: true }).click()
    const region = page.getByRole('region', { name: 'Guias ativos na ordem de prioridade' })
    const items = await region.locator('li').allTextContents()
    assert.equal(items.length, 3)
    assert.ok(items[0].startsWith('Preview hostil'))
    assert.ok(items[1].startsWith('Regras da magia (revisão 1)'))
    assert.ok(items[2].startsWith('regras-do-mundo'))
    assert.ok(!items.some((t) => t.startsWith('Cenário - Torre')), 'guia desativado não entra no conjunto ativo')
    assert.equal((await guideOf(campaignA, cenarioId)).enabled, false)
    await shot('06-conjunto-ativo')
    await page.getByRole('button', { name: 'Conjunto ativo (3)', exact: true }).click()
    await Promise.all([page.waitForResponse((r) => r.url().endsWith('/state') && r.request().method() === 'PATCH'), page.getByRole('checkbox', { name: 'Ativar Cenário - Torre no conjunto', exact: true }).click()])
    await page.waitForFunction(() => {
      const box = [...document.querySelectorAll('input[type=checkbox]')].find((el) => el.getAttribute('aria-label') === 'Ativar Cenário - Torre no conjunto')
      return box && box.checked === true
    })
    await page.getByRole('button', { name: 'Conjunto ativo (4)', exact: true }).waitFor()
    assert.equal((await guideOf(campaignA, cenarioId)).enabled, true)
  })

  await check('13. descarte acidental: trocar de guia com alterações pede confirmação e preserva o texto', async () => {
    await rowOf('Regras da magia (revisão 1)').click()
    await titleInput().waitFor()
    await titleInput().fill('Título em edição')
    await rowOf('Preview hostil').click()
    await alertDialog().waitFor()
    assert.ok((await alertDialog().textContent()).includes('alterações não salvas neste guia'))
    await shot('07-dialogo-descarte')
    await alertDialog().getByRole('button', { name: 'Continuar editando', exact: true }).click()
    assert.equal(await titleInput().inputValue(), 'Título em edição', 'continuar editando mantém o texto')
    await rowOf('Preview hostil').click()
    await alertDialog().waitFor()
    await alertDialog().getByRole('button', { name: 'Descartar alterações', exact: true }).click()
    await bodyArea().waitFor()
    assert.equal(await bodyArea().inputValue(), PREVIEW_TEXT)
    await rowOf('Regras da magia (revisão 1)').click()
    await titleInput().waitFor()
    assert.equal(await titleInput().inputValue(), 'Regras da magia (revisão 1)', 'o título salvo não pode mudar sem salvar')
  })

  await check('14. fechar a janela com alterações não salvas (ESC e X) também pede confirmação', async () => {
    await titleInput().fill('Título fechado')
    // Escape logo após digitar: a guarda precisa valer mesmo sem nenhuma pausa (regressão da corrida corrigida).
    await page.keyboard.press('Escape')
    await alertDialog().waitFor()
    await alertDialog().getByRole('button', { name: 'Continuar editando', exact: true }).click()
    await notesHeading().waitFor()
    await page.getByRole('button', { name: 'Fechar notas da campanha', exact: true }).click()
    await alertDialog().waitFor()
    await alertDialog().getByRole('button', { name: 'Descartar alterações', exact: true }).click()
    await notesHeading().waitFor({ state: 'hidden' })
    await openGuidesTab()
    await rowOf('Regras da magia (revisão 1)').click()
    await titleInput().waitFor()
    assert.equal(await titleInput().inputValue(), 'Regras da magia (revisão 1)')
  })

  await check('15. conflito de versão: edição antiga não sobrescreve a alteração mais recente', async () => {
    const other = await api(`/campaigns/${campaignA}/gm-guides/${regrasId}`, jsonInit('PATCH', { expectedVersion: 2, content: 'Alteração feita em outra aba.' }))
    assert.equal(other.status, 200, 'a alteração simulada em outra aba deveria ser aceita')
    await bodyArea().fill('Minha edição local')
    await saveButton().click()
    await page.getByText('Este guia foi alterado em outra operação').waitFor()
    await page.getByRole('button', { name: 'Recarregar versão atual', exact: true }).waitFor()
    assert.equal(await bodyArea().inputValue(), 'Minha edição local', 'o texto digitado não pode desaparecer no conflito')
    await page.getByText('Este guia foi alterado em outra operação').scrollIntoViewIfNeeded()
    await shot('08-conflito-versao')
    await page.getByRole('button', { name: 'Recarregar versão atual', exact: true }).click()
    await alertDialog().waitFor()
    await alertDialog().getByRole('button', { name: 'Descartar alterações', exact: true }).click()
    await page.getByText('Versão 3').first().waitFor()
    assert.equal(await bodyArea().inputValue(), 'Alteração feita em outra aba.')
  })

  await check('16. histórico: revisões listadas, versão antiga visível e restauração como nova versão', async () => {
    await page.getByRole('button', { name: 'Histórico de versões', exact: true }).click()
    await page.locator('li').filter({ hasText: 'Versão 1' }).first().waitFor()
    await page.locator('li').filter({ hasText: 'Versão 1' }).getByRole('button', { name: 'Ver', exact: true }).click()
    const view = page.getByRole('region', { name: 'Texto da versão 1' })
    await view.locator('pre').waitFor()
    assert.equal((await view.locator('pre').textContent()), MD_TEXT, 'a versão 1 precisa mostrar o texto original')
    await shot('09-historico-revisao')
    await page.getByRole('button', { name: 'Fechar versão', exact: true }).click()
    await page.locator('li').filter({ hasText: 'Versão 1' }).getByRole('button', { name: 'Restaurar', exact: true }).click()
    await page.getByRole('button', { name: 'Sim, restaurar como nova versão', exact: true }).click()
    await page.getByText('Versão 1 restaurada como nova versão 4.').waitFor()
    const guide = await guideOf(campaignA, regrasId)
    assert.equal(guide.version, 4)
    assert.equal(guide.content, MD_TEXT)
    // Restaurar copia o título e o texto da versão escolhida (a versão 1 tinha o título original).
    assert.equal(guide.title, 'Regras da magia')
    const revisions = (await api(`/campaigns/${campaignA}/gm-guides/${regrasId}/revisions`)).body.revisions
    assert.ok(revisions.some((r) => r.origin === 'restore'), 'a restauração precisa aparecer no histórico')
    // Criação (v1), edição salva (v2), alteração feita em outra aba (v3) e restauração (v4): nenhuma revisão apagada.
    assert.equal(revisions.length, 4, 'nenhuma revisão antiga pode ser apagada')
  })

  await check('17. arquivar com confirmação preserva o texto e troca o editor ao navegar entre guias', async () => {
    await page.getByRole('button', { name: 'Arquivar guia', exact: true }).click()
    await page.getByRole('button', { name: 'Sim, arquivar', exact: true }).click()
    await page.getByRole('button', { name: 'Desarquivar guia', exact: true }).waitFor()
    assert.equal((await guideOf(campaignA, regrasId)).archived, true)
    assert.equal((await guideOf(campaignA, regrasId)).content, MD_TEXT, 'arquivar não pode apagar o texto')
    await rowOf('Cenário - Torre').click()
    await titleInput().waitFor()
    assert.equal(await titleInput().inputValue(), 'Cenário - Torre', 'navegação troca o guia aberto')
    await rowOf('Regras da magia').click()
    await page.getByRole('button', { name: 'Desarquivar guia', exact: true }).waitFor()
  })

  await check('18. exclusão definitiva: exige guia arquivado e o título exato digitado de novo', async () => {
    const countBefore = await page.locator('.gm-row').count()
    await page.getByRole('button', { name: 'Excluir definitivamente…', exact: true }).click()
    const confirm = page.getByRole('button', { name: 'Excluir definitivamente', exact: true })
    assert.equal(await confirm.isDisabled(), true)
    await page.getByLabel('Título do guia', { exact: true }).fill('regras da magia')
    assert.equal(await confirm.isDisabled(), true, 'título com diferença de maiúsculas não confere')
    await page.getByLabel('Título do guia', { exact: true }).fill('Regras da magia')
    await confirm.click()
    await page.getByText('Selecione um guia').waitFor()
    assert.equal(await page.locator('.gm-row').count(), countBefore - 1)
    const gone = await api(`/campaigns/${campaignA}/gm-guides/${regrasId}`)
    assert.equal(gone.status, 404, 'o guia excluído não pode mais ser consultado')
  })

  await check('19. erro de rede ao carregar: mensagem clara, Tentar novamente e recuperação', async () => {
    await closeNotes()
    const listRequest = (url) => url.pathname === `/api/campaigns/${campaignA}/gm-guides`
    await page.route(listRequest, (route) => route.abort())
    await openGuidesTab()
    await page.getByText('Não foi possível conectar ao servidor local').waitFor()
    await shot('10-erro-de-rede')
    await page.unroute(listRequest)
    await page.getByRole('button', { name: 'Tentar novamente', exact: true }).click()
    await rowOf('Cenário - Torre').waitFor()
  })

  await check('20. isolamento: outra campanha não vê estes guias e pode repetir títulos', async () => {
    await closeNotes()
    await page.getByRole('button', { name: /Nova campanha/ }).click()
    await page.getByLabel('Nome da campanha').fill('Campanha GM B')
    await page.getByRole('button', { name: 'Criar campanha' }).click()
    await page.locator('.campaign-item', { hasText: 'Campanha GM B' }).waitFor()
    campaignB = (await api('/campaigns')).body.campaigns.find((c) => c.name === 'Campanha GM B').id
    await openCampaign('Campanha GM B')
    await openGuidesTab()
    await page.getByText('Nenhum guia ainda.').waitFor()
    await createGuideByUi('Regras da magia (revisão 1)', 'Texto exclusivo da campanha B')
    const guidesB = await guidesOf(campaignB)
    assert.equal(guidesB.length, 1)
    const guidesA = await guidesOf(campaignA)
    assert.ok(!guidesA.some((g) => g.campaignId !== campaignA), 'a lista de A não pode trazer guias de outra campanha')
    assert.ok(!guidesA.some((g) => g.id === guidesB[0].id), 'o guia de B não pode aparecer em A')
    await closeNotes()
    await openCampaign('Campanha GM A')
    await openGuidesTab()
    await page.getByText('Preview hostil').first().waitFor()
    assert.ok(!(await page.locator('.gm-row-title').allTextContents()).includes('Texto exclusivo da campanha B'))
  })

  await check('21. migração 0006 pendente (backend real sobre banco na 0005): estado explicado, sem criação', async () => {
    pendingPage = await browser.newPage({ viewport: { width: 1366, height: 768 }, locale: 'pt-BR' })
    pendingPage.on('pageerror', (error) => pageErrors.push(`[pendente] ${String(error?.message ?? error)}`))
    const created = await apiAt(URLS.pendingBackend, '/campaigns', jsonInit('POST', { name: 'Campanha pendente', description: null }))
    pendingCampaignId = created.body.campaign.id
    await pendingPage.goto(URLS.pendingFront)
    await pendingPage.locator('.campaign-item', { hasText: 'Campanha pendente' }).first().click()
    await pendingPage.getByRole('button', { name: 'Notas da campanha', exact: true }).click()
    await pendingPage.getByRole('tab', { name: 'GM Guides', exact: true }).click()
    await pendingPage.getByRole('heading', { name: 'GM Guides indisponíveis neste banco' }).waitFor()
    assert.equal(await pendingPage.getByRole('button', { name: 'Novo guia', exact: true }).isDisabled(), true)
    await pendingPage.screenshot({ path: join(EVIDENCE, '11-migracao-pendente.png') })
    const reply = await apiAt(URLS.pendingBackend, `/campaigns/${pendingCampaignId}/gm-guides`)
    assert.equal(reply.status, 503)
    assert.equal(reply.body.code, 'gm_guides_migration_pending')
    const narrative = await apiAt(URLS.pendingBackend, `/campaigns/${pendingCampaignId}/narrative/rounds`)
    assert.equal(narrative.status, 200, 'o histórico narrativo (0005) continua disponível no banco pendente')
  })

  await check('22. reinício da aplicação de teste: os dados e o estado permanecem', async () => {
    stopTree(backendMain)
    await new Promise((r) => setTimeout(r, 1500))
    backendMain = startBackend(PORTS.backend, mainAppData, join(root, 'backend-restart.log'))
    await waitUrl(`${URLS.backend}/campaigns`, 'backend principal reiniciado')
    await page.reload()
    await openCampaign('Campanha GM A')
    await openGuidesTab()
    await page.getByText('Preview hostil').first().waitFor()
    assert.deepEqual(await rowTitles(), ['Preview hostil', 'Cenário - Torre', 'regras-do-mundo'])
    await page.getByRole('checkbox', { name: 'Ativar Cenário - Torre no conjunto', exact: true }).waitFor()
    assert.equal(await page.getByRole('checkbox', { name: 'Ativar Cenário - Torre no conjunto', exact: true }).isChecked(), true)
    const cenario = await guideOf(campaignA, cenarioId)
    assert.equal(cenario.content, CENARIO_TEXT, 'após reiniciar, o texto importado precisa estar íntegro')
  })

  await check('23. layout em celular (375 px): sem rolagem horizontal e painel utilizável', async () => {
    await page.setViewportSize({ width: 375, height: 812 })
    await page.reload()
    await openCampaign('Campanha GM A')
    await openGuidesTab()
    await page.getByText('Preview hostil').first().waitFor()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    assert.ok(overflow <= 0, `rolagem horizontal de ${overflow}px no celular`)
    await shot('12-celular-375')
    await page.setViewportSize({ width: 1366, height: 768 })
  })

  await check('24. exclusão protegida: campanha com GM Guides mostra a quantidade; cancelar preserva; confirmação exata exclui', async () => {
    if (await notesHeading().isVisible()) await closeNotes()
    const deleteButton = page.getByRole('button', { name: 'Excluir campanha Campanha GM B', exact: true })
    await deleteButton.click()
    const dialog = page.getByRole('dialog', { name: 'Excluir campanha' })
    const warning = await dialog.getByTestId('gm-guides-warning').textContent()
    assert.match(warning ?? '', /Esta campanha tem 1 GM Guide/, 'o aviso precisa informar a quantidade de guias')
    const confirm = dialog.getByRole('button', { name: 'Excluir campanha e 1 GM Guide', exact: true })
    assert.equal(await confirm.isDisabled(), true, 'sem nome digitado, a exclusão não é liberada')
    await dialog.getByLabel(/Para confirmar/).fill('Campanha GM')
    assert.equal(await confirm.isDisabled(), true, 'nome parcial não libera a exclusão')
    await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.ok((await api('/campaigns')).body.campaigns.some((c) => c.id === campaignB), 'cancelar preserva a campanha')
    assert.equal((await guidesOf(campaignB)).length, 1, 'cancelar preserva o guia')
    await deleteButton.click()
    await dialog.getByLabel(/Para confirmar/).fill('Campanha GM B')
    await confirm.waitFor()
    await page.waitForFunction(() => {
      const button = [...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent?.startsWith('Excluir campanha e 1 GM Guide'))
      return button && !button.disabled
    })
    await shot('13-exclusao-com-guias')
    await Promise.all([
      page.waitForResponse((r) => r.url().endsWith(`/api/campaigns/${campaignB}`) && r.request().method() === 'DELETE'),
      confirm.click(),
    ])
    await page.locator('.campaign-item', { hasText: 'Campanha GM B' }).waitFor({ state: 'detached' })
    assert.equal((await apiAt(URLS.backend, `/campaigns/${campaignB}/gm-guides`)).status, 404, 'a campanha excluída não pode mais ser consultada')
    assert.ok((await api('/campaigns')).body.campaigns.some((c) => c.id === campaignA), 'a campanha vizinha permanece (isolamento)')
  })

  await check('25. histórico narrativo com GM Guides: a exclusão é bloqueada no aviso e nada é removido', async () => {
    const created = await api('/campaigns', jsonInit('POST', { name: 'Campanha GM D', description: null }))
    const campaignD = created.body.campaign.id
    const message = await api(`/campaigns/${campaignD}/narrative/messages`, jsonInit('POST', { role: 'player', kind: 'action', content: 'Eu abro a porta', authorName: null, replyToId: null, regeneratesId: null }))
    assert.equal(message.status, 201)
    const guide = await api(`/campaigns/${campaignD}/gm-guides`, jsonInit('POST', { title: 'Regras D', description: '', content: 'Texto da campanha D', tags: [], enabled: true }))
    assert.equal(guide.status, 201)
    await page.reload()
    await page.locator('.campaign-item', { hasText: 'Campanha GM D' }).waitFor()
    await page.getByRole('button', { name: 'Excluir campanha Campanha GM D', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Excluir campanha' })
    await dialog.getByText('não pode ser excluída', { exact: false }).waitFor()
    await dialog.getByLabel(/Para confirmar/).fill('Campanha GM D')
    assert.equal(await dialog.getByRole('button', { name: /Excluir/ }).isDisabled(), true, 'histórico narrativo mantém a exclusão bloqueada')
    await shot('14-exclusao-bloqueada-historico')
    await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click()
    await page.locator('.campaign-item', { hasText: 'Campanha GM D' }).waitFor()
    assert.equal((await api(`/campaigns/${campaignD}/narrative/messages?latest=true&limit=10`)).body.messages.length, 1, 'o histórico narrativo continua intacto')
    assert.equal((await guidesOf(campaignD)).length, 1, 'o guia continua intacto')
  })

  await check('26. campanha sem GM Guides: exclusão como antes (sem aviso de guias, sem confirmação extra)', async () => {
    const created = await api('/campaigns', jsonInit('POST', { name: 'Campanha GM E', description: null }))
    const campaignE = created.body.campaign.id
    await page.reload()
    await page.locator('.campaign-item', { hasText: 'Campanha GM E' }).waitFor()
    await page.getByRole('button', { name: 'Excluir campanha Campanha GM E', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Excluir campanha' })
    assert.equal(await dialog.getByTestId('gm-guides-warning').count(), 0, 'sem guias, não há aviso de guias')
    await dialog.getByLabel(/Para confirmar/).fill('Campanha GM E')
    await Promise.all([
      page.waitForResponse((r) => r.url().endsWith(`/api/campaigns/${campaignE}`) && r.request().method() === 'DELETE'),
      dialog.getByRole('button', { name: 'Excluir permanentemente', exact: true }).click(),
    ])
    await page.locator('.campaign-item', { hasText: 'Campanha GM E' }).waitFor({ state: 'detached' })
    assert.equal((await api('/campaigns')).body.campaigns.some((c) => c.id === campaignE), false, 'a campanha sem guias precisa ter sido removida')
  })

  await check('27. nenhum erro de JavaScript não tratado na aplicação durante o fluxo', async () => {
    assert.deepEqual(pageErrors, [], `erros de página: ${pageErrors.join(' | ')}`)
  })
} catch (error) {
  failed = true
  console.error(error?.message ?? error)
} finally {
  clearTimeout(overall)
  if (browser) await browser.close().catch(() => undefined)
  for (const child of children) stopTree(child)
  const passed = results.filter((r) => r.ok).length
  console.log(`E2E de GM Guides: ${passed}/${results.length} verificações passaram.`)
  console.log(`Evidências (capturas): ${EVIDENCE}`)
  if (initialRealState?.exists) {
    const finalState = currentRealState()
    console.log(`Estado do banco real depois do E2E: ${describeRealDb(finalState)}`)
    if (finalState.sha256 !== initialRealState.sha256 || finalState.bytes !== initialRealState.bytes) {
      console.error('ERRO: o banco real mudou durante o E2E.')
      failed = true
    }
  }
  if (!failed && results.length > 0) {
    rmSync(root, { recursive: true, force: true })
  } else {
    console.log(`Pasta temporária mantida para diagnóstico: ${root}`)
  }
  process.exitCode = failed || results.some((r) => !r.ok) ? 1 : 0
}
