// Retratos das NPC Cards: validação por bytes, 40 MB, miniatura, substituição, remoção e limpeza ao excluir. Tudo em pasta temporária.
import { createTestSandbox } from './db/writeGuard.js'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import type { FastifyInstance } from 'fastify'
import { buildApp } from './app.js'
import { createCampaign } from './db/campaignRepository.js'
import { MAIN_DATABASE_PATH, openDatabase } from './db/connection.js'
import { migrations, runMigrations } from './db/migrations.js'
import { createNarratorRuntime } from './narrativeTurnRoutes.js'
import { NPC_PORTRAIT_MAX_BYTES } from './npcPortraitRoutes.js'
import { removeCampaignFiles } from './campaignFiles.js'

const tempDir = createTestSandbox('realm-tabletop-npc-portrait-')
after(() => rmSync(tempDir, { recursive: true, force: true }))
let counter = 0
const headers = { host: '127.0.0.1:3001', 'content-type': 'application/octet-stream' }

// Cabeçalho PNG mínimo com a dimensão pedida (o servidor lê só o cabeçalho, como na imagem real).
function png(width: number, height: number, extra = 0): Buffer {
  const head = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0)
  head.writeUInt32BE(13, 8)
  head.write('IHDR', 12, 'ascii')
  head.writeUInt32BE(width, 16)
  head.writeUInt32BE(height, 20)
  return extra > 0 ? Buffer.concat([head, Buffer.alloc(extra)]) : head
}
const JPEG_HEAD = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x10, 0x00, 0x10, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01])

function setup() {
  counter += 1
  const path = join(tempDir, `db-${counter}.sqlite`)
  assert.notEqual(path, MAIN_DATABASE_PATH)
  const db = openDatabase(path)
  runMigrations(db, migrations)
  const campaign = createCampaign(db, { name: 'Retratos', description: null }).id
  db.close()
  const appData = join(tempDir, `appdata-${counter}`)
  mkdirSync(appData, { recursive: true })
  return { path, campaign, appData }
}

async function withApp<T>(path: string, appData: string, run: (app: FastifyInstance) => Promise<T>): Promise<T> {
  const app = buildApp({ databasePath: path, logger: false, narrator: createNarratorRuntime({ provider: null, environment: { APPDATA: appData } }) })
  await app.ready()
  try {
    return await run(app)
  } finally {
    await app.close()
  }
}

async function newCard(app: FastifyInstance, campaign: string, name = 'Shanks') {
  const res = await app.inject({ method: 'POST', url: `/campaigns/${campaign}/npc-cards`, payload: { name, color: null, description: '**Imperador** do mar com cicatriz', role: '', appearance: '', personality: '', relations: '', notes: '', tags: ['pirata'], enabled: true } })
  assert.equal(res.statusCode, 201)
  return (res.json() as { card: { id: string } }).card.id
}

const url = (c: string, n: string, size = 'full') => `/campaigns/${c}/npc-cards/${n}/portrait?size=${size}`

