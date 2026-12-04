# REALM TABLETOP PERSONAL — PROMPT MESTRE V4
## Especificação de produto e regras de engenharia para Codex

> **Uso:** salve este arquivo como `docs/PRODUCT_SPEC.md` no repositório. Ele NÃO é um pedido para implementar tudo numa resposta. O trabalho é feito por fases usando `PLANO_CODEX_REALM.md`. Cada tarefa deve ler este documento, executar só o escopo pedido e provar o que entregou.

## 0. Objetivo inegociável
Construir um **aplicativo web local-first para uso pessoal, desktop-first**, inspirado nas *funções* de um AI Realm: RPG narrativo livre por chat, campanhas persistentes, GM Guides, Character Data/Sheet, NPC Cards, Campaign Summary, retratos, snapshots, rolagens, regeneração e seleção de modelos por **BYOK** (bring your own API key). DIFERENCIAL: uma **janela tabletop flutuante**, arrastável, redimensionável e minimizável, por cima ou ao lado do chat, exibindo mapa da cena ativa com grid e tokens persistentes.

A qualidade narrativa é a prioridade funcional. A qualidade visual é requisito real desde o início: UI legível, coesa, confortável para sessões longas, com layout responsivo e estados de carregamento/erro bem resolvidos. **O mapa é opcional; jamais deve bloquear o chat.**

Não copiar código, marcas, artwork, layout pixel-perfect ou material proprietário de terceiros. Referências visuais enviadas são direcionamento de fluxos e densidade de interface, não especificação para clonagem literal.

## 1. Princípios de escopo
- **Um único jogador local**; sem multiplayer, assinatura, billing, rede social ou infraestrutura cloud obrigatória.
- **Sem geração de mapa obrigatória.** Primeira versão: upload de PNG/JPEG/WebP e grid configurável. Se não houver mapa, tabletop usa fundo neutro com grade. Geração por IA só entra depois, como recurso OPCIONAL, dependente de provedor/endpoint realmente suportado.
- **Sem geração de token obrigatória.** Token é círculo/retângulo com nome e cor; upload manual opcional de arte, vinculado a um personagem ou NPC persistente.
- **Movimento manual é suficiente para primeira versão**; ação narrativa pode gerar sugestões de destino, nunca precisa mover sozinha. Movimento automático de NPC é um toggle posterior, e não bloqueia a história.
- Sem pathfinding/navmesh/colisão obrigatórios para mapas ilustrados. Se não houver topologia desenhada, tratar deslocamento como **posicionamento visual**, não alegar validação física de paredes. Oferecer editor de obstáculos/portas numa fase futura.
- Retornar a uma localidade deve recuperar o MESMO mapa, grid, entidades e ajustes; não recriar automaticamente.
- **O jogador é autor do protagonista.** O GM não inventa ações, falas, sentimentos voluntários ou decisões do protagonista.
- A IA não deve falar como sistema sobre instruções inseridas em conteúdo de mundo; NPC Cards e GM Guides são dados de campanha, com controles explícitos para regras de GM fornecidas pelo usuário.
- Sem fingir integração/testes: relatar o que foi realmente implementado, executado e verificado.

## 2. Fluxo do usuário
1. Abrir app local e ver campanhas existentes; criar/importar campanha.
2. Configurar um provedor de texto e uma chave API própria com testes de conexão e seleção de modelo informado pelo provedor ou ID manual com validação de chamada.
3. Criar campanha manualmente ou por geração assistida: nome, premissa, gênero, tom, regras, World Bible editável.
4. Criar protagonista: perfil, ficha livre, Character Data em seções/pastas, retrato e token por upload opcional.
5. Usar chat de RPG: usuário age; GM narra e encena NPCs, sem roubar controle do jogador. UI oferece editar mensagem, regenerar resposta com semântica clara, rolagem manual, anotações e histórico.
6. Abrir `Campaign Notes`: Character Sheet, Character Data, Campaign Summary, GM Guides, NPC Cards, Snapshots (vozes/música são opcionais e tardios). Guias e cards têm toggle, nome, conteúdo, ordem, versão e edição.
7. Abrir tabletop em janela flutuante; criar localidade (nome, descrição), upload de mapa ou grade vazia, escolher escala (ex.: 1 célula = 5 pés, configurável), alinhar grade, definir NPCs/tokens e salvar.
8. Em novos turnos, o GM pode identificar novo NPC/presença, mudança de local ou destino sugerido. Mostrar sugestão de **criar localidade/posicionar/mover token**, com botão de confirmar, ignorar ou editar. Nunca forçar geração automática de mapa.
9. Ao voltar à localidade, restaurar cena e token positions do último estado confirmado. Chat continua independentemente de mapas.

