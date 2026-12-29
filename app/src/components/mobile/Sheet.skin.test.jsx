// A sheet hangs on <body>, out of reach of the page it was opened from. Two things follow, and both were bugs in the Journal
// (2026-12-28): it has to be GIVEN the page's look, and it hears Escape before a menu that is open over it or in it does, so the key
// closed the whole window with what was typed in it.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPortal } from 'react-dom'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import Sheet from './Sheet'
import { SheetSkin } from './sheetSkin'

afterEach(cleanup)
const outer = (name) => screen.getByRole('dialog', { name }).parentElement

describe('the look a page gives its sheets', () => {
  const LOOK = { className: 'page-look', 'data-menus': 'theme', 'data-of-the-page': '' }
  const tree = (look) => (
    <SheetSkin.Provider value={look}>
      <Sheet open onClose={() => {}} title="Outer" ariaLabel="Outer">
        <Sheet open onClose={() => {}} title="Inner" ariaLabel="Inner">b</Sheet>
      </Sheet>
    </SheetSkin.Provider>
  )
  it('is on its outermost element, with its marks, also on a sheet opened from a sheet', () => {
    render(tree(LOOK))
    for (const el of [...document.querySelectorAll('[data-sheet-panel]')].map(p => p.parentElement)) {
      expect(el.classList.contains('page-look')).toBe(true)
      expect(el.getAttribute('data-menus')).toBe('theme')
      expect(el.hasAttribute('data-of-the-page')).toBe(true)
      expect(el.parentElement).toBe(document.body)
    }
    expect(document.querySelectorAll('[data-sheet-panel]')).toHaveLength(2)
  })
  it('control: with nothing given it is the app\'s own, unmarked', () => {
    render(tree(null))
    for (const el of [...document.querySelectorAll('[data-sheet-panel]')].map(p => p.parentElement)) {
      expect(el.classList.contains('page-look')).toBe(false)
      expect(el.hasAttribute('data-menus')).toBe(false)
      expect(el.className).not.toMatch(/undefined|null/)
    }
  })
})

describe('Escape goes to what is open over the sheet, or in it', () => {
  const close = vi.fn()
  const show = (children) => { close.mockClear(); render(<Sheet open onClose={close} title="Form" ariaLabel="Form">{children}</Sheet>); return outer('Form') }
  const escape = (el) => fireEvent.keyDown(el, { key: 'Escape' })

  it.each(['listbox', 'menu', 'dialog'])('a %s hanging on the page over it has the key; pressed in the form it closes the form', (role) => {
    show(<><input aria-label="Name" />{createPortal(<div role={role} aria-label="Over"><button type="button">one</button></div>, document.body)}</>)
    escape(screen.getByText('one'))
    expect(close).not.toHaveBeenCalled()
    escape(screen.getByLabelText('Name'))
    expect(close).toHaveBeenCalledTimes(1)
  })
  it.each([
    ['a field whose list is open', <input key="f" role="combobox" aria-controls="x" aria-expanded="true" aria-label="Door" />, <input key="f" role="combobox" aria-controls="x" aria-expanded="false" aria-label="Door" />],
    ['a button whose list is open', <button key="b" type="button" aria-haspopup="listbox" aria-expanded="true" aria-label="Door" />, <button key="b" type="button" aria-haspopup="listbox" aria-expanded="false" aria-label="Door" />],
    ['a menu drawn in the sheet, which marks itself', <button key="m" type="button" data-own-escape="" aria-label="Door" />, <button key="m" type="button" aria-label="Door" />],
  ])('%s has the key, and with it closed the sheet does', (_, open, shut) => {
    show(open)
    escape(screen.getByLabelText('Door'))
    expect(close).not.toHaveBeenCalled()
    cleanup()
    show(shut)
    escape(screen.getByLabelText('Door'))
    expect(close).toHaveBeenCalledTimes(1)
  })
})
