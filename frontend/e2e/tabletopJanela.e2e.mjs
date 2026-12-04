// E2E de navegador: janela flutuante do Tabletop (etapa 1 da reformulação).
// Roda no AMBIENTE ISOLADO (frontend 5273, backend 3101 com cópia do banco). Não toca no banco real.
// Uso: node e2e/tabletopJanela.e2e.mjs   (variáveis: UI_URL, OUT_DIR, CAMPAIGN_HINT)
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const require = createRequire(new URL('../package.json', import.meta.url))
const { chromium } = require('playwright-core')

const UI = process.env.UI_URL ?? 'http://127.0.0.1:5273/'
const OUT = process.env.OUT_DIR ?? join(tmpdir(), 'realm-capturas-tabletop-janela')
const CAMPAIGN_HINT = process.env.CAMPAIGN_HINT ?? 'CENA REAL'
mkdirSync(OUT, { recursive: true })

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail })
  console.log(ok ? 'OK    ' : 'FALHA ', name, detail)
}

const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true })
const page = await browser.newPage({ viewport: { width: 1366, height: 800 }, deviceScaleFactor: 1 })
const pageErrors = []
page.on('pageerror', (error) => pageErrors.push(String(error.message ?? error)))
const shot = (name) => page.screenshot({ path: join(OUT, name) })
const frame = () => page.getByRole('region', { name: /^Janela: Tabletop/ })
const box = async (locator) => (await locator.boundingBox()) ?? null
const dragBy = async (from, dx, dy) => {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 8 })
  await page.mouse.up()
}

