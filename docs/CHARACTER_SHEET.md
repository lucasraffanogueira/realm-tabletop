# Character Sheet (COMANDO 075)

Status: **disponível no banco real desde 21/11/2026 (COMANDO 075-M)**. A migração **0008** (`0008_create_character_sheets`) foi aplicada ao banco real pelo mecanismo oficial (`db:migrate`), com autorização expressa do responsável. Registro da ativação e da salvaguarda pré-ativação: [PLANO_ATIVACAO_0008.md](PLANO_ATIVACAO_0008.md), seção 11, e a seção Z de [PROJECT_HANDOFF.md](PROJECT_HANDOFF.md).

## 1. O que é (e o que não é)

A Character Sheet é a **ficha do protagonista definida pelo jogador**. O jogador cria as seções e os campos, dá os nomes que quiser, escolhe o tipo de cada campo, reordena, edita e remove. O aplicativo **não impõe** nenhum sistema de RPG: não existem campos obrigatórios, atributos, classes, perícias, fórmulas ou rolagens.

Diferença para **Character Data** (a outra aba do protagonista):

| | Character Data | Character Sheet |
|---|---|---|
| Conteúdo | Seções de texto (Markdown), com título e corpo | Seções que contêm **campos** com nome e tipo definidos pelo jogador |
| Tipos | Um único tipo: texto em Markdown | Texto curto, texto longo, número e sim/não |
| Versões e histórico | Campo `version` por seção (controle de concorrência); **não há histórico** | Campo `version` da ficha inteira e tabela de revisões: cada alteração salva gera uma versão; é possível ver e restaurar versões antigas (ver seção 4.1) |
| Exclusão da campanha | Apagada em cascata, sem confirmação | Exige confirmação (nome e quantidade de itens), como GM Guides e NPC Cards |
| Tabela | `character_data_sections` (migração 0002, não alterada) | `character_sheets`, `character_sheet_sections`, `character_sheet_fields`, `character_sheet_revisions` (migração 0008) |

Não há reaproveitamento de Character Data para a ficha: a estrutura de campos e as versões não existem nela, e misturar as duas quebraria o contrato já em uso. Também **não é** NPC Card: o personagem do jogador não vira NPC com outro título, e as duas áreas têm tabelas, rotas e telas separadas.

## 2. O que o jogador faz na interface

Aba **Character Sheet** de **Notas da campanha** (campanhas reais; campanhas de exemplo mostram um aviso e não gravam).

- **Ver**: leitura organizada das seções e dos campos. Texto longo aparece como texto puro, sem interpretar HTML ou Markdown. Campo sem valor mostra "Sem valor"; sim/não mostra "Sim", "Não" ou "Sem resposta".
- **Editar ficha**: cria, renomeia, reordena (botões ↑ ↓, acessíveis por teclado) e remove seções e campos. Cada campo tem nome, tipo e valor.
- **Salvar ficha** (ou **Ctrl+S**): grava a ficha inteira de uma vez, com verificação de versão.
- **Cancelar alterações**: volta à ficha salva. Se houver alterações, pede confirmação. Cancelar nunca grava.
- **Histórico**: lista as versões (origem, data, quantidade de seções e campos), mostra uma versão antiga em leitura e restaura como **nova versão**. Nada do histórico é apagado.
- **Remoção com conteúdo**: remover seção com campos, ou campo com valor, exige um segundo clique ("Confirmar remoção").
- **Proteção de alterações não salvas**: trocar de aba, fechar as notas ou sair da ficha pede confirmação quando há alterações; "Continuar editando" mantém o rascunho.
- **Conflito entre janelas**: se outra janela gravar antes, a gravação responde 409 e a interface mostra o aviso com a versão atual. O rascunho continua na tela; "Recarregar ficha" descarta o rascunho depois de confirmação.

### Tipos de campo

| Tipo | Valor guardado | Regra |
|---|---|---|
| Texto curto | texto de uma linha | sem quebra de linha; até 2.000 caracteres |
| Texto longo | texto com quebras de linha | até 20.000 caracteres; Markdown é guardado como digitado e mostrado como texto puro |
| Número | texto numérico | somente dígitos com ponto decimal opcional e sinal de menos (ex.: `12`, `-3`, `2.5`); até 40 caracteres; vazio = sem valor |
| Sim/não | `true`, `false` ou vazio | vazio = sem resposta |

Trocar o tipo de um campo mantém o valor quando ele cabe no novo tipo; caso contrário, o valor é limpo (ex.: "Ilyra" ao virar número). A troca só vale quando salva; "Cancelar alterações" desfaz.

## 3. Limites

| Limite | Valor |
|---|---|
| Seções por ficha | 200 |
| Campos por seção | 200 |
| Campos por ficha | 2.000 |
| Título de seção | 200 caracteres (espaços das bordas são removidos) |
| Nome de campo | 200 caracteres (espaços das bordas são removidos) |
| Corpo da gravação | 2 MiB (acima disso, 413 e nada é gravado) |

Nomes repetidos são aceitos (seções ou campos com o mesmo nome). Não há busca nesta versão.

## 4. Persistência e controle de versão

