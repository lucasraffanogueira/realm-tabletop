import { readFileSync } from 'node:fs'

// Função de leitura de texto. Em produção, lê o arquivo do disco.
// Nos testes, pode ser substituída para simular erros de acesso (EACCES, EPERM) sem depender do Windows.
export type ReadText = (path: string) => string

export const defaultReadText: ReadText = (path) => readFileSync(path, 'utf8')

export type TextFileRead = { status: 'ausente' } | { status: 'lido'; text: string } | { status: 'erro'; reason: string }

// Diferencia arquivo AUSENTE (ENOENT) de erro de acesso (EACCES/EPERM) e de outros erros de leitura.
// Qualquer erro que não seja ENOENT é tratado como erro: quem chama deve RECUSAR, nunca assumir ausência.
export function readTextFileSafely(path: string, readText: ReadText = defaultReadText): TextFileRead {
  try {
    return { status: 'lido', text: readText(path) }
  } catch (error) {
    const code = (error as { code?: unknown }).code
    if (code === 'ENOENT') return { status: 'ausente' }
    if (code === 'EACCES' || code === 'EPERM') return { status: 'erro', reason: `acesso negado (${code})` }
    if (typeof code === 'string') return { status: 'erro', reason: `não foi possível ler o arquivo (${code})` }
    return { status: 'erro', reason: 'não foi possível ler o arquivo' }
  }
}