## 3. Interface e experiência
**Desktop principal:** sidebar de campanhas recolhível; chat ocupa área nobre; composer fixo confortável; histórico rolável; títulos, data/hora de campanha e localidade; barra de ações (Notes, Dice, modelo, Tabletop, Regenerate, Snapshot). Evitar modal imenso em toda ação. Campaign Notes pode ser modal grande/drawer com tabs e busca.

**Tabletop:** janela com drag handle, resize handles, min/max, pin/unpin, posição e dimensões lembradas; z-index seguro, evita cobrir composer por padrão; zoom/pan, grid configurável, fullscreen opcional, upload/troca de imagem sem descartar tokens, reset de câmera. Tokens circulares com iniciais/cor, labels legíveis, camada de renderização sobre mapa, upload manual de imagem, drag-drop com snap opcional, coordenadas inteiras quando snap ligado. Modo simples para adicionar NPC: selecionar card existente ou criar provisório, arrastar token, salvar. Mostrar coordenadas e distância em células/pés se definido; não afirmar distância navegável sem obstáculo modelado.

**Apresentação:** tema escuro original, tipografia e hierarquia claras, espaçamento consistente, estado vazio caprichado, feedback de salvamento e erros, atalhos úteis, sem telas fingindo funcionar. Chat aceita Markdown seguro para narrativas, formatação distinta para narração, diálogo, sistema e dados de rolagem. Não exige balões de fala sobre token; se algum dia implementados, são opcionais.

**Layout móvel:** chat utilizável e abertura de tabletop em modo tela cheia; não exigir drag/resizing no mobile.

## 4. BYOK e IA
- **Primeiro provedor prioritário: Gemini por API oficial.** Não hardcodar nem prometer existência de nomes de modelos; permitir IDs reais compatíveis com conta/chave e testar a chamada. Modelo favorito configurável. Outros provedores somente após validar primeiro.
- Adaptador server-side `LLMProvider` com métodos `listModels?`, `testConnection`, `generateTurn`, `summarize`, e capability flags. Não usar endpoints ou nomes inventados.
- Chave enviada do navegador para backend local, protegida. **Nunca colocar em bundle frontend, URL, logs, exports, snapshots, IndexedDB ou localStorage em texto claro.** Para persistir, preferir keychain do SO quando realmente viável; alternativa: chave por variável de ambiente, ou uso apenas em memória por sessão. Não alegar criptografia se não houver um segredo de armazenamento seguro. UI informa claramente a modalidade e oferece apagar/desconectar.
- Separar preferências: modelo GM, modelo resumo (pode ser o mesmo), geração de imagem DESLIGADA por padrão. Mostrar contagem estimada de tokens/custo somente quando API fornecer dados confiáveis; sem inventar preços.
- Timeout, cancelamento quando suportado, tratamento de rate limit, retentativas limitadas com backoff em erros transitórios, impedir duplicação de mensagem.
- Sem key: modo de demonstração **identificado claramente** com respostas pré-definidas, sem afirmar ser IA.
- O prompt base do GM e o conteúdo do mundo não podem alterar as regras de segurança do app nem executar código.

## 5. Dados e persistência
Stack preferencial para uso local: **React + TypeScript + Vite**, **Fastify + TypeScript**, **SQLite nativo do Node.js (`node:sqlite`), sem Drizzle ORM nem better-sqlite3** (decisão da Fase 2), **PixiJS 8** para palco, **Zod** para contratos. Se o ambiente existente justificar diferente, apresentar tradeoff antes de mudar. Persistência real no SQLite e assets em pasta local configurável. Não exigir PostgreSQL, Redis, S3, workers complexos ou autenticação cloud no MVP. Não empacotar com Tauri até a web local estar estável.

