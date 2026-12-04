# Realm Tabletop: Roadmap de Implementação

Documento de referência: [PRODUCT_SPEC.md](PRODUCT_SPEC.md) (cópia idêntica de `REALM_TABLETOP_PROMPT_MESTRE_V4.md`, que foi preservado).

## Decisões confirmadas

1. **Agente de desenvolvimento:** Claude Desktop.
2. **Stack:** React + TypeScript + Vite (mantida). Backend local com Fastify + TypeScript, SQLite nativo do Node.js (`node:sqlite`, sem Drizzle ORM), Zod para contratos, PixiJS 8 para o palco do tabletop.
3. **Especificação oficial:** `docs/PRODUCT_SPEC.md`.
4. **Este roadmap:** `docs/ROADMAP.md`.
5. **Chave de API:** a forma de armazenamento seguro será decidida **antes da fase 3**. Até lá, nenhum armazenamento de chave é implementado.
6. **Ritmo de trabalho:** etapas pequenas. Cada etapa só começa após autorização explícita do responsável pelo projeto.
7. **Banco de dados:** SQLite nativo do Node.js (`node:sqlite`), sem Drizzle ORM e sem better-sqlite3. Motivo: já testado neste ambiente e sem ferramentas de compilação. Decisão registrada na Fase 2.

## Estado atual da base

- **Frontend:** `frontend/` com Vite 8 + React + TypeScript, criado a partir do template `react-ts`.
- **Dependências:** `npm install` concluído sem erros e sem vulnerabilidades reportadas.
- **Build:** `npm run build` executado com sucesso (código de saída 0).
- **Servidor local:** `npm run dev -- --host 127.0.0.1` testado em `http://127.0.0.1:5173/`, com resposta HTTP 200 e página carregando no navegador.
- **Ainda não existe:** backend, banco de dados, integração com IA, tabletop, Git.
- **Código de exemplo:** o template padrão do Vite continua em `frontend/src`. Ele deve ser substituído na fase 1.

Os testes acima valem como base inicial. **Não substituem os testes de cada fase quando houver mudanças no código.**

## Regras de verificação (valem para todas as fases)

Ao final de cada fase, é obrigatório:
- `build` sem erros;
- verificação de tipos (typecheck) sem erros;
- testes automatizados relevantes à fase, executados e com resultado registrado;
- smoke test real no navegador, com o servidor local rodando;
- relato honesto: o que foi feito, o que foi testado, o que falhou e o que ficou sem verificação.

Se algo regredir, a correção acontece antes de avançar para a fase seguinte.

## Fases

### Fase 0: Auditoria e organização
- **Status:** concluída (arquivos criados e verificados).
- **Dependências:** nenhuma.
- **Entregáveis:**
  - `docs/PRODUCT_SPEC.md` (cópia idêntica da especificação original);
  - `docs/ROADMAP.md` (este arquivo);
  - inventário da estrutura atual do projeto.
- **Critérios de aceite:**
  - os dois arquivos existem e podem ser lidos;
  - o hash SHA-256 de `PRODUCT_SPEC.md` é igual ao do original;
  - o original `REALM_TABLETOP_PROMPT_MESTRE_V4.md` continua no lugar;
  - nenhum arquivo de `frontend/` foi alterado nesta fase;
  - as decisões confirmadas estão registradas acima.

### Fase 1: Fundação local, design system e navegação
- **Dependências:** Fase 0.
- **Entregáveis:**
  - esqueleto do servidor local com Fastify + TypeScript, ligado somente a `127.0.0.1`;
  - layout desktop: barra lateral de campanhas recolhível, área do chat, composer fixo;
  - tema escuro original, com tokens de cor, tipografia e espaçamento;
  - navegação entre campanhas, com estado vazio;
  - substituição do template padrão do Vite.
- **Critérios de aceite:**
  - servidor responde apenas em `127.0.0.1`, verificado por teste;
  - build e typecheck sem erros;
  - layout sem rolagem horizontal em 375 px de largura;
  - contraste de texto adequado e navegação por teclado funcionando;
  - respeito à preferência de reduzir movimento;
  - smoke test no navegador.

