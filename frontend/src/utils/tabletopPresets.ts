// Nomes dos mapas prontos (só rótulos). O desenho e as regras de cada mapa vêm do servidor.
export const PRESET_IDS = ['campo', 'masmorra', 'vazio'] as const
export type PresetId = (typeof PRESET_IDS)[number]

export const PRESET_LABEL: Record<PresetId, string> = {
  campo: 'Campo aberto',
  masmorra: 'Masmorra',
  vazio: 'Grade vazia',
}

export function isPresetId(value: string): value is PresetId {
  return (PRESET_IDS as readonly string[]).includes(value)
}
