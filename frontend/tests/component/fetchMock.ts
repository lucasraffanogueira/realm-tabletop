// Mock de fetch para os testes de componentes. Cada rota responde com um corpo real no formato da API.
export interface RecordedCall {
  method: string
  url: string
  body: unknown
}

export interface Route {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  pattern: RegExp
  respond: (url: string, body: unknown) => Promise<Response> | Response
}

export function json(status: number, data: unknown): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
}

// Instala o fetch simulado e devolve o registro das chamadas. Rotas não encontradas viram 599 (falha clara no teste).
// COMANDO 079: o envio de narração usa o endpoint de streaming. Quando um teste só declara o POST comum, a rota de stream
// é derivada dele: a mesma resposta vira eventos SSE ("turn" e "done"), sem fragmentos. Erros continuam como JSON.
function withStreamRoute(routes: Route[]): Route[] {
  const post = routes.find((r) => r.method === 'POST' && r.pattern.source.includes('narrative\\/turns$'))
  if (!post) return routes
  const derived: Route = {
    method: 'POST',
    pattern: /narrative\/turns\/stream$/,
    respond: async (url, body) => {
      const reply = await post.respond(url.replace(/\/stream$/, ''), body)
      if (!reply.ok) return reply
      const data = (await reply.json()) as { turn?: unknown }
      const frames = [`event: turn\ndata: ${JSON.stringify({ turn: data.turn })}\n\n`, `event: done\ndata: ${JSON.stringify({ status: reply.status, body: data })}\n\n`]
      return new Response(frames.join(''), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    },
  }
  return [...routes, derived]
}

export function installFetch(declared: Route[]): { calls: RecordedCall[]; restore: () => void } {
  const routes = withStreamRoute(declared)
  const original = globalThis.fetch
  const calls: RecordedCall[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const method = (init?.method ?? 'GET').toUpperCase()
    let body: unknown = undefined
    if (typeof init?.body === 'string') {
      try {
        body = JSON.parse(init.body)
      } catch {
        body = init.body
      }
    }
    calls.push({ method, url, body })
    const route = routes.find((r) => r.method === method && r.pattern.test(url))
    if (!route) return json(599, { error: `rota simulada não encontrada: ${method} ${url}` })
    return route.respond(url, body)
  }) as typeof fetch
  return {
    calls,
    restore: () => {
      globalThis.fetch = original
    },
  }
}

export function delayed<T>(value: T): { promise: Promise<T>; release: () => void } {
  let release: () => void = () => undefined
  const promise = new Promise<T>((resolve) => {
    release = () => resolve(value)
  })
  return { promise, release }
}
