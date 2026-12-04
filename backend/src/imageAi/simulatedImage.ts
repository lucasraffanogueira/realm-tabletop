// Provedor de imagem SIMULADO, só para testes e E2E. Não há rede: o fetch responde como o Gemini (metadados do modelo e
// generateContent) e devolve um PNG real gerado aqui. Liga somente com REALM_IMAGE_SIMULATED=1, REALM_NARRATOR_TEST_HOOKS=1 e
// APPDATA dentro de uma pasta temporária, a mesma regra de segurança do armazenamento de teste. Fora disso, o fetch é o real.
import { deflateSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { resolve, sep } from 'node:path'
import type { SettingsBinding } from '../narrativeTurnRoutes.js'
import { MemoryCredentialStore } from '../narrator/credentialStore.js'
import { narratorSettingsPath } from '../narrator/narratorSettings.js'

// Chave fictícia do provedor simulado. Não é credencial: a verificação e a geração simuladas não saem da máquina.
export const SIMULATED_API_KEY = 'chave-simulada-nao-real-0123456789'

export function simulatedImageEnabled(env: NodeJS.ProcessEnv): boolean {
  const appData = env.APPDATA
  const inTemp = typeof appData === 'string' && resolve(appData).toLowerCase().startsWith(resolve(tmpdir()).toLowerCase() + sep)
  return env.REALM_IMAGE_SIMULATED === '1' && env.REALM_NARRATOR_TEST_HOOKS === '1' && inTemp
}

// Binding da IA de imagem no modo simulado: configuração de imagem na pasta temporária e a chave fictícia. Null fora do modo.
export function simulatedImageBinding(env: NodeJS.ProcessEnv): SettingsBinding | null {
  if (!simulatedImageEnabled(env) || typeof env.APPDATA !== 'string') return null
  return { settingsPath: narratorSettingsPath(env.APPDATA), store: new MemoryCredentialStore(), storeSupported: true, simulatedApiKey: SIMULATED_API_KEY }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buffer: Buffer): number {
  let c = 0xffffffff
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}

// PNG RGB real: um piso em grade sobre um fundo que escurece para baixo. Serve para o mapa e para validar bytes e dimensões.
export function simulatedPng(width: number, height: number): Buffer {
  const rows: Buffer[] = []
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 3)
    row[0] = 0
    const shade = 40 + Math.round((y / height) * 60)
    for (let x = 0; x < width; x += 1) {
      const onGrid = x % 32 === 0 || y % 32 === 0
      const i = 1 + x * 3
      row[i] = onGrid ? 90 : shade
      row[i + 1] = onGrid ? 110 : shade + 20
      row[i + 2] = onGrid ? 80 : shade - 10
    }
    rows.push(row)
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8 // profundidade de bits
  header[9] = 2 // RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(Buffer.concat(rows))),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

// fetch simulado: metadados do modelo (GET) e geração de imagem (POST generateContent). Nenhuma chamada sai da máquina.
export function simulatedImageFetch(): typeof fetch {
  const png = simulatedPng(512, 512).toString('base64')
  const impl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const method = (init?.method ?? 'GET').toUpperCase()
    if (method === 'POST' && url.includes(':generateContent')) {
      return json({ candidates: [{ content: { role: 'model', parts: [{ inlineData: { mimeType: 'image/png', data: png } }] }, finishReason: 'STOP' }] })
    }
    const model = decodeURIComponent(url.match(/\/v1beta\/models\/([^/?]+)/)?.[1] ?? '')
    if (model === '') return new Response('{"error":"modelo ausente"}', { status: 404, headers: { 'Content-Type': 'application/json' } })
    return json({ name: `models/${model.replace(/:.*$/, '')}`, displayName: 'Modelo simulado (teste)', supportedGenerationMethods: ['generateContent'] })
  }
  return impl as typeof fetch
}
