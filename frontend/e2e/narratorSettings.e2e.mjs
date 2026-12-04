// E2E das Configurações do Narrador (COMANDO 077), com Playwright e o Microsoft Edge instalado.
// Banco e configuração TEMPORÁRIOS em %TEMP%. O armazenamento da chave é EM MEMÓRIA (modo de teste), então este teste
// não toca no Gerenciador de Credenciais do Windows. Nenhuma chamada ao provedor é feita: o teste de conexão é só
// aberto e cancelado. O banco real é lido somente por bytes (realDbGuard.mjs), no início e no fim.
// Executar, dentro de frontend/: npm run test:e2e:settings
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { assertRealDbBaseline, assertRealDbUnchanged, readMigrationRegistry, readRealDbState } from './realDbGuard.mjs'

const frontendDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const backendDir = join(frontendDir, '..', 'backend')
const EDGE = process.env.REALM_E2E_BROWSER ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const REAL_DB = 'D:\\RealmTabletop\\database\\realm-tabletop.sqlite'
const TEMP_ROOT = resolve(tmpdir()).toLowerCase()
const PORTS = { backend: 3109, front: 5281 }
const URLS = { backend: `http://127.0.0.1:${PORTS.backend}`, front: `http://127.0.0.1:${PORTS.front}` }
const EVIDENCE = resolve(frontendDir, '..', 'docs', 'evidencias', 'COMANDO_077')
mkdirSync(EVIDENCE, { recursive: true })
const FAKE_KEY = 'chave-ficticia-e2e-077-0123456789'
const FAKE_MODEL = 'modelo-ficticio-e2e'