- **Uma ficha por campanha.** A versão começa em 0 (ficha ainda não criada). A primeira gravação com conteúdo cria a versão 1.
- **Gravação completa com `expectedVersion`.** A interface envia a versão que leu. Se a versão atual for outra, a resposta é 409 com `currentVersion` e nada muda.
- **Sem alteração, sem versão.** Gravar o mesmo conteúdo responde `changed: false`, não sobe a versão e não cria revisão. Espaços das bordas de títulos e nomes não contam como alteração.
- **Identificadores e datas preservados.** Um item que continua existindo mantém o mesmo identificador e a mesma data de criação. Um identificador enviado de outra campanha nunca é reaproveitado.
- **Revisões imutáveis.** Cada versão nova grava um snapshot completo da ficha (JSON). Gatilhos do banco impedem alteração e exclusão direta de revisões.
- **Restauração = nova versão.** Restaurar a versão N copia o conteúdo dela como versão nova, com origem `restore`. O histórico anterior permanece.
- **Isolamento entre campanhas.** Toda consulta filtra pela campanha. Um gatilho impede que um campo aponte para uma seção de outra campanha.
- **Crescimento.** Como cada versão guarda a ficha inteira, o banco cresce a cada alteração salva. Não há política de retenção nesta versão (ver seção 9).

### 4.1 Versão de Character Data x histórico de revisões da Character Sheet

A palavra "versão" tem escopos diferentes nas duas áreas. Esta seção descreve o comportamento atual; não há dado alterado para isso.

- **Character Data**: cada **seção** tem um campo `version` (`character_data_sections.version`). Ele começa em 1 e sobe a cada atualização daquela seção. Uma atualização precisa informar a versão atual; se não bater, a resposta é conflito. Esse campo existe **só para controle de concorrência**. **Não há histórico**: a edição anterior é substituída e não é guardada. Não existe como ver nem restaurar uma versão antiga de Character Data.
- **Character Sheet**: o campo `version` vale para a **ficha inteira** (`character_sheets.version`). A tabela `character_sheet_revisions` guarda um **snapshot completo** de cada versão salva. É por isso que existe histórico: listar as versões, ler uma versão antiga e restaurá-la como nova versão.

Em resumo: em Character Data, `version` protege contra sobrescrita entre janelas e nada mais; em Character Sheet, `version` identifica o estado da ficha e as revisões guardam cada um desses estados.

## 5. Rotas (`/api/campaigns/:campaignId/character-sheet`)

| Método | Caminho | Resultado |
|---|---|---|
| GET | `/` | `{ sheet, limits }` — ficha atual (versão 0 se ainda não existir) |
| PUT | `/` | corpo `{ expectedVersion, sections }` → `{ sheet, changed }`; 409 com `currentVersion` em conflito |
| GET | `/revisions` | lista de versões, mais novas primeiro (versão, origem, data, contagens) |
| GET | `/revisions/:version` | `{ revision }` com o conteúdo daquela versão |
| POST | `/revisions/:version/restore` | corpo `{ expectedVersion }` → `{ sheet, changed, restoredFromVersion }` |
| GET | `/context` | `{ version, contextText }` — texto somente leitura para um narrador futuro (ver seção 7) |

Respostas de erro: 400 (dados inválidos, com mensagem), 404 (campanha ou versão inexistente), 409 (`character_sheet_conflict`), 413 (corpo grande demais), 503 (`character_sheet_migration_pending` enquanto a 0008 não estiver aplicada, sem criar nada).

Exclusão de campanha: `GET /campaigns/:id/deletion-preview` traz `characterSheet: { sections, fields }`. `DELETE /campaigns/:id` exige, quando há itens, `confirmName` e `expectedCharacterSheetItemCount` (seções + campos). Códigos: `character_sheet_confirmation_required` e `character_sheet_count_changed`, ambos 409.

## 6. Migração 0008

Cria as quatro tabelas, o índice de ordem, os gatilhos e nenhum dado. Não altera nem apaga nenhuma tabela anterior (verificado por hash de conteúdo em cada tabela no teste de migração). Uma falha durante a 0008 desfaz tudo e a 0007 continua a última aplicada.

## 7. Contexto somente leitura para o narrador futuro

`renderCharacterSheetContextText` (e `GET /character-sheet/context`) monta um texto com **os nomes e valores que o jogador definiu**, sem inventar atributos:

```
Ficha do protagonista (versão 3). Os nomes e valores são os definidos pelo jogador.

## Coisas
- Apelido: Pinta
- Vazio: (sem valor)
- Ativo: não
```

Nenhuma IA é chamada. A integração com o narrador é tarefa de fase posterior.

## 8. Fora de escopo nesta versão

- Retrato e token do protagonista. Não há sistema de upload de imagens reutilizável; a integração futura deve reaproveitar essa infraestrutura quando ela existir, sem criar um sistema paralelo.
- Arrastar e soltar (a reordenação é feita pelos botões ↑ ↓, que funcionam com teclado).
- Mover um campo para outra seção (é preciso recriá-lo).
- Busca na ficha.
- Renderização de Markdown no valor de texto longo (o texto é mostrado como digitado).
- Gemini, tabletop e qualquer chamada externa.

## 9. Limitações conhecidas

- Gravação de ficha inteira: duas janelas não editam o mesmo campo ao mesmo tempo sem conflito; a segunda gravação é recusada e o usuário decide o que fazer.
- Histórico sem retenção: cada versão guarda a ficha completa. Para fichas grandes e muitas alterações, o banco cresce na mesma proporção.
- A exclusão de campanha apaga a ficha e todas as versões em cascata, depois da confirmação.

## 10. Validação

Os resultados completos estão na seção Y de [PROJECT_HANDOFF.md](PROJECT_HANDOFF.md), e as capturas da homologação visual estão em `docs/evidencias/COMANDO_075/`.
