# Ciclo narrativo (COMANDO 076)

Status: **implementado e validado em bancos temporários com o narrador simulado.** Desde o COMANDO 076-S, **não há narrador por padrão**: sem provedor selecionado, o narrador automático fica indisponível e nenhum turno é criado. O simulador só funciona com seleção explícita em banco temporário isolado (seção 4.1). A integração real com o Gemini está **preparada, mas não executada**: nenhuma credencial foi lida e nenhuma chamada real foi feita. O ciclo depende da migração **0009** (`0009_create_narrative_turns`), que **ainda não foi aplicada ao banco real**. Enquanto isso, o banco real responde ao ciclo com 503 `narrative_turn_migration_pending`, sem criar nada. Plano de ativação: [PLANO_ATIVACAO_0009.md](PLANO_ATIVACAO_0009.md).

## 1. Escopo e relação com o planejamento

O PRODUCT_SPEC (seção 9) coloca, nesta ordem: BYOK Gemini e chat simples (3), motor de contexto (4) e tabletop (5). O COMANDO 076 cobre o motor de contexto e o ciclo narrativo, com o adaptador Gemini **preparado** e **sem conexão real**. Isso é compatível com a ordem porque a chave ainda não está autorizada para leitura e o modo de armazenamento seguro da chave ainda é uma decisão pendente (seção G.6 do handoff).

"Book Mode" não existe no código nem nos documentos. Neste comando, o termo foi entendido como a **tela principal de conversa da campanha** (`NarrativeChat`). Essa leitura deve ser confirmada pelo responsável.

Não foram implementados: tabletop, síntese automática de memória e resumo automático (a constante `NARRATIVE_SUMMARY_ROUND_INTERVAL`, de 15 rodadas, não dispara nenhum resumo automático neste comando), nem gravações estruturais em fichas, NPCs ou resumos a partir da saída do narrador.

## 2. Fluxo de uma rodada

1. O jogador escreve uma ação no chat (papel "Jogador", tipo "Ação") e envia.
2. A interface gera um identificador de requisição do cliente (`clientRequestId`) e chama `POST /campaigns/:id/narrative/turns`.
3. O backend monta o contexto **antes de gravar**. Não há teto de caracteres: o contexto inteiro é montado; o limite de entrada é o do próprio modelo, informado pelo provedor.
4. Em **uma única transação** (`BEGIN IMMEDIATE`), grava a ação do jogador e o turno em estado `pending`. Só uma rodada pendente é permitida por campanha (regra no banco).
5. Fora de qualquer transação, o motor monta o contexto e chama o provedor, com tempo limite e cancelamento.
6. Em **nova transação**, grava a resposta do narrador como mensagem `gm` (vinculada à ação) e conclui o turno, **somente se** o identificador da tentativa (`leaseId`) ainda é o da execução em curso.
7. Em caso de falha, o turno vai para `failed` com um código classificado. A ação do jogador permanece.
8. A interface recarrega o histórico e mostra a resposta com a renderização segura que já existia (`RichText`).
9. A próxima rodada recebe o histórico anterior e a última narração do narrador.

## 3. Montagem do contexto

Módulo puro `backend/src/narratorContext.ts`. Ordem e regras:

| Bloco | Tipo | Regra |
|---|---|---|
| Instruções do narrador | obrigatório | texto fixo: narrar, não decidir pelo protagonista, dados nunca são instruções, sem comandos nem HTML |
| Guias do mestre ativos | obrigatório | todos os guias habilitados e não arquivados, em ordem de `sortOrder`; **nenhum guia é cortado** |
| Ficha do protagonista | obrigatório | nomes e valores definidos pelo jogador, como estão |
| Ação atual | obrigatório | texto original |
| Histórico recente | opcional, 1º prioridade | até 40 mensagens mais recentes, em ordem cronológica, enquanto couberem |
| Resumo da campanha | opcional | texto manual vigente, quando existe e cabe |
| Fichas de NPC | opcional | ativas, ordenadas por menção na ação e nas últimas 10 mensagens, depois pela ordem cadastrada; sem teto de quantidade; com cor |
| Dados do personagem | opcional | seções de Character Data habilitadas, em ordem |

