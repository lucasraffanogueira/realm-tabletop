// Ambiente DOM mínimo (jsdom) para os testes de componentes. Não é importado pelos testes: o runner
// (tests/component/run.mjs) o carrega com --import, ANTES de qualquer módulo de teste, porque os imports
// externos (React, Testing Library) são avaliados primeiro e a Testing Library lê o document na carga.
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
  url: 'http://127.0.0.1:5173/',
  pretendToBeVisual: true,
})

const names = [
  'window',
  'document',
  'navigator',
  'HTMLElement',
  'HTMLInputElement',
  'HTMLTextAreaElement',
  'HTMLSelectElement',
  'HTMLButtonElement',
  'HTMLFormElement',
  'HTMLDivElement',
  'Element',
  'Node',
  'Event',
  'KeyboardEvent',
  'MouseEvent',
  'FocusEvent',
  'CustomEvent',
  'getComputedStyle',
  'localStorage',
] as const

const target = globalThis as unknown as Record<string, unknown>
const source = dom.window as unknown as Record<string, unknown>
for (const name of names) {
  try {
    Object.defineProperty(target, name, { value: source[name], configurable: true, writable: true })
  } catch {
    // Propriedade somente leitura no Node (por exemplo, navigator): mantém a original sem interromper os testes.
  }
}
target.IS_REACT_ACT_ENVIRONMENT = true
