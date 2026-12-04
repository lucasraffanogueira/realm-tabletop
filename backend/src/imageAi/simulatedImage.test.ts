// Provedor de imagem simulado (teste/E2E): só liga em ambiente temporário com as três flags; a verificação e a geração passam
// pelos mesmos adaptadores do Gemini e produzem um PNG que o validador aceita. Nenhuma rede.
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { checkGeminiImageModel, generateGeminiImage } from './geminiImage.js'
import { SIMULATED_API_KEY, simulatedImageBinding, simulatedImageEnabled, simulatedImageFetch, simulatedPng } from './simulatedImage.js'

const TEMP_APPDATA = join(tmpdir(), 'realm-tabletop-sim-test')
const ON = { REALM_IMAGE_SIMULATED: '1', REALM_NARRATOR_TEST_HOOKS: '1', APPDATA: TEMP_APPDATA }
const MODEL = 'gemini-nano-banana-2.1'

describe('provedor de imagem simulado: ativação', () => {
  it('só liga com as três condições: flag, ganchos de teste e APPDATA temporário', () => {
    assert.equal(simulatedImageEnabled(ON), true)
    assert.equal(simulatedImageEnabled({ ...ON, REALM_IMAGE_SIMULATED: undefined }), false)
    assert.equal(simulatedImageEnabled({ ...ON, REALM_NARRATOR_TEST_HOOKS: '0' }), false)
    assert.equal(simulatedImageEnabled({ ...ON, APPDATA: 'C:\\Users\\jogador\\AppData\\Roaming' }), false, 'pasta real nunca liga o simulador')
    assert.equal(simulatedImageEnabled({ REALM_IMAGE_SIMULATED: '1', REALM_NARRATOR_TEST_HOOKS: '1' }), false, 'sem APPDATA não liga')
  })

  it('o binding simulado só existe com as flags, usa a configuração temporária e leva a chave fictícia', () => {
    assert.equal(simulatedImageBinding({ REALM_IMAGE_SIMULATED: '1' }), null)
    const binding = simulatedImageBinding(ON)
    assert.ok(binding, 'com as três condições há binding')
    assert.equal(binding?.simulatedApiKey, SIMULATED_API_KEY)
    assert.ok(binding?.settingsPath.startsWith(TEMP_APPDATA), 'a configuração fica na pasta temporária')
  })
})

describe('provedor de imagem simulado: adaptadores reais', () => {
  it('o PNG gerado tem assinatura PNG e as dimensões pedidas', () => {
    const png = simulatedPng(64, 48)
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10])
    assert.equal(png.readUInt32BE(16), 64, 'largura no IHDR')
    assert.equal(png.readUInt32BE(20), 48, 'altura no IHDR')
  })

  it('a verificação do modelo reconhece o identificador e aceita generateContent, sem gerar imagem', async () => {
    const result = await checkGeminiImageModel({ apiKey: 'chave-ficticia', model: MODEL, fetchImpl: simulatedImageFetch(), timeoutMs: 5000 })
    assert.equal(result.ok, true)
    assert.equal(result.acceptsGenerateContent, true)
  })

  it('a geração devolve uma imagem PNG válida, pelo adaptador real', async () => {
    const result = await generateGeminiImage({ apiKey: 'chave-ficticia', model: MODEL, prompt: 'Vista isométrica de uma taverna.', fetchImpl: simulatedImageFetch(), timeoutMs: 5000 })
    assert.equal(result.ok, true, JSON.stringify(result))
    if (result.ok) {
      assert.equal(result.mimeType, 'image/png')
      assert.equal(result.width, 512)
      assert.ok(result.bytes.length > 100)
    }
  })
})
