// @vitest-environment jsdom
// app/src/pages/journal-2-0/a11y/cardMenu.a11y.test.jsx
//
// The "…" of a card in a note (components/notebook/CardMenu.jsx) through 8A's axe harness: the button at rest and the
// open menu. It has a recipe of its own rather than a `coveredBy`: the editor's recipes run in jsdom, where the rows that
// belong to touch never show.
import { describe, afterEach, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Editor, Node } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { axeSurface } from './surface'
import { expectNoAxeViolations } from './axeHarness'
import CardMenu, { CARD_MENU } from '../components/notebook/CardMenu'
import { closeMenu, menuButton, menuRows, rowNames } from '../lib/testing/card.testkit'

const Block = Node.create({
  name: 'widgetEmbed', group: 'block', atom: true, selectable: true,
  parseHTML() { return [{ tag: 'div[data-block]' }] },
  renderHTML() { return ['div', { 'data-block': '' }] },
})
const p = (t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })

let editor
function mount() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  editor = new Editor({
    element: host, extensions: [Document, Paragraph, Text, Block],
    content: { type: 'doc', content: [p('one'), { type: 'widgetEmbed' }, p('two')] },
  })
  let at = null
  editor.state.doc.descendants((n, pos) => { if (n.type.name === 'widgetEmbed') at = pos })
  return render(
    <main><CardMenu editor={editor} getPos={() => at} move onRemove={vi.fn()} rows={[{ label: 'Live prices', tick: true, run: vi.fn() }]} /></main>,
  )
}

describe('the "…" of a card in a note', () => {
  afterEach(() => { editor?.destroy(); editor = null })

  axeSurface('card-menu', async () => {
    const { container } = mount()
    const btn = menuButton()
    // Non-vacuity: it opens its rows, then closes again, before axe reads the button.
    const names = rowNames()
    if (names.join('|') !== 'Live prices|Move up|Move down|Remove') throw new Error(`menu items: ${names.join('|')}`)
    closeMenu()
    if (btn.getAttribute('aria-expanded') !== 'false') throw new Error('the menu did not close')
    return { root: container }
  })

  // The run is scoped to the menu: the bare editor this file mounts as a fixture has no name of its own.
  it('the open menu: axe finds 0 violations', async () => {
    mount()
    expect(menuRows()).toHaveLength(4)
    await expectNoAxeViolations(screen.getByRole('menu', { name: CARD_MENU }), { level: 'component' })
  }, 30000)
})