### Fase 2: Campaign Notes e persistência
- **Dependências:** Fase 1.
- **Entregáveis:**
  - SQLite nativo do Node.js (`node:sqlite`) com **migrações reais** versionadas (não armazenamento temporário);
  - entidades: Campaign, WorldBible, Character, CharacterSection, GMGuide, NPCCard, CampaignSummary;
  - schemas Zod para validação;
  - CRUD dessas entidades;
  - tela Campaign Notes com abas e busca (ficha, dados do personagem, resumo, guias, NPC Cards, snapshots);
  - pasta local configurável para assets.
- **Critérios de aceite:**
  - migrações rodam em banco vazio, do zero;
  - teste: criar campanha, editar guia, adicionar NPC, recarregar a página e confirmar que tudo permanece;
  - testes dos schemas Zod (casos válidos e inválidos);
  - ordem e versão dos guias e cards são preservadas.

### Fase 3: BYOK Gemini e chat narrativo simples
- **Dependências:** Fase 2, **e a decisão sobre armazenamento seguro da chave** (ver seção de decisões pendentes).
- **Entregáveis:**
  - adaptador `LLMProvider` no servidor, com `testConnection`, `generateTurn`, `summarize`, `listModels` opcional e flags de capacidade;
  - configuração da chave conforme a decisão tomada;
  - teste de conexão e seleção de modelo (lista do provedor ou ID manual validado com uma chamada real);
  - modo de demonstração claramente identificado, quando não houver chave;
  - chat com salvar e recarregar, Markdown seguro e formatação distinta para narração, diálogo, sistema e rolagens;
  - timeout, cancelamento quando suportado, tratamento de limite de uso, retentativas limitadas com espera crescente;
  - `client_request_id` para impedir mensagem duplicada.
- **Critérios de aceite:**
  - a chave não aparece no bundle do frontend, na URL, nos logs, no IndexedDB, no localStorage nem nas exportações (verificado por busca nos arquivos gerados e em testes);
  - clicar duas vezes em enviar não cria mensagem duplicada (teste);
  - conversa mantida após recarregar;
  - **teste com chave real do Gemini:** só pode ser marcado como verificado com uma chave fornecida pelo responsável. Sem chave, a integração fica registrada como **não verificada**.

### Fase 4: Motor de contexto e continuidade
- **Dependências:** Fase 3.
- **Entregáveis:**
  - pipeline de turno com 7 etapas definidas na especificação (seção 6);
  - montagem do contexto: World Bible, ficha, guias ativos, cards relevantes, memória, resumo, últimas mensagens e estado de cena, quando existir;
  - validação do contrato de resposta da IA (segmentos, sugestões, candidatos de memória);
  - regeneração segura: somente a resposta mais recente sem eventos irreversíveis, com desfazer transacional;
  - aviso e política de prioridade quando o orçamento de contexto estourar;
  - controle de protagonismo: a IA não decide ações do jogador.
- **Critérios de aceite:**
  - testes de seleção de contexto (incluindo guia ativo que não pode ser removido em silêncio);
  - testes de idempotência e de versionamento;
  - resposta com contrato inválido é rejeitada e não é exibida como consumada;
  - regenerar não duplica efeitos (teste);
  - registros de origem, data e versão de cada memória.

### Fase 5: Tabletop flutuante, mapa vazio, upload e grade
- **Dependências:** Fase 1 (janela) e Fase 2 (persistência de localidades e tokens).
- **Entregáveis:**
  - janela com arrastar, redimensionar, minimizar, maximizar, fixar e lembrar posição e tamanho;
  - fundo neutro com grade quando não houver mapa;
  - upload de PNG, JPEG ou WebP, com limite de tipo e tamanho;
  - grade configurável: `{cellSizePx, distancePerCell, unit, offsetX, offsetY, visible, snap}`;
  - zoom e deslocamento (pan), reset de câmera;
  - tokens circulares manuais, com nome e cor, e imagem opcional;
  - cenas persistentes, restauradas ao voltar à localidade;
  - conversão de coordenadas `tela -> mundo -> grade`.
