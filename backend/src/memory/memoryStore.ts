// Preferências de memória e diário de consolidações (COMANDOS 079). Não usa o banco: fica em %APPDATA%\RealmTabletop\memory.
// - preferences.json: preferências GLOBAIS (Auto-Summary e Auto-Update) e por CAMPANHA (com herança e Nomenclaturas).
//   Preferência ausente ou vazia = comportamento padrão ligado. Nenhum texto de preferência vira instrução de sistema.
// - journal-<campanha>.jsonl: um registro por consolidação, atualização, falha ou conflito (auditoria e arquivo frio).
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Preferências (estilo do Auto-Summary, foco do Auto-Update): SEM limite de caracteres no armazenamento nem na validação.
// O único teto é o limite técnico do corpo HTTP (1 MB, em memoryRoutes.ts). O texto nunca é truncado ao salvar nem ao ler.
// Nomenclaturas não têm limite de tamanho nem de quantidade: são criação do usuário. Ficam só as validações técnicas:
// tipo, e ausência de caracteres de controle (nomes são uma linha; o texto cultural aceita quebras de linha e tabulação).
const NAME_CONTROL_PATTERN = /[\u0000-\u001F\u007F]/
const CULTURAL_CONTROL_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/
export function hasNameControlCharacters(value: string): boolean {
  return NAME_CONTROL_PATTERN.test(value)
}
export function hasCulturalControlCharacters(value: string): boolean {
  return CULTURAL_CONTROL_PATTERN.test(value)
}
const CAMPAIGN_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface AutoSummaryPreference {
  // Automação ligada. O padrão (sem preferência) é ligada; desligar exige escolha explícita.
  enabled: boolean
  // Personalização de estilo (tom, prioridades). Nunca substitui regras, cânone ou a obrigação de atualizar.
  stylePreference: string
}

export interface AutoUpdatePreference {
  // Atualização automática da Character Data e da ficha ligada. O padrão é ligada e não depende de texto.
  enabled: boolean
  // Áreas de atenção (ex.: "dinheiro e inventário"). Apenas orienta a extração; não cria campos nem regras.
  focus: string
}

export interface NomenclaturePreference {
  // Regras de nomes da campanha. Desligadas ou vazias = criação de nomes padrão.
  enabled: boolean
  // Fonética, raízes, sufixos e padrões culturais por povo/região.
  cultural: string
  // Nomes que o jogador não quer ver em novos personagens/locais (ainda não usados no mundo).
  bannedNames: string[]
  // Nomes canônicos já estabelecidos: nunca renomeados nem reutilizados como nome novo.
  canonicalNames: string[]
}

export interface CampaignMemoryPreference {
  // true = usa a preferência global para Auto-Summary e Auto-Update; false = usa a da própria campanha.
  inherit: boolean
  autoSummary: AutoSummaryPreference
  autoUpdate: AutoUpdatePreference
  // Nomenclaturas são sempre por campanha (não têm herança global).
  nomenclature: NomenclaturePreference
}

export interface MemoryPreferences {
  global: { autoSummary: AutoSummaryPreference; autoUpdate: AutoUpdatePreference }
  campaigns: Record<string, CampaignMemoryPreference>
}

export const DEFAULT_AUTO_SUMMARY: AutoSummaryPreference = { enabled: true, stylePreference: '' }
export const DEFAULT_AUTO_UPDATE: AutoUpdatePreference = { enabled: true, focus: '' }
export const DEFAULT_NOMENCLATURE: NomenclaturePreference = { enabled: true, cultural: '', bannedNames: [], canonicalNames: [] }

export const DEFAULT_MEMORY_PREFERENCES: MemoryPreferences = {
  global: { autoSummary: { ...DEFAULT_AUTO_SUMMARY }, autoUpdate: { ...DEFAULT_AUTO_UPDATE } },
  campaigns: {},
}

export function effectiveAutoSummary(preferences: MemoryPreferences, campaignId: string): AutoSummaryPreference {
  const own = preferences.campaigns[campaignId.toLowerCase()]
  if (own && !own.inherit) return own.autoSummary
  return preferences.global.autoSummary
}

export function effectiveAutoUpdate(preferences: MemoryPreferences, campaignId: string): AutoUpdatePreference {
  const own = preferences.campaigns[campaignId.toLowerCase()]
  if (own && !own.inherit) return own.autoUpdate
  return preferences.global.autoUpdate
}

export function effectiveNomenclature(preferences: MemoryPreferences, campaignId: string): NomenclaturePreference {
  return preferences.campaigns[campaignId.toLowerCase()]?.nomenclature ?? DEFAULT_NOMENCLATURE
}

export interface JournalEntry {
  type: 'consolidation' | 'failed' | 'capacity_exceeded' | 'conflict' | 'auto_update'
  at: string
  [key: string]: unknown
}

export interface MemoryStore {
  readPreferences(): MemoryPreferences
  writePreferences(preferences: MemoryPreferences): void
  appendJournal(campaignId: string, entry: JournalEntry): void
  readJournal(campaignId: string): JournalEntry[]
}