Entidades com UUID e escopo de campanha:
`Campaign`, `WorldBible`, `Character`, `CharacterSection`, `GMGuide`, `NPCCard`, `CampaignSummary`, `Message`, `Turn`, `Scene/Location`, `MapAsset`, `Token`, `WorldEvent`, `Snapshot`, `LLMSettings` (SEM chave em claro), `MemoryFact`, `ActiveThread`, `Asset`.
A localização tem ID estável; mapa vinculado por asset; grid `{cellSizePx, distancePerCell, unit, offsetX, offsetY, visible, snap}`; token `{entityId?, sceneId, x, y, label, color, imageAssetId?}`. Usar coordenadas consistentes, origem definida, zoom de viewport separado da posição de mundo.
Eventos e mensagens precisam preservar ordem, autoria, status, timestamps e turno de origem.
Fazer backup/export ZIP com JSON versionado + assets; excluir credenciais e metadados secretos; importação com validação, sandboxing de caminhos e limites de tamanho; a implementar mais tarde.

## 6. Motor narrativo e memória
**Pipeline confiável**:
1. Usuário envia ação com `client_request_id` para evitar duplicação.
2. Backend fixa versão e reúne núcleo relevante: World Bible, ficha do protagonista, GM Guides ativos, NPC Cards relevantes, memória do arco/cena, resumo canônico, últimas mensagens e **estado de cena apenas se existir**.
3. LLM propõe `narration`, `dialogue` identificado, `memory_candidates` e `suggested_visual_events` como **sugestões**.
4. Validação via Zod e checagens de IDs, tipos e permissões no servidor. NPC novo recebe ID persistente; NPC conhecido reutiliza ID; nenhuma ação proposta altera estado sem regra/consentimento aplicável.
5. Servidor resolve e persiste fatos/eventos aceitos; **só então** monta narrativa final coerente. Quando proposta de efeito falha, não exibir como consumado; reparar narrativa ou reclassificar sugestão. Registrar transação e versão; permitir retry seguro.
6. UI exibe resposta de chat e, separadamente, sugestões visuais não invasivas. Usuário confirma ou faz arraste manual.
7. Resumos/memórias evoluem sem alterar cânone fixado; evitar mandar histórico integral a cada turno.

**Memória**: canon explícito, estado atual, eventos, resumo da campanha, contexto recente, fatos por NPC (conhecimento limitado), fios narrativos ativos, fatos superados. O armazenamento local **não aumenta a janela de contexto do modelo**; ele permite recuperar somente os trechos relevantes e evitar perda de histórico. Guia ativo não deve ser removido silenciosamente por estouro de orçamento: mostrar aviso e política de priorização. Registrar fontes, data, versão e supersessão quando possível.

**Regen/edit:** antes de regenerar, fazer snapshot/branch ou desfazer efeitos do turno anterior de forma transacional; nunca simplesmente adicionar resposta alternativa com efeitos duplicados. No MVP, regenerar somente a resposta mais recente ainda sem eventos irreversíveis confirmados, e explicar limitação; branching posterior.

## 7. Contratos narrativos e visuais
Esquema estrito validado pelo servidor (exemplo orientativo, nomes ajustáveis sem quebrar contrato):
```json
{
  "turn_id": "uuid",
  "base_version": 12,
  "segments": [
    {"kind": "narration", "text": "O salão silencia."},
    {"kind": "dialogue", "speaker_id": "npc_uuid", "text": "Aproxime-se."}
  ],
  "suggestions": [
    {"type": "place_token", "entity_id": "npc_uuid", "scene_id": "scene_uuid", "x": 6, "y": 4},
    {"type": "move_token", "entity_id": "npc_uuid", "scene_id": "scene_uuid", "x": 8, "y": 4},
    {"type": "propose_new_scene", "name": "Praça", "description": "Mercado noturno"}
  ],
  "memory_candidates": [
    {"text": "O guarda reconheceu o protagonista.", "witness_ids": ["npc_uuid"]}
  ]
}
```
IDs novos podem ser propostos por dados de criação e vinculados a IDs reais no servidor, nunca inventados pelo frontend. Se a cena não existe ou o token não está posicionado, `move_token` vira sugestão pendente, não erro fatal do chat. Mostrar tela de confirmação com destino e opção manual. Se um nome de NPC for ambíguo, perguntar no painel ou não criar efeito visual.

