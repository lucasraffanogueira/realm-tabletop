# GM Guides (COMANDO 073)

Estado: implementado e validado em ambiente isolado (testes, E2E e homologação visual). A migração **0006 foi aplicada ao banco real em 21/11/2026** (COMANDO 073-M), depois de backup verificado. Os GM Guides estão ativos na campanha AA. Ver [PLANO_ATIVACAO_0006.md](PLANO_ATIVACAO_0006.md), seção 10.

## 1. Propósito

GM Guides são instruções escritas pelo usuário para o mestre (futuro narrador Gemini): regras do mundo, estilo de narração, comportamento dos NPCs, formatação das respostas e instruções específicas da campanha. O aplicativo não impõe nenhum sistema de RPG. Um guia pode ter uma linha ou um framework inteiro, e o usuário decide quais ficam ativos e em que ordem.

Os guias são independentes do Campaign Summary e dos NPC Cards. Nenhuma IA é chamada por este recurso.

## 2. Fluxos na interface

A funcionalidade fica na aba **GM Guides** da janela "Notas da campanha" (campanhas reais; campanhas de exemplo mostram a aba como placeholder).

- **Lista**: todos os guias da campanha, ativos e arquivados, na ordem de prioridade. Cada linha mostra título, estado (Ativo, Inativo, Arquivado), versão e tamanho. Os botões ↑ e ↓ mudam a prioridade. A caixa "Ativo" liga e desliga o guia no conjunto ativo.
- **Novo guia**: título, conteúdo integral e estado inicial (ativo ou não). O guia criado abre no editor.
- **Importar arquivos (.txt, .md)**: aceita vários arquivos de uma vez. Cada arquivo vira um guia novo. O resultado de cada arquivo aparece numa lista ("Importação").
- **Editor**: título, descrição, etiquetas (separadas por vírgula), texto integral. Contador de caracteres, aviso de alterações não salvas e botão "Salvar alterações" (também Ctrl+S).
- **Editar texto original / Pré-visualizar**: o modo Editar mostra o texto exatamente como foi gravado. O modo Pré-visualizar mostra a formatação pelo renderizador seguro do COMANDO 072-F. Trocar de modo não altera o texto.
- **Conjunto ativo**: lista só os guias ativos, na ordem de prioridade, com o total de caracteres. Não chama nenhuma IA.
- **Histórico de versões**: lista as versões (sem o texto). "Ver" mostra o texto daquela versão como texto puro. "Restaurar" cria uma nova versão com o conteúdo da versão escolhida.
- **Arquivar**: pede confirmação. O texto continua guardado; o guia sai do conjunto ativo. "Desarquivar" devolve o guia ao conjunto.
- **Excluir definitivamente**: só aparece para guias arquivados. Exige digitar o título exato. Apaga o guia e todo o histórico de versões.

## 3. Estrutura de dados e migração 0006

Migração `0006_create_gm_guides` (`backend/src/db/migrations.ts`), aplicada numa única transação, sem alterar tabelas anteriores.

**Tabela `gm_guides`**

| Coluna | Regra |
|---|---|
| `id` | UUID, chave primária (estável; títulos podem se repetir) |
| `campaignId` | chave estrangeira para `campaigns`, com `ON DELETE CASCADE` |
| `title` | 1 a 300 caracteres, não vazio |
| `description` | até 2000 caracteres (padrão vazio) |
| `content` | 1 a 1.000.000 caracteres |
| `tags` | JSON com array de textos (até 10 etiquetas de até 40 caracteres) |
| `enabled` | 0 ou 1 (ativo para o conjunto) |
| `archivedAt` | nulo quando não arquivado |
| `sortOrder` | prioridade: menor número = maior prioridade |
| `origin` | `manual`, `import_txt` ou `import_md` |
| `sourceFileName` | rótulo do arquivo importado (até 255 caracteres), nunca um caminho |
| `version` | número da versão do conteúdo (começa em 1) |
| `createdAt`, `updatedAt` | datas ISO |

Índice: `idx_gm_guides_campaign_order` em (`campaignId`, `sortOrder`).

**Tabela `gm_guide_revisions`**: uma linha por versão de conteúdo (`guideId`, `campaignId`, `version`, `origin` = create/update/restore/import, título, descrição, texto, etiquetas e data). `UNIQUE (guideId, version)`. Chave estrangeira para o guia, com cascata.