describe('retratos das NPC Cards', () => {
  it('envia, serve com cabeçalhos seguros, mostra na lista com trecho da descrição e remove', async () => {
    const { path, campaign, appData } = setup()
    await withApp(path, appData, async (app) => {
      const id = await newCard(app, campaign)
      assert.equal((await app.inject({ method: 'GET', url: url(campaign, id), headers })).statusCode, 404)
      const put = await app.inject({ method: 'PUT', url: url(campaign, id), headers, payload: png(800, 1200) })
      assert.equal(put.statusCode, 200)
      assert.deepEqual([put.json().width, put.json().height], [800, 1200])
      const thumb = await app.inject({ method: 'PUT', url: url(campaign, id, 'thumb'), headers, payload: png(256, 384) })
      assert.equal(thumb.statusCode, 200)
      const read = await app.inject({ method: 'GET', url: url(campaign, id, 'thumb'), headers })
      assert.equal(read.statusCode, 200)
      assert.equal(read.headers['content-type'], 'image/png')
      assert.equal(read.headers['x-content-type-options'], 'nosniff')
      const list = (await app.inject({ method: 'GET', url: `/campaigns/${campaign}/npc-cards` })).json() as { cards: Array<{ excerpt: string; portrait: { hasPortrait: boolean; hasThumb: boolean; version: number } }> }
      assert.equal(list.cards[0].portrait.hasPortrait, true)
      assert.equal(list.cards[0].portrait.hasThumb, true)
      assert.equal(list.cards[0].excerpt, 'Imperador do mar com cicatriz')
      assert.equal((await app.inject({ method: 'DELETE', url: `/campaigns/${campaign}/npc-cards/${id}/portrait`, headers })).json().removed, true)
      assert.equal((await app.inject({ method: 'GET', url: url(campaign, id), headers })).statusCode, 404)
      const after = (await app.inject({ method: 'GET', url: `/campaigns/${campaign}/npc-cards` })).json() as { cards: Array<{ portrait: { hasPortrait: boolean } }> }
      assert.equal(after.cards[0].portrait.hasPortrait, false)
    })
  })

  it('recusa executável renomeado, SVG, vazio, dimensões absurdas e ficha inexistente; o conteúdo vale, não o nome', async () => {
    const { path, campaign, appData } = setup()
    await withApp(path, appData, async (app) => {
      const id = await newCard(app, campaign)
      const send = (payload: Buffer, size = 'full') => app.inject({ method: 'PUT', url: url(campaign, id, size), headers, payload })
      assert.equal((await send(Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200)]))).statusCode, 415, 'executável com cara de imagem')
      assert.equal((await send(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))).statusCode, 415)
      assert.equal((await send(Buffer.from('<html></html>'))).statusCode, 415)
      assert.equal((await send(Buffer.alloc(0))).statusCode, 400)
      assert.equal((await send(png(13000, 100))).statusCode, 413)
      assert.equal((await send(png(9000, 9000))).statusCode, 413, 'acima de 40 megapixels')
      assert.equal((await send(png(2000, 2000), 'thumb')).statusCode, 413, 'miniatura grande demais')
      const ghost = await app.inject({ method: 'PUT', url: url(campaign, '99999999-9999-4999-8999-999999999999'), headers, payload: png(10, 10) })
      assert.equal(ghost.statusCode, 404)
      const json = await app.inject({ method: 'PUT', url: url(campaign, id), headers: { ...headers, 'content-type': 'application/json' }, payload: { dataBase64: 'AAAA' } })
      assert.equal(json.statusCode, 415, 'só binário')
      assert.equal(existsSync(join(appData, 'RealmTabletop', 'portraits')), false, 'nada gravado nas recusas')
    })
  })

  it('aceita até 40 MB e recusa acima; substituir troca o formato e apaga a miniatura antiga', async () => {
    const { path, campaign, appData } = setup()
    await withApp(path, appData, async (app) => {
      const id = await newCard(app, campaign)
      const big = await app.inject({ method: 'PUT', url: url(campaign, id), headers, payload: png(4000, 3000, NPC_PORTRAIT_MAX_BYTES - 33) })
      assert.equal(big.statusCode, 200, 'exatamente 40 MB')
      const over = await app.inject({ method: 'PUT', url: url(campaign, id), headers, payload: png(4000, 3000, NPC_PORTRAIT_MAX_BYTES) })
      assert.equal(over.statusCode, 413)
      await app.inject({ method: 'PUT', url: url(campaign, id, 'thumb'), headers, payload: png(200, 200) })
      const replaced = await app.inject({ method: 'PUT', url: url(campaign, id), headers, payload: JPEG_HEAD })
      assert.equal(replaced.statusCode, 200)
      const files = readdirSync(join(appData, 'RealmTabletop', 'portraits'))
      assert.deepEqual(files.map((f) => f.replace(/^npc-[0-9a-f-]+-[0-9a-f-]+/, '')), ['.jpg'], 'só o JPEG novo; PNG e miniatura antigos saíram')
      assert.equal((await app.inject({ method: 'GET', url: url(campaign, id, 'thumb'), headers })).statusCode, 404)
    })
  })

  it('bloqueia host de fora; excluir a ficha e a campanha limpa os arquivos', async () => {
    const { path, campaign, appData } = setup()
    await withApp(path, appData, async (app) => {
      const id = await newCard(app, campaign, 'Buggy')
      await app.inject({ method: 'PUT', url: url(campaign, id), headers, payload: png(100, 100) })
      const foreign = await app.inject({ method: 'PUT', url: url(campaign, id), headers: { ...headers, host: 'example.com' }, payload: png(100, 100) })
      assert.equal(foreign.statusCode, 403)
      await app.inject({ method: 'PATCH', url: `/campaigns/${campaign}/npc-cards/${id}/state`, payload: { archived: true } })
      const del = await app.inject({ method: 'DELETE', url: `/campaigns/${campaign}/npc-cards/${id}`, payload: { confirmName: 'Buggy' } })
      assert.equal(del.statusCode, 204)
      assert.deepEqual(readdirSync(join(appData, 'RealmTabletop', 'portraits')), [], 'retrato saiu junto com a ficha')
      const id2 = await newCard(app, campaign, 'Kuma')
      await app.inject({ method: 'PUT', url: url(campaign, id2), headers, payload: png(100, 100) })
    })
    const result = removeCampaignFiles(join(appData, 'RealmTabletop'), campaign)
    assert.equal(result.failed.length, 0)
    assert.deepEqual(readdirSync(join(appData, 'RealmTabletop', 'portraits')), [], 'campanha excluída leva os retratos de NPC')
  })
})
