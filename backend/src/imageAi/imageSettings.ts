// Slot de IA de imagem (Fase 5). É INDEPENDENTE da IA de narração.
//
// Onde fica: %APPDATA%\RealmTabletop\image-settings.json, na mesma pasta do narrator-settings.json, em arquivo próprio.
// O que contém: provedor, identificador do modelo de imagem e os últimos resultados (verificação e geração).
// O que NUNCA contém: a chave. A chave é a MESMA já guardada para a narração no Gerenciador de Credenciais do Windows;
// este módulo só sabe a origem (narrator-settings.json) e nunca a lê.
//
// Regras:
// - Trocar o modelo de imagem nunca troca o modelo de narração, e vice-versa.
// - Nenhum modelo é escolhido em silêncio. Sem identificador salvo, a geração fica indisponível.
// - O resultado de verificação vale só para o modelo verificado: se o identificador mudar, volta a "não verificado".
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import { validateModelId } from '../narrator/narratorSettings.js'

export const IMAGE_SETTINGS_FILE_NAME = 'image-settings.json'
export const IMAGE_SETTINGS_SCHEMA_VERSION = 1

export type ImageProviderKind = 'gemini'
export const IMAGE_PROVIDERS: readonly ImageProviderKind[] = ['gemini']

// Resultado registrado de uma ação do usuário (verificação do modelo ou geração). Nunca contém a chave nem o prompt.
export interface ImageActionResult {
  at: string
  ok: boolean
  code: string
  model: string
}

export interface ImageSettings {
  schemaVersion: typeof IMAGE_SETTINGS_SCHEMA_VERSION
  provider: ImageProviderKind | null
  model: string | null
  // Verificação por metadados do modelo (GET do modelo). Não prova que o modelo gera imagem.
  lastCheck: (ImageActionResult & { acceptsGenerateContent: boolean }) | null
  // Última geração real. Só ela confirma a saída de imagem para o modelo escolhido.
  lastGeneration: ImageActionResult | null
}

export const DEFAULT_IMAGE_SETTINGS: ImageSettings = {
  schemaVersion: IMAGE_SETTINGS_SCHEMA_VERSION,
  provider: null,
  model: null,
  lastCheck: null,
  lastGeneration: null,
}

export function imageSettingsPathFor(narratorSettingsPath: string): string {
  return join(dirname(narratorSettingsPath), IMAGE_SETTINGS_FILE_NAME)
}

export type ImageModelValidation = { ok: true; value: string } | { ok: false; reason: string }

// Identificador informado pelo usuário, com as mesmas regras de formato do narrador. Sem lista fixa no código.
export function validateImageModel(raw: unknown): ImageModelValidation {
  return validateModelId(raw)
}

export type ImageSettingsReadResult = { status: 'absent' } | { status: 'ok'; settings: ImageSettings } | { status: 'invalid'; reason: string }

function parseActionResult(value: unknown): ImageActionResult | null | 'invalid' {
  if (value === null) return null
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return 'invalid'
  const r = value as Record<string, unknown>
  if (typeof r.at !== 'string' || typeof r.ok !== 'boolean' || typeof r.code !== 'string' || typeof r.model !== 'string') return 'invalid'
  return { at: r.at, ok: r.ok, code: r.code, model: r.model }
}

// Validação estrita: campo desconhecido ou valor fora do esperado torna o arquivo inválido. Sem fallback silencioso.
export function parseImageSettings(data: unknown): ImageSettingsReadResult {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return { status: 'invalid', reason: 'formato inesperado' }
  const record = data as Record<string, unknown>
  const allowed = new Set(Object.keys(DEFAULT_IMAGE_SETTINGS))
  for (const key of Object.keys(record)) if (!allowed.has(key)) return { status: 'invalid', reason: 'campo desconhecido' }
  if (record.schemaVersion !== IMAGE_SETTINGS_SCHEMA_VERSION) return { status: 'invalid', reason: 'versão de esquema desconhecida' }
  if (record.provider !== null && !IMAGE_PROVIDERS.includes(record.provider as ImageProviderKind)) return { status: 'invalid', reason: 'provedor desconhecido' }
  let model: string | null = null
  if (record.model !== null) {
    const checked = validateImageModel(record.model)
    if (!checked.ok) return { status: 'invalid', reason: 'modelo inválido' }
    model = checked.value
  }
  let lastCheck: ImageSettings['lastCheck'] = null
  if (record.lastCheck !== null) {
    const base = parseActionResult(record.lastCheck)
    if (base === 'invalid' || base === null) return { status: 'invalid', reason: 'verificação inválida' }
    const raw = record.lastCheck as Record<string, unknown>
    if (typeof raw.acceptsGenerateContent !== 'boolean') return { status: 'invalid', reason: 'verificação inválida' }
    lastCheck = { ...base, acceptsGenerateContent: raw.acceptsGenerateContent }
  }
  const generation = parseActionResult(record.lastGeneration)
  if (generation === 'invalid') return { status: 'invalid', reason: 'geração registrada inválida' }
  return {
    status: 'ok',
    settings: {
      schemaVersion: IMAGE_SETTINGS_SCHEMA_VERSION,
      provider: record.provider as ImageProviderKind | null,
      model,
      lastCheck,
      lastGeneration: generation,
    },
  }
}

export function readImageSettings(path: string): ImageSettingsReadResult {
  if (!existsSync(path)) return { status: 'absent' }
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return { status: 'invalid', reason: 'arquivo ilegível' }
  }
  try {
    return parseImageSettings(JSON.parse(text.replace(/^﻿/, '')))
  } catch {
    return { status: 'invalid', reason: 'JSON inválido' }
  }
}

// Escrita atômica (arquivo temporário na mesma pasta + troca). Valida antes de gravar.
export function writeImageSettings(path: string, settings: ImageSettings): void {
  const check = parseImageSettings(settings)
  if (check.status !== 'ok') throw new Error('Configuração de IA de imagem inválida; nada foi gravado.')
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

export type ImageSettingsState = 'not_configured' | 'needs_credential' | 'unchecked' | 'ready' | 'error' | 'unavailable' | 'invalid'

// Estado exibido ao usuário, derivado do arquivo de imagem, da credencial da narração e da plataforma. Não lê a chave.
export function deriveImageState(
  settings: ImageSettings | null,
  narratorCredentialStored: boolean,
  storeSupported: boolean,
): { state: ImageSettingsState; message: string } {
  if (settings === null) return { state: 'invalid', message: 'O arquivo da IA de imagem está inválido. A geração de imagem está desligada.' }
  if (!storeSupported) return { state: 'unavailable', message: 'O Gerenciador de Credenciais do Windows não está disponível neste sistema.' }
  if (settings.provider === null || settings.model === null) {
    return { state: 'not_configured', message: 'Escolha o provedor e o identificador do modelo de imagem.' }
  }
  if (!narratorCredentialStored) {
    return { state: 'needs_credential', message: 'A IA de imagem usa a chave Gemini da narração. Conecte a chave em Configurações da narração.' }
  }
  const check = settings.lastCheck
  if (check === null || check.model !== settings.model) {
    return { state: 'unchecked', message: 'Modelo escolhido, mas ainda não verificado para este identificador.' }
  }
  if (!check.ok) return { state: 'error', message: 'A última verificação do modelo falhou. Veja o motivo abaixo.' }
  return {
    state: 'ready',
    message: check.acceptsGenerateContent
      ? 'Modelo encontrado pela API. A saída de imagem só fica confirmada depois de uma geração real.'
      : 'O modelo foi encontrado, mas a API não indica suporte a geração de conteúdo para ele.',
  }
}
