# Usar outro serviço de IA no narrador

Além da Gemini, o narrador aceita serviços que falam o **formato OpenAI** (`/chat/completions`): OpenAI, DeepSeek,
OpenRouter, Groq, Mistral, Qwen, Ollama, LM Studio e outros endereços compatíveis. O mesmo serviço e modelo fazem a
narração e as tarefas automáticas (memória, cenas, resumo e assistentes).

A Claude (Anthropic) ainda não tem conector próprio. As **imagens continuam usando só a Gemini**.

## Como ligar

1. Abra **Configurações → Provedor de IA** e escolha **Outro serviço**.
2. Escolha o serviço. O endereço sugerido pode ser trocado (por exemplo, para outra região).
3. Cole a chave daquele serviço e salve.
4. Carregue a lista de modelos ou digite o identificador exato, e salve o modelo.
5. Marque **Usar este serviço para narrar as ações do jogador**.
6. Se quiser, use **Testar conexão** (uma requisição real, só depois da confirmação).

Trocar de provedor, de serviço ou de endereço **desliga a narração** até você marcar de novo.

## Chaves

- Ficam no Gerenciador de Credenciais do Windows do seu computador, nunca em arquivo do projeto ou no banco.
- Cada chave vale **para um endereço**. Ela nunca é enviada a outro, e redirecionamentos são recusados.
- Endereços precisam ser `https`. `http` só vale para servidor no próprio computador (`localhost`), que dispensa chave.

## O que esperar

- **Custo e privacidade:** as regras, os guias, o histórico e as fichas da campanha vão para o serviço escolhido, a cada
  rodada. Confira o preço por token e a política de dados dele.
- **Contexto:** campanhas grandes precisam de modelo com contexto grande. Se o texto não couber, a rodada falha com
  aviso. Planos com limite baixo de tokens por minuto podem recusar pelo mesmo motivo.
- **Servidor local:** no Ollama, aumente o contexto (`OLLAMA_CONTEXT_LENGTH`). O padrão costuma ser pequeno e o excesso
  é cortado sem aviso. Modelos locais lentos podem passar do limite de 90 segundos por rodada.
- **Parâmetros:** o aplicativo não envia temperatura nem nível de raciocínio; vale o padrão do modelo. A saída é
  limitada a 8192 tokens por resposta.
- **Qualidade:** o conector foi testado só com respostas simuladas. Modelos diferentes seguem as instruções de formas
  diferentes; teste numa campanha de ensaio antes da campanha principal.

## Detalhe técnico

A coluna `narrative_turns.providerKind` só aceita `simulated` e `gemini` e serve para separar o simulador da integração
real. Rodadas de outros serviços são gravadas como `gemini` nessa coluna; o serviço que respondeu fica em
`providerLabel`.
