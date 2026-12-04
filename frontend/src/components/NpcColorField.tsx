import { useId, useState } from 'react'
import { normalizeHexColor, NPC_COLOR_PALETTE, NPC_TEXT_BACKGROUND, contrastRatio, formatContrast, isReadableOnText } from '../utils/npcColor'
import { RichText } from './RichText'

interface NpcColorFieldProps {
  // Cor atual (#RRGGBB, já validada pelo rascunho).
  value: string
  // Nome da ficha: só aparece como texto comum na prévia (nunca dentro do HTML da narrativa).
  name: string
  disabled?: boolean
  onChange: (color: string) => void
}

// Seleção de cor: seletor nativo, entrada manual em hexadecimal e paleta de sugestão. Mostra a prévia real pelo renderizador
// seguro da narrativa e avisa quando a cor fica difícil de ler sobre o fundo escuro.
export function NpcColorField({ value, name, disabled = false, onChange }: NpcColorFieldProps) {
  const baseId = useId()
  // Texto digitado que ainda não é uma cor válida. Quando null, o campo mostra a cor atual.
  const [typed, setTyped] = useState<string | null>(null)
  const shown = typed ?? value
  const invalid = typed !== null && normalizeHexColor(typed) === null
  const ratio = contrastRatio(value, NPC_TEXT_BACKGROUND)
  const readable = isReadableOnText(value)

  function handleText(text: string) {
    setTyped(text)
    const hex = normalizeHexColor(text)
    if (hex !== null) {
      setTyped(null)
      onChange(hex)
    }
  }

  return (
    <div className="npc-color">
      <div className="npc-color-controls">
        <label className="npc-color-picker">
          <span className="sr-only">Escolher cor visualmente</span>
          <input
            type="color"
            value={value.toLowerCase()}
            disabled={disabled}
            onChange={(event) => {
              setTyped(null)
              onChange(event.target.value.toUpperCase())
            }}
          />
        </label>
        <div className="npc-color-text">
          <label htmlFor={`${baseId}-hex`}>Cor em hexadecimal</label>
          <input
            id={`${baseId}-hex`}
            type="text"
            value={shown}
            disabled={disabled}
            spellCheck={false}
            autoComplete="off"
            maxLength={9}
            aria-invalid={invalid}
            aria-describedby={`${baseId}-help`}
            onChange={(event) => handleText(event.target.value)}
          />
        </div>
      </div>

      <div className="npc-palette" role="group" aria-label="Cores sugeridas">
        {NPC_COLOR_PALETTE.map((hex) => (
          <button
            key={hex}
            type="button"
            className="npc-swatch"
            style={{ background: hex }}
            aria-label={`Usar a cor ${hex}`}
            aria-pressed={value === hex}
            title={hex}
            disabled={disabled}
            onClick={() => {
              setTyped(null)
              onChange(hex)
            }}
          />
        ))}
      </div>

      <p id={`${baseId}-help`} className={invalid ? 'field-error' : 'npc-color-help'} role={invalid ? 'alert' : undefined}>
        {invalid
          ? 'Use o formato #RRGGBB ou #RGB, com letras de A a F e números. A cor atual continua salva até que a nova seja válida.'
          : `Contraste sobre o fundo da janela: ${formatContrast(ratio)}.`}
      </p>
      {!invalid && !readable && (
        <p className="npc-contrast-warning" role="status">
          Contraste baixo: a fala pode ficar difícil de ler. Escolha uma cor mais clara.
        </p>
      )}

      <NpcColorPreview color={value} name={name} />
    </div>
  )
}

// Prévia real: a fala usa o mesmo renderizador seguro da narrativa. O texto de exemplo é fixo; o nome aparece como texto comum.
// Garantia de legibilidade: se a cor não é legível sobre o fundo, a fala usa o texto padrão do tema e a prévia explica o motivo.
export function NpcColorPreview({ color, name }: { color: string; name: string }) {
  const readable = isReadableOnText(color)
  const sample = '"Esta é a cor da fala deste NPC."'
  return (
    <section className="npc-preview" aria-label="Prévia da cor na narração">
      <span className="npc-preview-label">Prévia na narração</span>
      <div className="npc-preview-line">
        <span className="npc-preview-name" style={{ borderLeftColor: color }}>
          {name.trim().length > 0 ? name : 'Sem nome'}
        </span>
        <RichText
          source={readable ? `<span style="color:${color}"><b>${sample}</b></span>` : `<b>${sample}</b>`}
          className="npc-preview-text"
        />
      </div>
      {!readable && <span className="npc-preview-note">Esta cor não é legível sobre o fundo: a fala aparece no texto padrão.</span>}
    </section>
  )
}
