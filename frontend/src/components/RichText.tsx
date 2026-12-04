import { useMemo } from 'react'
import { renderRichText } from '../utils/richText'
import { renderNarrationHtml } from '../utils/speakerColors'

interface RichTextProps {
  // Texto original (Markdown e HTML permitido). Nunca é alterado: só a exibição é renderizada.
  source: string
  className?: string
  // Falas coloridas (COMANDO 079): só para narração do narrador. Parágrafos **Nome:** ganham cor.
  speakers?: boolean
  // Cor de cada NPC (nome normalizado -> hex), vinda das fichas. Sem entrada, a fala usa a paleta de reserva.
  speakerColors?: ReadonlyMap<string, string>
}

// Exibe texto narrativo renderizado de forma segura (ver utils/richText.ts).
export function RichText({ source, className, speakers = false, speakerColors }: RichTextProps) {
  const html = useMemo(
    () => (speakers ? renderNarrationHtml(source, renderRichText, speakerColors) : renderRichText(source)),
    [source, speakers, speakerColors],
  )
  const classes = className ? `rich-text ${className}` : 'rich-text'
  return <div className={classes} dangerouslySetInnerHTML={{ __html: html }} />
}
