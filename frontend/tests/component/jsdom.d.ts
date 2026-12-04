// Tipos mínimos do jsdom usados pelo setupDom.ts. O pacote não traz declarações de tipos e não se adiciona
// uma dependência só para isso: a declaração cobre apenas o uso real (construtor e a propriedade window).
declare module 'jsdom' {
  export class JSDOM {
    constructor(html?: string, options?: { url?: string; pretendToBeVisual?: boolean })
    readonly window: object
  }
}