- **Critérios de aceite:**
  - testes unitários das conversões de coordenadas;
  - testes de upload: tipo errado, arquivo grande demais e caminho malicioso (path traversal) são recusados;
  - recarregar a página restaura mapa, grade e posições de tokens;
  - teste E2E de arrastar e redimensionar a janela;
  - a janela não cobre o composer por padrão;
  - o tabletop funciona sem mapa, com fundo neutro;
  - o app não afirma distância navegável quando não há obstáculos modelados.

### Fase 6: Ponte narrativa-visual
- **Dependências:** Fase 4 e Fase 5.
- **Entregáveis:**
  - sugestões `place_token`, `move_token` e `propose_new_scene`;
  - painel de confirmação com as opções confirmar, ignorar e editar;
  - resolução de IDs no servidor: IDs novos são criados pelo servidor, nunca pelo frontend;
  - tratamento de nome ambíguo de NPC (perguntar ou não criar efeito visual);
  - sugestão pendente quando a cena não existe ou o token não está posicionado.
- **Critérios de aceite:**
  - nenhuma sugestão é aplicada sem confirmação (teste);
  - sugestão com cena inexistente vira pendente, sem erro no chat;
  - nome ambíguo não cria efeito visual (teste);
  - a localidade persiste após recarregar.

### Fase 7: Refinamento, robustez, backup e QA
- **Dependências:** Fase 6.
- **Entregáveis:**
  - exportação em ZIP com JSON versionado e assets, **sem credenciais nem metadados secretos**;
  - importação com validação, controle de caminhos e limites de tamanho;
  - indicadores de salvamento automático;
  - logs de erro úteis, sem dados sensíveis;
  - otimizações: debounce no arrastar, renderização eficiente do chat longo, carregamento de assets sob demanda;
  - revisão de acessibilidade;
  - testes E2E principais: criar campanha, adicionar NPC, turno, colocar token, recarregar e recuperar.
- **Critérios de aceite:**
  - o arquivo exportado não contém a chave de API (verificado no conteúdo do ZIP);
  - importação recusa caminhos maliciosos e arquivos acima do limite (testes);
  - teste de sessão longa com volume definido antes do teste (proposta: 500 mensagens simuladas);
  - testes E2E passando.

### Fase 8: Recursos opcionais sob demanda
- **Dependências:** Fase 7.
- **Itens (cada um precisa de autorização própria antes de começar):**
  - geração de mapa por provedor compatível;
  - editor de obstáculos e portas;
  - movimento automático de NPC;
  - tokens assistidos;
  - voz e música;
  - empacotamento desktop (Tauri), somente após a web local estar estável.
- **Critérios de aceite:** definidos no início de cada item, antes da implementação.

## Decisões pendentes

| Decisão | Prazo | Motivo |
|---|---|---|
| Forma de armazenamento seguro da chave de API (keychain do sistema, variável de ambiente ou só em memória) | Antes da Fase 3 | A especificação não define um padrão |
| Chave real do Gemini para o teste de conexão | Fase 3 | Sem ela, a integração fica não verificada |
| Política de prioridade quando o contexto estourar o limite | Fase 4 | A especificação pede aviso, mas não define a regra |
| Definição de "evento irreversível" para a regeneração | Fase 4 | Sem essa definição, a regeneração segura não pode ser implementada |

## Processo de trabalho

1. O Claude Desktop executa uma etapa pequena da fase ativa.
2. Ele relata o resultado com os testes e a verificação feita.
3. O responsável autoriza a próxima etapa antes de qualquer avanço.
4. Nenhuma fase futura é antecipada.

---

## Nota factual de situação (COMANDO 066)

Esta nota registra o estado real sem alterar o plano original das fases.

- Armazenamento: o banco principal está no D: (`D:\RealmTabletop\database\realm-tabletop.sqlite`). A configuração fica em `%APPDATA%\RealmTabletop\` (`config.json` e `storage-activation.json`). Código, testes, documentação e backups ficam no C:.
- Banco: migrações 0001 a 0004. Identidade permanente: `50de048b-9367-4a80-b74e-3df826c3c685`.
- A seção "Estado atual da base", acima, continua desatualizada e depende de autorização para ser revisada.
- Detalhes: `docs/PROJECT_HANDOFF.md`, seção K.