# Marcação narrativa do Realm Tabletop

Esta é a referência da marcação aceita no texto narrativo (mensagens do chat e Campaign Summary).
Ela vale para quem escreve à mão e para o HTML que a IA (Gemini) produzir no futuro, que é tratado como
**conteúdo não confiável**. O que não for permitido não quebra a narrativa: o texto continua visível.

> Implementação: `frontend/src/utils/richText.ts` (regras) e `frontend/src/components/RichText.tsx` (exibição).
> Estilos dos componentes: `frontend/src/App.css`, bloco `.rich-text`.

## 1. Regras gerais

- **O texto original é guardado exatamente como foi enviado** (tabulações, espaços, quebras de linha e
  marcações). A renderização só muda a exibição. Nada é substituído por HTML gerado.
- **Markdown dentro de blocos HTML** (`<div>`, `<details>`, etc.) precisa de **uma linha em branco** logo
  depois da abertura e antes do fechamento. Sem a linha em branco, o conteúdo é tratado como HTML bruto
  e o Markdown não se aplica.
- **Quebras de linha simples** continuam visíveis como quebra de linha.
- **Linhas com 4 espaços** no início viram bloco de código (regra do Markdown).
- **Entidades** como `&amp;` são interpretadas (`&` aparece como `&`).

## 2. Markdown suportado

| Recurso | Sintaxe |
|---|---|
| Títulos (6 tamanhos) | `#` a `######` |
| Negrito, itálico | `**negrito**`, `*itálico*` |
| Listas | `- item` ou `1. item` |
| Citação | `> texto` |
| Código | `` `código` `` e blocos com três crases |
| Links | `[texto](https://exemplo.invalido)` (só http, https e mailto) |
| Tabelas | `\| Nome \| Papel \|` com linha `\| --- \| --- \|` |
| Divisória | `---` numa linha sozinha |

## 3. HTML permitido

**Tags:** `p`, `br`, `hr`, `div`, `span`, `h1` a `h6`, `strong`, `b`, `em`, `i`, `u`, `s`, `del`, `ins`,
`mark`, `small`, `sub`, `sup`, `code`, `pre`, `blockquote`, `ul`, `ol`, `li`, `a`, `details`, `summary`,
`table`, `thead`, `tbody`, `tr`, `th`, `td`.

**Atributos:**

| Atributo | Onde | Aceita |
|---|---|---|
| `style` | qualquer tag | só as propriedades da seção 4 |
| `align` | `p`, `div`, `h1`–`h6`, `td`, `th` | `left`, `center`, `right`, `justify` |
| `href` | `a` | `http://`, `https://`, `mailto:` (outros destinos são removidos) |
| `title` | qualquer tag | texto simples |
| `colspan`, `rowspan` | `td`, `th` | número de 1 a 99 |
| `open` | `details` | presença (abre já expandido) |
| `data-rt` | `div` e `details` | nome de componente da seção 5 |

Links externos abrem em nova aba com `rel="noopener noreferrer"`.

## 4. Estilo em linha

Só estas propriedades são mantidas. Cada uma é validada pelo valor. Qualquer outra declaração é removida.

| Propriedade | Valores aceitos |
|---|---|
| `color` | cor hexadecimal: `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa` |
| `background-color` | cor hexadecimal (mesmo formato) |
| `font-size` | de `10px` a `28px`, ou de `0.7em` a `2em` (também `rem`) |
| `text-align` | `left`, `center`, `right`, `justify` |

Exemplo (fala colorida, como em um diálogo de NPC):

```html
<span style="color:#F8DD5C"><b>"Diálogo do NPC"</b></span>
```

Não aceitos: `url(...)`, `position`, `width`, `z-index`, `cursor`, `animation`, `expression(...)` e qualquer
nome de cor que não seja hexadecimal.

## 5. Componentes narrativos (opcionais)

Use `data-rt` com o nome do componente. O renderizador transforma isso em uma classe interna e um
visual próprio. **Nenhum CSS vem do texto.** Os componentes são opcionais: nenhum GM Guide é obrigado a usá-los.

| `data-rt` | Tag | Uso | Visual |
|---|---|---|---|
| `hud` | `div` | Barra de status (vida, ouro, local) | faixa com borda, em maiúsculas, monoespaçada |
| `world` | `div` | Estado do mundo (clima, marés, facções) | cartão em grade, rótulo "Estado do mundo" |
| `phone` | `div` | Mensagem de celular | bolha escura, rótulo "Mensagem de celular" |
| `system` | `div` | Registro de sistema (rolagens, eventos) | bloco monoespaçado com borda verde, rótulo "Registro de sistema" |
| `document` | `div` | Carta ou documento | folha de papel, fonte serifada, rótulo "Documento" |
| `tracker` | `details` | Rastreador expansível (NPC, trama) | recolhido por padrão; o resumo expande e recolhe |

Exemplos (lembre das linhas em branco):

```html
<div data-rt="hud">

**Vida** 18/20 · **Ouro** 42 · **Local** Torre Norte

</div>
```

```html
<details data-rt="tracker">
<summary>Trama: o selo da torre</summary>

O selo foi quebrado na noite de chuva.

</details>
```

Um nome desconhecido, ou um componente numa tag que não é a dele (por exemplo `data-rt="hud"` num `p`),
é ignorado: o conteúdo continua como texto comum.

## 6. Bloqueado

- JavaScript e qualquer atributo `on*` (por exemplo `onclick`, `onerror`).
- `<script>` (com o conteúdo), `<style>`, `<template>`, `<noscript>`, `<svg>`, `<math>`.
- `<iframe>`, `<object>`, `<embed>`, `<form>`, `<input>`, `<button>`, `<base>`, `<meta>`, `<link>`.
- Imagens (`<img>`) e qualquer carregamento automático de recurso externo.
- Identificadores (`id`, `name`) e classes vindos do texto (podem interferir na interface).
- Links `javascript:`, `data:` e relativos ao aplicativo.
- Estilo fora da seção 4.

Quando algo é bloqueado, o texto que estiver dentro continua visível, quando ele é conteúdo (por exemplo,
o texto de um `<iframe>` vira texto comum).

## 7. Como um GM Guide ou o Gemini pode pedir um formato

O modelo deve escrever apenas a marcação das seções 2 a 5. Não deve gerar CSS, `<script>`, imagens ou
atributos fora da lista. Exemplo de pedido de formato que o Gemini pode produzir:

```text
Mostre o estado da torre em um painel de estado do mundo, com a fala do guarda em verde.
```

Resposta esperada (já válida):

```html
<div data-rt="world">

**Clima:** chuva forte

**Torre:** portão fechado

</div>

<span style="color:#6FCF7A"><b>"Ninguém passa sem o selo."</b></span>
```

Qualquer coisa fora dessa marcação é descartada ou exibida como texto, sem quebrar a tela.

## 8. Verificação

- Testes unitários: `frontend/tests/unit/richText.test.ts` e `frontend/tests/unit/richTextSecurity.test.ts`
  (matriz de bloqueios, validação de estilo, componentes, preservação do texto).
- Testes de componente: `frontend/tests/component/richText.test.tsx` e `richTextComponents.test.tsx`.
- E2E (Microsoft Edge, banco temporário): `frontend/e2e/narrative.e2e.mjs`, cenário "homologação 072-F"
  (cores computadas, expandir e recolher, bloqueios, preservação e desempenho com 1.000.000 de caracteres).
