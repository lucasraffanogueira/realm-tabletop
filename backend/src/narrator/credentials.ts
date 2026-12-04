// Acesso à credencial do narrador (COMANDO 076 e 077, decisão G.6).
// - A chave NUNCA sai do backend: não vai para o frontend, para respostas HTTP, para logs nem para arquivos.
// - describe() não toca em armazenamento algum: só diz se a referência está registrada (credentialStored).
// - readKey() lê o valor no Gerenciador de Credenciais e só é chamado quando uma requisição real foi pedida pelo usuário.
// - Sem referência registrada, a fonte devolve "não autorizada" e não acessa nada.
import type { CredentialStore } from './credentialStore.js'

export type CredentialState = { kind: 'not_authorized' } | { kind: 'available' }

export interface CredentialSource {
  // Estado público, sem o valor da chave e sem acessar o armazenamento.
  describe(): CredentialState
  // Valor da chave, somente para montar a requisição ao provedor. Nunca registrado nem devolvido.
  readKey(): Promise<string | null>
}

// Fonte padrão: não autorizada. Não toca em nenhum armazenamento.
export const NOT_AUTHORIZED_CREDENTIALS: CredentialSource = {
  describe: () => ({ kind: 'not_authorized' }),
  readKey: async () => null,
}

// Fonte baseada numa referência registrada pelo usuário no Gerenciador de Credenciais (ou na memória, nos testes).
export function storedCredentialSource(store: CredentialStore, target: string, stored: boolean): CredentialSource {
  return {
    describe: () => (stored ? { kind: 'available' } : { kind: 'not_authorized' }),
    readKey: async () => (stored ? store.read(target) : null),
  }
}

// Somente para testes automatizados, com um valor fictício. Não representa a chave real.
export function testCredentials(fictitiousKey: string): CredentialSource {
  return {
    describe: () => ({ kind: 'available' }),
    readKey: async () => fictitiousKey,
  }
}
