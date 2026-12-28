// @vitest-environment jsdom
// The one "…" of a card in a note (CardMenu.jsx): the card's own rows, then where it sits in the note, then Remove.
//
// Moving is the menu's work on touch. A LIVE chart cannot be selected on a phone (the chart library cancels the touch, so
// the editor's click-to-select is never asked), and selection is how a block is moved from the block grip: without these
// rows a live chart could not be moved there at all.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { Editor, Node } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import CardMenu, { CARD_MENU } from './CardMenu'
import { menuRow, pressRow, rowNames } from '../../lib/testing/card.testkit'

const Block = Node.create({
  name: 'widgetEmbed', group: 'block', atom: true, selectable: true,
  addAttributes() { return { tag: { default: '' } } },
  parseHTML() { return [{ tag: 'div[data-block]' }] },
  renderHTML({ node }) { return ['div', { 'data-block': node.attrs.tag }] },
})
const p = (t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })
const chart = (tag) => ({ type: 'widgetEmbed', attrs: { tag } })

let editor
function make(content) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  editor = new Editor({ element: el, extensions: [Document, Paragraph, Text, Block], content: { type: 'doc', content } })
  return editor
}
afterEach(() => { editor?.destroy(); editor = null })

const order = () => editor.getJSON().content.map((n) => (n.type === 'widgetEmbed' ? `CHART:${n.attrs.tag}` : n.content?.[0]?.text))
const posOf = (tag) => { let at = null; editor.state.doc.descendants((n, pos) => { if (n.type.name === 'widgetEmbed' && n.attrs.tag === tag) at = pos }); return at }
const mount = (tag, props) => render(<CardMenu editor={editor} getPos={() => posOf(tag)} move onRemove={vi.fn()} {...props} />)
const button = () => screen.getByRole('button', { name: CARD_MENU })
// A finger's press is a pointer press and then a click: the first is where the card asks where it stands (`menuRows`).
const rows = rowNames
const item = menuRow

