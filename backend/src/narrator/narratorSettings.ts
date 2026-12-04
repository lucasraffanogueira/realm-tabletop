// Preferências do narrador pela interface (COMANDO 077).
//
// Onde fica: %APPDATA%\RealmTabletop\narrator-settings.json. É um arquivo PRÓPRIO, separado do config.json (que guarda a
// identidade e o caminho do banco e nunca é escrito por este módulo) e separado do banco SQLite. Não precisa de migração.
// O que contém: provedor, habilitação, modelo, a referência de credencial e o último resultado do teste.
// O que NUNCA contém: a chave de API. A chave fica no Gerenciador de Credenciais (ver credentialStore.ts).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import { APP_CREDENTIAL_TARGET, HISTORICAL_CREDENTIAL_TARGET } from './credentialStore.js'

export const NARRATOR_SETTINGS_FILE_NAME = 'narrator-settings.json'
export const NARRATOR_SETTINGS_SCHEMA_VERSION = 1
const CONFIG_FOLDER_NAME = 'RealmTabletop'
const MODEL_PATTERN = /^[a-z0-9][a-z0-9.-]{1,63}$/

export type CredentialSourceKind = 'none' | 'app' | 'windows-existing'

export interface LastTestResult {
  at: string
  ok: boolean
  code: string
}

// Nível de raciocínio pedido ao modelo na NARRAÇÃO. 'default' = não envia nada (vale o padrão do modelo). Os demais valores
// vão como generationConfig.thinkingConfig.thinkingLevel. Nem todo modelo aceita todos os níveis: se o provedor recusar, a
// falha é explícita (invalid_request) e nada é trocado em silêncio.
export const THINKING_LEVELS = ['default', 'low', 'medium', 'high'] as const
export type ThinkingLevel = (typeof THINKING_LEVELS)[number]

export interface NarratorSettings {
  schemaVersion: typeof NARRATOR_SETTINGS_SCHEMA_VERSION
  provider: 'gemini' | null
  geminiEnabled: boolean
  model: string | null
  thinkingLevel: ThinkingLevel
  credentialSource: CredentialSourceKind
  // Verdadeiro somente depois de uma gravação ou de uma confirmação de presença feita pelo usuário.
  credentialStored: boolean
  lastTest: LastTestResult | null
}

export const DEFAULT_NARRATOR_SETTINGS: NarratorSettings = {
  schemaVersion: NARRATOR_SETTINGS_SCHEMA_VERSION,
  provider: null,
  geminiEnabled: false,
  model: null,
  thinkingLevel: 'default',
  credentialSource: 'none',
  credentialStored: false,
  lastTest: null,
}

export function narratorSettingsPath(appDataDir: string): string {
  return join(appDataDir, CONFIG_FOLDER_NAME, NARRATOR_SETTINGS_FILE_NAME)
}

// Alvo da credencial conforme a origem escolhida. Nunca vem do usuário: é derivado da escolha explícita.
export function credentialTargetFor(source: CredentialSourceKind): string | null {
  if (source === 'app') return APP_CREDENTIAL_TARGET
  if (source === 'windows-existing') return HISTORICAL_CREDENTIAL_TARGET
  return null
}

export type ModelValidation = { ok: true; value: string } | { ok: false; reason: string }

// Identificador de modelo informado pelo usuário. Sem padrão e sem lista fixa no código.
export function validateModelId(raw: unknown): ModelValidation {
  if (typeof raw !== 'string') return { ok: false, reason: 'Informe o identificador do modelo.' }
  const value = raw.trim()
  if (value.length === 0) return { ok: false, reason: 'Informe o identificador do modelo.' }
  if (value.toLowerCase().startsWith('models/')) return { ok: false, reason: 'Informe só o identificador, sem o prefixo "models/".' }
  if (!MODEL_PATTERN.test(value)) {
    return { ok: false, reason: 'Use apenas letras minúsculas, números, ponto e hífen (até 64 caracteres), como aparece na lista de modelos da Google AI Studio.' }
  }
  return { ok: true, value }
}

export type SettingsReadResult = { status: 'absent' } | { status: 'ok'; settings: NarratorSettings } | { status: 'invalid'; reason: string }