**Gatilhos**:
- `gm_guides_no_direct_delete_unarchived`: impede apagar um guia não arquivado diretamente pelo banco (na cascata da campanha, a regra não se aplica).
- `gm_revision_matches_guide_campaign`: a revisão precisa pertencer ao mesmo guia e à mesma campanha.
- `gm_guide_revisions_no_update`: revisões são imutáveis.
- `gm_guide_revisions_no_direct_delete`: revisão não pode ser apagada diretamente, mas a cascata do guia ou da campanha é permitida.

A migração é verificada pelo mecanismo existente: versões desconhecidas, lacunas e nomes divergentes recusam a operação antes de qualquer escrita, e uma falha no meio desfaz tudo.

## 4. Endpoints

Base: `/campaigns/:campaignId/gm-guides`. Todos conferem a campanha e o guia; um guia de outra campanha responde 404.

| Método e caminho | Função | Resposta de sucesso |
|---|---|---|
| `GET /` | lista (sem o texto integral) | 200 `{ guides }` |
| `GET /active` | conjunto ativo, na ordem, com texto e `contextText` | 200 |
| `POST /` | cria guia manual (`title`, `description`, `content`, `tags`, `enabled`) | 201 `{ guide }` |
| `POST /import` | cria guia a partir de texto lido no navegador (`fileName`, `format`, `content`, `title`, `bomRemoved`) | 201 `{ guide, bomRemoved }` |
| `PUT /order` | reordena: `orderedIds` com exatamente os guias da campanha | 200 `{ guides }` |
| `GET /:guideId` | texto integral de um guia | 200 `{ guide }` |
| `PATCH /:guideId` | altera título, descrição, etiquetas e/ou texto com `expectedVersion` | 200 `{ guide, changed }` |
| `PATCH /:guideId/state` | ativa/desativa e/ou arquiva/desarquiva (`enabled`, `archived`) | 200 `{ guide }` |
| `DELETE /:guideId` | exclusão definitiva (`confirmTitle`) | 204 |
| `GET /:guideId/revisions` | histórico (sem o texto) | 200 `{ revisions }` |
| `GET /:guideId/revisions/:version` | texto de uma versão | 200 `{ revision }` |
| `POST /:guideId/revisions/:version/restore` | restaura como nova versão (`expectedVersion`) | 200 `{ guide, changed, restoredFromVersion }` |

A exclusão de **campanha** não usa estas rotas: ela está em `DELETE /campaigns/:id` e `GET /campaigns/:id/deletion-preview` (seção 13).

## 5. Prioridades e ordenação

- A prioridade é `sortOrder`, em ordem crescente (0 é o primeiro).
- Um guia novo entra no fim da lista.
- A reordenação exige a lista completa dos guias da campanha (inclusive arquivados). Uma lista incompleta ou repetida é recusada com 409 e devolve `currentIds`, para a tela se atualizar.
- O conjunto ativo é `enabled = true` e `archived = false`, na ordem de `sortOrder`. Empates são resolvidos pelo `id`.

## 6. Importação de arquivos

