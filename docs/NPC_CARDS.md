# NPC Cards (COMANDO 074)

**Estado: disponível no banco real desde 21/11/2026 (COMANDO 074-M).** A migração 0007 foi aplicada ao banco real com autorização expressa, após salvaguarda verificada e ensaio. Os NPC Cards estão acessíveis na campanha AA, que foi preservada. O registro da ativação está em [PLANO_ATIVACAO_0007.md](PLANO_ATIVACAO_0007.md), seção 11.

## 1. Propósito

Fichas de personagens não jogáveis (NPCs) de uma campanha, com dados livres e uma cor própria para identificá-los na narração. O aplicativo não impõe nenhum sistema de RPG: não há atributos numéricos obrigatórios, classes, níveis nem regras de combate. Nenhuma IA é chamada por este recurso.

## 2. Campos

| Campo | Obrigatório | Limite | Observação |
|---|---|---|---|
| Nome | sim | 120 caracteres, uma linha | Nomes podem se repetir: cada ficha tem um código interno |
| Cor | não (o servidor escolhe) | `#RRGGBB` ou `#RGB` | Salva sempre como `#RRGGBB` em maiúsculas |
| Descrição | não | 2.000 | |
| Papel na história | não | 2.000 | |
| Aparência | não | 4.000 | |
| Personalidade | não | 4.000 | |
| Relações | não | 4.000 | |
| Notas livres | não | 20.000 | |
| Etiquetas | não | até 10, cada uma até 40 | Sem repetição e sem espaços nas bordas |

Texto acima do limite é **recusado**, nunca cortado. Caracteres de controle binários são recusados.

## 3. Cor

- **Formato:** `#RRGGBB` ou `#RGB`, em qualquer caixa. Outros textos são recusados com mensagem.
- **Seleção:** seletor visual nativo, campo hexadecimal, e uma paleta de oito cores sugeridas. Para NPCs novos, o servidor sugere a primeira cor da paleta que ainda não está em uso na campanha.
- **Prévia:** a fala de exemplo usa o mesmo renderizador seguro da narrativa (`RichText`), então a prévia mostra a cor real.
- **Legibilidade:** a razão de contraste sobre o fundo de texto (`#1B2130`) é mostrada. Abaixo de 4,5:1 aparece um aviso, e a prévia da fala passa a usar o texto padrão, com uma explicação. A cor continua visível na bolinha e na paleta.
- **Histórico:** mudar a cor é uma alteração de conteúdo (nova versão e revisão). Não altera mensagens narrativas antigas.
- **Narrador futuro:** o contexto (seção 9) inclui a cor de cada NPC.

## 4. Estados, versões e histórico

- **Ativa / inativa (`enabled`):** entra ou não no conjunto narrativo. Não cria versão nem revisão.
- **Arquivada:** guarda a ficha e a tira do conjunto. Não cria versão. Recuperar desarquiva com a mesma versão.
- **Excluir definitivamente:** só para ficha arquivada, com o **nome exato** digitado de novo. Apaga também o histórico.
- **Versão (`version`):** conta alterações de conteúdo (nome, cor, campos de texto e etiquetas). Edição com versão desatualizada responde **409** com a versão atual, e nada é sobrescrito.
- **Revisões:** cada versão guarda uma cópia completa. Revisões são somente acréscimo: não podem ser alteradas nem apagadas diretamente.
- **Restaurar:** copia o conteúdo de uma versão antiga como **nova** versão. Nenhuma revisão antiga muda.
- **Ordem:** as setas ↑ e ↓ mudam a prioridade. Com busca ou filtro ativos, a ordem fica bloqueada (a posição visível não é a real).

## 5. Modelo de dados e migração 0007

Migração `0007_create_npc_cards`:

- `npc_cards`: uma linha por ficha, vinculada a uma campanha (`ON DELETE CASCADE`). Restrições no próprio banco: nome de 1 a 120 caracteres; cor no formato `#RRGGBB` em maiúsculas; tamanhos dos campos; etiquetas em JSON de lista; `enabled` e `archivedAt`.
- `npc_card_revisions`: histórico imutável, com `UNIQUE (cardId, version)`.
- Índice `idx_npc_cards_campaign_order` (campanha e ordem).
- Quatro gatilhos:
  - `npc_cards_no_direct_delete_unarchived`: impede apagar ficha não arquivada (a cascata da campanha continua permitida).
  - `npc_revision_matches_card_campaign`: a revisão precisa pertencer à mesma ficha e campanha.
  - `npc_card_revisions_no_update`: revisões são imutáveis.
  - `npc_card_revisions_no_direct_delete`: revisão só sai pela cascata.

A migração não altera nenhuma tabela anterior (verificado por hash de cada tabela, ver seção 12).

## 6. Endpoints

Base: `/campaigns/:campaignId/npc-cards`. Toda rota confere a campanha e a ficha; uma ficha de outra campanha responde 404.

| Método e caminho | Função | Resposta |
|---|---|---|
| `GET /` | lista (sem os textos longos) | 200 `{ cards }` |
| `GET /active` | fichas ativas e não arquivadas, com `contextText` | 200 |
| `POST /` | cria (`name`, `color` opcional, campos, `tags`, `enabled`) | 201 `{ card }` |
| `PUT /order` | reordena: `orderedIds` com exatamente as fichas da campanha | 200 `{ cards }` |
| `GET /:cardId` | ficha completa | 200 `{ card }` |
| `PATCH /:cardId` | altera conteúdo com `expectedVersion` | 200 `{ card, changed }` |
| `PATCH /:cardId/state` | `enabled` e/ou `archived` | 200 `{ card }` |
| `DELETE /:cardId` | exclusão definitiva com `confirmName` | 204 |
| `GET /:cardId/revisions` | histórico (sem os textos) | 200 `{ revisions }` |
| `GET /:cardId/revisions/:version` | conteúdo de uma versão | 200 `{ revision }` |
| `POST /:cardId/revisions/:version/restore` | restaura como nova versão | 200 `{ card, changed, restoredFromVersion }` |

## 7. Erros

| Situação | Resposta |
|---|---|
| Dados inválidos (nome vazio, cor, limites, tipos) | 400 com mensagem em português; nada é gravado |
| Campanha ou ficha inexistente, ou de outra campanha | 404 |
| Versão desatualizada | 409 com `currentVersion` |
| Reordenação com lista divergente | 409 com `currentIds` |
| Exclusão de ficha não arquivada | 409 |
| Nome de exclusão não confere | 400 |
| Banco sem a migração 0007 | 503 com `code: "npc_cards_migration_pending"`; nenhuma tabela é criada |
| Falha interna | 500 genérico, sem detalhes do banco |

## 8. Exclusão de campanha (extensão do COMANDO 073-P)

A proteção de exclusão do 073-P foi **estendida**, sem ser enfraquecida. Regras, na mesma transação da exclusão:

1. **Histórico narrativo:** continua bloqueando a exclusão (409 sem código).
2. **GM Guides e NPC Cards:** campanha sem guias e sem fichas segue sem corpo e sem confirmação, como antes. Campanha com guias e/ou fichas exige no corpo `confirmName` (nome exato), `expectedGmGuideCount` (se houver guias) e `expectedNpcCardCount` (se houver fichas). Qualquer divergência recusa sem remover nada.
3. **Cascata:** guias, fichas e revisões saem juntos com a campanha; fichas de outra campanha não são tocadas.

Códigos novos: `npc_cards_confirmation_required` (409, com `npcCardCount`) e `npc_cards_count_changed` (409, com `currentNpcCardCount`). O aviso (`GET /campaigns/:id/deletion-preview`) passa a trazer `npcCards: { total, archived }`.

No diálogo, o aviso de fichas aparece junto ao de guias, e o botão descreve tudo o que será apagado (por exemplo, "Excluir campanha e 1 GM Guide e 2 NPC Cards"). O texto do aviso de guias não mudou.

## 9. Contexto para o narrador futuro (sem chamada de IA)

`GET /campaigns/:id/npc-cards/active` monta o contexto com as fichas ativas e não arquivadas, na ordem de prioridade. Cada ficha vem delimitada por id e nome, com a **cor**:

```
[NPC_CARD id=... ordem=0 nome="Capitã Mira" cor=#E0B25A]
Papel na história: ...
Aparência: ...
[/NPC_CARD id=...]
```

A função é pura (`backend/src/npcCardContext.ts`), não chama nenhuma API e não lê credenciais. A integração com o narrador não existe nesta etapa.

## 10. Interface

- Aba **NPC Cards** em Notas da campanha (campanhas de exemplo mostram um aviso: não gravam fichas).
- **Lista:** busca por nome e etiqueta, filtro (não arquivadas, ativas, inativas, arquivadas), cor de cada ficha, estado, versão e etiquetas. Estado vazio e estado sem resultado da busca são distintos.
- **Ficha (visualização):** cor, etiquetas, se entra no conjunto, prévia da fala e seções organizadas por campo. Campos vazios aparecem como "Não preenchido".
- **Edição:** nome, etiquetas, cor (seletor, hexadecimal, paleta, contraste e prévia), e os seis campos de texto com contador. Ctrl+S salva. "Concluir edição" volta à visualização.
- **Criação rápida:** nome, cor, papel e descrição; os demais campos são preenchidos na edição.
- **Alterações não salvas:** trocar de ficha, criar, concluir edição, trocar de aba, ESC e X pedem confirmação. Um conflito de versão mantém o texto digitado e oferece recarregar.
- **Histórico:** lista de versões, "Ver" (conteúdo como texto puro) e "Restaurar" com confirmação.
- **Responsividade:** abaixo de 860 px, a lista e a ficha ficam em uma coluna. Em 375 px não há rolagem horizontal da página.
- **Acessibilidade:** botões com nomes completos (nome da ficha, estado e versão), foco visível, rótulos nos campos, anúncios de estado com `role="status"` e erros com `role="alert"`.

## 11. Comportamento sem a migração 0007

No banco na 0006 (estado anterior à ativação de 21/11/2026): as rotas respondem 503 `npc_cards_migration_pending`, nenhuma tabela é criada pela leitura, e a aba mostra "NPC Cards indisponíveis neste banco", com "Nova ficha" desabilitado. Este comportamento continua valendo para qualquer banco anterior à 0007. Os GM Guides e o restante continuam funcionando (verificado no E2E, passo 16).

## 12. Testes

Backend (`backend/`, `npm test`): **550 de 550**, incluindo os três arquivos novos (63 testes):

- `npcCardInput.test.ts`: validação, cor (formato, normalização, paleta), limites, etiquetas, versão, estado, ordem, confirmação e restauração.
- `db/npcCardMigration.test.ts`: aplicação sobre a 0006 com dados, hash por tabela (sem alteração), gatilhos e restrições no próprio banco, cascata, falha no meio com reversão, e leitura com a 0007 pendente.
- `npcCardApi.test.ts`: contrato HTTP, versão com requisições simultâneas, arquivamento, exclusão protegida, revisões e restauração, isolamento entre campanhas, contexto, comportamento sem a 0007 e exclusão de campanha com fichas.

Frontend:

- Unitário (`npm test`): **217 de 217**, incluindo `npcColor.test.ts` (contraste, formato, paleta igual à do servidor, legibilidade) e `npcCardState.test.ts` (envio só do que mudou, validação, filtro, reducer).
- Componentes (`npm run test:component`): **98 de 98**, incluindo `npcCards.test.tsx` (13 testes: lista, ficha, criação, cor, edição, alterações não salvas, conflito, arquivamento, exclusão, histórico e estado indisponível) e a extensão de `deleteCampaign.test.tsx` (4 testes com fichas).
- E2E (`npm run test:e2e:npc`, Microsoft Edge, dois bancos temporários): **18 de 18**. Cobre os 15 itens do roteiro, mais o estado real (0006), a responsividade em 375 px e a checagem de que o banco real não mudou.
- Regressão: E2E narrativo **27 de 27**; E2E de GM Guides **27 de 27**.
- Ensaio sobre cópia do banco real (CHECKPOINT_16, migrado para a 0007 em pasta temporária): migração aplicada, integridade ok, tabelas anteriores iguais e rotas funcionando (ver `docs/evidencias/COMANDO_074/01-ensaio-0007-na-copia.txt`).