// Validação estrita: qualquer campo inesperado torna o arquivo inválido (o narrador fica indisponível, sem fallback).
export function parseNarratorSettings(data: unknown): SettingsReadResult {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return { status: 'invalid', reason: 'formato inesperado' }
  const record = data as Record<string, unknown>
  const allowed = new Set(Object.keys(DEFAULT_NARRATOR_SETTINGS))
  for (const key of Object.keys(record)) if (!allowed.has(key)) return { status: 'invalid', reason: 'campo desconhecido' }
  if (record.schemaVersion !== NARRATOR_SETTINGS_SCHEMA_VERSION) return { status: 'invalid', reason: 'versão de esquema desconhecida' }
  if (record.provider !== null && record.provider !== 'gemini') return { status: 'invalid', reason: 'provedor desconhecido' }
  if (typeof record.geminiEnabled !== 'boolean') return { status: 'invalid', reason: 'habilitação inválida' }
  let model: string | null = null
  if (record.model !== null) {
    const checked = validateModelId(record.model)
    if (!checked.ok) return { status: 'invalid', reason: 'modelo inválido' }
    model = checked.value
  }
  // Arquivos anteriores não têm o campo: valem como 'default'.
  const thinkingRaw = record.thinkingLevel === undefined ? 'default' : record.thinkingLevel
  if (typeof thinkingRaw !== 'string' || !(THINKING_LEVELS as readonly string[]).includes(thinkingRaw)) {
    return { status: 'invalid', reason: 'nível de raciocínio desconhecido' }
  }
  if (record.credentialSource !== 'none' && record.credentialSource !== 'app' && record.credentialSource !== 'windows-existing') {
    return { status: 'invalid', reason: 'origem de credencial desconhecida' }
  }
  if (typeof record.credentialStored !== 'boolean') return { status: 'invalid', reason: 'estado de credencial inválido' }
  if (record.credentialStored === false && record.credentialSource !== 'none') return { status: 'invalid', reason: 'origem sem credencial registrada' }
  if (record.credentialStored === true && record.credentialSource === 'none') return { status: 'invalid', reason: 'credencial sem origem' }
  let lastTest: LastTestResult | null = null
  if (record.lastTest !== null) {
    const t = record.lastTest as Record<string, unknown>
    if (typeof t !== 'object' || t === null || typeof t.at !== 'string' || typeof t.ok !== 'boolean' || typeof t.code !== 'string') {
      return { status: 'invalid', reason: 'resultado de teste inválido' }
    }
    lastTest = { at: t.at, ok: t.ok, code: t.code }
  }
  if (record.geminiEnabled === true && (record.provider !== 'gemini' || model === null || record.credentialStored !== true)) {
    return { status: 'invalid', reason: 'narração habilitada sem provedor, modelo ou credencial' }
  }
  return {
    status: 'ok',
    settings: {
      schemaVersion: NARRATOR_SETTINGS_SCHEMA_VERSION,
      provider: record.provider as 'gemini' | null,
      geminiEnabled: record.geminiEnabled,
      model,
      thinkingLevel: thinkingRaw as ThinkingLevel,
      credentialSource: record.credentialSource as CredentialSourceKind,
      credentialStored: record.credentialStored,
      lastTest,
    },
  }
}

export function readNarratorSettings(path: string): SettingsReadResult {
  if (!existsSync(path)) return { status: 'absent' }
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return { status: 'invalid', reason: 'arquivo ilegível' }
  }
  try {
    return parseNarratorSettings(JSON.parse(text.replace(/^﻿/, '')))
  } catch {
    return { status: 'invalid', reason: 'JSON inválido' }
  }
}

// Escrita atômica: grava um arquivo temporário na mesma pasta e troca pelo definitivo. Valida antes de gravar.
export function writeNarratorSettings(path: string, settings: NarratorSettings): void {
  const check = parseNarratorSettings(settings)
  if (check.status !== 'ok') throw new Error('Preferências do narrador inválidas; nada foi gravado.')
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
  writeFileSync(temp, `${JSON.stringify(settings, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
  try {
    renameSync(temp, path)
  } catch (error) {
    if (existsSync(temp)) unlinkSync(temp)
    throw error
  }
}

export type NarratorSettingsState = 'not_configured' | 'key_unverified' | 'ready' | 'error' | 'unavailable' | 'invalid'

// Estado exibido ao usuário, derivado somente do arquivo e da plataforma. Não lê a credencial.
export function deriveSettingsState(settings: NarratorSettings | null, storeSupported: boolean): { state: NarratorSettingsState; message: string } {
  if (settings === null) return { state: 'invalid', message: 'O arquivo de preferências do narrador está inválido. A narração automática está desligada.' }
  if (!storeSupported) return { state: 'unavailable', message: 'O Gerenciador de Credenciais do Windows não está disponível neste sistema.' }
  if (settings.provider === null) return { state: 'not_configured', message: 'Nenhum provedor escolhido. O narrador automático não está configurado.' }
  if (settings.model === null || !settings.credentialStored) {
    return { state: 'not_configured', message: 'Escolha o modelo e conecte uma chave para configurar o narrador.' }
  }
  if (settings.lastTest === null) return { state: 'key_unverified', message: 'Chave conectada, mas ainda não testada.' }
  if (settings.lastTest.ok) return { state: 'ready', message: 'Chave conectada e testada com sucesso.' }
  return { state: 'error', message: 'O último teste de conexão falhou. Veja o motivo abaixo.' }
}
