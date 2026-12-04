// E2E do COMANDO 078 (Microsoft Edge): geometria do chat em 1920×1080, 1366×768, 375 px e zoom 150%; rolagem
// ancorada com 40+ mensagens; espera no fluxo; atualização sem esconder o histórico; HUD em texto puro; PhotoPlayer
// com imagem local e avatar nas mensagens; seletor de modelos (resposta da lista simulada no navegador); notas amplas.
// Banco temporário em %TEMP%, narrador SIMULADO, nenhuma chamada externa. O banco real é só lido por bytes.
// Executar, dentro de frontend/: npm run test:e2e:078
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import { chromium } from 'playwright-core'
import { assertRealDbBaseline, assertRealDbUnchanged, describeRealDb, readMigrationRegistry, readRealDbState } from './realDbGuard.mjs'

const frontendDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const backendDir = join(frontendDir, '..', 'backend')
const EDGE = process.env.REALM_E2E_BROWSER ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const REAL_DB = 'D:\\RealmTabletop\\database\\realm-tabletop.sqlite'
const TEMP_ROOT = resolve(tmpdir()).toLowerCase()
const PORTS = { backend: 3110, front: 5282 }
const URLS = { backend: `http://127.0.0.1:${PORTS.backend}`, front: `http://127.0.0.1:${PORTS.front}` }
const EVIDENCE = resolve(frontendDir, '..', 'docs', 'evidencias', 'COMANDO_078')
mkdirSync(EVIDENCE, { recursive: true })

const root = mkdtempSync(join(tmpdir(), 'realm-078-e2e-'))
const dataRoot = join(root, 'data')
const appData = join(root, 'appdata')
const backendLog = join(root, 'backend.log')
const children = []
const results = []
const pageErrors = []
const metrics = {}
let browser
let page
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
async function shot(name) {
  await page.screenshot({ path: join(EVIDENCE, `${name}.png`) })
}

// PNG real gerado aqui (gradiente 160×200), para o PhotoPlayer. Nenhum asset de terceiros.
function crc32(buffer) {
  let crc = ~0
  for (const byte of buffer) {
    crc ^= byte
    for (let k = 0; k < 8; k += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  return ~crc >>> 0
}
function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}
function makePng(width, height) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const rows = []
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 3)
    for (let x = 0; x < width; x += 1) {
      row[1 + x * 3] = 40 + Math.round((x / width) * 160)
      row[2 + x * 3] = 30 + Math.round((y / height) * 90)
      row[3 + x * 3] = 90
    }
    rows.push(row)
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))])
}

// Geometria do chat: larguras e se a primeira/última mensagem visível fica fora do cabeçalho e do composer.
async function geometry() {
  return page.evaluate(() => {
    const rect = (el) => (el ? el.getBoundingClientRect() : null)
    const main = rect(document.querySelector('.main'))
    const scroll = document.querySelector('.narrative-scroll')
    const scrollRect = rect(scroll)
    const composer = rect(document.querySelector('.narrative-composer'))
    const header = rect(document.querySelector('.campaign-header'))
    const entries = [...document.querySelectorAll('.narrative-item .entry')]
    const widest = Math.max(0, ...entries.map((el) => el.getBoundingClientRect().width))
    const last = entries.length > 0 ? entries[entries.length - 1].getBoundingClientRect() : null
    return {
      viewport: { w: innerWidth, h: innerHeight },
      mainWidth: Math.round(main?.width ?? 0),
      entryWidth: Math.round(widest),
      entryRatio: main ? Math.round((widest / main.width) * 100) / 100 : 0,
      scrollTop: Math.round(scroll?.scrollTop ?? 0),
      distanceToEnd: scroll ? Math.round(scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight) : null,
      scrollBox: scrollRect ? { top: Math.round(scrollRect.top), bottom: Math.round(scrollRect.bottom), height: Math.round(scrollRect.height) } : null,
      composerTop: composer ? Math.round(composer.top) : null,
      composerHeight: composer ? Math.round(composer.height) : null,
      headerHeight: header ? Math.round(header.height) : null,
      lastBottom: last ? Math.round(last.bottom) : null,
      horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }
  })
}
async function scrollToEnd() {
  await page.locator('.narrative-scroll').evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await page.waitForTimeout(250)
}
function assertReadable(g, label) {
  assert.ok(g.scrollBox && g.composerTop !== null, `${label}: área de mensagens e composer presentes`)
  assert.ok(g.scrollBox.bottom <= g.composerTop + 1, `${label}: o composer não cobre a área de mensagens (${g.scrollBox.bottom} > ${g.composerTop})`)
  assert.ok(g.lastBottom !== null && g.lastBottom <= g.scrollBox.bottom + 1, `${label}: a última linha fica visível acima do composer (${g.lastBottom} > ${g.scrollBox.bottom})`)
  assert.ok(g.horizontalOverflow <= 1, `${label}: sem rolagem horizontal (${g.horizontalOverflow}px)`)
}

