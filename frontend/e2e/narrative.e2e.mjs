// E2E do chat narrativo real (COMANDO 070, fase 7), com Playwright (playwright-core) usando o Microsoft Edge instalado.
// Isolamento: APPDATA e dados em pasta Temp; backend na porta 3101 e frontend na 5273. O banco real
// (D:\RealmTabletop) e o %APPDATA% do usuário não são lidos nem escritos.
// Executar, dentro de frontend/: npm run test:e2e
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const frontendDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const backendDir = join(frontendDir, '..', 'backend')
const BACKEND_PORT = 3101
const FRONT_PORT = 5273
const BACKEND = `http://127.0.0.1:${BACKEND_PORT}`
const FRONT = `http://127.0.0.1:${FRONT_PORT}`
const EDGE = process.env.REALM_E2E_BROWSER ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const EVIDENCE = join(tmpdir(), 'realm-e2e-evidence')

const root = mkdtempSync(join(tmpdir(), 'realm-e2e-'))
const dataRoot = join(root, 'data')
const appData = join(root, 'appdata')
mkdirSync(EVIDENCE, { recursive: true })

const children = []
const results = []
let page
let browser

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
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
}

async function diagnose() {
  if (!page) return
  const info = await page
    .evaluate(() => ({
      alerts: [...document.querySelectorAll('[role=alert],[role=status]')].map((el) => el.textContent?.trim()),
      composer: document.querySelector('textarea')?.value ?? null,
      chat: document.querySelector('[aria-label="Compor mensagem"]')?.parentElement?.innerText?.slice(0, 900) ?? null,
    }))
    .catch((error) => ({ erro: String(error) }))
  console.log('    diagnóstico:', JSON.stringify(info, null, 2))
}

async function check(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`  ✓ ${name}`)
  } catch (error) {
    results.push({ name, ok: false, error: String(error?.message ?? error) })
    console.log(`  ✖ ${name}: ${String(error?.message ?? error).split('\n')[0]}`)
    await diagnose()
    throw error
  }
}

async function api(path, init) {
  const response = await fetch(`${BACKEND}${path}`, init)
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) : null }
}

async function postPlayer(campaignId, content) {
  const reply = await api(`/campaigns/${campaignId}/narrative/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role: 'player', kind: 'action', authorName: 'Jogador', content, replyToId: null, regeneratesId: null }),
  })
  assert.equal(reply.status, 201, `POST de mensagem em massa falhou: ${reply.status}`)
}

// Grava uma mensagem com papel e tipo escolhidos (usado pela homologação do COMANDO 072-F).
async function postNarrative(campaignId, { role = 'player', kind = 'action', authorName = null, content }) {
  const reply = await api(`/campaigns/${campaignId}/narrative/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role, kind, authorName, content, replyToId: null, regeneratesId: null }),
  })
  assert.equal(reply.status, 201, `POST de mensagem de homologação falhou: ${reply.status} ${JSON.stringify(reply.body)}`)
  return reply.body.message
}

async function shot(name) {
  await page.screenshot({ path: join(EVIDENCE, `${name}.png`), fullPage: false })
}

const composer = () => page.getByLabel('Texto da mensagem', { exact: true })
const sendButton = () => page.getByRole('button', { name: 'Enviar', exact: true })
const roleSelect = () => page.locator('select').filter({ has: page.locator('option[value="gm"]') })
const kindSelect = () => page.locator('select').filter({ has: page.locator('option[value="narration"]') })
// COMANDO 078: papel, tipo e nome ficam no painel "Registro manual", recolhido no modo usual Jogador/Ação.
async function openManual() {
  const toggle = page.locator('.narrative-manual-toggle')
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
}
// Quantas vezes o texto aparece como conteúdo renderizado (o valor do campo de digitação não entra no texto da página).
const renderedCount = (text) => page.evaluate((t) => document.body.innerText.split(t).length - 1, text)

async function openCampaign(name) {
  // COMANDO 078: em tela estreita a barra lateral começa recolhida (gaveta); abre antes de escolher.
  const toggle = page.locator('.sidebar-toggle')
  if ((await toggle.count()) > 0 && (await toggle.first().getAttribute('aria-expanded')) === 'false') await toggle.first().click()
  await page.locator('.campaign-item', { hasText: name }).first().click()
}

