# Configurar a Gemini pela interface do Realm Tabletop

Este guia descreve como conectar a sua chave da API Gemini e testar a conexão **somente pela interface**. Você não precisa editar código, variáveis de ambiente nem arquivos.

Status: a tela de configuração está implementada (COMANDO 077). **Nenhum teste real foi feito durante o desenvolvimento.** O primeiro teste de conexão é uma ação sua, quando você decidir fazê-lo.

## Antes de começar

- Windows, com o Realm Tabletop em execução (o servidor local precisa estar ativo).
- Uma chave de API da Gemini, criada na conta da Google AI Studio (https://aistudio.google.com).
- O identificador exato de um modelo disponível na sua conta. O aplicativo **não escolhe modelo nem chave por você**. A lista de modelos está na documentação da Google AI Studio, também acessível pelo link dentro da tela.

## Passo a passo

1. Na barra lateral, na seção **Configurações**, clique em **Provedor de IA**. A janela **Configurações do Narrador** abre.
2. Em **Provedor**, escolha **Google Gemini**.
3. Em **Modelo**, depois de conectar a chave (passo 4), clique em **Carregar modelos disponíveis** e confirme: o aplicativo faz uma requisição de listagem com a sua chave (sem gerar texto) e mostra só os modelos que geram texto, com filtro por nome ou geração. Clique no modelo desejado e em **Salvar modelo**. Escolher na lista não salva sozinho; se a lista falhar, o modelo salvo não muda. Também é possível digitar o identificador exato (entrada manual avançada). Salvar o modelo não faz nenhuma chamada ao provedor.
4. Em **Chave da API**, cole a chave no campo **Colar uma chave nova** e clique em **Salvar chave**.
   - O campo é limpo logo depois. A chave **não volta a aparecer** em lugar nenhum da tela.
   - A chave fica guardada no **Gerenciador de Credenciais do Windows**, na sua conta de usuário.
   - Para trocar uma chave que o aplicativo já guardou, marque **Confirmo a substituição da chave guardada pelo aplicativo** antes de salvar.
5. *(Opcional)* Se você já tem uma credencial do Windows com o nome **RealmTabletop/GeminiAPI**, clique em **Usar a credencial Windows existente** e confirme no painel que aparece. O aplicativo só registra que vai usá-la. O valor não é exibido nem copiado.
6. **Teste de conexão** (recomendado, uma vez): clique em **Testar conexão**. Um painel mostra o aviso de que o teste faz uma requisição real, pode consumir cota ou gerar custo, e é feito uma única vez, sem nova tentativa automática. Só então clique em **Confirmar teste**. O resultado aparece logo abaixo: "Conexão funcionando" ou o motivo da falha.
7. Para narrar as suas ações com a Gemini, marque **Usar a Gemini para narrar as ações do jogador**. Marcar **não inicia nenhuma narração**: só as próximas ações enviadas pelo chat usarão a Gemini. Para parar, desmarque a mesma opção.
8. Feche a janela com **Escape** ou com o botão **×**.

## Estados que você verá

| Estado | Significado |
|---|---|
| Não configurado | Falta escolher o provedor, o modelo ou conectar uma chave. |
| Chave não verificada | Modelo e chave estão salvos, mas o teste de conexão ainda não foi feito. |
| Pronto | O último teste de conexão foi bem-sucedido. |
| Erro no último teste | O último teste falhou. A mensagem explica o motivo. |
| Indisponível neste sistema | O Gerenciador de Credenciais do Windows não está disponível. |
| Configuração inválida | O arquivo de preferências do narrador está corrompido. A narração automática fica desligada. |

## Mensagens comuns e o que fazer

| Mensagem | O que fazer |
|---|---|
| Narrador não configurado | Siga os passos 1 a 4. |
| A narração pela Gemini está desabilitada | Siga o passo 7. |
| Conecte uma chave da Gemini | Siga o passo 4. |
| A chave foi recusada pelo provedor | Confira a chave na Google AI Studio e troque-a (passo 4, com substituição). |
| A chave não tem permissão para este modelo, ou o projeto está restrito | Confira se o modelo está liberado para a sua conta. |
| O modelo não foi encontrado para esta chave | Escolha outro identificador (passo 3). |
| Limite de requisições ou cota atingido | Aguarde ou verifique a cota no provedor. Nada é repetido automaticamente. |
| A conta do provedor precisa de créditos ou de faturamento ativo | Ative o faturamento na conta do provedor. |
| A resposta do modelo foi interrompida pelo limite de saída | O modelo parou antes de terminar (motivo `MAX_TOKENS`). Nada incompleto foi gravado. Use **Repetir resposta**; se acontecer sempre, avise: o limite de saída pode precisar de ajuste. |
| Não foi possível conectar ao provedor | Verifique a conexão com a internet e repita o teste manualmente. |
| A chave do narrador não pôde ser lida no Gerenciador de Credenciais | Verifique a credencial em **Painel de Controle > Contas de Usuário > Gerenciador de Credenciais**, ou conecte a chave novamente (passo 4). |

## Garantias (o que o aplicativo faz e o que não faz)

- A chave **não** é gravada em arquivo de configuração, banco de dados, navegador (localStorage), log ou checkpoint.
- A chave **não** aparece em nenhuma resposta da interface nem do servidor.
- A chave só é lida quando você envia uma ação com a narração pela Gemini ligada, ou quando confirma o teste de conexão.
- Abrir o aplicativo **não** acessa a chave e **não** faz chamadas ao provedor.
- Nenhuma falha da Gemini ativa o simulador. Uma ação com falha fica guardada, e você decide se repete.
- Um teste de conexão faz **uma** chamada por confirmação, sem retentativa automática.