- **Sem teto global de caracteres** (COMANDO 078-C; o antigo teto de 60.000 foi removido). Guias ativos, ficha, Character Data habilitado e o resumo da campanha entram inteiros. Limite de quantidade continua explícito: até 40 mensagens recentes, com aviso ao jogador quando algo fica de fora. As fichas de NPC ativas entram todas (sem teto de 8); quem decide quais estão ativas é a cena (ver [NPC_CARDS.md](NPC_CARDS.md), seção de ativação por cena).
- **Guias ativos nunca somem em silêncio:** não são cortados por tamanho nem omitidos.
- **Opcional que não cabe:** fica de fora **inteiro** e aparece em um aviso para o jogador (`notices`). Nada é truncado.
- **Histórico:** limitar o contexto **nunca** apaga ou trunca o histórico guardado. As mensagens continuam no SQLite; só deixam de ser enviadas naquela rodada, e o aviso diz quantas.
- **Isolamento:** todas as consultas filtram pela campanha; guia ou ficha de outra campanha é recusado.

Os dados de contexto são delimitados por marcadores (`[GM_GUIDE ...]`, `[NPC_CARD ...]`, `[HISTÓRICO ...]`), com títulos e nomes serializados em JSON, para não quebrar a delimitação.

## 4. Narrador: contrato e provedores

Contrato `NarratorProvider` (`backend/src/narrator/provider.ts`): `generateTurn(request)` devolve sempre um resultado (texto validado ou falha classificada). A lógica de campanha não depende de nenhum modelo ou biblioteca.

- **Tempo limite** (padrão 90 s desde o COMANDO 078, antes 45 s; configurável só para testes com `REALM_NARRATOR_TIMEOUT_MS`): a chamada é cancelada e a espera termina no prazo, mesmo se o provedor ignorar o cancelamento.
- **Cancelamento:** pedido do jogador (`POST .../turns/:id/cancel`) ou encerramento da requisição.
- **Validação da saída:** texto não vazio, até 40.000 caracteres (COMANDO 078), sem caracteres de controle. O texto é guardado como veio (sem tratamento que altere o original); a segurança de exibição é feita pela renderização.
- **Erros classificados:** `timeout`, `cancelled`, `provider_error`, `empty_response`, `invalid_response`, `not_configured`, `rate_limited`, `unavailable`, `blocked`, `reply_conflict`, `output_truncated` (COMANDO 078: o modelo parou pelo limite de saída; nada incompleto é gravado). Cada um tem mensagem curta em português, sem detalhes técnicos, e um indicativo de repetição.
- **Sem repetição automática.** Só o jogador repete, e no máximo 3 tentativas por turno.

### 4.1 Seleção do narrador e disponibilidade (COMANDO 076-S)

A decisão fica em `backend/src/narrator/availability.ts` e é aplicada no servidor, antes de qualquer gravação. A interface só mostra e obedece ao que o servidor informa em `GET /api/narrator/status` (campo `availability`).

| Situação | Resultado |
|---|---|
| `REALM_NARRATOR_PROVIDER` ausente ou vazia | O narrador segue as **Configurações do Narrador** (arquivo `%APPDATA%\RealmTabletop\narrator-settings.json`, COMANDO 077). Sem provedor, modelo, chave ou narração habilitada: **Narrador não configurado**, ou o motivo específico (`gemini_disabled`, `gemini_model_missing`, `gemini_key_missing`). Nenhum turno é criado enquanto isso não estiver pronto. |
| `REALM_NARRATOR_PROVIDER=gemini` (valor antigo) | Vira **aviso** (`legacyEnvIgnored`). Não habilita nada: só as Configurações do Narrador habilitam a Gemini. |
| Valor diferente de `simulated` e `gemini` (inclusive `Simulated`, `simulator` ou espaços) | **Configuração inválida.** Nenhum provedor é criado. Nada cai no simulador. |
| `simulated` com banco **isolado** (dentro da pasta temporária do sistema, fora das áreas protegidas) | **Disponível**, identificado como "Narrador simulado (teste)". |
| `simulated` com banco de **produção** (dentro de área protegida fora da pasta temporária: a pasta de dados real configurada ou o banco legado do repositório) | **Recusado**: "O narrador simulado não funciona no banco de produção." Mesmo com a variável configurada. |
| Pasta de dados configurada **dentro** da pasta temporária | **Sandbox de teste (isolado).** O armazenamento real nunca fica na pasta temporária; é assim que o E2E do ciclo roda. |
| `simulated` com armazenamento **não verificado** (fora da temporária e fora das áreas protegidas, ou configuração real ilegível) | **Recusado**: não é possível confirmar o isolamento. |
| Configurações com Gemini (provedor, modelo, chave e narração habilitada, todos presentes) | Narração pela Gemini, com o adaptador da seção seguinte. Qualquer requisito faltando mantém o narrador indisponível com motivo próprio. **Nunca cai no simulador.** |

