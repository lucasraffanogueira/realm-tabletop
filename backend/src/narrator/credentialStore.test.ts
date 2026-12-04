// Armazenamento da chave (COMANDO 077, G.6). Testes com executor FALSO: nenhum acesso real ao Gerenciador de Credenciais.
// O mecanismo real foi validado manualmente com uma credencial fictícia de alvo próprio (ver handoff, seção AD).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  APP_CREDENTIAL_TARGET,
  CredentialStoreError,
  MemoryCredentialStore,
  WindowsCredentialStore,
  assertCredentialTarget,
  buildCredentialScript,
  type ScriptRunner,
} from './credentialStore.js'

const FAKE_SECRET = 'chave-ficticia-077-0123456789abcdef'

function fakeRunner(result: { code: number; stdout?: string; stderr?: string }): { run: ScriptRunner; calls: Array<{ script: string; stdin: string | null }> } {
  const calls: Array<{ script: string; stdin: string | null }> = []
  const run: ScriptRunner = async (script, stdin) => {
    calls.push({ script, stdin })
    return { code: result.code, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
  }
  return { run, calls }
}

describe('alvo da credencial', () => {
  it('aceita o alvo do aplicativo e recusa nomes fora do padrão ou com caracteres de comando', () => {
    assert.doesNotThrow(() => assertCredentialTarget(APP_CREDENTIAL_TARGET))
    for (const bad of ['Outro/Alvo', 'RealmTabletop/', 'RealmTabletop/x"; Remove-Item *', 'RealmTabletop/' + 'a'.repeat(90), 'RealmTabletop/x y']) {
      assert.throws(() => assertCredentialTarget(bad), CredentialStoreError, `deveria recusar ${bad}`)
    }
  })
})

describe('script enviado ao PowerShell: nada de segredo, leitura pela entrada padrão', () => {
  it('o script de gravação lê o valor da entrada padrão e não contém valor algum', () => {
    const script = buildCredentialScript('write', APP_CREDENTIAL_TARGET)
    assert.ok(script.includes('[Console]::In.ReadToEnd()'))
    assert.ok(!script.includes(FAKE_SECRET))
    assert.ok(script.includes(`$target = '${APP_CREDENTIAL_TARGET}'`))
  })

  it('os modos de leitura e presença não recebem valor algum no script', () => {
    for (const mode of ['read', 'status', 'delete'] as const) {
      const script = buildCredentialScript(mode, APP_CREDENTIAL_TARGET)
      assert.ok(!script.includes(FAKE_SECRET))
      assert.ok(script.includes(`$mode = '${mode}'`))
    }
  })
})

describe('operações do armazenamento Windows (executor falso)', () => {
  it('gravação envia o valor só pela entrada padrão e nunca no script', async () => {
    if (process.platform !== 'win32') return
    const { run, calls } = fakeRunner({ code: 0 })
    await new WindowsCredentialStore(run).write(APP_CREDENTIAL_TARGET, FAKE_SECRET)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].stdin, FAKE_SECRET)
    assert.ok(!calls[0].script.includes(FAKE_SECRET))
  })

  it('falha de gravação vira erro genérico, sem o valor e sem a saída do processo', async () => {
    if (process.platform !== 'win32') return
    const { run } = fakeRunner({ code: 5, stderr: `write_failed ${FAKE_SECRET}` })
    await assert.rejects(
      new WindowsCredentialStore(run).write(APP_CREDENTIAL_TARGET, FAKE_SECRET),
      (error: unknown) => error instanceof CredentialStoreError && error.code === 'write_failed' && !(error as Error).message.includes(FAKE_SECRET),
    )
  })

  it('valor vazio ou acima do limite é recusado antes de qualquer processo', async () => {
    if (process.platform !== 'win32') return
    const { run, calls } = fakeRunner({ code: 0 })
    const store = new WindowsCredentialStore(run)
    await assert.rejects(store.write(APP_CREDENTIAL_TARGET, ''), (error: unknown) => (error as CredentialStoreError).code === 'invalid_secret')
    await assert.rejects(store.write(APP_CREDENTIAL_TARGET, 'x'.repeat(3000)), (error: unknown) => (error as CredentialStoreError).code === 'invalid_secret')
    assert.equal(calls.length, 0)
  })

  it('leitura: valor na saída; "não encontrado" é null; outra falha é erro genérico', async () => {
    if (process.platform !== 'win32') return
    assert.equal(await new WindowsCredentialStore(fakeRunner({ code: 0, stdout: FAKE_SECRET }).run).read(APP_CREDENTIAL_TARGET), FAKE_SECRET)
    assert.equal(await new WindowsCredentialStore(fakeRunner({ code: 2 }).run).read(APP_CREDENTIAL_TARGET), null)
    await assert.rejects(new WindowsCredentialStore(fakeRunner({ code: 7, stderr: 'read_failed' }).run).read(APP_CREDENTIAL_TARGET), (error: unknown) => (error as CredentialStoreError).code === 'read_failed')
  })

  it('presença devolve somente present ou absent, sem valor', async () => {
    if (process.platform !== 'win32') return
    assert.equal(await new WindowsCredentialStore(fakeRunner({ code: 0, stdout: 'present' }).run).presence(APP_CREDENTIAL_TARGET), 'present')
    assert.equal(await new WindowsCredentialStore(fakeRunner({ code: 0, stdout: 'absent' }).run).presence(APP_CREDENTIAL_TARGET), 'absent')
    await assert.rejects(new WindowsCredentialStore(fakeRunner({ code: 0, stdout: 'qualquer coisa' }).run).presence(APP_CREDENTIAL_TARGET))
  })

  it('remoção: sucesso passa; falha vira erro genérico', async () => {
    if (process.platform !== 'win32') return
    await new WindowsCredentialStore(fakeRunner({ code: 0 }).run).remove(APP_CREDENTIAL_TARGET)
    await assert.rejects(new WindowsCredentialStore(fakeRunner({ code: 6 }).run).remove(APP_CREDENTIAL_TARGET), (error: unknown) => (error as CredentialStoreError).code === 'delete_failed')
  })

  it('fora do Windows, o armazenamento responde "não suportado" sem executar nada', async () => {
    if (process.platform === 'win32') return
    const { run, calls } = fakeRunner({ code: 0 })
    await assert.rejects(new WindowsCredentialStore(run).presence(APP_CREDENTIAL_TARGET), (error: unknown) => (error as CredentialStoreError).code === 'unsupported')
    assert.equal(calls.length, 0)
  })
})

describe('armazenamento em memória (somente testes): contagem de acessos', () => {
  it('grava, lê, consulta presença e remove, contando cada acesso', async () => {
    const store = new MemoryCredentialStore()
    assert.equal(await store.presence(APP_CREDENTIAL_TARGET), 'absent')
    await store.write(APP_CREDENTIAL_TARGET, FAKE_SECRET)
    assert.equal(await store.presence(APP_CREDENTIAL_TARGET), 'present')
    assert.equal(await store.read(APP_CREDENTIAL_TARGET), FAKE_SECRET)
    assert.equal(store.readCount, 1)
    assert.equal(store.presenceCount, 2)
    await store.remove(APP_CREDENTIAL_TARGET)
    assert.equal(await store.read(APP_CREDENTIAL_TARGET), null)
  })
})
