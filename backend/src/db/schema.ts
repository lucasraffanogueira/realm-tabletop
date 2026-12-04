// Formato das linhas da tabela campaigns. A estrutura real do banco é definida pelas migrações (migrations.ts).
export interface CampaignRecord {
  id: string
  name: string
  description: string | null
  createdAt: string
  updatedAt: string
}

// Campaign Summary atual de uma campanha (no máximo um por campanha). O conteúdo é Markdown livre, sem limite imposto pelo projeto.
export interface CampaignSummaryRecord {
  id: string
  campaignId: string
  content: string
  version: number
  createdAt: string
  updatedAt: string
}

// Revisão do histórico do Campaign Summary: cópia completa de uma versão salva.
// origin: 'manual' (edição do usuário), 'automatic' (atualização automática) ou 'restore' (restauração de versão anterior).
export interface CampaignSummaryRevisionRecord {
  id: string
  campaignId: string
  version: number
  content: string
  origin: 'manual' | 'automatic' | 'restore'
  createdAt: string
}

// Seção de Character Data. O conteúdo é texto livre (Markdown), sem limite de tamanho imposto pelo projeto.
export interface CharacterDataSectionRecord {
  id: string
  campaignId: string
  title: string
  content: string
  sortOrder: number
  enabled: boolean
  version: number
  createdAt: string
  updatedAt: string
  // Pasta que contém a seção (null/ausente: seção solta). folderEnabled: false quando a pasta está desativada.
  folderId?: string | null
  folderEnabled?: boolean
  folderSortOrder?: number | null
}

export interface CharacterDataFolderRecord {
  id: string
  campaignId: string
  title: string
  sortOrder: number
  enabled: boolean
  version: number
  createdAt: string
  updatedAt: string
}

// Identidade permanente do banco (tabela database_identity, migração 0004). Sempre um único registro.
export interface DatabaseIdentityRecord {
  singleton: 1
  identityId: string
  createdAt: string
}

// Histórico narrativo (migração 0005). A mensagem original é imutável; edições ficam em revisões (somente acréscimo).
export type NarrativeRole = 'player' | 'gm'
export type NarrativeKind = 'action' | 'dialogue' | 'narration' | 'roll' | 'note'

export interface NarrativeMessageRecord {
  id: string
  campaignId: string
  sequence: number
  role: NarrativeRole
  kind: NarrativeKind
  authorName: string | null
  content: string
  replyToId: string | null
  regeneratesId: string | null
  createdAt: string
}

export interface NarrativeMessageRevisionRecord {
  id: string
  messageId: string
  campaignId: string
  editNumber: number
  content: string
  createdAt: string
}