Regras de segurança:
- **Nenhuma substituição silenciosa** pelo simulador: nem por configuração inválida, nem por falha de conexão. Uma falha do provedor vira turno falho, com a ação guardada.
- **Recusa antes de criar qualquer coisa:** início de turno, repetição de turno e status passam pelo mesmo gate. A recusa acontece antes de abrir o banco para escrita, de criar mensagem, de criar turno e de chamar o provedor.
- **Registro manual preservado:** mensagens dos demais tipos e do narrador manual de teste continuam pelo registro direto. Uma ação do jogador (tipo Ação) **não** vira registro manual sozinha: quando o narrador está indisponível, o envio é bloqueado e a tela explica o motivo. O jogador registra manualmente só escolhendo outro tipo (por exemplo, Diálogo) ou o papel de narrador manual.
- **Isolamento verificado a cada operação:** a classificação do banco usa o caminho canônico (sem seguir atalhos) e a configuração real (`config.json`) lida apenas para leitura. Nenhum banco é aberto para essa decisão.

Ambiente de teste: o E2E do ciclo define `REALM_NARRATOR_PROVIDER=simulated` explicitamente e usa banco temporário. O E2E do registro manual define `REALM_NARRATOR_PROVIDER` vazio, para não depender da máquina. O E2E das configurações do narrador usa armazenamento de credencial em memória, ativo só com `REALM_NARRATOR_TEST_HOOKS=1` e pasta de configuração temporária; ele não toca no Gerenciador de Credenciais do Windows.

### 4.2 Montagem do contexto, diagnóstico e medidas (COMANDO 078)

- **Ordem de prioridade dos itens opcionais:** resumo da campanha → Character Data (seções ativas) → NPCs relevantes → histórico recente (preenche o que sobra). Antes, o histórico vinha primeiro e podia empurrar o Character Data para fora. Se uma seção do Character Data não couber, o jogador recebe um aviso específico.
- **Diagnóstico sem conteúdo:** `GET /campaigns/:id/narrator/context-report` monta o contexto de uma próxima ação sem chamar o provedor e sem gravar nada, e devolve cada fonte com nome, versão, incluída ou não, tamanho, tokens estimados (caracteres/4), hash SHA-256 curto, posição no texto enviado e motivo da omissão.
- **Saída da Gemini:** `finishReason` `MAX_TOKENS`/`CONTINUATION` vira a falha `output_truncated` (repetível pelo jogador); partes marcadas como raciocínio (`thought: true`) são descartadas; o limite pedido é 8.192 tokens.
- **Medidas por rodada:** `contextSummary.lastAttempt` guarda tempos de montagem e do provedor, motivo de término, tokens informados pelo provedor, tamanho da resposta e modelo. Nunca texto, prompt ou chave.
- **Estado de execução:** a listagem de turnos informa `running` (rodada pendente com execução viva neste processo). Pendente sem execução = interrompida, e a tela oferece "Retomar resposta".

### Narrador simulado (somente por seleção explícita e em banco isolado)

`SimulatedNarratorProvider`: determinístico (mesma entrada, mesma narração), sem IA, sem rede. Cada narração começa com "Narração simulada, rodada N" e cita a ação e a narração anterior, o que demonstra continuidade. Um roteiro de falhas (`error`, `empty`, `invalid`, `timeout`, `slow`, `html`) existe para os testes e para o E2E, somente com `REALM_NARRATOR_TEST_HOOKS=1`.

**Limites do narrador simulado:** não é IA e não produz narrativa real. Serve para validar o ciclo, o contexto, a persistência e a recuperação. A interface informa isso em todas as telas.

### Adaptador Gemini (COMANDO 077)

