export interface NotesTab {
  id: string
  label: string
  title: string
  description: string
}

// Textos explicativos apenas. Nenhum conteúdo de personagem ou campanha é definido aqui.
export const NOTES_TABS: NotesTab[] = [
  {
    id: 'sheet',
    label: 'Character Sheet',
    title: 'Ficha do protagonista',
    description: 'Ficha personalizada do protagonista: você cria as seções e os campos, com os nomes e tipos que quiser.',
  },
  {
    id: 'data',
    label: 'Character Data',
    title: 'Dados do personagem',
    description: 'Seções e pastas com detalhes do protagonista, organizadas pelo jogador e separadas da ficha principal.',
  },
  {
    id: 'summary',
    label: 'Campaign Summary',
    title: 'Resumo da campanha',
    description: 'Resumo da campanha que evolui com o jogo, sem alterar os fatos já fixados como canônicos.',
  },
  {
    id: 'guides',
    label: 'GM Guides',
    title: 'Guias do mestre',
    description: 'Orientações de narração fornecidas pelo usuário, com controle para ativar ou desativar cada guia.',
  },
  {
    id: 'npcs',
    label: 'NPC Cards',
    title: 'Fichas de NPC',
    description: 'Personagens não jogáveis da campanha, com descrição, papel na história, aparência, personalidade, relações e uma cor para identificá-los na narração.',
  },
  {
    id: 'snapshots',
    label: 'Snapshots',
    title: 'Instantâneos',
    description: 'Cópias salvas do estado da campanha em um momento escolhido, para consulta posterior.',
  },
]