const LONG_NARRATION = [
  '[ILWR] 📍 Praça das Lanternas, Valebruma | 🕰️ Noite | 🌫️ Névoa densa',
  '',
  'A névoa rasteira sobe das pedras irregulares do calçamento, envolvendo as botas e amortecendo os passos de quem transita pelas ruas estreitas de Valebruma. O ar é pesado, carregado com o cheiro de lenha úmida.',
  '',
  '## O que se sabe',
  '',
  '1. **Identidade:** Kael Varyn, bruxo nível 1.',
  '2. **Vínculos:** a irmã, Lyra Varyn.',
  '',
  '**Guarda:** "Para trás, eu disse! Ninguém encosta nele!"',
  '',
  'O tempo corre. O que você faz?',
].join('\n')

console.log(`Pasta temporária do E2E 078: ${root}`)
assertInsideTemp(root, 'pasta raiz do E2E')
assert.ok(existsSync(EDGE), `Microsoft Edge não encontrado em ${EDGE}`)
initialRealState = currentRealState()
console.log(`Estado do banco real antes do E2E: ${describeRealDb(initialRealState)}`)
assertRealDbBaseline(initialRealState, LATEST_VERSION)
{
  assertInsideTemp(dataRoot, 'pasta de dados')
  assertInsideTemp(appData, 'APPDATA de teste')
  const seeded = spawnSync(process.execPath, ['--import', 'tsx', join(frontendDir, 'e2e', 'seed-db.ts'), dataRoot, appData], { cwd: backendDir, stdio: 'inherit' })
  assert.equal(seeded.status, 0, 'semeadura do banco temporário falhou')
}
const backendChild = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: backendDir,
  env: { ...process.env, APPDATA: appData, PORT: String(PORTS.backend), REALM_NARRATOR_PROVIDER: 'simulated', REALM_NARRATOR_TEST_HOOKS: '1', REALM_NARRATOR_TIMEOUT_MS: '8000' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
backendChild.stdout.on('data', (d) => appendFileSync(backendLog, d))
backendChild.stderr.on('data', (d) => appendFileSync(backendLog, d))
children.push(backendChild)
children.push(
  spawn('npm.cmd', ['run', 'dev'], {
    cwd: frontendDir,
    env: { ...process.env, REALM_BACKEND_URL: URLS.backend, REALM_FRONTEND_PORT: String(PORTS.front) },
    shell: true,
    stdio: ['ignore', 'ignore', 'ignore'],
  }),
)

const overall = setTimeout(() => {
  console.error('Tempo máximo do E2E 078 excedido.')
  process.exit(2)
}, 20 * 60 * 1000)

let failed = false
try {
  await waitUrl(`${URLS.backend}/campaigns`, 'backend')
  await waitUrl(`${URLS.front}/api/campaigns`, 'frontend (proxy)')
  browser = await chromium.launch({ executablePath: EDGE, headless: true })
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, locale: 'pt-BR' })
  page = await context.newPage()
  page.on('pageerror', (error) => pageErrors.push(String(error?.message ?? error)))
  console.log('Fluxo do COMANDO 078:')

  let campaignId
  await check('1. campanha de teste com 42 mensagens (narração longa com HUD e Markdown), Character Data e guia', async () => {
    const created = await api('/campaigns', jsonInit('POST', { name: 'D&D (teste 078)', description: null }))
    campaignId = created.body?.campaign?.id ?? created.body?.id
    assert.ok(campaignId)
    assert.equal((await api(`/campaigns/${campaignId}/character-data-sections`, jsonInit('POST', { title: 'PERSONAGEM', content: 'Nome: Kael Varyn. Irmã: Lyra Varyn. Classe: bruxo.' }))).status, 201)
    const guide = await api(`/campaigns/${campaignId}/gm-guides`, jsonInit('POST', { title: '01_ILWR_MOTOR_DE_CENA', description: '', content: 'Comece cada narração com o cabeçalho de cena [ILWR].', tags: [], enabled: true }))
    assert.ok(guide.status === 201 || guide.status === 200, `guia: ${guide.status} ${JSON.stringify(guide.body).slice(0, 120)}`)
    for (let i = 1; i <= 21; i += 1) {
      const player = await api(`/campaigns/${campaignId}/narrative/messages`, jsonInit('POST', { role: 'player', kind: 'action', authorName: null, content: `Ação ${i}: Kael observa a praça e procura sinais do pergaminho.`, replyToId: null, regeneratesId: null }))
      assert.equal(player.status, 201)
      const gm = await api(`/campaigns/${campaignId}/narrative/messages`, jsonInit('POST', { role: 'gm', kind: 'narration', authorName: 'Narrador', content: i === 21 ? LONG_NARRATION : `Narração ${i}. ${'A névoa se adensa sobre as lanternas. '.repeat(8)}`, replyToId: player.body.message.id, regeneratesId: null }))
      assert.equal(gm.status, 201)
    }
  })

  await check('2. diagnóstico de contexto pela rota local: Character Data e guia entram, sem conteúdo na resposta', async () => {
    const report = await api(`/campaigns/${campaignId}/narrator/context-report`)
    assert.equal(report.status, 200)
    const names = report.body.context.sources.map((s) => s.name)
    assert.ok(names.includes('PERSONAGEM') && names.includes('01_ILWR_MOTOR_DE_CENA'))
    assert.equal(JSON.stringify(report.body).includes('Kael Varyn'), false)
    metrics.contextReport = { usedCharacters: report.body.context.usedCharacters, sources: report.body.context.sources.length }
    writeFileSync(join(EVIDENCE, 'diagnostico-contexto-e2e.json'), JSON.stringify(report.body, null, 2))
  })

  await check('3. 1920×1080: a conversa ocupa a maior parte da área útil, última linha visível, nada coberto', async () => {
    await page.goto(URLS.front)
    await page.locator('.campaign-item', { hasText: 'D&D (teste 078)' }).first().click()
    await page.getByText('O tempo corre. O que você faz?').waitFor({ timeout: 20000 })
    await scrollToEnd()
    const g = await geometry()
    metrics['1920x1080'] = g
    assert.ok(g.entryRatio >= 0.8, `mensagem usa ${g.entryRatio * 100}% da área (esperado ≥ 80%)`)
    assert.ok(g.entryWidth >= 1300, `largura da mensagem ${g.entryWidth}px (antes: ~760px)`)
    assert.ok(g.headerHeight <= 70, `cabeçalho compacto (${g.headerHeight}px)`)
    assertReadable(g, '1920×1080')
    await shot('01-depois-chat-1920x1080')
  })

  await check('4. HUD da cena em faixa separada (texto puro) e Markdown legível no corpo', async () => {
    const hud = page.locator('.narrative-hud').last()
    assert.equal(await hud.innerText(), '[ILWR] 📍 Praça das Lanternas, Valebruma | 🕰️ Noite | 🌫️ Névoa densa')
    assert.equal(await page.locator('.narrative-text h2', { hasText: 'O que se sabe' }).count(), 1)
    assert.equal(await page.locator('.narrative-text ol li').count() >= 2, true)
    const font = await page.locator('.narrative-text').last().evaluate((el) => getComputedStyle(el).fontFamily)
    assert.ok(!/Georgia/i.test(font), `narrativa sem serifa (fonte: ${font})`)
    await page.locator('.narrative-item').last().screenshot({ path: join(EVIDENCE, '02-depois-narracao-hud-markdown.png') })
  })

  await check('5. lendo o histórico: mensagem nova não rouba a rolagem e aparece o botão de voltar ao fim', async () => {
    await page.locator('.narrative-scroll').evaluate((el) => {
      el.scrollTop = 200
    })
    await page.waitForTimeout(200)
    const before = (await geometry()).scrollTop
    await api(`/campaigns/${campaignId}/narrative/messages`, jsonInit('POST', { role: 'player', kind: 'dialogue', authorName: null, content: 'Mensagem chegando enquanto leio.', replyToId: null, regeneratesId: null }))
    await page.getByRole('button', { name: 'Buscar novas mensagens' }).click()
    await page.waitForTimeout(600)
    const after = (await geometry()).scrollTop
    assert.ok(Math.abs(after - before) < 40, `a posição de leitura foi mantida (${before} → ${after})`)
    await page.getByRole('button', { name: 'Ir para as mensagens mais recentes' }).waitFor()
    await page.getByRole('button', { name: 'Ir para as mensagens mais recentes' }).click()
    await page.waitForTimeout(250)
    assert.ok((await geometry()).distanceToEnd < 20, 'voltou ao fim')
  })

  await check('6. envio com espera visível no fluxo; após a resposta, a leitura fica no fim (sem pular ao topo)', async () => {
    let released = false
    // COMANDO 079: o envio usa o endpoint de streaming; a espera simulada vale para os dois endpoints.
    const turnRoute = (url) => url.pathname.endsWith('/narrative/turns') || url.pathname.endsWith('/narrative/turns/stream')
    await page.route(turnRoute, async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      await new Promise((r) => setTimeout(r, 2500))
      released = true
      return route.continue()
    })
    await page.getByLabel('Texto da mensagem').fill('Kael se aproxima do guarda e pergunta o que aconteceu.')
    const sentAt = Date.now()
    await page.getByRole('button', { name: 'Enviar', exact: true }).click()
    await page.locator('.narrative-waiting').waitFor({ timeout: 2000 })
    const waitingVisibleMs = Date.now() - sentAt
    await page.waitForTimeout(1300)
    await shot('03-depois-esperando-resposta')
    await page.getByText(/Narração simulada, rodada/).last().waitFor({ timeout: 20000 })
    const responseMs = Date.now() - sentAt
    await page.locator('.narrative-waiting').waitFor({ state: 'detached', timeout: 10000 })
    await page.waitForTimeout(400)
    const g = await geometry()
    metrics.turn = { waitingVisibleMs, responseMs, distanceToEndAfter: g.distanceToEnd }
    assert.ok(released, 'o envio passou pela espera simulada')
    assert.ok(g.distanceToEnd < 40, `depois da resposta a leitura está no fim (faltam ${g.distanceToEnd}px)`)
    assert.ok(g.scrollTop > 1000, `não voltou ao topo (scrollTop ${g.scrollTop})`)
    assert.equal(await page.getByText('Carregando histórico...').count(), 0, 'o histórico não sumiu durante a atualização')
    assert.equal(await page.getByRole('button', { name: 'Enviar', exact: true }).isDisabled(), true, 'campo vazio: Enviar desativado, não preso em espera')
    assert.equal(await page.getByRole('button', { name: 'Aguardando o narrador...' }).count(), 0, 'nenhum estado de espera preso')
    await page.unroute(turnRoute)
    await shot('04-depois-resposta-ancorada')
  })

  await check('7. composer do dia a dia sem "Nome (opcional)"; registro manual só quando pedido', async () => {
    assert.equal(await page.locator('.narrative-manual').isHidden(), true)
    assert.equal(await page.getByText('Nome (opcional)').count(), 0)
    await page.getByLabel('Texto da mensagem').fill('Linha 1\nLinha 2\nLinha 3\nLinha 4\nLinha 5\nLinha 6')
    const g = await geometry()
    assertReadable({ ...g, lastBottom: Math.min(g.lastBottom ?? 0, g.scrollBox.bottom) }, 'composer crescido')
    await page.locator('.narrative-composer').screenshot({ path: join(EVIDENCE, '05-depois-composer.png') })
    await page.getByLabel('Texto da mensagem').fill('')
  })

  await check('8. PhotoPlayer: reserva sem imagem, envio de PNG local, retrato no início e avatar nas mensagens', async () => {
    await page.locator('.narrative-scroll').evaluate((el) => {
      el.scrollTop = 0
    })
    await page.getByRole('button', { name: 'Carregar mensagens anteriores' }).count()
    const png = join(root, 'retrato-teste.png')
    writeFileSync(png, makePng(160, 200))
    // Só aparece no início da conversa: carrega as anteriores se houver.
    while ((await page.getByRole('button', { name: 'Carregar mensagens anteriores' }).count()) > 0) {
      await page.getByRole('button', { name: 'Carregar mensagens anteriores' }).click()
      await page.waitForTimeout(400)
    }
    await page.locator('.photo-player').waitFor()
    assert.ok(await page.locator('.photo-player-empty').isVisible(), 'sem imagem: reserva visível')
    await page.locator('.photo-player input[type="file"]').first().setInputFiles(png)
    await page.getByText('Retrato do protagonista guardado.').waitFor()
    await page.waitForFunction(() => {
      const img = document.querySelector('.photo-player-frame img')
      return img && img.complete && img.naturalWidth === 160
    }, null, { timeout: 10000 })
    await page.waitForFunction(() => [...document.querySelectorAll('.narrative-player .avatar img')].some((img) => img.complete && img.naturalWidth === 160), null, { timeout: 10000 })
    assert.ok(existsSync(join(appData, 'RealmTabletop', 'portraits')), 'retrato guardado na pasta de configuração temporária')
    await shot('06-depois-photoplayer-avatares')
  })

  await check('9. 1366×768: leitura sem corte e barra lateral recolhível amplia a conversa', async () => {
    await page.setViewportSize({ width: 1366, height: 768 })
    await scrollToEnd()
    const open = await geometry()
    assertReadable(open, '1366×768 com barra lateral')
    await shot('07-depois-chat-1366x768')
    await page.getByRole('button', { name: 'Recolher menu lateral' }).click()
    await page.waitForTimeout(300)
    await scrollToEnd()
    const collapsed = await geometry()
    metrics['1366x768'] = { aberta: open, recolhida: collapsed }
    assert.ok(collapsed.mainWidth > open.mainWidth + 150, `recolher amplia a conversa (${open.mainWidth} → ${collapsed.mainWidth})`)
    assertReadable(collapsed, '1366×768 recolhida')
    await shot('08-depois-chat-1366x768-recolhida')
    await page.getByRole('button', { name: 'Expandir menu lateral' }).click()
  })

  await check('10. zoom 150% (1280×720 em escala 1,5): primeira e última linha legíveis, nada sobreposto', async () => {
    const zoomed = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5, locale: 'pt-BR' })
    const zoomPage = await zoomed.newPage()
    const original = page
    page = zoomPage
    try {
      await page.goto(URLS.front)
      await page.locator('.campaign-item', { hasText: 'D&D (teste 078)' }).first().click()
      await page.getByText(/Narração simulada, rodada/).last().waitFor({ timeout: 20000 })
      await scrollToEnd()
      const g = await geometry()
      metrics.zoom150 = g
      assertReadable(g, 'zoom 150%')
      await shot('09-depois-zoom-150')
    } finally {
      page = original
      await zoomed.close()
    }
  })

  await check('11. celular 375 px: gaveta recolhida, composer visível, sem rolagem horizontal', async () => {
    const mobile = await browser.newContext({ viewport: { width: 375, height: 812 }, locale: 'pt-BR' })
    const mobilePage = await mobile.newPage()
    const original = page
    page = mobilePage
    try {
      await page.goto(URLS.front)
      await page.getByRole('button', { name: 'Expandir menu lateral' }).click()
      await page.locator('.campaign-item', { hasText: 'D&D (teste 078)' }).first().click()
      assert.equal(await page.getByRole('button', { name: 'Expandir menu lateral' }).count(), 1, 'a gaveta fecha ao escolher a campanha')
      await page.getByText(/Narração simulada, rodada/).last().waitFor({ timeout: 20000 })
      await scrollToEnd()
      const g = await geometry()
      metrics.mobile375 = g
      assertReadable(g, '375 px')
      assert.ok(g.composerTop + g.composerHeight <= g.viewport.h + 1, 'composer inteiro dentro da tela')
      await shot('10-depois-celular-375')
    } finally {
      page = original
      await mobile.close()
    }
  })

  await check('12. seletor de modelos: lista (resposta simulada no navegador, sem rede externa), escolha sem salvar sozinho', async () => {
    // Configura a Gemini só no armazenamento de teste não é necessário: a lista é interceptada no navegador.
    await page.route('**/api/narrator/settings', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: 'key_unverified', stateMessage: 'Chave guardada (simulação do E2E).', provider: 'gemini', geminiEnabled: false, model: 'modelo-ficticio-a', credential: { source: 'app', stored: true, storeLabel: 'Gerenciador de Credenciais do Windows' }, lastTest: null, legacyEnvIgnored: false, storeSupported: true, availability: { available: false, code: 'gemini_disabled', message: 'A narração pela Gemini está desabilitada.' } }) })
        : route.continue(),
    )
    await page.route('**/api/narrator/models', (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ models: [{ id: 'modelo-ficticio-a', displayName: 'Modelo Fictício A', description: '', inputTokenLimit: 1048576, outputTokenLimit: 65536, thinking: true }, { id: 'modelo-ficticio-b-pro', displayName: 'Modelo Fictício B Pro', description: '', inputTokenLimit: 2097152, outputTokenLimit: 65536, thinking: true }], loadedAt: new Date().toISOString(), ignored: 2 }) })
        : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ models: [], loadedAt: null, ignored: 0 }) }),
    )
    await page.getByRole('button', { name: /Provedor de IA/ }).click()
    await page.getByText('Chave guardada (simulação do E2E).').waitFor()
    await page.getByRole('button', { name: 'Carregar modelos disponíveis' }).click()
    await page.getByRole('button', { name: 'Confirmar e carregar' }).click()
    await page.getByText('Modelo Fictício B Pro').click()
    assert.equal(await page.getByLabel('Identificador do modelo').inputValue(), 'modelo-ficticio-b-pro')
    await page.locator('.narrator-settings').screenshot({ path: join(EVIDENCE, '11-depois-seletor-de-modelos.png') })
    await page.getByRole('button', { name: 'Fechar configurações do narrador' }).click()
    await page.unroute('**/api/narrator/settings')
    await page.unroute('**/api/narrator/models')
  })

  await check('13. notas da campanha em janela ampla', async () => {
    await page.getByRole('button', { name: 'Notas da campanha', exact: true }).click()
    const width = await page.locator('.notes-dialog').evaluate((el) => el.getBoundingClientRect().width)
    assert.ok(width >= 1200, `janela de notas com ${Math.round(width)}px`)
    await shot('12-depois-notas-amplas')
    await page.getByRole('button', { name: 'Fechar notas da campanha', exact: true }).click()
  })

  await check('14. banco real intacto e nenhum erro não tratado na página', async () => {
    if (initialRealState.exists) assertRealDbUnchanged(initialRealState, currentRealState())
    assert.equal(pageErrors.length, 0, `erros na página: ${pageErrors.join(' | ')}`)
  })
} catch {
  failed = true
} finally {
  clearTimeout(overall)
  writeFileSync(join(EVIDENCE, 'metricas-e2e-078.json'), JSON.stringify(metrics, null, 2))
  await browser?.close().catch(() => undefined)
  for (const child of children) stopTree(child)
  const passed = results.filter((r) => r.ok).length
  console.log(`E2E do COMANDO 078: ${passed}/${results.length} verificações passaram.`)
  if (initialRealState?.exists) {
    const finalState = currentRealState()
    console.log(`Estado do banco real depois do E2E: ${describeRealDb(finalState)}`)
    if (finalState.sha256 !== initialRealState.sha256 || finalState.bytes !== initialRealState.bytes) {
      console.error('ERRO: o banco real mudou durante o E2E.')
      failed = true
    }
  }
  assertInsideTemp(root, 'pasta raiz do E2E')
  if (!failed) rmSync(root, { recursive: true, force: true })
  else console.log(`Pasta temporária mantida para diagnóstico: ${root}`)
  process.exit(failed || results.some((r) => !r.ok) ? 1 : 0)
}