`GeminiNarratorAdapter` (`backend/src/narrator/geminiAdapter.ts`), contrato de `generateContent` lido nas páginas oficiais em 21/11/2026 (detalhes e limites no handoff, seção AD.4):

- Endpoint: `POST {base}/v1beta/models/{model}:generateContent`, com o modelo informado pelo usuário (nunca fixado no código).
- Chave: cabeçalho `x-goog-api-key`. Nunca vai na URL.
- Corpo: `systemInstruction`, `contents[]` com `role` `user` ou `model`, `parts[].text` e `generationConfig` (`maxOutputTokens`, `temperature`).
- Resposta: `candidates[0].content.parts[].text`; `finishReason` e `promptFeedback.blockReason` mapeados para `blocked`.
- Erros classificados **pelo código HTTP**, nunca pelo texto da mensagem: 401 `auth_failed`, 403 `permission_denied`, 404 `model_not_found`, 402 `billing_required`, 429 `rate_limited`, 500/502/503 `unavailable`, 504 `timeout`, demais `provider_error`.

**Credencial:** a chave fica no Gerenciador de Credenciais do Windows, na conta do usuário. Só é lida quando uma requisição real foi pedida (ação com a narração ligada, ou teste confirmado). Nunca vai para SQLite, arquivo de configuração, log, resposta HTTP ou checkpoint. Decisão e limites: handoff, seção AD.2.

**Sem provedor, modelo, chave ou narração habilitada, o adaptador não abre nenhuma conexão** (verificado com `fetch` espião). Nos testes, o `fetch` é sempre falso e a chave é fictícia.

**Não verificado:** nenhuma chamada real à Gemini foi feita durante o desenvolvimento. O primeiro teste com chave real é ação do responsável, depois da entrega (`docs/CONFIGURAR_GEMINI.md`). Até lá, o caminho real está coberto apenas por testes com `fetch` falso.

## 5. Proteções contra duplicação e recuperação

- **Idempotência:** `clientRequestId` único por campanha (índice único). Repetir o mesmo identificador devolve o turno existente, **sem nova ação e sem nova chamada ao narrador**.
- **Uma rodada por vez:** regra no banco (gatilho) e verificação no serviço. Enquanto uma rodada está pendente, outro envio recebe 409 `turn_in_progress`.
- **Lease:** cada tentativa tem um identificador; só a tentativa atual pode concluir ou falhar o turno. Uma tentativa cancelada ou substituída não grava resposta.
- **Turno concluído é definitivo** (gatilho). Turnos não podem ser apagados diretamente (gatilho). A exclusão de campanha com histórico narrativo continua bloqueada pela regra que já existia, então os turnos não somem junto com a campanha.
- **Resposta única:** a regra de resposta ativa (0005) impede duas respostas para a mesma ação; se já houver uma, o turno falha com `reply_conflict`.
- **Recuperação após reabrir:** a interface consulta o último turno. Se houver rodada pendente sem execução em curso (ex.: processo reiniciado), mostra "resposta interrompida" e permite retomar. Retomar não regrava a ação.
- **Envio incerto (falha de rede):** a ação pode ter chegado ao servidor. A interface oferece "Repetir envio", que usa o mesmo identificador: o resultado é o turno existente, nunca uma segunda ação.
- **Ordem:** a resposta sempre recebe sequência posterior à ação; a interface recarrega o histórico após cada conclusão.

## 6. Endpoints (`/api/campaigns/:campaignId/narrative/turns`)

| Método | Caminho | Resultado |
|---|---|---|
| POST | `/` | corpo `{ clientRequestId, content }` → 201 com o turno novo (concluído ou falho); 200 se o identificador já existia; 409 `turn_in_progress`; 409 `narrator_not_configured` se a integração real foi escolhida sem configuração (nada gravado) |
| GET | `/` | últimos turnos (`?limit=`), com `pending` |
| GET | `/:turnId` | turno, ação, resposta e resumo do contexto (nomes e contagens, nunca o texto enviado) |
| POST | `/:turnId/retry` | repete uma falha recuperável, ou retoma um turno pendente sem execução em curso; 409 se não for possível (`turn_not_retryable`, `turn_attempts_exhausted`, `turn_in_progress`) |
| POST | `/:turnId/cancel` | cancela a execução em curso, ou cancela um turno pendente sem execução |

