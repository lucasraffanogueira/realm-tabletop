# Realm Tabletop

Plataforma local de RPG de mesa com narrador por IA (Gemini ou outro serviço): chat de narrativa, fichas, NPC Cards, guias do mestre,
memória da campanha, dados e um Tabletop com mapas, tokens e cenários.

Backend em Fastify e SQLite (`node:sqlite`); frontend em React e Vite. Tudo roda na sua máquina.

## Requisitos

- Windows (as chaves ficam no Gerenciador de Credenciais do Windows)
- Node.js 24 ou mais novo (testado com o 26)
- Uma chave de API, se quiser o narrador por IA: Gemini, ou um serviço no formato OpenAI (ou um servidor local)
- As imagens usam somente a Gemini

## Instalar

```powershell
cd backend
npm install
npm run db:init
```

```powershell
cd frontend
npm install
```

`db:init` cria um banco vazio em `backend/data`. Ele recusa quando o banco já existe.

## Rodar

Na raiz do projeto:

```powershell
.\iniciar-plataforma.ps1
```

Abre o backend em `http://127.0.0.1:3001` e o app em `http://localhost:5173`.

## Ligar o narrador

A chave é cadastrada pela própria tela, em **Configurações → Provedor de IA**. Veja
[docs/CONFIGURAR_GEMINI.md](docs/CONFIGURAR_GEMINI.md) ou
[docs/CONFIGURAR_OUTROS_SERVICOS.md](docs/CONFIGURAR_OUTROS_SERVICOS.md). Nunca coloque chave em arquivo do projeto.

Cada rodada pode fazer várias chamadas à API (narração, memória, cena). Campanhas grandes consomem muitos tokens:
acompanhe o faturamento na conta do serviço.

## Testar

```powershell
cd backend
npm run typecheck
npm test
```

```powershell
cd frontend
npm test
npm run test:component
npm run build
```

Os testes usam bancos temporários. Os testes ponta a ponta ficam em `frontend/e2e` e precisam do Microsoft Edge.

## Atualizar o banco

Depois de baixar uma versão com migrações novas, faça uma cópia do banco e rode, em `backend`:

```powershell
npm run db:migrate
```

## Documentação

- [Especificação do produto](docs/PRODUCT_SPEC.md)
- [Ciclo narrativo](docs/NARRATIVE_CYCLE.md)
- [Marcação da narrativa](docs/NARRATIVE_MARKUP.md)
- [NPC Cards](docs/NPC_CARDS.md)
- [Guias do mestre](docs/GM_GUIDES.md)
- [Ficha de personagem](docs/CHARACTER_SHEET.md)
- [Roteiro](docs/ROADMAP.md)

## Contribuir

Crie um branch, faça a mudança com testes e abra um pull request. Não envie bancos de dados, chaves, imagens de
campanhas nem outros dados pessoais.