Homologação visual no Edge: capturas em [docs/evidencias/COMANDO_074/](evidencias/COMANDO_074/), inspecionadas uma a uma (lista vazia, ficha, editor com cor, alterações não salvas, conflito, exclusão, exclusão de campanha com fichas, estado 0006, celular 375 px, contraste baixo).

## 13. Decisões e divergências entre os documentos

- **"Toggle" x arquivar.** A especificação diz que guias e cards têm *toggle, nome, conteúdo, ordem, versão e edição*. O toggle foi implementado como ativa/inativa. O arquivamento e a recuperação foram adotados por coerência com os GM Guides, e o pedido do comando os exige para proteger contra exclusão acidental.
- **"Seções livres" x campos fixos.** O SESSION_HANDOFF_071_TO_072 previa "NPC Cards com seções livres" para o 074. O pedido deste comando pediu campos flexíveis (nome, descrição, aparência, personalidade, papel, relações e notas). Foram implementados campos fixos e flexíveis, sem seções personalizadas.
- **Imagens locais.** Previstas para o 074 no handoff. Não há infraestrutura de upload no projeto, e o comando pediu para não criar um sistema pesado sem conferir o escopo. **Não implementado**: retratos ficam para uma etapa própria.
- **Conhecimento limitado por NPC.** O PRODUCT_SPEC fala em "fatos por NPC (conhecimento limitado)" dentro da memória. Essa parte depende do motor de memória, ainda não existente. **Não implementado.**
- **Paleta duplicada.** A lista de cores existe no servidor (`backend/src/npcCardColors.ts`) e na interface (`frontend/src/utils/npcColor.ts`). Um teste de unidade lê o arquivo do servidor e confere que as duas listas são iguais.
- **Limites de texto.** Os limites seguem a convenção dos GM Guides (recusa, sem corte). Não há um limite específico na especificação.

## 14. Limitações conhecidas

- **Ativação:** a 0007 foi aplicada ao banco real em 21/11/2026 (COMANDO 074-M). Campanhas criadas antes dessa data não têm fichas: o recurso começa vazio em todas elas.
- Busca apenas por nome e etiqueta (a lista não traz descrição nem papel).
- Reordenação só pelas setas (sem arrastar e soltar).
- Revisões crescem sem limite (sem política de retenção), como nos GM Guides.
- Exclusão por SQL direto de uma campanha ainda apaga as fichas em cascata: não há gatilho que proteja fichas, porque ele também bloquearia a exclusão confirmada (mesma decisão do 073-P).
- Homologação visual feita apenas no Microsoft Edge.
- Sem integração com o narrador: o contexto está pronto, mas nenhuma chamada foi feita.

## Ativação por cena

- A IA de texto decide quais fichas estão em cena. Depois de cada rodada concluída, uma chamada de texto lê a ação e a narração e responde quais fichas **entram** em cena (ligam) e quais **saem** (desligam).
- Só as fichas **citadas** (nome, papel ou etiqueta, na ação ou na narração) vão à IA. Se nenhuma for citada, a IA nem é chamada. Essa procura é local, sem custo.
- Quem não é citado não muda: a cena continua como estava. Ficha arquivada não é enviada à IA nem tocada. Não há revisão nova e a versão da ficha não muda.
- A ativação manual vale até a IA citar a ficha de novo, quando ela entra ou sai.
- Roda em segundo plano, depois da narração gravada. Sem provedor de texto (Gemini indisponível), nada acontece. Custa uma chamada de texto curta por rodada, quando há fichas.
- Sair de cena não tira o token do mapa; só muda a ficha.
- Limite: as fichas ativas entram todas no contexto do narrador, sem teto de quantidade.
- Código: `backend/src/tabletop/npcCardScene.ts`; testes em `backend/src/tabletop/npcCardScene.test.ts`.
- Não verificado com o Gemini real.