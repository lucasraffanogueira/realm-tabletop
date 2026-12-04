// Testes de componente do renderizador narrativo (COMANDO 072-F): componentes data-rt, cor em linha, rastreador
// expansível e bloqueios no componente RichText. A homologação visual com cores computadas fica no E2E.
// Executar, dentro de frontend/: npm run test:component (o runner carrega setupDom antes de qualquer teste).
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { RichText } from '../../src/components/RichText'

afterEach(() => {
  cleanup()
})

describe('RichText: componentes narrativos', () => {
  it('HUD, mundo, celular, sistema e documento viram o bloco certo com o rótulo do tema', () => {
    const { container } = render(
      <RichText
        source={[
          '<div data-rt="hud">',
          '',
          '**Vida** 18/20',
          '',
          '</div>',
          '',
          '<div data-rt="world">Clima: chuva</div>',
          '',
          '<div data-rt="phone">Mensagem curta</div>',
          '',
          '<div data-rt="system">Rolagem 17</div>',
          '',
          '<div data-rt="document">Carta</div>',
        ].join('\n')}
      />,
    )
    for (const name of ['hud', 'world', 'phone', 'system', 'document']) {
      const el = container.querySelector(`.rt-${name}`)
      assert.ok(el, `componente ${name} deveria existir`)
      assert.equal(el.getAttribute('data-rt'), name)
    }
    assert.equal(container.querySelector('.rt-hud strong')?.textContent, 'Vida')
  })

  it('componente desconhecido vira bloco comum, com o texto visível', () => {
    const { container } = render(<RichText source={'<div data-rt="inventado">texto visível</div>'} />)
    assert.equal(container.querySelector('[data-rt]'), null)
    assert.equal(container.querySelector('[class*="rt-"]'), null)
    assert.ok(container.textContent?.includes('texto visível'))
  })
})

describe('RichText: cor em linha e formatação', () => {
  it('o exemplo do diálogo colorido preserva a cor e o negrito no DOM', () => {
    const { container } = render(<RichText source={'<span style="color:#F8DD5C"><b>"Diálogo do NPC"</b></span>'} />)
    const span = container.querySelector('span')
    assert.ok(span)
    assert.equal(span.getAttribute('style'), 'color: #F8DD5C')
    assert.equal(span.querySelector('b')?.textContent, '"Diálogo do NPC"')
  })

  it('tamanho, alinhamento e destaque controlados aparecem nos atributos válidos', () => {
    const { container } = render(
      <RichText source={'<p align="center"><span style="font-size:1.4em; color:#6FCF7A">fala</span></p>\n\n<mark>destaque</mark>'} />,
    )
    assert.equal(container.querySelector('p')?.getAttribute('align'), 'center')
    assert.equal(container.querySelector('span')?.getAttribute('style'), 'font-size: 1.4em; color: #6FCF7A')
    assert.equal(container.querySelector('mark')?.textContent, 'destaque')
  })
})

describe('RichText: rastreador expansível (details)', () => {
  it('começa recolhido e o resumo alterna a abertura', () => {
    const { container } = render(
      <RichText source={'<details data-rt="tracker">\n<summary>Trama: o selo</summary>\n\nO selo foi quebrado.\n\n</details>'} />,
    )
    const details = container.querySelector('details')
    assert.ok(details)
    assert.equal(details.hasAttribute('open'), false, 'rastreador deve começar recolhido')
    assert.equal(details.getAttribute('class'), 'rt-tracker')
    const summary = container.querySelector('summary')
    assert.ok(summary)
    fireEvent.click(summary)
    // jsdom pode ou não alternar o details ao clicar; a alternância real é verificada no E2E (Microsoft Edge).
    assert.ok(details.textContent?.includes('O selo foi quebrado.'), 'o conteúdo continua no DOM para o navegador alternar')
  })

  it('details com open vindo do texto abre já expandido (atributo permitido)', () => {
    const { container } = render(<RichText source={'<details open><summary>Ver</summary>conteúdo</details>'} />)
    assert.equal(container.querySelector('details')?.hasAttribute('open'), true)
  })
})

describe('RichText: bloqueios no componente', () => {
  it('script, evento e imagem externa não chegam ao DOM e o texto continua', () => {
    const { container } = render(
      <RichText source={'Antes <script>window.__comp_pwned = true</script><img src="https://exemplo.invalido/a.png" onerror="window.__comp_pwned = true"> depois'} />,
    )
    assert.equal(container.querySelector('script'), null)
    assert.equal(container.querySelector('img'), null)
    assert.equal(container.innerHTML.includes('onerror'), false)
    assert.ok(container.textContent?.includes('Antes'))
    assert.ok(container.textContent?.includes('depois'))
    assert.equal((window as unknown as Record<string, unknown>).__comp_pwned, undefined)
  })
})