try {
  await page.goto(UI, { waitUntil: 'networkidle' })
  await page.locator('.campaign-item', { hasText: CAMPAIGN_HINT }).first().click()
  await page.getByRole('button', { name: 'Tabletop', exact: true }).click()
  await frame().waitFor({ timeout: 30000 })
  await page.waitForTimeout(800)
  await shot('01-janela-compacta.png')

  // 1. Abre como janela compacta sobre a campanha
  const start = await box(frame())
  check('abre como janela flutuante compacta', start && start.width < 1000 && start.height < 700, start ? `${Math.round(start.width)}x${Math.round(start.height)}` : 'sem janela')

  // 2. Modo simples: sem barra de ferramentas e com o mapa dominante
  check('modo simples: sem barra de ferramentas', (await page.getByRole('toolbar', { name: 'Ferramentas do Tabletop' }).count()) === 0)
  const svgBox = await box(page.locator('svg.tabletop-svg').first())
  check('mapa ocupa a maior parte da janela', svgBox && start && svgBox.height / start.height > 0.6, svgBox && start ? `mapa ${Math.round(svgBox.height)} px de ${Math.round(start.height)} px` : 'sem mapa')

  // 3. Arrastar pela barra de título
  const title = await box(page.locator('.tt-window-title').first())
  await dragBy({ x: title.x + title.width / 2, y: title.y + title.height / 2 }, -120, 30)
  const moved = await box(frame())
  check('arrasta pela barra de título', moved && start && Math.abs(moved.x - start.x) > 60, start && moved ? `x ${Math.round(start.x)} -> ${Math.round(moved.x)}` : '')

  // 4. Redimensionar pelo canto
  const grip = await box(page.locator('.tt-grip-se').first())
  await dragBy({ x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 }, 90, 60)
  const resized = await box(frame())
  check('redimensiona pelo canto', resized && moved && resized.width > moved.width + 50 && resized.height > moved.height + 40, moved && resized ? `${Math.round(moved.width)}x${Math.round(moved.height)} -> ${Math.round(resized.width)}x${Math.round(resized.height)}` : '')

  // 5. Zoom pelos botões e pela roda do mouse (zoom não é o tamanho da janela)
  const floor0 = await box(page.locator('.tt-floor').first())
  await page.getByRole('button', { name: 'Aumentar zoom' }).click()
  await page.waitForTimeout(200)
  const floor1 = await box(page.locator('.tt-floor').first())
  check('zoom pelo botão + aumenta o mapa', floor0 && floor1 && floor1.width > floor0.width * 1.1, floor0 && floor1 ? `${Math.round(floor0.width)} -> ${Math.round(floor1.width)} px` : '')
  const svg = await box(page.locator('svg.tabletop-svg').first())
  await page.mouse.move(svg.x + svg.width / 2, svg.y + svg.height / 2)
  await page.mouse.wheel(0, -300)
  await page.waitForTimeout(250)
  const floor2 = await box(page.locator('.tt-floor').first())
  check('zoom pela roda do mouse aumenta o mapa', floor2 && floor1 && floor2.width > floor1.width * 1.05, floor2 && floor1 ? `${Math.round(floor1.width)} -> ${Math.round(floor2.width)} px` : '')
  await page.getByRole('button', { name: 'Ajustar mapa à janela' }).click()
  await page.waitForTimeout(200)
  const afterFit = await box(page.locator('.tt-floor').first())
  check('Ajustar volta o mapa ao tamanho da janela', afterFit && floor0 && Math.abs(afterFit.width - floor0.width) < 4, afterFit && floor0 ? `${Math.round(afterFit.width)} px` : '')
  await shot('02-janela-redimensionada.png')

  // 6. Minimizar e restaurar
  await page.getByRole('button', { name: 'Minimizar Tabletop' }).click()
  await page.waitForTimeout(150)
  const minimized = await box(frame())
  check('minimiza (sobra só a barra de título)', minimized && minimized.height < 60, minimized ? `altura ${Math.round(minimized.height)} px` : '')
  await page.getByRole('button', { name: 'Restaurar Tabletop' }).click()
  await page.waitForTimeout(150)

  // 7. Maximizar e restaurar
  await page.getByRole('button', { name: 'Maximizar Tabletop' }).click()
  await page.waitForTimeout(200)
  const maximized = await box(frame())
  check('maximiza ocupando a área toda', maximized && maximized.width > 900 && maximized.height > 600, maximized ? `${Math.round(maximized.width)}x${Math.round(maximized.height)}` : '')
  await shot('03-janela-expandida.png')
  const maxStage = await box(page.locator('.tabletop-stage').first())
  check('mapa usa a largura toda da janela maximizada', maxStage && maximized && maxStage.width > maximized.width * 0.95, maxStage && maximized ? `mapa ${Math.round(maxStage.width)} px de ${Math.round(maximized.width)} px` : '')
  await page.getByRole('button', { name: 'Restaurar tamanho do Tabletop' }).click()
  await page.waitForTimeout(200)

  // 8. Opções: modo avançado mostra as ferramentas; desligar volta ao simples
  await page.getByRole('button', { name: 'Opções' }).click()
  await page.getByRole('checkbox', { name: /Modo avançado/ }).check()
  await page.getByRole('toolbar', { name: 'Ferramentas do Tabletop' }).waitFor({ timeout: 5000 })
  check('Opções > Modo avançado mostra as ferramentas', true)
  await page.getByRole('button', { name: 'Fechar opções' }).click()
  await shot('04-modo-avancado.png')
  await page.getByRole('button', { name: 'Opções' }).click()
  await page.getByRole('checkbox', { name: /Modo avançado/ }).uncheck()
  check('desligar o modo avançado volta ao simples', (await page.getByRole('toolbar', { name: 'Ferramentas do Tabletop' }).count()) === 0)
  await page.getByRole('button', { name: 'Fechar opções' }).click()

  // 9. Cenários em gaveta
  await page.getByRole('button', { name: 'Cenários' }).click()
  await page.getByRole('dialog', { name: 'Cenários do Tabletop' }).waitFor({ timeout: 5000 })
  check('Cenários abre a biblioteca em gaveta', true)
  await shot('05-cenarios.png')
  await page.getByRole('button', { name: 'Fechar cenários' }).click()

  // 10. Fechar e reabrir: tamanho e posição lembrados
  const beforeClose = await box(frame())
  await page.getByRole('button', { name: 'Fechar Tabletop' }).click()
  await page.waitForTimeout(150)
  check('fechar esconde a janela', (await frame().count()) === 0)
  await page.getByRole('button', { name: 'Tabletop', exact: true }).click()
  await frame().waitFor({ timeout: 10000 })
  await page.waitForTimeout(200)
  const reopened = await box(frame())
  check('reabre com o tamanho e a posição lembrados', beforeClose && reopened && Math.abs(reopened.width - beforeClose.width) < 3 && Math.abs(reopened.height - beforeClose.height) < 3 && Math.abs(reopened.x - beforeClose.x) < 3, beforeClose && reopened ? `${Math.round(reopened.width)}x${Math.round(reopened.height)}` : '')

  // 11. Tela estreita: a janela ocupa a área e não tem alças
  await page.setViewportSize({ width: 390, height: 780 })
  await page.waitForTimeout(300)
  const phone = await box(frame())
  check('tela estreita: janela ocupa a área toda', phone && phone.width >= 300 && phone.height >= 500, phone ? `${Math.round(phone.width)}x${Math.round(phone.height)}` : '')
  await shot('06-celular.png')

  check('sem erros de página', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 300))
} catch (error) {
  check('roteiro concluído sem exceção', false, String(error?.message ?? error).slice(0, 400))
  await shot('falha.png').catch(() => undefined)
} finally {
  await browser.close()
  const failed = results.filter((item) => !item.ok).length
  console.log(`\n${results.length - failed}/${results.length} verificações OK. Capturas em: ${OUT}`)
  process.exitCode = failed === 0 ? 0 : 1
}
