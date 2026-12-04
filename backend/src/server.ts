import { buildApp } from './app.js'
import { simulatedImageEnabled } from './imageAi/simulatedImage.js'
import { prepareStartup } from './startup.js'

// Antes de aceitar requisições: resolve o caminho, confere o arquivo e verifica a identidade do banco (somente leitura).
// Se qualquer checagem falhar, o servidor não sobe.
const startup = prepareStartup()
if (!startup.ok) {
  console.error(`Servidor não iniciado: ${startup.message}`)
  process.exit(1)
}
const { host, port, databasePath } = startup.config

// Provedor de imagem simulado só em ambiente de teste temporário (ver simulatedImage.ts); a montagem fica em buildApp.
if (simulatedImageEnabled(process.env)) console.warn('IA de imagem SIMULADA (teste): nenhuma chamada ao provedor real.')

const app = buildApp({ databasePath, logger: true })

try {
  await app.listen({ host, port })
} catch (err) {
  app.log.error(err)
  process.exit(1)
}