describe('the one menu of a card in a note', () => {
  it('has a real name, says it opens a menu, and offers Move up, Move down and Remove', () => {
    make([p('one'), chart('a'), p('two')])
    mount('a')
    expect(CARD_MENU).toBe('Options for this card')
    expect(button()).toHaveAttribute('aria-haspopup', 'menu')
    expect(button()).toHaveAttribute('aria-expanded', 'false')
    const names = rows()
    expect(button()).toHaveAttribute('aria-expanded', 'true')
    expect(names).toEqual(['Move up', 'Move down', 'Remove'])
  })

  it("the card's own rows come first, a tick says it is on, and Remove is last with a line above it", () => {
    make([p('one'), chart('a'), p('two')])
    const flip = vi.fn()
    mount('a', { rows: [{ label: 'Live prices', icon: 'refresh', tick: true, run: flip }] })
    expect(rows()).toEqual(['Live prices', 'Move up', 'Move down', 'Remove'])
    const tick = item('Live prices')
    expect(tick).toHaveAttribute('role', 'menuitemcheckbox')
    expect(tick).toHaveAttribute('aria-checked', 'true')
    expect(item('Remove')).toHaveAttribute('data-line')
    expect(item('Remove')).toHaveAttribute('data-danger')
    fireEvent.click(tick)
    expect(flip).toHaveBeenCalledTimes(1)
  })

  it('without `move` and `onRemove` only the rows are there, and with nothing at all there is no button', () => {
    make([p('one'), chart('a')])
    const view = render(<CardMenu editor={editor} getPos={() => posOf('a')} rows={[{ label: 'Open in Charts', icon: 'expand', run: vi.fn() }]} />)
    expect(rows()).toEqual(['Open in Charts'])
    view.unmount()
    render(<CardMenu editor={editor} getPos={() => posOf('a')} />)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('Move up and Move down move THIS card one step, without it having been selected first', () => {
    make([p('one'), chart('a'), p('two'), p('three')])
    mount('a')
    pressRow('Move down')
    expect(order()).toEqual(['one', 'two', 'CHART:a', 'three'])
    pressRow('Move up')
    pressRow('Move up')
    expect(order()).toEqual(['CHART:a', 'one', 'two', 'three'])
  })

  it('with two cards, it moves the one it belongs to', () => {
    make([chart('a'), p('one'), chart('b')])
    mount('b')
    pressRow('Move up')
    expect(order()).toEqual(['CHART:a', 'CHART:b', 'one'])
  })

  it('at the top Move up is unavailable, at the bottom Move down is', () => {
    make([chart('a'), p('one')])
    const view = mount('a')
    expect(item('Move up')).toBeDisabled()
    expect(item('Move down')).not.toBeDisabled()
    pressRow('Move down')
    view.unmount()
    mount('a')
    expect(item('Move down')).toBeDisabled()
  })

  it('Remove goes through the card’s own delete and closes the menu', () => {
    make([p('one'), chart('a')])
    const onRemove = vi.fn()
    mount('a', { onRemove })
    pressRow('Remove')
    expect(onRemove).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('a row that has to read something first is asked when the pointer or the focus comes to the button', () => {
    make([p('one'), chart('a')])
    const reach = vi.fn()
    mount('a', { rows: [{ label: 'Freeze', icon: 'camera', reach, run: vi.fn() }] })
    expect(reach).not.toHaveBeenCalled()
    fireEvent.pointerDown(button())
    fireEvent.focus(button())
    expect(reach).toHaveBeenCalledTimes(2)
  })

  it('a menu whose end would lie below the window is moved up until its last row shows; one that fits stays', async () => {
    make([p('one'), chart('a')])
    mount('a')
    const real = HTMLElement.prototype.getBoundingClientRect
    let menu = { top: 344, bottom: 874, height: 530 } // eleven rows and four lines on a phone
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
      return this.dataset.testid === 'card-menu' ? menu : real.call(this)
    })
    vi.stubGlobal('innerHeight', 844)
    try {
      fireEvent.click(button())
      await vi.waitFor(() => expect(screen.getByTestId('card-menu').style.top).toBe('306px')) // 844 - 8 - 530
      fireEvent.click(button())
      menu = { top: 300, bottom: 830, height: 530 }
      fireEvent.click(button())
      const placed = screen.getByTestId('card-menu').style.top
      await new Promise((r) => setTimeout(r, 50))
      expect(screen.getByTestId('card-menu').style.top).toBe(placed)
    } finally { spy.mockRestore(); vi.unstubAllGlobals() }
  })

  it('is no part of a picture or a print of the note', () => {
    make([p('one'), chart('a')])
    mount('a')
    expect(button()).toHaveAttribute('data-export-exclude')
  })
})

describe('where it shows (the stylesheet is the authority; jsdom applies none)', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const read = (f) => readFileSync(resolve(here, f), 'utf8').replace(/\r\n/g, '\n')
  const css = read('CardMenu.module.css').replace(/\/\*[\s\S]*?\*\//g, '')
  const view = read('WidgetEmbedView.jsx')

  it('a widget card has this one menu, moves by it on touch only, and offers nothing in a note that cannot be changed', () => {
    expect(view.match(/<CardMenu\b/g)).toHaveLength(1)
    expect(view).toMatch(/<CardMenu rows=\{rows\} editor=\{editor\} getPos=\{getPos\} move=\{embedEditable && touchTier\}/)
    expect(view).toMatch(/onRemove=\{embedEditable \?/)
    expect(view).toContain('const touchTier = useIsTouch()')
  })

  it('on touch it is a finger wide', () => {
    const touch = css.slice(css.indexOf('@media (max-width: 1024px) {'))
    expect(touch).toMatch(/\.btn\s*\{[^}]*width:\s*var\(--tap-min\)[^}]*height:\s*var\(--tap-min\)/)
  })

  // At rest the button waits for the pointer or the keyboard; where there is no hover it is simply there.
  it.each([
    ['WidgetEmbedView.module.css', '.toolbar'],
    ['TweetCard.module.css', '.menu'],
    ['ExcerptView.module.css', '.menu'],
    ['FinancialFactView.module.css', '.menu'],
  ])('%s: %s is hidden at rest and always shown on touch', (file, sel) => {
    const text = read(file).replace(/\/\*[\s\S]*?\*\//g, '')
    const rule = (from) => new RegExp(`\\${sel}\\s*\\{[^}]*opacity:\\s*${from}`)
    expect(text.slice(0, text.indexOf('@media (hover: none)'))).toMatch(rule(0))
    expect(text.slice(text.indexOf('@media (hover: none) {'), text.indexOf('@media (max-width: 1024px) {'))).toMatch(rule(1))
    expect(text.slice(text.lastIndexOf('@media (max-width: 1024px) {'))).toMatch(rule(1))
  })
})