function safeCampaignId(campaignId: string): string {
  if (!CAMPAIGN_ID_PATTERN.test(campaignId)) throw new Error('identificador de campanha inválido')
  return campaignId.toLowerCase()
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

// Texto sem limite de tamanho (Nomenclaturas). Não corta: o que o usuário gravou é o que volta.
function unboundedText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function flag(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function nameList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const name = item.trim()
    const key = name.toLowerCase()
    // Vazios, duplicados e nomes com caractere de controle (validação técnica) ficam de fora. Sem limite de quantidade.
    if (name.length === 0 || seen.has(key) || hasNameControlCharacters(name)) continue
    seen.add(key)
    out.push(name)
  }
  return out
}

function normalizeAutoSummary(raw: unknown): AutoSummaryPreference {
  const data = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<AutoSummaryPreference>
  return { enabled: flag(data.enabled, true), stylePreference: unboundedText(data.stylePreference) }
}

function normalizeAutoUpdate(raw: unknown): AutoUpdatePreference {
  const data = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<AutoUpdatePreference>
  return { enabled: flag(data.enabled, true), focus: unboundedText(data.focus) }
}

export function normalizeNomenclature(raw: unknown): NomenclaturePreference {
  const data = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<NomenclaturePreference>
  return {
    enabled: flag(data.enabled, true),
    cultural: unboundedText(data.cultural),
    bannedNames: nameList(data.bannedNames),
    canonicalNames: nameList(data.canonicalNames),
  }
}

function normalizePreferences(raw: unknown): MemoryPreferences {
  if (typeof raw !== 'object' || raw === null) return structuredClone(DEFAULT_MEMORY_PREFERENCES)
  const data = raw as Partial<MemoryPreferences>
  const campaigns: Record<string, CampaignMemoryPreference> = {}
  for (const [id, value] of Object.entries(data.campaigns ?? {})) {
    if (!CAMPAIGN_ID_PATTERN.test(id) || typeof value !== 'object' || value === null) continue
    const own = value as Partial<CampaignMemoryPreference>
    campaigns[id.toLowerCase()] = {
      inherit: flag(own.inherit, true),
      autoSummary: normalizeAutoSummary(own.autoSummary),
      autoUpdate: normalizeAutoUpdate(own.autoUpdate),
      nomenclature: normalizeNomenclature(own.nomenclature),
    }
  }
  return {
    global: {
      autoSummary: normalizeAutoSummary(data.global?.autoSummary),
      autoUpdate: normalizeAutoUpdate(data.global?.autoUpdate),
    },
    campaigns,
  }
}

// Armazenamento em arquivos na pasta de configuração do usuário. Escrita atômica (temporário e troca).
export class FileMemoryStore implements MemoryStore {
  constructor(private readonly directory: string) {}

  private preferencesPath(): string {
    return join(this.directory, 'preferences.json')
  }

  readPreferences(): MemoryPreferences {
    const path = this.preferencesPath()
    if (!existsSync(path)) return structuredClone(DEFAULT_MEMORY_PREFERENCES)
    try {
      return normalizePreferences(JSON.parse(readFileSync(path, 'utf8').replace(/^﻿/, '')))
    } catch {
      // Arquivo ilegível: volta ao padrão (automação ligada) e não apaga o arquivo original.
      return structuredClone(DEFAULT_MEMORY_PREFERENCES)
    }
  }

  writePreferences(preferences: MemoryPreferences): void {
    mkdirSync(this.directory, { recursive: true })
    const temp = `${this.preferencesPath()}.tmp-${process.pid}`
    writeFileSync(temp, JSON.stringify(normalizePreferences(preferences), null, 2), 'utf8')
    renameSync(temp, this.preferencesPath())
  }

  appendJournal(campaignId: string, entry: JournalEntry): void {
    mkdirSync(this.directory, { recursive: true })
    appendFileSync(join(this.directory, `journal-${safeCampaignId(campaignId)}.jsonl`), `${JSON.stringify(entry)}\n`, 'utf8')
  }

  readJournal(campaignId: string): JournalEntry[] {
    const path = join(this.directory, `journal-${safeCampaignId(campaignId)}.jsonl`)
    if (!existsSync(path)) return []
    const entries: JournalEntry[] = []
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (line.trim().length === 0) continue
      try {
        entries.push(JSON.parse(line) as JournalEntry)
      } catch {
        // linha corrompida: ignorada; o restante do diário continua válido
      }
    }
    return entries
  }
}

// Armazenamento em memória, para testes.
export class MemoryMemoryStore implements MemoryStore {
  private preferences: MemoryPreferences = structuredClone(DEFAULT_MEMORY_PREFERENCES)
  private readonly journals = new Map<string, JournalEntry[]>()

  readPreferences(): MemoryPreferences {
    return structuredClone(this.preferences)
  }

  writePreferences(preferences: MemoryPreferences): void {
    this.preferences = normalizePreferences(preferences)
  }

  appendJournal(campaignId: string, entry: JournalEntry): void {
    const id = safeCampaignId(campaignId)
    const list = this.journals.get(id) ?? []
    list.push(entry)
    this.journals.set(id, list)
  }

  readJournal(campaignId: string): JournalEntry[] {
    return [...(this.journals.get(safeCampaignId(campaignId)) ?? [])]
  }
}