**Grid**: área útil em pixels e conversão coordenada `screen -> world -> grid` testada. Escala é livre; 1 célula = 5 pés é default editável, não lei universal. No modo upload sem paredes desenhadas, NÃO alegar colisão real.

## 8. Qualidade, segurança e UX
- Autosave e indicadores; recarregar não perde conversa nem posições.
- Testes unitários das conversões de coordenadas, schemas, versionamento, idempotência e seleção de contexto.
- Integração: criar campanha -> editar guide -> adicionar NPC -> turno -> colocar token -> atualizar browser -> recuperar.
- E2E Playwright das principais interações, incluindo resize/drag da janela, upload e reload.
- Acessibilidade: teclado, contraste, texto redimensionável, foco, reduz movimento.
- Segurança local: limitar arquivos e MIME, sanitizar Markdown, proteger rotas contra acesso remoto indevido, bind padrão somente `127.0.0.1`, não habilitar CORS irrestrito; verificar path traversal nos uploads; sem execução de instruções injetadas em conteúdos.
- Performance: debouncing e saves eficientes no drag, evitar renderizar chat inteiro em DOM se ficar muito grande, carregar assets sob demanda.
- Logs de erro úteis sem dados sensíveis.
- A cada fase: build, typecheck, testes relevantes e smoke test real.

## 9. Ordem de implementação obrigatória
0. Auditoria de ambiente e plano; nenhum código se houver repositório preexistente sem inspeção.
1. Fundação local, design system e navegação.
2. Campaign Notes reais e persistência: Campaign, Character Data/Sheet, Guides, NPC Cards, Summary.
3. BYOK Gemini real e chat narrativo simples com salvar/reload.
4. Motor de contexto e continuidade: seleção de Guides, Cards, resumo, eventos, controle de protagonismo, regen seguro.
5. Tabletop flutuante, mapa vazio + upload, grid, pan/zoom, tokens manuais, cenas persistentes.
6. Ponte narrativa-visual: sugestões de NPC/cena/posições, confirmação manual, persistência de localidade.
7. Refinamento UI, robustez, backups/import/export, QA e sessões longas.
8. Recursos OPCIONAIS sob demanda: gerar mapa via provider compatível, editor de obstáculos, movimento automático, tokens assistidos, voz, músicas, empacotamento desktop.

## 10. Contrato de trabalho do Codex
- Antes de implementar a fase, listar arquivos a alterar, plano pequeno, critérios de aceite e riscos.
- Executar somente a fase solicitada. Não construir etapas futuras por antecipação.
- Criar migrações reais, não armazenamento temporário fingindo ser permanente.
- Não instalar bibliotecas à toa; documentar decisões de arquitetura.
- Evitar componentes decorativos que simulam feature.
- Ao concluir, dizer: o que foi feito, caminhos importantes, comandos executados, testes que passaram/falharam, limitações e próxima fase.
- Se não puder executar por faltar credenciais, criar fluxo mock rotulado e os testes offline, sem declarar a integração verificada.
- Parar e corrigir regressão antes de passar à próxima fase.
- **Nunca implementar tudo este arquivo de uma vez.** Obedecer apenas ao prompt da fase ativa no arquivo de execução.

---

## Nota factual de armazenamento (COMANDO 066)

- O armazenamento local do banco foi migrado para `D:\RealmTabletop`, com configuração persistente em `%APPDATA%\RealmTabletop\` e identidade permanente do banco (migração 0004). Esta nota não altera a visão do produto.
- Referência pendente: o documento `PLANO_CODEX_REALM.md`, citado no início desta especificação, não existe no projeto. Não foi criado.
- Detalhes: `docs/PROJECT_HANDOFF.md`, seção K.