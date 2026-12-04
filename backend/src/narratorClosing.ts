// Encerramento da resposta do narrador exigido pelos GM Guides (guia 06: a última linha é "**O que você faz?**").
// Diagnóstico NÃO bloqueante: não reescreve a narração, não recusa a resposta e não altera o texto gravado.
// Serve para o jogador e para a auditoria saberem se o modelo seguiu o guia.

// Pergunta final que devolve a iniciativa ao jogador. Aceita o texto com ou sem negrito/itálico.
const CLOSING_IN_GUIDE = /O que você faz\?/
const CLOSING_AT_END = /(^|[^\p{L}\p{N}])O que você faz\?\s*(\*\*|__|\*|_)?\s*$/u

// true quando algum guia ativo pede o encerramento (a pergunta aparece no texto do guia).
export function guideRequiresClosing(guideContents: readonly string[]): boolean {
  return guideContents.some((content) => CLOSING_IN_GUIDE.test(content))
}

// true quando a última linha não vazia da resposta termina com a pergunta de encerramento.
export function endsWithClosing(text: string): boolean {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  const last = lines.length > 0 ? lines[lines.length - 1] : ''
  return CLOSING_AT_END.test(last)
}
