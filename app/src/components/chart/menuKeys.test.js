// A menu that says it is a menu is worked with the arrow keys. The rows here are real buttons in a real document, so
// "focus moved" is what the browser reports, not what the helper says it did.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { menuRows, nextRow, focusFirstRow, menuKeyDown } from './menuKeys'

function menu(rows) {
  const el = document.createElement('div')
  el.setAttribute('role', 'menu')
  el.innerHTML = rows.map((r) => (r.note ? '<div>a note, not a row</div>'
    : `<button type="button" role="menuitem"${r.disabled ? ' disabled' : ''}${r.ariaDisabled ? ' aria-disabled="true"' : ''}>${r.name}</button>`)).join('')
  document.body.appendChild(el)
  return el
}
const key = (el, k) => {
  const e = { key: k, currentTarget: el, preventDefault: vi.fn(), stopPropagation: vi.fn() }
  return { took: menuKeyDown(e, e.opts), e }
}
const focused = () => (document.activeElement ? document.activeElement.textContent : null)
afterEach(() => { document.body.innerHTML = '' })

describe('which row a key moves to', () => {
  it.each([
    ['ArrowDown', 0, 3, 1], ['ArrowDown', 2, 3, 0], ['ArrowDown', -1, 3, 0],
    ['ArrowUp', 1, 3, 0], ['ArrowUp', 0, 3, 2], ['ArrowUp', -1, 3, 2],
    ['Home', 2, 3, 0], ['End', 0, 3, 2],
  ])('%s from row %i of %i goes to row %i', (k, at, count, to) => { expect(nextRow(k, at, count)).toBe(to) })
  it.each([['Enter'], ['a'], [' '], ['ArrowLeft'], ['ArrowRight']])('%s moves nothing', (k) => { expect(nextRow(k, 0, 3)).toBeNull() })
  it('an empty menu has nowhere to go', () => { expect(nextRow('ArrowDown', -1, 0)).toBeNull() })
})

describe('the menu on a page', () => {
  it('a row that cannot be pressed, and a line that is not a row, are never a stop', () => {
    const el = menu([{ name: 'One' }, { name: 'Off', disabled: true }, { note: true }, { name: 'Also off', ariaDisabled: true }, { name: 'Two' }])
    expect(menuRows(el).map((r) => r.textContent)).toEqual(['One', 'Two'])
    expect(focusFirstRow(el)).toBe(true)
    expect(focused()).toBe('One')
    key(el, 'ArrowDown')
    expect(focused()).toBe('Two')
    key(el, 'ArrowDown')
    expect(focused()).toBe('One')
    key(el, 'End')
    expect(focused()).toBe('Two')
    key(el, 'Home')
    expect(focused()).toBe('One')
  })
  it('an arrow is taken by the menu: the page does not scroll and the chart behind does not hear it', () => {
    const el = menu([{ name: 'One' }, { name: 'Two' }])
    focusFirstRow(el)
    const { took, e } = key(el, 'ArrowDown')
    expect(took).toBe(true)
    expect(e.preventDefault).toHaveBeenCalled()
    expect(e.stopPropagation).toHaveBeenCalled()
  })
  it('a key that is not the menu\'s is left alone (Enter still presses the row)', () => {
    const el = menu([{ name: 'One' }])
    focusFirstRow(el)
    const { took, e } = key(el, 'Enter')
    expect(took).toBe(false)
    expect(e.preventDefault).not.toHaveBeenCalled()
  })
  it('Escape closes it and is not passed on; Tab closes it and lets focus move', () => {
    const el = menu([{ name: 'One' }])
    const closed = []
    const esc = { key: 'Escape', currentTarget: el, preventDefault: vi.fn(), stopPropagation: vi.fn() }
    expect(menuKeyDown(esc, { onClose: (why) => closed.push(why) })).toBe(true)
    expect(esc.stopPropagation).toHaveBeenCalled()
    const tab = { key: 'Tab', currentTarget: el, preventDefault: vi.fn(), stopPropagation: vi.fn() }
    expect(menuKeyDown(tab, { onClose: (why) => closed.push(why) })).toBe(true)
    expect(tab.preventDefault).not.toHaveBeenCalled()
    expect(closed).toEqual(['escape', 'tab'])
  })
  it('a menu with no row to press takes no focus', () => {
    expect(focusFirstRow(menu([{ name: 'Off', disabled: true }]))).toBe(false)
    expect(focusFirstRow(null)).toBe(false)
  })
})
