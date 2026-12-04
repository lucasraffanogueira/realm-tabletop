import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Backend local da Fase 1. Tudo fica em 127.0.0.1: nada é exposto na rede local.
const BACKEND_URL = process.env.REALM_BACKEND_URL ?? 'http://127.0.0.1:3001'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    // Porta fixa só quando REALM_FRONTEND_PORT é informado (ex.: E2E). Sem a variável, usa a padrão 5173.
    port: Number(process.env.REALM_FRONTEND_PORT ?? 5173),
    strictPort: process.env.REALM_FRONTEND_PORT !== undefined,
    proxy: {
      // Requisições do frontend para /api/* são encaminhadas ao backend, sem o prefixo /api.
      '/api': {
        target: BACKEND_URL,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
})