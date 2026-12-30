// The small window behind the format bar's link button. A real editor takes the link, so what is tested is what the note keeps.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, it, expect, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import LinkField, { linkAddress } from './LinkField'
import { buildExtensions } from '../../lib/tiptap'

if (!Range.prototype.getClientRects) Range.prototype.getClientRects = () => []
if (!Range.prototype.getBoundingClientRect) {
  Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })
}

let ed
let onClose
afterEach(() => { cleanup(); ed?.destroy(); ed = null; document.body.innerHTML = '' })

/** The window over a note with this text; `select` is the range the caret or the selection has. */
function open(html, select) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  ed = new Editor({ element: el, extensions: buildExtensions(), content: html })
  ed.commands.setTextSelection(select)
  onClose = vi.fn()
  render(<LinkField editor={ed} at={{ x: 40, y: 40 }} onClose={onClose} />)
}
const field = () => screen.getByLabelText('Address')
const type = (value) => fireEvent.change(field(), { target: { value } })
const press = (name) => fireEvent.click(screen.getByRole('button', { name }))
/** [words, address or null] of every piece of the note. */
const pieces = () => {
  const out = []
  ed.state.doc.descendants((n) => { if (n.isText) out.push([n.text, n.marks.find((m) => m.type.name === 'link')?.attrs.href ?? null]) })
  return out
}

describe('linkAddress: what counts as an address', () => {
  it.each([
    ['nasdaq.com', 'https://nasdaq.com'],
    ['  www.sec.gov/edgar  ', 'https://www.sec.gov/edgar'],
    ['https://example.com/a?b=1#c', 'https://example.com/a?b=1#c'],
    ['http://example.com', 'http://example.com'],
    ['example.com:8080/desk', 'https://example.com:8080/desk'],
    ['desk@example.com', 'mailto:desk@example.com'],
    ['mailto:desk@example.com', 'mailto:desk@example.com'],
    ['tel:+15551234567', 'tel:+15551234567'],
  ])('%s', (typed, href) => { expect(linkAddress(typed)).toBe(href) })

  it.each(['', '   ', 'my broker', 'nvda', 'javascript:alert(1)', 'javascript:alert(document.cookie)', 'data:text/html,a.b', 'file:///c:/a.txt', 'ftp://example.com/a.csv'])('"%s" is none', (typed) => {
    expect(linkAddress(typed)).toBeNull()
  })
})

describe('LinkField', () => {
  it('puts the link on the selected words', () => {
    open('<p>Read the filing today</p>', { from: 10, to: 16 })
    expect(screen.getByRole('dialog', { name: 'Add a link' })).toBeInTheDocument()
    type('sec.gov')
    press('Add')
    expect(pieces()).toEqual([['Read the ', null], ['filing', 'https://sec.gov'], [' today', null]])
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('with nothing selected the address itself becomes the words, and what is typed after it is not part of the link', () => {
    open('<p>See:</p>', 5)
    type('nasdaq.com')
    press('Add')
    expect(pieces()).toEqual([['See:', null], ['nasdaq.com', 'https://nasdaq.com']])
    ed.commands.insertContent(' later')
    expect(pieces()).toEqual([['See:', null], ['nasdaq.com', 'https://nasdaq.com'], [' later', null]])
  })

  it('on a link it shows the address, and Save changes the whole link', () => {
    open('<p>Read <a href="https://sec.gov">the filing</a> today</p>', 9)
    expect(screen.getByRole('dialog', { name: 'Edit link' })).toBeInTheDocument()
    expect(field()).toHaveValue('https://sec.gov')
    type('https://example.com')
    press('Save')
    expect(pieces()).toEqual([['Read ', null], ['the filing', 'https://example.com'], [' today', null]])
  })

  it('"Remove link" keeps the words', () => {
    open('<p>Read <a href="https://sec.gov">the filing</a> today</p>', 9)
    press('Remove link')
    expect(pieces()).toEqual([['Read the filing today', null]])
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('CONTROL: a new link has nothing to remove', () => {
    open('<p>Read</p>', 2)
    expect(screen.queryByRole('button', { name: 'Remove link' })).not.toBeInTheDocument()
  })

  it('something that is not an address is said, the note is left alone and the window stays', () => {
    open('<p>Read the filing</p>', { from: 10, to: 16 })
    type('my broker')
    press('Add')
    expect(screen.getByRole('alert')).toHaveTextContent('That is not a web address. One looks like nasdaq.com.')
    expect(field()).toHaveAttribute('aria-invalid', 'true')
    expect(pieces()).toEqual([['Read the filing', null]])
    expect(onClose).not.toHaveBeenCalled()
    type('broker.com')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('Cancel and an address left as it was change nothing', () => {
    open('<p>Read <a href="https://sec.gov">the filing</a></p>', 9)
    const before = ed.getHTML()
    press('Save')
    press('Cancel')
    expect(ed.getHTML()).toBe(before)
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('the caret waits in the field', async () => {
    open('<p>Read</p>', 2)
    await act(async () => { await new Promise((r) => setTimeout(r, 60)) })
    await waitFor(() => expect(document.activeElement).toBe(field()))
  })
})