- Extensões aceitas: `.txt` e `.md`. Outras são recusadas na tela.
- O navegador lê o arquivo. O servidor nunca abre arquivos do computador e nunca usa o caminho do arquivo como destino.
- **Codificação**: UTF-8 é obrigatório. Bytes inválidos são recusados com explicação; nada é trocado por caracteres substitutos.
- **BOM**: o BOM UTF-8 do início é retirado (é marca de codificação, não texto) e a remoção é informada na tela (`bomRemoved`).
- **Quebras de linha**: CRLF e LF são preservados exatamente como estão no arquivo.
- **Binário**: arquivos com bytes de controle (NUL e similares) são recusados.
- **Vazio**: recusado.
- **Tamanhos**: arquivo de até 4 MiB; texto de até 1.000.000 caracteres. Acima disso, o arquivo é recusado. **Nunca há corte silencioso.**
- **Nome do arquivo**: é só um rótulo. Caminhos (`..\`, pastas) são removidos; até 255 caracteres. O título sugerido é o nome sem a extensão, e o usuário pode editá-lo.
- Importar **cria** um guia novo. Nunca substitui um documento existente, mesmo com título repetido.
- Vários arquivos são processados em sequência. Arquivos inválidos não criam nada.
- Conteúdo malicioso (por exemplo, `<script>` num `.md`) é guardado como texto. Nada é executado.

## 7. Revisões e controle de concorrência

- `version` conta **alterações de conteúdo** (título, descrição, etiquetas e texto). Cada versão tem uma revisão com o conteúdo completo.
- Ativar, desativar, arquivar e reordenar **não** criam revisão e não mudam a versão.
- Uma edição sem mudança real não cria versão (`changed: false`).
- `PATCH` exige `expectedVersion`. Se a versão no banco for outra, responde **409** com `currentVersion`. Duas edições simultâneas com a mesma versão: uma grava e a outra recebe 409 (coberto por teste).
- A restauração cria uma **nova** versão (origem `restore`) com título, descrição, etiquetas e texto da versão escolhida. As revisões antigas não mudam. Se o conteúdo já for igual ao da versão escolhida, nada é criado (`changed: false`).
- O histórico é preservado: nenhuma revisão é apagada por operação normal.

## 8. Tratamento de erros

| Situação | Resposta |
|---|---|
| Dados inválidos (título vazio, limites, etiquetas, tipos) | 400 com mensagem em português; nada é gravado |
| Campanha ou guia inexistente, ou de outra campanha | 404 |
| Versão desatualizada | 409 com `currentVersion` |
| Reordenação com lista divergente | 409 com `currentIds` |
| Exclusão de guia não arquivado | 409 |
| Título de exclusão não confere | 400 |
| Exclusão de campanha com guias sem confirmação | 409 com `code: "gm_guides_confirmation_required"` e `gmGuideCount` |
| Exclusão de campanha com nome diferente | 400 com `code: "name_mismatch"` |
| Exclusão de campanha com quantidade de guias diferente da confirmada | 409 com `code: "gm_guides_count_changed"` e `currentGmGuideCount` |
| Exclusão de campanha com histórico narrativo | 409 sem código; nada é removido |
| Migração 0006 pendente | 503 com `code: "gm_guides_migration_pending"` |
| Falha interna | 500 genérico, sem detalhes do banco |

Na tela: falhas de rede mostram "Não foi possível conectar ao servidor local" com "Tentar novamente". Conflitos mostram a mensagem e preservam o texto digitado. Erros de importação aparecem por arquivo.

## 9. Proteção de alterações não salvas

- Trocar de guia, trocar de aba e recarregar a versão atual pedem confirmação quando há alterações não salvas ("Continuar editando" ou "Descartar alterações").
- Fechar a janela de notas (X ou ESC) também pede confirmação. A guarda usa uma referência atualizada na hora da alteração (não depende do momento de um efeito), o que foi necessário para um caso real encontrado no E2E.
- Com alterações não salvas, "Arquivar guia" e "Restaurar" ficam desabilitados (não abrem confirmação): é preciso salvar ou descartar antes.

## 10. Comportamento durante migração pendente

Com o banco na versão 0005 (estado anterior à ativação de 21/11/2026; o banco real está na 0006 desde então):
- O backend responde 503 `gm_guides_migration_pending` em todas as rotas de GM Guides, sem criar tabela nem banco.
- A aba mostra "GM Guides indisponíveis neste banco", com o motivo e a indicação de que nada foi alterado. Os botões de criação e importação ficam desabilitados.
- O histórico narrativo (migração 0005) continua funcionando.
- Verificado no E2E com um backend real sobre um banco temporário na 0005 (etapa 21).

## 11. Contrato futuro com o Gemini (sem chamada nesta etapa)

Módulo `backend/src/gmGuideContext.ts` (função pura, sem rede):
- `buildActiveGuideContext(campaignId, guides, budget?)`: só guias ativos, na ordem de prioridade, com id, título, ordem, origem e texto integral. Recusa guias de outra campanha (`GuideCampaignMismatchError`). Não comprime, não resume e não corta.
- `budget` (opcional): informa `withinBudget` e o total de caracteres. Quando o conjunto passa do orçamento, nenhum guia é removido: a decisão fica para a etapa de integração.
- `renderGuideContextText(context)`: texto com um bloco por guia, delimitado por id e título:
  `[GM_GUIDE id=<id> ordem=<n> titulo="<título>"]` ... `[/GM_GUIDE id=<id>]`. Determinístico.
- `GET /active` devolve o mesmo conteúdo, com `contextText`.

Ordem de consideração no futuro (decisões de precedência ainda não tomadas): regras fixas de segurança, preferências do jogador, GM Guides ativos, NPC Cards, Character Data, Campaign Summary e histórico. Nenhuma hierarquia definitiva está estabelecida.

## 12. Renderização HTML

Os guias podem ser pré-visualizados com o renderizador seguro do COMANDO 072-F (`RichText`, `richText.ts`). Scripts, imagens externas, iframes, formulários e estilos fora da lista são bloqueados. O texto original nunca é substituído pelo HTML gerado.

## 13. Exclusão de campanha com GM Guides (COMANDO 073-P)

A exclusão de uma campanha segue três regras, nesta ordem. Tudo acontece numa única transação (`BEGIN IMMEDIATE`), no módulo `backend/src/db/campaignDeletion.ts`. Se qualquer passo falhar, nada é removido.

1. **Histórico narrativo:** campanha com mensagens narrativas nunca é excluída. Essa regra não mudou: continuam valendo o gatilho do banco e a resposta 409 sem código.
2. **GM Guides:** se a campanha tiver guias (arquivados ou não), a exclusão exige, no corpo da requisição, `confirmName` (nome exato da campanha) e `expectedGmGuideCount` (a quantidade que a pessoa viu no aviso). A contagem é conferida na mesma transação da exclusão.
3. **Sem guias:** a exclusão segue como antes, sem corpo e sem confirmação extra.

| Método e caminho | Função | Respostas |
|---|---|---|
| `GET /campaigns/:id/deletion-preview` | aviso antes da exclusão, somente leitura: `{ campaignId, name, gmGuides: { total, archived }, hasNarrativeHistory }` | 200; 400 (identificador inválido); 404; 503 (sem arquivo de banco) |
| `DELETE /campaigns/:id` | exclui; sem corpo para campanha sem guias, ou com `{ confirmName, expectedGmGuideCount }` | 204; 400 `name_mismatch`; 409 (ver seção 8); 404; 500 genérico |

Interface (`DeleteCampaignDialog`):
- Ao abrir, consulta o aviso. Até a resposta chegar, o botão de excluir fica bloqueado.
- Com guias, mostra a quantidade (e quantos estão arquivados) e avisa que os guias e o histórico de versões serão apagados de forma permanente.
- O botão só libera com o nome exato digitado e a verificação concluída.
- Com histórico narrativo, o botão fica bloqueado desde o início, com a mensagem de que o histórico é preservado.
- Se a verificação falhar, a exclusão fica bloqueada e nada é enviado.
- Cancelar não envia nenhuma requisição de exclusão.
- Se a quantidade mudou entre o aviso e a confirmação, o servidor recusa com 409, nada é removido e o aviso é atualizado.

Homologação visual: `docs/evidencias/COMANDO_073P/` (`13-exclusao-com-guias.png` e `14-exclusao-bloqueada-historico.png`).

Verificação: testes de backend em bancos temporários (sem guias; um guia; vários guias; histórico e guias juntos; cancelamento; confirmação incompleta; exclusão concluída com cascata e vizinhança intacta; falha injetada no meio da operação, com nada removido e nova tentativa bem-sucedida). E2E de GM Guides: exclui campanha com guias pela interface, cancela, confirma o bloqueio por histórico e exclui campanha sem guias.

## 14. Testes

Backend (dentro de `backend/`):
- Suíte completa: `npm test` (inclui `gmGuideInput`, `gmGuideContext`, `gmGuideApi`, `gmGuideMigration`, `campaignDeletionProtection` e `migrationInterruption`, este último com o ensaio de interrupção da 0006).
- Tipos: `npm run typecheck`.

Frontend (dentro de `frontend/`):
- Unitários: `npm test` (inclui `tests/unit/gmGuides.test.ts`).
- Componentes: `npm run test:component` (inclui `tests/component/gmGuides.test.tsx` e `tests/component/deleteCampaign.test.tsx`).
- E2E de regressão (Edge, banco temporário): `npm run test:e2e`.
- E2E completo dos GM Guides (Edge, dois bancos temporários: 0006 e 0005): `npm run test:e2e:gm`.
- Lint, build e tipos dos testes: `npm run lint`, `npm run build`, `npm run typecheck:tests`.

O E2E dos GM Guides confere, antes de qualquer ação, que a configuração aponta para pasta temporária e que o hash do banco real não mudou. Nunca abre o SQLite real.

## 15. Limitações conhecidas

- A exclusão de **campanha** com guias exige confirmação (nome exato e quantidade), pela interface e pela API (seção 13). Um `DELETE` SQL feito diretamente no banco ainda apaga os guias em cascata: não há gatilho de guias, porque ele também bloquearia a exclusão confirmada.
- Não há desfazer para a exclusão definitiva de um guia.
- As revisões crescem sem limite (sem política de retenção).
- Listas não são paginadas.
- A reordenação é feita pelos botões ↑ e ↓ (sem arrastar e soltar).
- Não há busca nem filtros por etiqueta ainda (as etiquetas são guardadas, mas não há tela de filtro).
- Na janela de notas, em telas de 375 px a barra de abas rola horizontalmente dentro dela (comportamento já existente).
- Quando a lista falha ao carregar, o painel direito ainda mostra "Selecione um guia" (texto imperfeito, sem efeito funcional).
- Homologação visual feita no Microsoft Edge (Chromium). Firefox e Safari não foram testados.
- A integração com o Gemini não existe nesta etapa.
