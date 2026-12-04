import type { DatabaseSync } from 'node:sqlite'
import { createDatabaseIdentity } from './databaseIdentity.js'
import { evaluateMigrationSequence, MigrationCompatibilityError, readAppliedMigrations } from './migrationCompatibility.js'

export interface Migration {
  version: number
  name: string
  up: string
  // Passo em TypeScript executado na mesma transação, logo depois de up. Usado quando um valor não pode ser gerado só em SQL.
  afterUp?: (db: DatabaseSync) => void
}

// Migrações são aplicadas em ordem, uma única vez cada. Nunca editar uma migração já aplicada:
// mudanças de estrutura entram como novas migrações.
export const migrations: Migration[] = [
  {
    version: 1,
    name: '0001_create_campaigns',
    up: `
      CREATE TABLE campaigns (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL CHECK (length(trim(name)) > 0),
        description TEXT,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
    `,
  },
  {
    version: 2,
    name: '0002_create_character_data_sections',
    // Seções personalizáveis de Character Data. A tabela nasce vazia: nenhuma seção padrão é criada.
    // Cada seção pertence a uma única campanha; excluir a campanha remove somente as suas seções.
    up: `
      CREATE TABLE character_data_sections (
        id TEXT PRIMARY KEY NOT NULL,
        campaignId TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        title TEXT NOT NULL CHECK (length(trim(title)) > 0),
        content TEXT NOT NULL DEFAULT '',
        sortOrder INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE INDEX idx_character_data_sections_campaign_order
        ON character_data_sections (campaignId, sortOrder);
    `,
  },
  {
    version: 3,
    name: '0003_create_campaign_summaries',
    // Campaign Summary persistente. Cada campanha tem no máximo um Summary atual (campaignId é UNIQUE).
    // O histórico de versões guarda uma cópia completa de cada versão salva, inclusive da atual.
    // Esta migração não cria nenhum Summary: uma campanha nova pode existir sem ele.
    // O texto não tem limite de tamanho imposto pelo banco; a origem é restrita aos valores abaixo.
    up: `
      CREATE TABLE campaign_summaries (
        id TEXT PRIMARY KEY NOT NULL,
        campaignId TEXT NOT NULL UNIQUE REFERENCES campaigns(id) ON DELETE CASCADE,
        content TEXT NOT NULL CHECK (typeof(content) = 'text'),
        version INTEGER NOT NULL CHECK (version >= 1),
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE TABLE campaign_summary_revisions (
        id TEXT PRIMARY KEY NOT NULL,
        campaignId TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        version INTEGER NOT NULL CHECK (version >= 1),
        content TEXT NOT NULL CHECK (typeof(content) = 'text'),
        origin TEXT NOT NULL CHECK (origin IN ('manual', 'automatic', 'restore')),
        createdAt TEXT NOT NULL,
        UNIQUE (campaignId, version)
      );
    `,
  },
  {
    version: 4,
    name: '0004_create_database_identity',
    // Identidade permanente do banco: uma única linha, garantida pela chave primária, pelo CHECK (singleton = 1)
    // e por gatilhos que impedem uma segunda linha, alterações e exclusões.
    // O UUID é gerado pelo Node (crypto.randomUUID) no passo afterUp, dentro da mesma transação desta migração.
    up: `
      CREATE TABLE database_identity (
        singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
        identityId TEXT NOT NULL CHECK (length(identityId) = 36 AND identityId GLOB '[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'),
        createdAt TEXT NOT NULL CHECK (length(createdAt) > 0)
      );
      CREATE TRIGGER database_identity_single_insert
        BEFORE INSERT ON database_identity
        WHEN EXISTS (SELECT 1 FROM database_identity)
        BEGIN
          SELECT RAISE(ABORT, 'O banco já tem uma identidade. Ela não pode ser substituída.');
        END;
      CREATE TRIGGER database_identity_no_update
        BEFORE UPDATE ON database_identity
        BEGIN
          SELECT RAISE(ABORT, 'A identidade do banco é permanente e não pode ser alterada.');
        END;
      CREATE TRIGGER database_identity_no_delete
        BEFORE DELETE ON database_identity
        BEGIN
          SELECT RAISE(ABORT, 'A identidade do banco é permanente e não pode ser excluída.');
        END;
    `,
    afterUp: (db) => {
      createDatabaseIdentity(db)
    },
  },
  {
    version: 5,
    name: '0005_create_narrative_messages',
    // Histórico narrativo original: primeira camada da memória do RPG. Cada mensagem é gravada uma vez.
    // Gatilhos impedem alterar mensagens e revisões. Edições ficam em narrative_message_revisions (somente acréscimo).
    // Regeneração é uma nova resposta do narrador que aponta para a resposta que substitui (regeneratesId).
    // O banco não impõe limite de tamanho ao texto: o histórico nunca é truncado.
    // A única remoção prevista é a cascata da exclusão da campanha.
    up: `
      CREATE TABLE narrative_messages (
        id TEXT PRIMARY KEY NOT NULL,
        campaignId TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        sequence INTEGER NOT NULL CHECK (sequence >= 1),
        role TEXT NOT NULL CHECK (role IN ('player', 'gm')),
        kind TEXT NOT NULL CHECK (kind IN ('action', 'dialogue', 'narration', 'roll', 'note')),
        authorName TEXT CHECK (authorName IS NULL OR length(trim(authorName)) > 0),
        content TEXT NOT NULL CHECK (typeof(content) = 'text' AND length(content) > 0),
        replyToId TEXT REFERENCES narrative_messages(id) ON DELETE CASCADE,
        regeneratesId TEXT REFERENCES narrative_messages(id) ON DELETE CASCADE,
        createdAt TEXT NOT NULL,
        UNIQUE (campaignId, sequence),
        CHECK (replyToId IS NULL OR role = 'gm'),
        CHECK (regeneratesId IS NULL OR (role = 'gm' AND replyToId IS NOT NULL))
      );
      CREATE TRIGGER narrative_messages_no_update
        BEFORE UPDATE ON narrative_messages
        BEGIN
          SELECT RAISE(ABORT, 'As mensagens narrativas originais são imutáveis. Use uma revisão para editar.');
        END;
      CREATE TRIGGER narrative_reply_targets_player_of_same_campaign
        BEFORE INSERT ON narrative_messages
        WHEN NEW.replyToId IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM narrative_messages p
          WHERE p.id = NEW.replyToId AND p.campaignId = NEW.campaignId AND p.role = 'player'
        )
        BEGIN
          SELECT RAISE(ABORT, 'A resposta do narrador precisa apontar para uma mensagem do jogador da mesma campanha.');
        END;
      CREATE TRIGGER narrative_regeneration_targets_reply_of_same_player
        BEFORE INSERT ON narrative_messages
        WHEN NEW.regeneratesId IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM narrative_messages g
          WHERE g.id = NEW.regeneratesId AND g.campaignId = NEW.campaignId
            AND g.role = 'gm' AND g.replyToId = NEW.replyToId
        )
        BEGIN
          SELECT RAISE(ABORT, 'A regeneração precisa substituir uma resposta do narrador da mesma campanha e do mesmo jogador.');
        END;
      CREATE TRIGGER narrative_one_active_reply_per_player
        BEFORE INSERT ON narrative_messages
        WHEN NEW.replyToId IS NOT NULL AND NEW.regeneratesId IS NULL
        AND EXISTS (
          SELECT 1 FROM narrative_messages g
          WHERE g.replyToId = NEW.replyToId AND g.role = 'gm'
            AND NOT EXISTS (SELECT 1 FROM narrative_messages r WHERE r.regeneratesId = g.id)
        )
        BEGIN
          SELECT RAISE(ABORT, 'Esta mensagem do jogador já tem resposta ativa. Para substituí-la, registre uma regeneração.');
        END;
      CREATE TRIGGER narrative_one_regeneration_per_reply
        BEFORE INSERT ON narrative_messages
        WHEN NEW.regeneratesId IS NOT NULL
        AND EXISTS (SELECT 1 FROM narrative_messages r WHERE r.regeneratesId = NEW.regeneratesId)
        BEGIN
          SELECT RAISE(ABORT, 'Esta resposta do narrador já foi substituída por uma regeneração.');
        END;
      CREATE INDEX idx_narrative_messages_reply ON narrative_messages (replyToId) WHERE replyToId IS NOT NULL;
      CREATE INDEX idx_narrative_messages_regenerates ON narrative_messages (regeneratesId) WHERE regeneratesId IS NOT NULL;
      CREATE TABLE narrative_message_revisions (
        id TEXT PRIMARY KEY NOT NULL,
        messageId TEXT NOT NULL REFERENCES narrative_messages(id) ON DELETE CASCADE,
        campaignId TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        editNumber INTEGER NOT NULL CHECK (editNumber >= 1),
        content TEXT NOT NULL CHECK (typeof(content) = 'text' AND length(content) > 0),
        createdAt TEXT NOT NULL,
        UNIQUE (messageId, editNumber)
      );
      CREATE TRIGGER narrative_revision_matches_message_campaign
        BEFORE INSERT ON narrative_message_revisions
        WHEN NOT EXISTS (
          SELECT 1 FROM narrative_messages m WHERE m.id = NEW.messageId AND m.campaignId = NEW.campaignId
        )
        BEGIN
          SELECT RAISE(ABORT, 'A revisão precisa pertencer à mesma campanha da mensagem.');
        END;
      CREATE TRIGGER narrative_revisions_no_update
        BEFORE UPDATE ON narrative_message_revisions
        BEGIN
          SELECT RAISE(ABORT, 'As revisões narrativas são imutáveis.');
        END;
      -- Exclusão direta bloqueada. A cascata da exclusão da campanha continua permitida: nesse caso a campanha já não existe
      -- quando as linhas filhas são removidas, e a condição abaixo fica falsa.
      CREATE TRIGGER narrative_messages_no_direct_delete
        BEFORE DELETE ON narrative_messages
        WHEN EXISTS (SELECT 1 FROM campaigns c WHERE c.id = OLD.campaignId)
        BEGIN
          SELECT RAISE(ABORT, 'As mensagens narrativas não podem ser apagadas. O histórico é preservado.');
        END;
      CREATE TRIGGER narrative_revisions_no_direct_delete
        BEFORE DELETE ON narrative_message_revisions
        WHEN EXISTS (SELECT 1 FROM campaigns c WHERE c.id = OLD.campaignId)
        BEGIN
          SELECT RAISE(ABORT, 'As revisões narrativas não podem ser apagadas. O histórico é preservado.');
        END;
      -- Campanha com histórico narrativo não pode ser excluída, nem pela aplicação nem por versões anteriores.
      -- Como o gatilho dispara antes da remoção, a cascata da campanha nunca alcança mensagens nem revisões (COMANDO 071).
      CREATE TRIGGER campaigns_no_delete_with_narrative_history
        BEFORE DELETE ON campaigns
        WHEN EXISTS (SELECT 1 FROM narrative_messages m WHERE m.campaignId = OLD.id)
        BEGIN
          SELECT RAISE(ABORT, 'Esta campanha tem histórico narrativo e não pode ser excluída. O histórico é preservado.');
        END;

    `,
  },
  {
    version: 6,
    name: '0006_create_gm_guides',
    // GM Guides: instruções escritas pelo usuário para o mestre (futuro narrador IA). São independentes do Campaign Summary
    // e dos NPC Cards. Nada é truncado: o limite de conteúdo é uma recusa, não um corte.
    // Versão (version) conta alterações de conteúdo (título, descrição, etiquetas e texto). Ativação, ordem e arquivamento
    // não criam revisão. Revisões são somente acréscimo; a cascata da campanha ou de um guia arquivado e apagado continua permitida.
    // Guias não arquivados não podem ser apagados diretamente: arquive antes (proteção contra ação acidental).
    up: `
      CREATE TABLE gm_guides (
        id TEXT PRIMARY KEY NOT NULL,
        campaignId TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        title TEXT NOT NULL CHECK (typeof(title) = 'text' AND length(trim(title)) > 0 AND length(title) <= 300),
        description TEXT NOT NULL DEFAULT '' CHECK (typeof(description) = 'text' AND length(description) <= 2000),
        content TEXT NOT NULL CHECK (typeof(content) = 'text' AND length(content) > 0 AND length(content) <= 1000000),
        tags TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags) AND json_type(tags) = 'array'),
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        archivedAt TEXT,
        sortOrder INTEGER NOT NULL CHECK (sortOrder >= 0),
        origin TEXT NOT NULL CHECK (origin IN ('manual', 'import_txt', 'import_md')),
        sourceFileName TEXT CHECK (sourceFileName IS NULL OR length(sourceFileName) <= 255),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE INDEX idx_gm_guides_campaign_order ON gm_guides (campaignId, sortOrder);
      -- Guia não arquivado não pode ser apagado diretamente. Na cascata da campanha, ela já não existe e a condição é falsa.
      CREATE TRIGGER gm_guides_no_direct_delete_unarchived
        BEFORE DELETE ON gm_guides
        WHEN OLD.archivedAt IS NULL AND EXISTS (SELECT 1 FROM campaigns c WHERE c.id = OLD.campaignId)
        BEGIN
          SELECT RAISE(ABORT, 'Este guia não está arquivado. Arquive-o antes de excluí-lo definitivamente.');
        END;
      CREATE TABLE gm_guide_revisions (
        id TEXT PRIMARY KEY NOT NULL,
        guideId TEXT NOT NULL REFERENCES gm_guides(id) ON DELETE CASCADE,
        campaignId TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        version INTEGER NOT NULL CHECK (version >= 1),
        origin TEXT NOT NULL CHECK (origin IN ('create', 'update', 'restore', 'import')),
        title TEXT NOT NULL CHECK (typeof(title) = 'text' AND length(title) <= 300),
        description TEXT NOT NULL DEFAULT '' CHECK (typeof(description) = 'text' AND length(description) <= 2000),
        content TEXT NOT NULL CHECK (typeof(content) = 'text' AND length(content) <= 1000000),
        tags TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags) AND json_type(tags) = 'array'),
        createdAt TEXT NOT NULL,
        UNIQUE (guideId, version)
      );
      CREATE TRIGGER gm_revision_matches_guide_campaign
        BEFORE INSERT ON gm_guide_revisions
        WHEN NOT EXISTS (
          SELECT 1 FROM gm_guides g WHERE g.id = NEW.guideId AND g.campaignId = NEW.campaignId
        )
        BEGIN
          SELECT RAISE(ABORT, 'A revisão precisa pertencer ao mesmo guia e à mesma campanha.');
        END;
      CREATE TRIGGER gm_guide_revisions_no_update
        BEFORE UPDATE ON gm_guide_revisions
        BEGIN
          SELECT RAISE(ABORT, 'As revisões de GM Guides são imutáveis.');
        END;
      -- Exclusão direta de revisão bloqueada. A cascata é permitida: quando a campanha ou o guia já foi removido
      -- (a cascata remove a linha-pai antes dos filhos), a condição abaixo fica falsa.
      CREATE TRIGGER gm_guide_revisions_no_direct_delete
        BEFORE DELETE ON gm_guide_revisions
        WHEN EXISTS (SELECT 1 FROM campaigns c WHERE c.id = OLD.campaignId)
        AND EXISTS (SELECT 1 FROM gm_guides g WHERE g.id = OLD.guideId)
        BEGIN
          SELECT RAISE(ABORT, 'As revisões de GM Guides não podem ser apagadas diretamente.');
        END;
    `,
  },
  {
    version: 7,
    name: '0007_create_npc_cards',
    // NPC Cards (COMANDO 074): fichas de personagens não jogáveis, vinculadas a uma campanha. Campos flexíveis
    // (descrição, papel na história, aparência, personalidade, relações e notas livres), cor hexadecimal individual para
    // identificação narrativa, etiquetas, ativação (enabled) e arquivamento. Nenhum sistema de RPG é imposto.
    // Versão (version) conta alterações de conteúdo (nome, cor, campos e etiquetas). Ativação, arquivamento e ordem não
    // criam revisão. Revisões são somente acréscimo. Fichas não arquivadas não podem ser apagadas diretamente.
    // A cascata da campanha continua permitida: nesse caso a campanha já não existe quando as fichas são removidas.
    up: `
      CREATE TABLE npc_cards (
        id TEXT PRIMARY KEY NOT NULL,
        campaignId TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        name TEXT NOT NULL CHECK (typeof(name) = 'text' AND length(trim(name)) > 0 AND length(name) <= 120),
        color TEXT NOT NULL CHECK (length(color) = 7 AND substr(color, 1, 1) = '#' AND color GLOB '#[0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F]'),
        description TEXT NOT NULL DEFAULT '' CHECK (typeof(description) = 'text' AND length(description) <= 2000),
        role TEXT NOT NULL DEFAULT '' CHECK (typeof(role) = 'text' AND length(role) <= 2000),
        appearance TEXT NOT NULL DEFAULT '' CHECK (typeof(appearance) = 'text' AND length(appearance) <= 4000),
        personality TEXT NOT NULL DEFAULT '' CHECK (typeof(personality) = 'text' AND length(personality) <= 4000),
        relations TEXT NOT NULL DEFAULT '' CHECK (typeof(relations) = 'text' AND length(relations) <= 4000),
        notes TEXT NOT NULL DEFAULT '' CHECK (typeof(notes) = 'text' AND length(notes) <= 20000),
        tags TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags) AND json_type(tags) = 'array'),
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        archivedAt TEXT,
        sortOrder INTEGER NOT NULL CHECK (sortOrder >= 0),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE INDEX idx_npc_cards_campaign_order ON npc_cards (campaignId, sortOrder);
      -- Ficha não arquivada não pode ser apagada diretamente. Na cascata da campanha, ela já não existe e a condição é falsa.
      CREATE TRIGGER npc_cards_no_direct_delete_unarchived
        BEFORE DELETE ON npc_cards
        WHEN OLD.archivedAt IS NULL AND EXISTS (SELECT 1 FROM campaigns c WHERE c.id = OLD.campaignId)
        BEGIN
          SELECT RAISE(ABORT, 'Esta ficha não está arquivada. Arquive-a antes de excluí-la definitivamente.');
        END;
      CREATE TABLE npc_card_revisions (
        id TEXT PRIMARY KEY NOT NULL,
        cardId TEXT NOT NULL REFERENCES npc_cards(id) ON DELETE CASCADE,
        campaignId TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        version INTEGER NOT NULL CHECK (version >= 1),
        origin TEXT NOT NULL CHECK (origin IN ('create', 'update', 'restore')),
        name TEXT NOT NULL CHECK (typeof(name) = 'text' AND length(name) <= 120),
        color TEXT NOT NULL CHECK (length(color) = 7 AND substr(color, 1, 1) = '#' AND color GLOB '#[0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F]'),
        description TEXT NOT NULL DEFAULT '' CHECK (typeof(description) = 'text' AND length(description) <= 2000),
        role TEXT NOT NULL DEFAULT '' CHECK (typeof(role) = 'text' AND length(role) <= 2000),
        appearance TEXT NOT NULL DEFAULT '' CHECK (typeof(appearance) = 'text' AND length(appearance) <= 4000),
        personality TEXT NOT NULL DEFAULT '' CHECK (typeof(personality) = 'text' AND length(personality) <= 4000),
        relations TEXT NOT NULL DEFAULT '' CHECK (typeof(relations) = 'text' AND length(relations) <= 4000),
        notes TEXT NOT NULL DEFAULT '' CHECK (typeof(notes) = 'text' AND length(notes) <= 20000),
        tags TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags) AND json_type(tags) = 'array'),
        createdAt TEXT NOT NULL,
        UNIQUE (cardId, version)
      );
      CREATE TRIGGER npc_revision_matches_card_campaign
        BEFORE INSERT ON npc_card_revisions
        WHEN NOT EXISTS (
          SELECT 1 FROM npc_cards c WHERE c.id = NEW.cardId AND c.campaignId = NEW.campaignId
        )
        BEGIN
          SELECT RAISE(ABORT, 'A revisão precisa pertencer à mesma ficha e à mesma campanha.');
        END;
      CREATE TRIGGER npc_card_revisions_no_update
        BEFORE UPDATE ON npc_card_revisions
        BEGIN
          SELECT RAISE(ABORT, 'As revisões de NPC Cards são imutáveis.');
        END;
      -- Exclusão direta de revisão bloqueada. A cascata é permitida: quando a campanha ou a ficha já foi removida,
      -- a condição abaixo fica falsa.
      CREATE TRIGGER npc_card_revisions_no_direct_delete
        BEFORE DELETE ON npc_card_revisions
        WHEN EXISTS (SELECT 1 FROM campaigns c WHERE c.id = OLD.campaignId)
        AND EXISTS (SELECT 1 FROM npc_cards n WHERE n.id = OLD.cardId)
        BEGIN
          SELECT RAISE(ABORT, 'As revisões de NPC Cards não podem ser apagadas diretamente.');
        END;
    `,
  },
  {
    version: 8,
    name: '0008_create_character_sheets',
    // Character Sheet (COMANDO 075): ficha do protagonista totalmente definida pelo usuário. Seções e campos são criados,
    // nomeados, reordenados e removidos pelo próprio usuário. Não há campos, atributos, classes ou fórmulas obrigatórios.
    // Uma ficha por campanha (character_sheets). Seções e campos ficam em tabelas próprias, sempre ligados à campanha.
    // A cada alteração de conteúdo a versão sobe e uma revisão completa (snapshot JSON) é gravada. Revisões são imutáveis.
    // A tabela de Character Data (0002) não é alterada: ela continua sendo prosa em seções, sem campos.
    up: `
      CREATE TABLE character_sheets (
        campaignId TEXT PRIMARY KEY NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        version INTEGER NOT NULL CHECK (version >= 1),
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE TABLE character_sheet_sections (
        id TEXT PRIMARY KEY NOT NULL,
        campaignId TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        title TEXT NOT NULL CHECK (typeof(title) = 'text' AND length(trim(title)) > 0 AND length(title) <= 200),
        sortOrder INTEGER NOT NULL CHECK (sortOrder >= 0),
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE INDEX idx_character_sheet_sections_campaign_order ON character_sheet_sections (campaignId, sortOrder);
      CREATE TABLE character_sheet_fields (
        id TEXT PRIMARY KEY NOT NULL,
        sectionId TEXT NOT NULL REFERENCES character_sheet_sections(id) ON DELETE CASCADE,
        campaignId TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        label TEXT NOT NULL CHECK (typeof(label) = 'text' AND length(trim(label)) > 0 AND length(label) <= 200),
        fieldType TEXT NOT NULL CHECK (fieldType IN ('text', 'longText', 'number', 'boolean')),
        value TEXT NOT NULL DEFAULT '' CHECK (typeof(value) = 'text' AND length(value) <= 20000),
        sortOrder INTEGER NOT NULL CHECK (sortOrder >= 0),
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        CHECK (fieldType <> 'boolean' OR value IN ('', 'true', 'false')),
        CHECK (fieldType <> 'number' OR length(value) <= 40)
      );
      CREATE INDEX idx_character_sheet_fields_section_order ON character_sheet_fields (sectionId, sortOrder);
      CREATE INDEX idx_character_sheet_fields_campaign ON character_sheet_fields (campaignId);
      -- O campo só pode pertencer a uma seção da mesma campanha (isolamento entre campanhas).
      CREATE TRIGGER character_sheet_fields_section_campaign_insert
        BEFORE INSERT ON character_sheet_fields
        WHEN NOT EXISTS (
          SELECT 1 FROM character_sheet_sections s WHERE s.id = NEW.sectionId AND s.campaignId = NEW.campaignId
        )
        BEGIN
          SELECT RAISE(ABORT, 'O campo precisa pertencer a uma seção da mesma campanha.');
        END;
      CREATE TRIGGER character_sheet_fields_section_campaign_update
        BEFORE UPDATE ON character_sheet_fields
        WHEN NOT EXISTS (
          SELECT 1 FROM character_sheet_sections s WHERE s.id = NEW.sectionId AND s.campaignId = NEW.campaignId
        )
        BEGIN
          SELECT RAISE(ABORT, 'O campo precisa pertencer a uma seção da mesma campanha.');
        END;
      CREATE TABLE character_sheet_revisions (
        id TEXT PRIMARY KEY NOT NULL,
        campaignId TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        version INTEGER NOT NULL CHECK (version >= 1),
        origin TEXT NOT NULL CHECK (origin IN ('save', 'restore')),
        snapshot TEXT NOT NULL CHECK (json_valid(snapshot) AND json_type(snapshot) = 'object' AND length(snapshot) <= 4000000),
        createdAt TEXT NOT NULL,
        UNIQUE (campaignId, version)
      );
      CREATE TRIGGER character_sheet_revisions_no_update
        BEFORE UPDATE ON character_sheet_revisions
        BEGIN
          SELECT RAISE(ABORT, 'As revisões da Character Sheet são imutáveis.');
        END;
      -- Exclusão direta de revisão bloqueada. A cascata da campanha continua permitida (a campanha já não existe).
      CREATE TRIGGER character_sheet_revisions_no_direct_delete
        BEFORE DELETE ON character_sheet_revisions
        WHEN EXISTS (SELECT 1 FROM campaigns c WHERE c.id = OLD.campaignId)
        BEGIN
          SELECT RAISE(ABORT, 'As revisões da Character Sheet não podem ser apagadas diretamente.');
        END;
    `,
  },
  {
    version: 9,
    name: '0009_create_narrative_turns',
    // Ciclo narrativo (COMANDO 076): cada ação do jogador enviada ao narrador vira um turno. O turno registra o estado da
    // operação (pendente, concluído ou falho), a tentativa e o identificador de requisição do cliente, para que uma
    // repetição não gere rodada duplicada. Mensagens originais continuam nas tabelas da 0005; o turno só aponta para elas.
    // Regras no banco: uma rodada em andamento por campanha; resposta precisa ser do narrador e responder à ação do
    // mesmo turno; turno concluído é imutável; turnos não são apagados diretamente (somem só com a campanha).
    up: `
      CREATE TABLE narrative_turns (
        id TEXT PRIMARY KEY NOT NULL,
        campaignId TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        clientRequestId TEXT NOT NULL CHECK (typeof(clientRequestId) = 'text' AND length(clientRequestId) BETWEEN 8 AND 64),
        playerMessageId TEXT NOT NULL UNIQUE REFERENCES narrative_messages(id) ON DELETE CASCADE,
        responseMessageId TEXT UNIQUE REFERENCES narrative_messages(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'failed')),
        errorCode TEXT CHECK (errorCode IS NULL OR length(errorCode) <= 40),
        retryable INTEGER NOT NULL DEFAULT 0 CHECK (retryable IN (0, 1)),
        attempts INTEGER NOT NULL DEFAULT 1 CHECK (attempts >= 1 AND attempts <= 10),
        leaseId TEXT CHECK (leaseId IS NULL OR length(leaseId) <= 64),
        providerKind TEXT NOT NULL CHECK (providerKind IN ('simulated', 'gemini')),
        providerLabel TEXT NOT NULL CHECK (typeof(providerLabel) = 'text' AND length(providerLabel) <= 120),
        contextSummary TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(contextSummary) AND json_type(contextSummary) = 'object'),
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        completedAt TEXT,
        UNIQUE (campaignId, clientRequestId),
        CHECK (status <> 'completed' OR responseMessageId IS NOT NULL),
        CHECK (status = 'completed' OR responseMessageId IS NULL)
      );
      CREATE INDEX idx_narrative_turns_campaign_status ON narrative_turns (campaignId, status);
      -- A ação precisa ser mensagem do jogador da mesma campanha.
      CREATE TRIGGER narrative_turns_player_message_insert
        BEFORE INSERT ON narrative_turns
        WHEN NOT EXISTS (
          SELECT 1 FROM narrative_messages m WHERE m.id = NEW.playerMessageId AND m.campaignId = NEW.campaignId AND m.role = 'player'
        )
        BEGIN
          SELECT RAISE(ABORT, 'O turno precisa apontar para uma ação do jogador da mesma campanha.');
        END;
      -- A resposta precisa ser do narrador, da mesma campanha, e responder à ação deste turno.
      CREATE TRIGGER narrative_turns_response_insert
        BEFORE INSERT ON narrative_turns
        WHEN NEW.responseMessageId IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM narrative_messages m
          WHERE m.id = NEW.responseMessageId AND m.campaignId = NEW.campaignId AND m.role = 'gm' AND m.replyToId = NEW.playerMessageId
        )
        BEGIN
          SELECT RAISE(ABORT, 'A resposta do turno precisa ser do narrador e responder à ação deste turno.');
        END;
      CREATE TRIGGER narrative_turns_response_update
        BEFORE UPDATE OF responseMessageId ON narrative_turns
        WHEN NEW.responseMessageId IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM narrative_messages m
          WHERE m.id = NEW.responseMessageId AND m.campaignId = NEW.campaignId AND m.role = 'gm' AND m.replyToId = NEW.playerMessageId
        )
        BEGIN
          SELECT RAISE(ABORT, 'A resposta do turno precisa ser do narrador e responder à ação deste turno.');
        END;
      -- Uma rodada em andamento por campanha.
      CREATE TRIGGER narrative_turns_one_pending_insert
        BEFORE INSERT ON narrative_turns
        WHEN NEW.status = 'pending' AND EXISTS (
          SELECT 1 FROM narrative_turns t WHERE t.campaignId = NEW.campaignId AND t.status = 'pending'
        )
        BEGIN
          SELECT RAISE(ABORT, 'Já existe uma rodada em andamento nesta campanha.');
        END;
      CREATE TRIGGER narrative_turns_one_pending_update
        BEFORE UPDATE OF status ON narrative_turns
        WHEN NEW.status = 'pending' AND OLD.status <> 'pending' AND EXISTS (
          SELECT 1 FROM narrative_turns t WHERE t.campaignId = NEW.campaignId AND t.status = 'pending' AND t.id <> NEW.id
        )
        BEGIN
          SELECT RAISE(ABORT, 'Já existe uma rodada em andamento nesta campanha.');
        END;
      -- Turno concluído é definitivo.
      CREATE TRIGGER narrative_turns_completed_immutable
        BEFORE UPDATE ON narrative_turns
        WHEN OLD.status = 'completed'
        BEGIN
          SELECT RAISE(ABORT, 'Turno concluído não pode ser alterado.');
        END;
      -- Exclusão direta bloqueada. A cascata da campanha continua permitida (a campanha já não existe).
      CREATE TRIGGER narrative_turns_no_direct_delete
        BEFORE DELETE ON narrative_turns
        WHEN EXISTS (SELECT 1 FROM campaigns c WHERE c.id = OLD.campaignId)
        BEGIN
          SELECT RAISE(ABORT, 'Os turnos narrativos não podem ser apagados diretamente.');
        END;
    `,
  },
  {
    version: 10,
    name: '0010_allow_campaign_deletion_with_history',
    // Decisão do usuário (22/11/2026): excluir uma campanha exclui tudo o que é dela, inclusive o histórico narrativo.
    // Remove só o gatilho que bloqueava a exclusão da campanha. Continuam valendo os gatilhos de exclusão DIRETA de
    // mensagens, revisões, turnos, guias e fichas: nada some fora da exclusão da campanha. Na cascata da campanha esses
    // gatilhos não disparam, porque a campanha já não existe (cláusula WHEN EXISTS na tabela campaigns).
    up: `
      DROP TRIGGER campaigns_no_delete_with_narrative_history;
    `,
  },
  {
    version: 11,
    name: '0011_character_data_folders',
    // Character Data hierárquico (22/11/2026). Aditiva: cria a tabela de pastas e UMA coluna anulável nas seções.
    // Seções existentes ficam soltas (folderId NULL) com id, conteúdo, ordem, ativação e versão intactos. O código anterior
    // lê as seções por lista explícita de colunas, então continua funcionando se a coluna existir.
    // Recuperação: a coluna e a tabela podem ser ignoradas sem perda; o backup anterior à migração restaura o estado exato.
    // Excluir a campanha leva suas pastas junto (cascata); excluir uma pasta pelo repositório decide o destino das seções.
    up: `
      CREATE TABLE character_data_folders (
        id TEXT PRIMARY KEY NOT NULL,
        campaignId TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        title TEXT NOT NULL CHECK (length(trim(title)) > 0),
        sortOrder INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE INDEX idx_character_data_folders_campaign_order
        ON character_data_folders (campaignId, sortOrder);
      ALTER TABLE character_data_sections ADD COLUMN folderId TEXT REFERENCES character_data_folders(id) ON DELETE SET NULL;
      CREATE INDEX idx_character_data_sections_folder
        ON character_data_sections (campaignId, folderId, sortOrder);
    `,
  },
  {
    version: 12,
    name: '0012_create_tabletop',
    // Tabletop (Fase 1): mapa isométrico em grade, um por campanha, e os tokens sobre ele. Migração só aditiva: duas
    // tabelas novas, nenhuma tabela existente é alterada. Sem linha em `tabletops` a campanha usa o mapa padrão (nada
    // é gravado até a primeira alteração). Excluir a campanha leva o mapa e os tokens junto (cascata). Um token por
    // célula é garantido pelo próprio banco (UNIQUE). O vínculo com a ficha de NPC é opcional e, se a ficha for
    // excluída, o token continua existindo, só sem o vínculo.
    // Recuperação: as tabelas novas podem ser ignoradas sem perda; o backup anterior à migração restaura o estado exato.
    up: `
      CREATE TABLE tabletops (
        campaignId TEXT PRIMARY KEY NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        title TEXT NOT NULL CHECK (length(trim(title)) > 0 AND length(title) <= 120),
        preset TEXT NOT NULL CHECK (length(preset) BETWEEN 1 AND 40),
        cols INTEGER NOT NULL CHECK (cols BETWEEN 4 AND 40),
        rows INTEGER NOT NULL CHECK (rows BETWEEN 4 AND 40),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE TABLE tabletop_tokens (
        id TEXT PRIMARY KEY NOT NULL,
        campaignId TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        name TEXT NOT NULL CHECK (length(trim(name)) > 0 AND length(name) <= 200),
        kind TEXT NOT NULL CHECK (kind IN ('player', 'npc', 'enemy', 'marker')),
        x INTEGER NOT NULL CHECK (x >= 0 AND x < 40),
        y INTEGER NOT NULL CHECK (y >= 0 AND y < 40),
        color TEXT,
        icon TEXT NOT NULL DEFAULT '' CHECK (length(icon) <= 16),
        npcCardId TEXT REFERENCES npc_cards(id) ON DELETE SET NULL,
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        UNIQUE (campaignId, x, y)
      );
      CREATE INDEX idx_tabletop_tokens_campaign ON tabletop_tokens (campaignId, createdAt);
    `,
  },
  {
    version: 13,
    name: '0013_create_tabletop_terrain',
    // Tabletop Fase 3 (terreno, movimento e linha de visão). Só aditiva:
    //  - tabletops ganha a regra diagonal do mapa (padrão 'uniform', o comportamento de antes para quem não escolheu);
    //  - tabletop_tokens ganha o deslocamento (speed), nulo = sem limite (como antes);
    //  - tabletop_cells guarda SOMENTE as células editadas (sparse). Sem linha, a célula segue o padrão do mapa.
    // Nenhuma tabela existente perde dados. Recuperação: as colunas e a tabela novas podem ser ignoradas sem perda;
    // o backup anterior à migração restaura o estado exato.
    up: `
      ALTER TABLE tabletops ADD COLUMN diagonalRule TEXT NOT NULL DEFAULT 'uniform' CHECK (diagonalRule IN ('none', 'uniform', 'alternating'));
      ALTER TABLE tabletop_tokens ADD COLUMN speed INTEGER CHECK (speed IS NULL OR (speed >= 0 AND speed <= 200));
      CREATE TABLE tabletop_cells (
        campaignId TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        x INTEGER NOT NULL CHECK (x >= 0 AND x < 40),
        y INTEGER NOT NULL CHECK (y >= 0 AND y < 40),
        terrain TEXT NOT NULL CHECK (terrain IN ('normal', 'difficult', 'wall', 'water', 'tree', 'obstacle')),
        walkable INTEGER NOT NULL CHECK (walkable IN (0, 1)),
        moveCost INTEGER NOT NULL CHECK (moveCost BETWEEN 0 AND 9),
        blocksSight INTEGER NOT NULL CHECK (blocksSight IN (0, 1)),
        cover TEXT NOT NULL CHECK (cover IN ('none', 'half', 'three_quarters', 'full')),
        elevation INTEGER NOT NULL CHECK (elevation BETWEEN 0 AND 3),
        label TEXT NOT NULL DEFAULT '' CHECK (length(label) <= 80),
        updatedAt TEXT NOT NULL,
        PRIMARY KEY (campaignId, x, y)
      );
    `,
  },
  {
    version: 14,
    name: '0014_tabletop_scenarios',
    // Tabletop Fase 4: biblioteca de cenários, entidades persistentes e presenças, arte e metadados visuais.
    // - tabletops vira a tabela de CENÁRIOS: várias linhas por campanha, id estável, no máximo um ativo por campanha
    //   (índice único parcial). Cada mapa existente da 0013 vira o cenário ativo da sua campanha, com os mesmos dados.
    // - tabletop_characters é a ENTIDADE persistente (nome, tipo, vínculo com ficha, deslocamento). Cada token antigo
    //   vira um personagem com o MESMO id.
    // - tabletop_tokens vira a PRESENÇA de um personagem em um cenário. A presença mantém o id do token antigo.
    // - tabletop_cells passa a pertencer ao cenário (mesmas colunas e valores).
    // - Novas: arte do cenário (uma por cenário), metadados visuais do cenário e da campanha (só reservados, sem geração),
    //   e histórico de visitas. Nenhuma linha de dados existente é perdida; o backup anterior restaura o estado exato.
    up: `
      ALTER TABLE tabletops RENAME TO tabletops_v13;
      -- Campanha com token ou célula mas sem linha de mapa: ganha o mapa padrão, para que nada se perca na junção.
      INSERT INTO tabletops_v13 (campaignId, title, preset, cols, rows, diagonalRule, version, createdAt, updatedAt)
      SELECT c.id, 'Mapa da campanha', 'campo', 16, 12, 'uniform', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      FROM campaigns c
      WHERE NOT EXISTS (SELECT 1 FROM tabletops_v13 v WHERE v.campaignId = c.id)
        AND (EXISTS (SELECT 1 FROM tabletop_tokens t WHERE t.campaignId = c.id) OR EXISTS (SELECT 1 FROM tabletop_cells x WHERE x.campaignId = c.id));
      CREATE TABLE tabletops (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        campaignId TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        title TEXT NOT NULL CHECK (length(trim(title)) > 0 AND length(title) <= 120),
        description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
        narrativeLocation TEXT NOT NULL DEFAULT '' CHECK (length(narrativeLocation) <= 200),
        environment TEXT NOT NULL DEFAULT 'interior' CHECK (environment IN ('interior', 'exterior', 'regional')),
        preset TEXT NOT NULL CHECK (length(preset) BETWEEN 1 AND 40),
        cols INTEGER NOT NULL CHECK (cols BETWEEN 4 AND 40),
        rows INTEGER NOT NULL CHECK (rows BETWEEN 4 AND 40),
        metersPerCell REAL NOT NULL DEFAULT 1.5 CHECK (metersPerCell >= 0.1 AND metersPerCell <= 1000),
        diagonalRule TEXT NOT NULL DEFAULT 'uniform' CHECK (diagonalRule IN ('none', 'uniform', 'alternating')),
        active INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1)),
        archivedAt TEXT,
        lastVisitedAt TEXT,
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE UNIQUE INDEX idx_tabletops_one_active ON tabletops (campaignId) WHERE active = 1;
      CREATE INDEX idx_tabletops_campaign ON tabletops (campaignId, updatedAt);
      WITH src AS (
        SELECT campaignId, title, preset, cols, rows, diagonalRule, version, createdAt, updatedAt, lower(hex(randomblob(16))) AS h
        FROM tabletops_v13
      )
      INSERT INTO tabletops (id, campaignId, title, description, narrativeLocation, environment, preset, cols, rows, metersPerCell, diagonalRule, active, archivedAt, lastVisitedAt, version, createdAt, updatedAt)
      SELECT lower(substr(h, 1, 8) || '-' || substr(h, 9, 4) || '-4' || substr(h, 14, 3) || '-' || substr(h, 17, 4) || '-' || substr(h, 21, 12)),
        campaignId, title, '', '', CASE WHEN preset = 'campo' THEN 'exterior' ELSE 'interior' END, preset, cols, rows, 1.5, diagonalRule, 1, NULL, NULL, version, createdAt, updatedAt
      FROM src;

      CREATE TABLE tabletop_characters (
        id TEXT PRIMARY KEY NOT NULL,
        campaignId TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        name TEXT NOT NULL CHECK (length(trim(name)) > 0 AND length(name) <= 200),
        kind TEXT NOT NULL CHECK (kind IN ('player', 'npc', 'enemy', 'marker')),
        color TEXT,
        icon TEXT NOT NULL DEFAULT '' CHECK (length(icon) <= 16),
        npcCardId TEXT REFERENCES npc_cards(id) ON DELETE SET NULL,
        speed INTEGER CHECK (speed IS NULL OR (speed >= 0 AND speed <= 200)),
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      INSERT INTO tabletop_characters (id, campaignId, name, kind, color, icon, npcCardId, speed, createdAt, updatedAt)
      SELECT id, campaignId, name, kind, color, icon, npcCardId, speed, createdAt, updatedAt FROM tabletop_tokens;

      ALTER TABLE tabletop_tokens RENAME TO tabletop_tokens_v13;
      CREATE TABLE tabletop_tokens (
        id TEXT PRIMARY KEY NOT NULL,
        scenarioId TEXT NOT NULL REFERENCES tabletops(id) ON DELETE CASCADE,
        characterId TEXT NOT NULL REFERENCES tabletop_characters(id) ON DELETE CASCADE,
        x INTEGER NOT NULL CHECK (x >= 0 AND x < 40),
        y INTEGER NOT NULL CHECK (y >= 0 AND y < 40),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        UNIQUE (scenarioId, x, y),
        UNIQUE (scenarioId, characterId)
      );
      INSERT INTO tabletop_tokens (id, scenarioId, characterId, x, y, version, createdAt, updatedAt)
      SELECT t.id, s.id, t.id, t.x, t.y, t.version, t.createdAt, t.updatedAt
      FROM tabletop_tokens_v13 t JOIN tabletops s ON s.campaignId = t.campaignId AND s.active = 1;
      DROP TABLE tabletop_tokens_v13;

      ALTER TABLE tabletop_cells RENAME TO tabletop_cells_v13;
      CREATE TABLE tabletop_cells (
        scenarioId TEXT NOT NULL REFERENCES tabletops(id) ON DELETE CASCADE,
        x INTEGER NOT NULL CHECK (x >= 0 AND x < 40),
        y INTEGER NOT NULL CHECK (y >= 0 AND y < 40),
        terrain TEXT NOT NULL CHECK (terrain IN ('normal', 'difficult', 'wall', 'water', 'tree', 'obstacle')),
        walkable INTEGER NOT NULL CHECK (walkable IN (0, 1)),
        moveCost INTEGER NOT NULL CHECK (moveCost BETWEEN 0 AND 9),
        blocksSight INTEGER NOT NULL CHECK (blocksSight IN (0, 1)),
        cover TEXT NOT NULL CHECK (cover IN ('none', 'half', 'three_quarters', 'full')),
        elevation INTEGER NOT NULL CHECK (elevation BETWEEN 0 AND 3),
        label TEXT NOT NULL DEFAULT '' CHECK (length(label) <= 80),
        updatedAt TEXT NOT NULL,
        PRIMARY KEY (scenarioId, x, y)
      );
      INSERT INTO tabletop_cells (scenarioId, x, y, terrain, walkable, moveCost, blocksSight, cover, elevation, label, updatedAt)
      SELECT s.id, c.x, c.y, c.terrain, c.walkable, c.moveCost, c.blocksSight, c.cover, c.elevation, c.label, c.updatedAt
      FROM tabletop_cells_v13 c JOIN tabletops s ON s.campaignId = c.campaignId AND s.active = 1;
      DROP TABLE tabletop_cells_v13;
      DROP TABLE tabletops_v13;

      CREATE TABLE tabletop_scenario_art (
        scenarioId TEXT PRIMARY KEY NOT NULL REFERENCES tabletops(id) ON DELETE CASCADE,
        relativePath TEXT NOT NULL CHECK (length(relativePath) BETWEEN 1 AND 300),
        mimeType TEXT NOT NULL CHECK (mimeType IN ('image/png', 'image/jpeg', 'image/webp')),
        byteSize INTEGER NOT NULL CHECK (byteSize > 0),
        sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
        pixelWidth INTEGER NOT NULL CHECK (pixelWidth > 0),
        pixelHeight INTEGER NOT NULL CHECK (pixelHeight > 0),
        originX REAL NOT NULL DEFAULT 0 CHECK (originX BETWEEN -100000 AND 100000),
        originY REAL NOT NULL DEFAULT 0 CHECK (originY BETWEEN -100000 AND 100000),
        scale REAL NOT NULL DEFAULT 1 CHECK (scale > 0 AND scale <= 100),
        opacity REAL NOT NULL DEFAULT 0.85 CHECK (opacity >= 0 AND opacity <= 1),
        visible INTEGER NOT NULL DEFAULT 1 CHECK (visible IN (0, 1)),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        updatedAt TEXT NOT NULL
      );
      CREATE TABLE tabletop_scenario_visual (
        scenarioId TEXT PRIMARY KEY NOT NULL REFERENCES tabletops(id) ON DELETE CASCADE,
        prompt TEXT NOT NULL DEFAULT '' CHECK (length(prompt) <= 4000),
        imageProvider TEXT,
        imageModel TEXT,
        updatedAt TEXT NOT NULL
      );
      CREATE TABLE tabletop_campaign_visual (
        campaignId TEXT PRIMARY KEY NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        masterPrompt TEXT NOT NULL DEFAULT '' CHECK (length(masterPrompt) <= 4000),
        imageProvider TEXT,
        imageModel TEXT,
        updatedAt TEXT NOT NULL
      );
      CREATE TABLE tabletop_scenario_visits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        campaignId TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        scenarioId TEXT NOT NULL REFERENCES tabletops(id) ON DELETE CASCADE,
        visitedAt TEXT NOT NULL
      );
      CREATE INDEX idx_tabletop_visits_campaign ON tabletop_scenario_visits (campaignId, visitedAt);
    `,
  },
  {
    version: 15,
    name: '0015_tabletop_images_and_snapshots',
    // Fase 5 (IA de imagem). Aditiva: nenhuma linha existente muda e nenhuma coluna existente é removida.
    // - Prompts-mestres por campanha para token e Snapshot. O masterPrompt existente passa a valer para o MAPA.
    // - Imagem do personagem (token) em colunas próprias de tabletop_characters. É separada do retrato da ficha e da NPC.
    //   Arquivo fica fora do SQLite; aqui ficam só o caminho relativo, o formato, o tamanho, o hash e as dimensões.
    // - narrative_snapshots: ilustrações narrativas ligadas a UMA rodada concluída da mesma campanha (não são mapas).
    up: `
      -- Reconstrói a tabela para ampliar o limite dos três prompts-mestres (SQLite não altera o CHECK de coluna existente).
      -- Os valores atuais são copiados sem alteração: masterPrompt continua sendo o do mapa; os novos começam vazios.
      CREATE TABLE tabletop_campaign_visual_v15 (
        campaignId TEXT PRIMARY KEY NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        masterPrompt TEXT NOT NULL DEFAULT '' CHECK (length(masterPrompt) <= 10000),
        tokenPrompt TEXT NOT NULL DEFAULT '' CHECK (length(tokenPrompt) <= 10000),
        snapshotPrompt TEXT NOT NULL DEFAULT '' CHECK (length(snapshotPrompt) <= 10000),
        imageProvider TEXT,
        imageModel TEXT,
        updatedAt TEXT NOT NULL
      );
      INSERT INTO tabletop_campaign_visual_v15 (campaignId, masterPrompt, tokenPrompt, snapshotPrompt, imageProvider, imageModel, updatedAt)
        SELECT campaignId, masterPrompt, '', '', imageProvider, imageModel, updatedAt FROM tabletop_campaign_visual;
      DROP TABLE tabletop_campaign_visual;
      ALTER TABLE tabletop_campaign_visual_v15 RENAME TO tabletop_campaign_visual;
      ALTER TABLE tabletop_characters ADD COLUMN imageRelativePath TEXT CHECK (imageRelativePath IS NULL OR length(imageRelativePath) <= 300);
      ALTER TABLE tabletop_characters ADD COLUMN imageMimeType TEXT CHECK (imageMimeType IS NULL OR imageMimeType IN ('image/png', 'image/jpeg', 'image/webp'));
      ALTER TABLE tabletop_characters ADD COLUMN imageByteSize INTEGER CHECK (imageByteSize IS NULL OR imageByteSize >= 1);
      ALTER TABLE tabletop_characters ADD COLUMN imageSha256 TEXT CHECK (imageSha256 IS NULL OR length(imageSha256) = 64);
      ALTER TABLE tabletop_characters ADD COLUMN imagePixelWidth INTEGER CHECK (imagePixelWidth IS NULL OR imagePixelWidth >= 1);
      ALTER TABLE tabletop_characters ADD COLUMN imagePixelHeight INTEGER CHECK (imagePixelHeight IS NULL OR imagePixelHeight >= 1);
      ALTER TABLE tabletop_characters ADD COLUMN imageSource TEXT CHECK (imageSource IS NULL OR imageSource IN ('upload', 'generated'));
      ALTER TABLE tabletop_characters ADD COLUMN imageProvider TEXT CHECK (imageProvider IS NULL OR length(imageProvider) <= 40);
      ALTER TABLE tabletop_characters ADD COLUMN imageModel TEXT CHECK (imageModel IS NULL OR length(imageModel) <= 64);
      ALTER TABLE tabletop_characters ADD COLUMN imageVersion INTEGER NOT NULL DEFAULT 0 CHECK (imageVersion >= 0);
      ALTER TABLE tabletop_characters ADD COLUMN imageUpdatedAt TEXT;
      CREATE TABLE narrative_snapshots (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        campaignId TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        turnId TEXT NOT NULL REFERENCES narrative_turns(id) ON DELETE CASCADE,
        prompt TEXT NOT NULL CHECK (typeof(prompt) = 'text' AND length(trim(prompt)) > 0 AND length(prompt) <= 40000),
        provider TEXT NOT NULL CHECK (provider = 'gemini'),
        model TEXT NOT NULL CHECK (length(model) BETWEEN 2 AND 64),
        relativePath TEXT NOT NULL UNIQUE CHECK (length(relativePath) <= 300),
        mimeType TEXT NOT NULL CHECK (mimeType IN ('image/png', 'image/jpeg', 'image/webp')),
        byteSize INTEGER NOT NULL CHECK (byteSize >= 1),
        sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
        pixelWidth INTEGER NOT NULL CHECK (pixelWidth >= 1),
        pixelHeight INTEGER NOT NULL CHECK (pixelHeight >= 1),
        createdAt TEXT NOT NULL
      );
      CREATE INDEX idx_narrative_snapshots_campaign ON narrative_snapshots (campaignId, createdAt);
      CREATE INDEX idx_narrative_snapshots_turn ON narrative_snapshots (turnId);
      -- Snapshot só pode apontar para rodada CONCLUÍDA da MESMA campanha.
      CREATE TRIGGER narrative_snapshots_turn_of_campaign
        BEFORE INSERT ON narrative_snapshots
        WHEN NOT EXISTS (
          SELECT 1 FROM narrative_turns t WHERE t.id = NEW.turnId AND t.campaignId = NEW.campaignId AND t.status = 'completed'
        )
        BEGIN
          SELECT RAISE(ABORT, 'O snapshot precisa apontar para uma rodada concluída da mesma campanha.');
        END;
    `,
  },
  {
    version: 16,
    name: '0016_tabletop_location_suggestions',
    // Detecção de locais (Tabletop + narração). Aditiva: duas tabelas novas, nada existente muda.
    // - tabletop_location_tracker: se a campanha quer sugestões (desligado por padrão) e o último local reconhecido.
    // - tabletop_location_offers: propostas (pendentes, em rascunho, recusadas, atendidas ou substituídas).
    //   Nada é criado aqui: o cenário só nasce quando o usuário aprova. Excluir campanha ou cenário segue as chaves estrangeiras.
    up: `
      CREATE TABLE tabletop_location_tracker (
        campaignId TEXT PRIMARY KEY NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
        currentKey TEXT CHECK (currentKey IS NULL OR length(currentKey) <= 200),
        currentScenarioId TEXT REFERENCES tabletops(id) ON DELETE SET NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE TABLE tabletop_location_offers (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        campaignId TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('new', 'return')),
        status TEXT NOT NULL CHECK (status IN ('pending', 'drafted', 'rejected', 'accepted', 'superseded')),
        fingerprint TEXT NOT NULL CHECK (length(fingerprint) BETWEEN 1 AND 200),
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
        narrativeLocation TEXT NOT NULL DEFAULT '' CHECK (length(narrativeLocation) <= 300),
        environment TEXT NOT NULL DEFAULT 'interior' CHECK (environment IN ('interior', 'exterior', 'regional')),
        reason TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 500),
        excerpt TEXT NOT NULL DEFAULT '' CHECK (length(excerpt) <= 2000),
        scenarioId TEXT REFERENCES tabletops(id) ON DELETE SET NULL,
        sourceTurnId TEXT REFERENCES narrative_turns(id) ON DELETE SET NULL,
        draftJson TEXT CHECK (draftJson IS NULL OR length(draftJson) <= 60000),
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        decidedAt TEXT
      );
      CREATE INDEX idx_tabletop_location_offers_campaign ON tabletop_location_offers (campaignId, status, createdAt);
    `,
  },
  {
    version: 17,
    name: '0017_tabletop_token_scale_and_appearance',
    // Tokens no jeito simples (autorizada pelo usuário em 25/11/2026). Aditiva: três colunas novas, nada existente muda.
    // - tokenScale: tamanho do token de cada personagem (1 = normal; de 0,2 a 4).
    // - appearance: aparência de um NPC genérico criado pela narração (lobo, guarda), usada para gerar o token.
    // - tokenPending: 1 quando a IA colocou o personagem no mapa sem imagem e ainda falta perguntar "gerar ou subir".
    up: `
      ALTER TABLE tabletop_characters ADD COLUMN tokenScale REAL NOT NULL DEFAULT 1 CHECK (tokenScale >= 0.2 AND tokenScale <= 4);
      ALTER TABLE tabletop_characters ADD COLUMN appearance TEXT NOT NULL DEFAULT '' CHECK (length(appearance) <= 2000);
      ALTER TABLE tabletop_characters ADD COLUMN tokenPending INTEGER NOT NULL DEFAULT 0 CHECK (tokenPending IN (0, 1));
    `,
  },
  {
    version: 18,
    name: '0018_tabletop_token_back_image',
    // Segunda imagem de token por personagem: DE COSTAS (autorizada pelo usuário em 25/11/2026). Aditiva: três colunas novas.
    // O arquivo fica na mesma pasta do token; aqui só o caminho, o tipo e a versão (para o cache do navegador).
    up: `
      ALTER TABLE tabletop_characters ADD COLUMN backImagePath TEXT CHECK (backImagePath IS NULL OR length(backImagePath) <= 400);
      ALTER TABLE tabletop_characters ADD COLUMN backImageMime TEXT CHECK (backImageMime IS NULL OR backImageMime IN ('image/png', 'image/jpeg', 'image/webp'));
      ALTER TABLE tabletop_characters ADD COLUMN backImageVersion INTEGER NOT NULL DEFAULT 0;
    `,
  },
]