const root = mkdtempSync(join(tmpdir(), 'realm-settings-e2e-'))
const dataRoot = join(root, 'data')
const appData = join(root, 'appdata')
const children = []
const results = []
const pageErrors = []
let browser
let page
let backendChild = null
let frontChild = null
let initialRealState = null
let providerCalls = 0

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
async function check(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`  ✓ ${name}`)
  } catch (error) {
    results.push({ name, ok: false, error: String(error?.message ?? error).split('\n')[0] })
    console.log(`  ✖ ${name}: ${String(error?.message ?? error).split('\n')[0]}`)
    if (page) await page.screenshot({ path: join(EVIDENCE, `erro-${results.length}.png`) }).catch(() => undefined)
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
  // Armazenamento da chave em memória (modo de teste, pasta temporária). Sem provedor por variável de ambiente.
  backendChild = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    cwd: backendDir,
    env: { ...process.env, APPDATA: appData, PORT: String(PORTS.backend), REALM_NARRATOR_PROVIDER: '', REALM_NARRATOR_TEST_HOOKS: '1', REALM_CREDENTIAL_STORE: 'memory' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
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

// ----- ambiente -----
console.log(`Pasta temporária do E2E de configurações: ${root}`)
assertInsideTemp(root, 'pasta raiz do E2E')
assert.ok(resolve(EDGE), 'Microsoft Edge não encontrado')
initialRealState = currentRealState()
assertRealDbBaseline(initialRealState, LATEST_VERSION)
seed()
startBackend()
startFront()

const overall = setTimeout(() => {
  console.error('Tempo máximo do E2E de configurações excedido.')
  process.exit(2)
}, 15 * 60 * 1000)

let failed = false
try {
  await waitUrl(`${URLS.backend}/narrator/status`, 'backend')
  await waitUrl(`${URLS.front}/api/narrator/status`, 'frontend (proxy)')
  browser = await chromium.launch({ executablePath: EDGE, headless: true })
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'pt-BR' })
  page = await context.newPage()
  page.on('pageerror', (error) => pageErrors.push(String(error?.message ?? error)))
  // Conta qualquer chamada ao teste de conexão. Este E2E nunca confirma o teste: o esperado é zero.
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/narrator/test-connection')) providerCalls += 1
  })
  console.log('Configurações do Narrador:')
  await page.goto(URLS.front)
  const openButton = page.getByRole('button', { name: /Provedor de IA/ })
  await openButton.waitFor({ timeout: 20000 })

  await check('estado inicial: sem provedor, narrador não configurado, nada gravado', async () => {
    const status = await api('/narrator/status')
    assert.equal(status.body.availability.code, 'not_configured')
    assert.equal(status.body.availability.available, false)
    const settings = await api('/narrator/settings')
    assert.equal(settings.body.state, 'not_configured')
    assert.equal(settings.body.credential.stored, false)
  })

  await check('a barra lateral mostra "Não configurado" e abre a tela de configurações', async () => {
    await openButton.getByText('Não configurado').waitFor({ timeout: 10000 })
    await openButton.click()
    const dialog = page.getByRole('dialog', { name: 'Configurações do Narrador' })
    await dialog.waitFor({ timeout: 10000 })
    await page.screenshot({ path: join(EVIDENCE, '01-configuracoes-sem-provedor.png') })
  })

  const dialog = () => page.getByRole('dialog', { name: 'Configurações do Narrador' })

  await check('sem provedor: o teste de conexão fica desabilitado e a narração não pode ser ligada', async () => {
    assert.equal(await dialog().getByRole('button', { name: 'Testar conexão' }).isDisabled(), true)
    assert.equal(await dialog().getByRole('checkbox', { name: 'Usar a Gemini para narrar as ações do jogador' }).isDisabled(), true)
  })

  await check('escolher Google Gemini e salvar o modelo (identificador ficticio)', async () => {
    await dialog().getByRole('radio', { name: 'Google Gemini' }).check()
    await page.waitForFunction(async () => {
      const response = await fetch('/api/narrator/settings')
      return (await response.json()).provider === 'gemini'
    })
    await dialog().getByLabel('Identificador do modelo', { exact: true }).fill(FAKE_MODEL)
    await dialog().getByRole('button', { name: 'Salvar modelo', exact: true }).click()
    await dialog().getByText('Modelo salvo. Ele não é testado até você confirmar o teste de conexão.').waitFor({ timeout: 10000 })
  })

  await check('colar a chave fictícia: campo oculto, limpo após salvar, chave nunca aparece na página', async () => {
    const input = dialog().getByLabel('Colar uma chave nova')
    assert.equal(await input.getAttribute('type'), 'password')
    await input.fill(FAKE_KEY)
    await dialog().getByRole('button', { name: 'Salvar chave' }).click()
    await dialog().getByText('Chave salva no Gerenciador de Credenciais do Windows. Ela não será exibida novamente.').waitFor({ timeout: 10000 })
    assert.equal(await dialog().getByLabel('Colar uma chave nova').inputValue(), '')
    const html = await page.content()
    assert.ok(!html.includes(FAKE_KEY), 'a chave não aparece no HTML da página')
    const storage = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }))
    assert.ok(!storage.includes(FAKE_KEY), 'a chave não está no localStorage nem no sessionStorage')
    const settings = await api('/narrator/settings')
    assert.equal(settings.body.credential.stored, true)
    assert.equal(settings.body.credential.source, 'app')
    await page.screenshot({ path: join(EVIDENCE, '02-chave-guardada.png') })
  })

  await check('ligar a narração pela Gemini: só registra a preferência, sem iniciar narração', async () => {
    await dialog().getByRole('checkbox', { name: 'Usar a Gemini para narrar as ações do jogador' }).check()
    await dialog().getByText(/Ligar não inicia nenhuma narração/).waitFor({ timeout: 10000 })
    const settings = await api('/narrator/settings')
    assert.equal(settings.body.geminiEnabled, true)
    const status = await api('/narrator/status')
    assert.equal(status.body.availability.available, true, 'o narrador fica disponível com provedor, modelo, chave e habilitação')
    assert.equal(status.body.provider.kind, 'gemini')
  })

  await check('cancelar o teste de conexão não faz nenhuma chamada', async () => {
    await dialog().getByRole('button', { name: 'Testar conexão' }).click()
    await dialog().getByText(/Esta ação fará uma requisição real à API Gemini/).waitFor({ timeout: 10000 })
    await page.screenshot({ path: join(EVIDENCE, '03-confirmacao-do-teste.png') })
    await dialog().getByRole('button', { name: 'Cancelar' }).click()
    assert.equal(providerCalls, 0)
  })

  await check('usar a credencial Windows existente: pede confirmação e cancelar não faz nada', async () => {
    await dialog().getByRole('button', { name: 'Usar a credencial Windows existente' }).click()
    await dialog().getByRole('group', { name: 'Confirmar uso da credencial existente' }).waitFor({ timeout: 10000 })
    await dialog().getByRole('button', { name: 'Cancelar' }).click()
    const settings = await api('/narrator/settings')
    assert.equal(settings.body.credential.source, 'app', 'a origem continua a chave do aplicativo')
  })

  await check('desligar a narração e recarregar a página: modelo e preferências persistem, chave não aparece', async () => {
    await dialog().getByRole('checkbox', { name: 'Usar a Gemini para narrar as ações do jogador' }).uncheck()
    await dialog().getByText('Narração pela Gemini desligada.').waitFor({ timeout: 10000 })
    await page.reload()
    await openButton.waitFor({ timeout: 20000 })
    await openButton.click()
    await dialog().waitFor({ timeout: 10000 })
    assert.equal(await dialog().getByLabel('Identificador do modelo', { exact: true }).inputValue(), FAKE_MODEL)
    assert.equal(await dialog().getByRole('checkbox', { name: 'Usar a Gemini para narrar as ações do jogador' }).isChecked(), false)
    assert.equal(await dialog().getByRole('radio', { name: 'Google Gemini' }).isChecked(), true)
    assert.ok(!(await page.content()).includes(FAKE_KEY))
  })

  await check('ligar de novo, fechar com Escape e reabrir: estado coerente com o servidor', async () => {
    await dialog().getByRole('checkbox', { name: 'Usar a Gemini para narrar as ações do jogador' }).check()
    await dialog().getByText(/Ligar não inicia nenhuma narração/).waitFor({ timeout: 10000 })
    await page.keyboard.press('Escape')
    await dialog().waitFor({ state: 'detached', timeout: 10000 })
    await openButton.click()
    await dialog().waitFor({ timeout: 10000 })
    assert.equal(await dialog().getByRole('checkbox', { name: 'Usar a Gemini para narrar as ações do jogador' }).isChecked(), true)
  })

  await check('remover a chave: confirmação específica, narração desligada e narrador volta a não configurado', async () => {
    await dialog().getByRole('button', { name: 'Remover chave' }).click()
    await dialog().getByRole('group', { name: 'Confirmar remoção da chave' }).waitFor({ timeout: 10000 })
    await dialog().getByRole('button', { name: 'Confirmar remoção' }).click()
    await dialog().getByText('Chave removida. A narração pela Gemini foi desligada.').waitFor({ timeout: 10000 })
    const status = await api('/narrator/status')
    assert.equal(status.body.availability.available, false)
    assert.equal(status.body.availability.code, 'gemini_disabled', 'sem chave e desligada, o motivo é a configuração')
    await page.screenshot({ path: join(EVIDENCE, '04-chave-removida.png') })
  })

  await check('visual em celular (375 px): a tela de configurações cabe sem rolagem horizontal', async () => {
    await page.setViewportSize({ width: 375, height: 812 })
    await page.waitForTimeout(300)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    assert.equal(overflow, 0, `rolagem horizontal de ${overflow}px`)
    await page.screenshot({ path: join(EVIDENCE, '05-configuracoes-celular-375.png') })
    await page.setViewportSize({ width: 1366, height: 768 })
  })

  await check('nenhuma chamada ao teste de conexão e nenhuma narração iniciada durante o E2E', async () => {
    assert.equal(providerCalls, 0)
    const messages = await api('/campaigns')
    assert.ok(Array.isArray(messages.body.campaigns))
  })

  await check('banco real intacto ao final e nenhum erro não tratado na página', async () => {
    assertRealDbUnchanged(initialRealState, currentRealState())
    assert.equal(pageErrors.length, 0, `erros não tratados: ${pageErrors.join(' | ')}`)
  })
} catch (error) {
  failed = true
  console.error('E2E de configurações interrompido:', String(error?.message ?? error).split('\n')[0])
} finally {
  await browser?.close().catch(() => undefined)
  for (const child of children) stopTree(child)
  clearTimeout(overall)
  const passed = results.filter((r) => r.ok).length
  console.log(`E2E das configurações do narrador: ${passed}/${results.length} verificações passaram.`)
  rmSync(root, { recursive: true, force: true })
}
process.exit(failed || results.some((r) => !r.ok) ? 1 : 0)