async function main() {
  console.log(`Pasta temporária do E2E: ${root}`)
  console.log(`Evidências (capturas): ${EVIDENCE}`)

  // 1) Banco temporário com migrações 1–5 e identidade; configuração apontando só para ele.
  const seed = spawnSync(process.execPath, ['--import', 'tsx', join(frontendDir, 'e2e', 'seed-db.ts'), dataRoot, appData], {
    cwd: backendDir,
    stdio: 'inherit',
  })
  assert.equal(seed.status, 0, 'semeadura do banco temporário falhou')

  // 2) Backend e frontend em portas dedicadas; logs em arquivos temporários.
  const backendLog = join(root, 'backend.log')
  const viteLog = join(root, 'vite.log')
  const backend = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    cwd: backendDir,
    // Sem narrador: REALM_NARRATOR_PROVIDER vazio, para o teste não depender do ambiente da máquina (COMANDO 076-S).
    env: { ...process.env, APPDATA: appData, PORT: String(BACKEND_PORT), REALM_NARRATOR_PROVIDER: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(backend)
  backend.stdout.on('data', (d) => appendFileSync(backendLog, d))
  backend.stderr.on('data', (d) => appendFileSync(backendLog, d))
  const vite = spawn('npm.cmd', ['run', 'dev'], {
    cwd: frontendDir,
    env: { ...process.env, REALM_BACKEND_URL: BACKEND, REALM_FRONTEND_PORT: String(FRONT_PORT) },
    shell: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(vite)
  vite.stdout.on('data', (d) => appendFileSync(viteLog, d))
  vite.stderr.on('data', (d) => appendFileSync(viteLog, d))

  await waitUrl(`${BACKEND}/campaigns`, 'backend')
  await waitUrl(`${FRONT}/api/campaigns`, 'frontend (proxy)')

  const createA = await api('/campaigns', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Campanha E2E A', description: 'Teste E2E' }) })
  const createB = await api('/campaigns', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Campanha E2E B', description: 'Teste E2E' }) })
  const idA = createA.body?.campaign?.id ?? createA.body?.id
  const idB = createB.body?.campaign?.id ?? createB.body?.id
  assert.ok(idA && idB, `não obtive os ids das campanhas: ${JSON.stringify(createA.body).slice(0, 200)}`)

  assert.ok(existsSync(EDGE), `Microsoft Edge não encontrado em ${EDGE}`)
  browser = await chromium.launch({ executablePath: EDGE, headless: true })
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'pt-BR' })
  page = await context.newPage()
  const consoleErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })

  await page.goto(FRONT)
  await page.locator('.campaign-item, .narrative-empty').first().waitFor()

  console.log('Fluxo do chat real:')
  await check('criação de campanha temporária pela interface (Nova campanha)', async () => {
    await page.getByRole('button', { name: /Nova campanha/ }).click()
    await page.getByLabel('Nome da campanha').fill('Campanha E2E UI')
    await page.getByRole('button', { name: 'Criar campanha' }).click()
    await page.locator('.campaign-item', { hasText: 'Campanha E2E UI' }).waitFor()
  })
  await check('campanha nova abre com estado vazio verdadeiro', async () => {
    await openCampaign('Campanha E2E A')
    await page.getByText('Nenhuma mensagem nesta campanha').waitFor()
  })
  await check('ação do jogador sem narrador configurado: bloqueada, nada gravado e o motivo aparece na tela', async () => {
    await page.getByText('Narrador não configurado', { exact: true }).first().waitFor()
    await composer().fill('Ação sem narrador configurado.')
    assert.equal(await sendButton().isDisabled(), true, 'o envio de uma ação fica bloqueado sem narrador')
    await page.getByText(/Narrador não configurado\. Nenhuma narração foi iniciada/).first().waitFor()
    const all = await api(`/campaigns/${idA}/narrative/messages?latest=true&limit=500`)
    assert.equal(all.body.messages.length, 0, 'nada foi gravado: a ação não entrou pelo caminho direto')
    await composer().fill('')
  })
  await check('jogador envia mensagem: aparece e o campo é limpo', async () => {
    // Este roteiro testa o narrador manual de teste. Uma ação do jogador (tipo Ação) já recebe resposta automática
    // do narrador (coberta por narrativeCycle.e2e.mjs); por isso a mensagem inicial aqui é um Diálogo, sem resposta automática.
    await openManual()
    await kindSelect().selectOption('dialogue')
    await composer().fill('Abro a porta da taverna.')
    await sendButton().click()
    await page.getByText('Abro a porta da taverna.', { exact: true }).waitFor()
    await page.waitForFunction(() => document.querySelector('textarea')?.value === '', null, { timeout: 5000 })
  })
  await shot('01-chat-desktop-primeira-mensagem')
  await check('resposta do narrador de teste: vínculo, identificação e tipo Narração selecionado sozinho', async () => {
    await page.getByRole('button', { name: /Escolher a mensagem #1 / }).click()
    assert.equal(await kindSelect().inputValue(), 'narration', 'o tipo deve ser Narração ao responder como narrador')
    await composer().fill('A dobradiça range.')
    await sendButton().click()
    await page.getByText('A dobradiça range.', { exact: true }).waitFor()
    await page.getByText('Narrador (teste manual)').first().waitFor()
  })
  await check('rodada completa: contada pela API e exibida na tela', async () => {
    const rounds = await api(`/campaigns/${idA}/narrative/rounds`)
    assert.equal(rounds.body.completedRounds, 1)
    await page.getByText('1 rodada completa').waitFor()
  })
  await check('resposta manual sem vínculo: gravada, avisada e não conta como rodada', async () => {
    await openManual()
    await roleSelect().selectOption('gm')
    await composer().fill('Narração sem vínculo.')
    await sendButton().click()
    await page.getByText('Narração sem vínculo.', { exact: true }).waitFor()
    const rounds = await api(`/campaigns/${idA}/narrative/rounds`)
    assert.equal(rounds.body.completedRounds, 1, 'narração sem vínculo não pode contar rodada')
  })
  await check('recarregar a página mantém as mensagens do banco', async () => {
    await page.reload()
    await openCampaign('Campanha E2E A')
    await page.getByText('Abro a porta da taverna.', { exact: true }).waitFor()
    await page.getByText('A dobradiça range.', { exact: true }).waitFor()
  })
  await check('rascunho sobrevive ao recarregamento real da página', async () => {
    await composer().fill('Rascunho antes de recarregar')
    await page.reload()
    await openCampaign('Campanha E2E A')
    await page.getByText('Abro a porta da taverna.', { exact: true }).waitFor()
    assert.equal(await composer().inputValue(), 'Rascunho antes de recarregar')
    await composer().fill('')
  })
  await check('campanha B fica isolada e vazia', async () => {
    await openCampaign('Campanha E2E B')
    await page.getByText('Nenhuma mensagem nesta campanha').waitFor()
    assert.equal(await page.getByText('Abro a porta da taverna.', { exact: true }).count(), 0)
  })
  await check('rascunho fica por campanha: some na B e volta na A', async () => {
    await openCampaign('Campanha E2E A')
    await composer().fill('Rascunho que não pode ir para B')
    await openCampaign('Campanha E2E B')
    assert.equal(await composer().inputValue(), '')
    await openCampaign('Campanha E2E A')
    assert.equal(await composer().inputValue(), 'Rascunho que não pode ir para B')
    await composer().fill('')
  })
  await check('falha de rede no envio: resultado incerto, texto preservado e nenhum reenvio automático', async () => {
    // Este caso exercita o registro direto (/messages), usado pelos tipos que não são Ação. Ações passam por /turns
    // e têm o próprio teste de envio incerto em narrativeCycle.e2e.mjs.
    await openManual()
    await kindSelect().selectOption('dialogue')
    await page.route('**/api/campaigns/*/narrative/messages', (route) => (route.request().method() === 'POST' ? route.abort('failed') : route.continue()))
    await composer().fill('Mensagem com falha de rede')
    await sendButton().click()
    await page.getByRole('button', { name: 'Verificar no histórico' }).waitFor()
    assert.equal(await composer().inputValue(), 'Mensagem com falha de rede')
    assert.equal(await renderedCount('Mensagem com falha de rede'), 0)
    await page.unroute('**/api/campaigns/*/narrative/messages')
    await page.getByRole('button', { name: 'Verificar no histórico' }).click()
    await page.getByText('A mensagem não foi encontrada no histórico').waitFor()
    assert.equal(await renderedCount('Mensagem com falha de rede'), 0, 'a verificação não pode inventar a mensagem')
    assert.equal(await composer().inputValue(), 'Mensagem com falha de rede')
    await sendButton().click()
    await page.waitForFunction(() => document.body.innerText.split('Mensagem com falha de rede').length - 1 === 1, null, { timeout: 10000 })
    assert.equal(await composer().inputValue(), '')
  })
  await check('duplo clique em Enviar grava uma única vez (proteção contra duplicação)', async () => {
    await composer().fill('Duplo clique em enviar')
    await sendButton().dblclick()
    await page.waitForFunction(() => document.body.innerText.split('Duplo clique em enviar').length - 1 === 1, null, { timeout: 10000 })
    await page.waitForTimeout(800)
    assert.equal(await renderedCount('Duplo clique em enviar'), 1)
    const all = await api(`/campaigns/${idA}/narrative/messages?latest=true&limit=500`)
    assert.equal(all.body.messages.filter((m) => m.content === 'Duplo clique em enviar').length, 1, 'o banco deve ter uma única gravação')
  })
  await check('erro de conexão ao carregar: mensagem, Tentar novamente e recuperação', async () => {
    const isLatest = (url) => url.pathname.endsWith('/narrative/messages') && url.searchParams.get('latest') === 'true'
    await page.route(isLatest, (route) => route.abort('failed'))
    await openCampaign('Campanha E2E B')
    await openCampaign('Campanha E2E A')
    await page.getByRole('button', { name: 'Tentar novamente' }).waitFor()
    await page.unroute(isLatest)
    await page.getByRole('button', { name: 'Tentar novamente' }).click()
    await page.getByText('Abro a porta da taverna.', { exact: true }).waitFor()
  })
  await check('exclusão de campanha com histórico: a interface bloqueia o botão, nada é removido e o servidor recusa (409)', async () => {
    await page.getByRole('button', { name: 'Excluir campanha Campanha E2E A' }).click()
    await page.getByText('tem histórico narrativo e não pode ser excluída').waitFor()
    await page.getByLabel(/Para confirmar/).fill('Campanha E2E A')
    assert.equal(await page.getByRole('button', { name: 'Excluir permanentemente' }).isDisabled(), true, 'com histórico narrativo o botão precisa ficar bloqueado')
    await page.getByRole('button', { name: 'Cancelar' }).click()
    await page.locator('.campaign-item', { hasText: 'Campanha E2E A' }).waitFor()
    const direct = await api(`/campaigns/${idA}`, { method: 'DELETE' })
    assert.equal(direct.status, 409, 'o servidor precisa recusar a exclusão mesmo sem a interface')
    const list = await api('/campaigns')
    assert.ok(list.body.campaigns.some((c) => c.id === idA), 'a campanha com histórico precisa continuar existindo')
    const messages = await api(`/campaigns/${idA}/narrative/messages?latest=true&limit=500`)
    assert.ok(messages.body.messages.length > 0, 'o histórico precisa continuar existindo')
  })
  await check('exclusão de campanha sem histórico pela interface remove a campanha', async () => {
    await page.getByRole('button', { name: 'Excluir campanha Campanha E2E UI' }).click()
    await page.getByLabel(/Para confirmar/).fill('Campanha E2E UI')
    await page.getByRole('button', { name: 'Excluir permanentemente' }).click()
    await page.locator('.campaign-item', { hasText: 'Campanha E2E UI' }).waitFor({ state: 'detached' })
  })
  await check('histórico grande: últimas mensagens, depois anteriores sem perder a ordem (262 mensagens)', async () => {
    for (let i = 1; i <= 260; i += 1) await postPlayer(idA, `Mensagem em massa ${i}`)
    await page.reload()
    await openCampaign('Campanha E2E A')
    await page.getByText('Mensagem em massa 260', { exact: true }).waitFor()
    assert.equal(await page.getByText('Mensagem em massa 1', { exact: true }).count(), 0)
    await page.getByRole('button', { name: 'Carregar mensagens anteriores' }).click()
    await page.getByText('Mensagem em massa 61', { exact: true }).waitFor()
    assert.equal(await page.getByText('Mensagem em massa 1', { exact: true }).count(), 0)
  })
  await shot('02-chat-desktop-historico-paginado')

  await page.setViewportSize({ width: 375, height: 812 })
  await page.reload()
  await openCampaign('Campanha E2E A')
  await page.getByText('Mensagem em massa 260', { exact: true }).waitFor()
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  assert.ok(overflow <= 0, `rolagem horizontal de ${overflow}px no celular`)
  await shot('03-chat-celular-375')
  await check('texto longo sem espaços quebra dentro do balão e não gera rolagem horizontal (celular)', async () => {
    await postPlayer(idA, 'Palavra' + 'x'.repeat(300) + ' fim do texto longo')
    await page.reload()
    await openCampaign('Campanha E2E A')
    await page.getByText('fim do texto longo').last().waitFor()
    await page.waitForTimeout(500)
    const widthOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    assert.ok(widthOverflow <= 0, `rolagem horizontal de ${widthOverflow}px com texto longo`)
    await page.locator('[aria-label="Compor mensagem"]').scrollIntoViewIfNeeded()
    await page.waitForTimeout(400)
    await shot('04-chat-celular-composer-texto-longo')
  })
  await check('Markdown e HTML seguro: formatação aparece, conteúdo perigoso não executa e o texto original fica guardado', async () => {
    const payload = '**Negrito E2E** e <script>window.__e2e_pwned = true</script><img src="https://exemplo.invalido/x.png" onerror="window.__e2e_pwned = true">fim do markdown'
    await postPlayer(idA, payload)
    await page.reload()
    await openCampaign('Campanha E2E A')
    await page.locator('.narrative-text strong', { hasText: 'Negrito E2E' }).last().waitFor()
    assert.equal(await page.evaluate(() => window.__e2e_pwned === true), false, 'script ou evento de imagem executou')
    assert.equal(await page.locator('.narrative-text script').count(), 0, 'script apareceu na tela')
    assert.equal(await page.locator('.narrative-text img').count(), 0, 'imagem externa apareceu na tela')
    assert.equal(await renderedCount('**Negrito E2E**'), 0, 'o marcador Markdown não deveria aparecer como texto')
    const history = await api(`/campaigns/${idA}/narrative/messages?latest=true&limit=500`)
    const stored = history.body.messages.find((m) => m.content.includes('Negrito E2E'))
    assert.equal(stored?.content, payload, 'o texto original precisa ficar guardado sem alteração')
  })
  await page.setViewportSize({ width: 1366, height: 768 })
  await check('Campaign Summary continua funcionando na tela de notas ao lado do chat (versão 1 gravada)', async () => {
    await openCampaign('Campanha E2E A')
    await page.getByRole('button', { name: 'Notas da campanha' }).click()
    await page.getByRole('tab', { name: 'Campaign Summary' }).click()
    await page.getByLabel(/Resumo \(Markdown\)/).fill('Resumo E2E da campanha A')
    await page.getByRole('button', { name: 'Criar resumo' }).click()
    await page.locator('.summary-panel .badge', { hasText: 'Versão 1' }).waitFor()
    const summary = await api(`/campaigns/${idA}/summary`)
    assert.equal(summary.body.summary.content, 'Resumo E2E da campanha A')
    await page.getByRole('button', { name: 'Fechar notas da campanha' }).click()
  })
  await check('visual: desktop largo (1920) e estado vazio (1366) com capturas', async () => {
    await page.setViewportSize({ width: 1920, height: 1080 })
    await page.reload()
    await openCampaign('Campanha E2E A')
    await page.getByText('Mensagem em massa 260', { exact: true }).waitFor()
    await page.waitForTimeout(400)
    await shot('05-desktop-largo-1920')
    await page.setViewportSize({ width: 1366, height: 768 })
    await openCampaign('Campanha E2E B')
    await page.getByText('Nenhuma mensagem nesta campanha').waitFor()
    await page.waitForTimeout(400)
    await shot('06-estado-vazio-1366')
  })
  await check('visual: migração pendente (503 com código) explica, não mostra dados e não permite envio', async () => {
    const isLatest = (url) => url.pathname.endsWith('/narrative/messages') && url.searchParams.get('latest') === 'true'
    const handler = (route) =>
      route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'O histórico narrativo ainda não está disponível neste banco.', code: 'narrative_migration_pending' }),
      })
    await page.route(isLatest, handler)
    await page.reload()
    await openCampaign('Campanha E2E A')
    await page.getByText('Histórico narrativo indisponível').waitFor()
    await page.waitForTimeout(400)
    await shot('07-migracao-pendente-503')
    assert.equal(await page.getByText('Mensagem em massa 260', { exact: true }).count(), 0)
    await page.unroute(isLatest, handler)
    await page.reload()
    await openCampaign('Campanha E2E A')
    await page.getByText('Mensagem em massa 260', { exact: true }).waitFor()
  })

  // --- COMANDO 072-F: homologação visual e de segurança do renderizador narrativo ---
  const homCreated = await api('/campaigns', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Homologação 072-F', description: 'Campanha temporária da homologação do renderizador' }),
  })
  assert.equal(homCreated.status, 201, `criação da campanha de homologação falhou: ${homCreated.status}`)
  const idH = homCreated.body.campaign.id

  const DIALOGUE_YELLOW = '<span style="color:#F8DD5C"><b>"Diálogo do NPC"</b></span>'
  const DIALOGUE_GREEN = '<span style="color:#6FCF7A"><b>"Fala da guarda"</b></span>'
  const MIXED_LONG = [
    '<p align="center"><span style="font-size:1.4em; color:#F8DD5C">Destaque centralizado</span></p>',
    'O vento entrou pela janela, e a vela tremeu.',
    '- item com **negrito**\n- item com <u>sublinhado</u> e <s>tachado</s>\n- item com <mark>destaque</mark>, H<sub>2</sub>O e x<sup>2</sup>',
    '> Citação: "o silêncio tem peso".',
    '| Nome | Papel |\n| --- | --- |\n| Brenna | Guia |\n| Aldric | Guarda |',
    '---',
    '<span style="background-color:#2A3B4C; color:#E6EDF5">trecho com fundo</span> e uma linha\nquebrada aqui.',
    'Fim do texto misto.',
  ].join('\n\n')
  const BLOCKED = 'Texto que continua legível <script>window.__e2e_pwned = true</script><img src="https://exemplo.invalido/x.png" onerror="window.__e2e_pwned = true"> com <iframe src="https://exemplo.invalido">fallback</iframe> e <a href="javascript:alert(1)">link falso</a>.'
  const PRESERVE = 'Linha\tcom tab   e  espaços\nsegunda linha com "aspas" & sinais < > e *asteriscos* soltos'
  const HOMOLOG = [
    { role: 'gm', kind: 'dialogue', authorName: 'Mestre', content: DIALOGUE_YELLOW },
    { role: 'gm', kind: 'dialogue', authorName: 'Guarda', content: DIALOGUE_GREEN },
    { role: 'gm', kind: 'narration', content: '# Capítulo 3: A Torre Silenciosa\n\n## Subtítulo da cena\n\n### Seção menor' },
    { role: 'gm', kind: 'note', content: '<div data-rt="hud">\n\n**Vida** 18/20 · **Ouro** 42 · **Local** Torre Norte\n\n</div>' },
    { role: 'gm', kind: 'note', content: '<div data-rt="world">\n\n**Clima:** chuva forte\n\n**Maré:** alta às 22h\n\n</div>' },
    { role: 'player', kind: 'note', authorName: 'Aldric', content: '<div data-rt="phone">\n\nAldric: não confie no mapa.\n\n</div>' },
    { role: 'gm', kind: 'roll', content: '<div data-rt="system">\n\nRolagem 1d20 = **17** (sucesso parcial)\n\n</div>' },
    { role: 'gm', kind: 'note', content: '<details data-rt="tracker">\n<summary>Trama: o selo da torre</summary>\n\nO selo foi quebrado na noite de chuva. Três pessoas sabem disso.\n\n</details>' },
    { role: 'gm', kind: 'narration', content: '<div data-rt="document">\n\n**Carta selada**\n\nSe você lê isto, a torre já não é segura. — *E.*\n\n</div>' },
    { role: 'gm', kind: 'narration', content: MIXED_LONG },
    { role: 'gm', kind: 'narration', content: BLOCKED },
    { role: 'player', kind: 'action', content: PRESERVE },
    { role: 'gm', kind: 'narration', content: 'Fim da homologação 072-F.' },
  ]
  const stored = []
  for (const item of HOMOLOG) stored.push(await postNarrative(idH, item))

  await check('homologação 072-F: cores, títulos, componentes, Markdown e HTML combinados aparecem como esperado', async () => {
    await page.reload()
    await openCampaign('Homologação 072-F')
    await page.getByText('Fim da homologação 072-F').waitFor()
    await page.waitForTimeout(300)
    const found = await page.evaluate(() => {
      const spanWith = (text) => [...document.querySelectorAll('.narrative-text span')].find((s) => s.textContent.includes(text))
      const style = (el, prop) => (el ? getComputedStyle(el)[prop] : null)
      const h1 = [...document.querySelectorAll('.narrative-text h1')][0]
      const h2 = [...document.querySelectorAll('.narrative-text h2')][0]
      const h3 = [...document.querySelectorAll('.narrative-text h3')][0]
      const hud = document.querySelector('.narrative-text .rt-hud')
      const world = document.querySelector('.narrative-text .rt-world')
      const phone = document.querySelector('.narrative-text .rt-phone')
      const system = document.querySelector('.narrative-text .rt-system')
      const docEl = document.querySelector('.narrative-text .rt-document')
      const tracker = document.querySelector('details.rt-tracker')
      const centered = [...document.querySelectorAll('.narrative-text p')].find((p) => p.textContent.includes('Destaque centralizado'))
      const bigSpan = spanWith('Destaque centralizado')
      const mark = document.querySelector('.narrative-text mark')
      const bgSpan = spanWith('trecho com fundo')
      const monoVar = getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim()
      return {
        yellow: style(spanWith('Diálogo do NPC'), 'color'),
        green: style(spanWith('Fala da guarda'), 'color'),
        h1: parseFloat(style(h1, 'fontSize')),
        h2: parseFloat(style(h2, 'fontSize')),
        h3: parseFloat(style(h3, 'fontSize')),
        hudDisplay: style(hud, 'display'),
        hudUpper: style(hud, 'textTransform'),
        worldDisplay: style(world, 'display'),
        worldLabel: world ? getComputedStyle(world, '::before').content : null,
        phoneRadius: style(phone, 'borderTopLeftRadius'),
        phoneLabel: phone ? getComputedStyle(phone, '::before').content : null,
        systemBorder: style(system, 'borderLeftWidth'),
        systemFont: style(system, 'fontFamily'),
        monoVar,
        docBackground: style(docEl, 'backgroundColor'),
        docColor: style(docEl, 'color'),
        trackerOpen: tracker ? tracker.open : null,
        centerAlign: style(centered, 'textAlign'),
        bigRatio: bigSpan ? parseFloat(style(bigSpan, 'fontSize')) / parseFloat(style(centered, 'fontSize')) : null,
        markBackground: style(mark, 'backgroundColor'),
        bgSpan: style(bgSpan, 'backgroundColor'),
      }
    })
    assert.equal(found.yellow, 'rgb(248, 221, 92)', 'diálogo amarelo deve aparecer amarelo')
    assert.equal(found.green, 'rgb(111, 207, 122)', 'diálogo verde deve aparecer verde')
    assert.ok(found.h1 > found.h2 && found.h2 > found.h3, `títulos em tamanhos diferentes: ${found.h1} > ${found.h2} > ${found.h3}`)
    assert.equal(found.hudDisplay, 'flex', 'HUD narrativo com layout próprio')
    assert.equal(found.hudUpper, 'uppercase', 'HUD em maiúsculas')
    assert.equal(found.worldDisplay, 'grid', 'painel de estado do mundo com layout em grade')
    assert.ok(found.worldLabel.includes('Estado do mundo'), `rótulo do painel: ${found.worldLabel}`)
    assert.equal(found.phoneRadius, '18px', 'mensagem de celular com cantos arredondados')
    assert.ok(found.phoneLabel.includes('Mensagem de celular'), `rótulo do celular: ${found.phoneLabel}`)
    assert.equal(found.systemBorder, '3px', 'registro de sistema com borda lateral')
    assert.equal(found.systemFont, found.monoVar, 'registro de sistema com fonte monoespaçada do tema')
    assert.equal(found.docBackground, 'rgb(243, 234, 212)', 'documento com fundo de papel')
    assert.equal(found.docColor, 'rgb(42, 33, 22)', 'documento com texto escuro')
    assert.equal(found.trackerOpen, false, 'rastreador começa recolhido')
    assert.equal(found.centerAlign, 'center', 'alinhamento centralizado seguro')
    assert.ok(Math.abs(found.bigRatio - 1.4) < 0.01, `fonte controlada em 1,4em: razão ${found.bigRatio}`)
    assert.equal(found.markBackground, 'rgba(201, 164, 92, 0.3)', 'destaque com mark')
    assert.equal(found.bgSpan, 'rgb(42, 59, 76)', 'fundo em cor hexadecimal')
    await page.locator('.narrative-scroll').evaluate((el) => {
      el.scrollTop = 0
    })
    await page.waitForTimeout(300)
    await shot('08a-topo-cores-titulos-1366')
    await page.locator('.rt-phone').scrollIntoViewIfNeeded()
    await page.waitForTimeout(300)
    await shot('08b-celular-sistema-documento-1366')
    await page.locator('.narrative-scroll').evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    await page.waitForTimeout(300)
    await shot('08c-fim-texto-misto-1366')
  })

  await check('rastreador expansível: expande e recolhe pelo resumo, mostrando e escondendo o conteúdo', async () => {
    const tracker = page.locator('details.rt-tracker')
    const hidden = page.getByText('O selo foi quebrado na noite de chuva.')
    assert.equal(await hidden.isVisible(), false, 'conteúdo deve começar escondido')
    await tracker.locator('summary').click()
    await hidden.waitFor({ state: 'visible' })
    assert.equal(await tracker.evaluate((d) => d.open), true, 'rastreador aberto após o clique')
    await page.waitForTimeout(200)
    await shot('09-rastreador-expandido-072f')
    await tracker.locator('summary').click()
    await hidden.waitFor({ state: 'hidden' })
    assert.equal(await tracker.evaluate((d) => d.open), false, 'rastreador recolhido após novo clique')
  })

  await check('conteúdo bloqueado: script, imagem, iframe e link falso não executam nem aparecem; o texto continua legível', async () => {
    const blockedRoot = page.locator('.narrative-text', { hasText: 'Texto que continua legível' }).last()
    assert.equal(await blockedRoot.locator('script').count(), 0, 'script apareceu na tela')
    assert.equal(await blockedRoot.locator('img').count(), 0, 'imagem externa apareceu na tela')
    assert.equal(await blockedRoot.locator('iframe').count(), 0, 'iframe apareceu na tela')
    assert.equal(await blockedRoot.locator('a[href^="javascript"]').count(), 0, 'link javascript: apareceu')
    assert.equal(await page.evaluate(() => window.__e2e_pwned === true), false, 'código de exemplo executou')
    assert.equal(await page.getByText('Texto que continua legível', { exact: false }).count() > 0, true, 'texto legível sumiu')
    assert.equal(await page.getByText('link falso', { exact: true }).count() > 0, true, 'texto do link falso sumiu')
    await page.setViewportSize({ width: 375, height: 812 })
    await page.waitForTimeout(300)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    assert.ok(overflow <= 0, `rolagem horizontal de ${overflow}px no celular com a homologação`)
    await page.locator('.narrative-scroll').scrollIntoViewIfNeeded()
    await page.locator('.narrative-scroll').evaluate((el) => {
      el.scrollTop = 0
    })
    await page.waitForTimeout(300)
    await shot('10-homologacao-072f-375')
    await page.setViewportSize({ width: 1366, height: 768 })
  })

  await check('preservação: o texto gravado no banco é idêntico ao enviado (tabs, espaços, quebras e marcações)', async () => {
    const history = await api(`/campaigns/${idH}/narrative/messages?latest=true&limit=500`)
    const byId = new Map(history.body.messages.map((m) => [m.id, m.content]))
    for (const item of stored) {
      assert.equal(byId.get(item.id), item.content, `conteúdo alterado na gravação (mensagem #${item.sequence})`)
    }
    const preserved = stored.find((item) => item.content === PRESERVE)
    assert.ok(preserved, 'a mensagem com tabulações não foi gravada')
    assert.equal(byId.get(preserved.id), PRESERVE, 'tabulações e espaços precisam continuar no texto guardado')
  })

  await check('Campaign Summary 072-F: pré-visualização formatada, versões antigas formatadas, edição preservada e HTML bloqueado', async () => {
    await page.getByRole('button', { name: 'Notas da campanha' }).click()
    await page.getByRole('tab', { name: 'Campaign Summary' }).click()
    const v1 = 'Resumo **formatado** com <span style="color:#F8DD5C">cor</span> e <script>window.__e2e_pwned = true</script>fim.'
    await page.getByLabel(/Resumo \(Markdown\)/).fill(v1)
    await page.getByRole('button', { name: 'Criar resumo' }).click()
    await page.locator('.summary-panel .badge', { hasText: 'Versão 1' }).waitFor()
    await page.getByRole('button', { name: 'Pré-visualizar', exact: true }).click()
    const preview = page.getByRole('region', { name: 'Pré-visualização do resumo' })
    await preview.locator('strong', { hasText: 'formatado' }).waitFor()
    assert.equal(await preview.locator('script').count(), 0, 'script apareceu na pré-visualização')
    assert.equal(await page.evaluate(() => window.__e2e_pwned === true), false, 'script do Summary executou')
    await page.getByRole('button', { name: 'Editar', exact: true }).click()
    const editor = page.getByLabel(/Resumo \(Markdown\)/)
    assert.equal(await editor.inputValue(), v1, 'pré-visualizar não pode alterar o texto digitado')
    const v2 = 'Versão editada **original** sem alterações  (dois espaços)\n\n\tcom tab'
    await editor.fill(v2)
    await page.getByRole('button', { name: 'Salvar nova versão' }).click()
    await page.locator('.summary-panel .badge', { hasText: 'Versão 2' }).waitFor()
    const saved = await api(`/campaigns/${idH}/summary`)
    assert.equal(saved.body.summary.content, v2, 'o texto editado precisa ser gravado exatamente como digitado')
    await page.getByRole('button', { name: 'Ver a versão 1' }).click()
    const viewer1 = page.getByRole('region', { name: 'Versão 1, somente leitura' })
    await viewer1.locator('strong', { hasText: 'formatado' }).waitFor()
    assert.equal(await viewer1.locator('script').count(), 0, 'script apareceu na versão antiga')
    await page.getByRole('button', { name: 'Fechar versão' }).click()
    const v1Stored = await api(`/campaigns/${idH}/summary/revisions/1`)
    assert.equal(v1Stored.body.revision.content, v1, 'a versão 1 precisa continuar exatamente como foi gravada')
  })

  await check('desempenho: pré-visualização de resumo com 160.000 caracteres, limite atual (ambiente isolado)', async () => {
    const unit = 'Parágrafo **negrito**, texto <span style="color:#F8DD5C">colorido</span> e linha simples.\n\n'
    const big = unit.repeat(Math.ceil(160000 / unit.length)).slice(0, 160000)
    assert.equal(big.length, 160000)
    const put = await api(`/campaigns/${idH}/summary`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: big, expectedVersion: 2 }),
    })
    assert.equal(put.status, 200, `gravação do resumo grande falhou: ${put.status}`)
    await page.reload()
    await openCampaign('Homologação 072-F')
    await page.getByRole('button', { name: 'Notas da campanha' }).click()
    await page.getByRole('tab', { name: 'Campaign Summary' }).click()
    await page.getByRole('button', { name: 'Pré-visualizar', exact: true }).waitFor()
    const started = Date.now()
    await page.getByRole('button', { name: 'Pré-visualizar', exact: true }).click()
    await page.getByRole('region', { name: 'Pré-visualização do resumo' }).locator('strong').first().waitFor()
    const ms = Date.now() - started
    console.log(`Desempenho: pré-visualização de 160.000 caracteres em ${ms} ms (clique até a tela)`)
    assert.ok(ms < 15000, `pré-visualização lenta demais: ${ms} ms`)
    await page.getByRole('button', { name: 'Editar', exact: true }).click()
    await page.getByRole('button', { name: 'Fechar notas da campanha' }).click()
  })

  console.log(`Erros de console do navegador (informativo): ${consoleErrors.length}`)
  for (const text of consoleErrors) console.log(`  console: ${text.slice(0, 200)}`)
}

let failed = false
try {
  await main()
} catch (error) {
  failed = true
  console.error(error)
} finally {
  if (browser) await browser.close().catch(() => undefined)
  for (const child of children) stopTree(child)
  const passed = results.filter((r) => r.ok).length
  console.log(`E2E: ${passed}/${results.length} verificações passaram.`)
  if (!failed) rmSync(root, { recursive: true, force: true })
  else console.log(`Pasta temporária mantida para diagnóstico: ${root}`)
  process.exitCode = failed ? 1 : 0
}