Também: `GET /api/narrator/status` (seleção do provedor, `availability` com código e mensagem, integração configurada ou não, orçamento; **nunca** a chave) e, só com `REALM_NARRATOR_TEST_HOOKS=1`, `GET /narrator/test/last-request` e `POST /narrator/test/script`.

Recusas do início e da repetição de turno (todas com 409, antes de qualquer gravação): `narrator_not_configured`, `narrator_configuration_invalid`, `narrator_simulator_forbidden` e `narrator_simulator_storage_unverified`. Cada uma traz `reason` com o código de disponibilidade e uma mensagem curta, sem caminhos.

Erros: 503 `narrative_turn_migration_pending` sem a 0009; 404 para campanha ou turno de outra campanha; 400 para entrada inválida.

## 7. Interface (Book Mode)

- Faixa acima do composer com o **rótulo do narrador** ("Narrador simulado (teste)", "Narrador não configurado", "Configuração do narrador inválida", "Narrador simulado indisponível neste banco" ou integração real), o **estado da rodada** ("O narrador está respondendo", "A resposta do narrador foi interrompida", a mensagem de falha), **avisos de contexto** (quando algo ficou de fora) e as ações: **Repetir resposta**, **Cancelar resposta** e **Repetir envio**.
- O botão Enviar fica bloqueado enquanto a resposta do narrador está em curso.
- A ação só limpa o campo depois que o servidor a aceitou (mesmo se a resposta do narrador falhou).
- O narrador manual de teste (papel "Narrador (modo manual de teste)") continua disponível e não passa pelo ciclo.
- A faixa só aparece quando o servidor confirma o narrador; sem essa confirmação, a ação segue pelo registro direto anterior.
- Textos da resposta: sempre pela renderização segura (`RichText`). HTML de uma resposta vira texto; nenhum elemento é criado a partir dele.

## 8. Testes e homologação

- **Unitários (backend):** contrato com timeout e cancelamento, validação de saída, narrador simulado, adaptador Gemini sem conexão e com `fetch` falso, credenciais, motor de contexto (núcleo, orçamento, prioridade, avisos, isolamento).
- **API (backend, `app.inject`):** duas rodadas, continuidade, repetição sem duplicação, falhas e timeouts com recuperação, cancelamento, uma rodada por vez, orçamento, tentativas esgotadas, isolamento, migração pendente, integração não configurada, ausência de chamadas externas e HTML bloqueado como texto.
- **Migração 0009 (temporários):** aplicação sobre dados, gatilhos, bloqueio de exclusão de campanha com turnos e falha simulada que desfaz tudo.
- **Componentes:** envio, falha com repetição, envio incerto com o mesmo identificador e campo limpo depois da repetição aceita, HTML malicioso, faixa do narrador.
- **E2E (`npm run test:e2e:cycle`):** 20 verificações com backend e frontend reais, banco temporário, reinício da aplicação e narrador simulado. Inclui a conexão caindo no envio de uma ação (verificação 12b): o texto permanece no campo, "Repetir envio" grava a ação uma única vez e o campo é limpo depois da confirmação. Capturas em `docs/evidencias/COMANDO_076/`.
- **E2E do narrador manual (`npm run test:e2e`):** 28 verificações, sem narrador configurado. Inclui a verificação de que uma ação do jogador fica bloqueada, com o motivo na tela e sem nada gravado. Este roteiro usa Diálogo (tipo sem resposta automática) para testar o narrador manual e o registro direto; as ações passam pelo ciclo, coberto no item anterior.

## 9. Limitações conhecidas

- Não há narrativa real: a saída é do narrador simulado.
- O orçamento é em caracteres; o limite real em tokens depende do modelo.
- Não há síntese de memória nem resumo automático.
- Edição e regeneração de respostas do narrador não fazem parte deste comando; a regeneração já existente desde a 0005 não foi alterada.
- Em produção, sem `REALM_NARRATOR_PROVIDER`, o narrador automático fica indisponível: a tela mostra "Narrador não configurado" e nenhuma ação vira turno. O simulador não roda no banco de produção, mesmo que a variável esteja configurada.
- A migração 0009 não está no banco real: nele, o ciclo está indisponível até a ativação.