// Aplica as migrações pendentes. Executar de novo não apaga dados e não reaplica nada.
// Toda a execução roda numa única transação de escrita (BEGIN IMMEDIATE): a verificação de compatibilidade e as migrações
// pendentes acontecem sob o mesmo bloqueio. Versão desconhecida, lacuna ou nome divergente recusam antes de qualquer alteração.
// Qualquer falha desfaz tudo: nenhuma tabela nova e nenhum registro novo.
// Retorna os nomes das migrações aplicadas nesta execução.
export function runMigrations(db: DatabaseSync, list: Migration[] = migrations): string[] {
  db.exec('BEGIN IMMEDIATE;')
  try {
    const compatibility = evaluateMigrationSequence(readAppliedMigrations(db), list)
    if (compatibility.status !== 'ok') throw new MigrationCompatibilityError(compatibility)

    db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      appliedAt TEXT NOT NULL
    );
  `)

    const appliedNow: string[] = []
    for (const migration of compatibility.pending) {
      db.exec(migration.up)
      migration.afterUp?.(db)
      db.prepare('INSERT INTO schema_migrations (version, name, appliedAt) VALUES (?, ?, ?)').run(
        migration.version,
        migration.name,
        new Date().toISOString(),
      )
      appliedNow.push(migration.name)
    }
    db.exec('COMMIT;')
    return appliedNow
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
}