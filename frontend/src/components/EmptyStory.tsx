interface EmptyStoryProps {
  name: string
  description: string | null
}

// Estado de uma campanha recém-criada: sem narrativa, sem NPCs e sem personagens inventados.
export function EmptyStory({ name, description }: EmptyStoryProps) {
  return (
    <section className="log" aria-label="Histórico narrativo">
      <div className="placeholder">
        <span className="placeholder-mark" aria-hidden="true" />
        <h3>A história ainda não começou</h3>
        <p>
          {name} está pronta, mas nenhuma narrativa foi criada. O histórico aparecerá aqui quando a primeira ação
          for enviada.
        </p>
        {description && <p className="story-description">{description}</p>}
        <span className="badge">Campanha vazia</span>
      </div>
    </section>
  )
}