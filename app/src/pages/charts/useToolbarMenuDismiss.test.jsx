// ⭐ (2026-12-28) The workspace toolbar's menus close on Escape and on a press anywhere else (useToolbarMenuDismiss.js).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/react'
import useToolbarMenuDismiss, { keepsToolbarMenuOpen } from './useToolbarMenuDismiss'
import { registerShortcuts } from '../command/shortcutRegistry'

const layer = vi.hoisted(() => ({ open: false }))
vi.mock('../../lib/topLayer', () => ({ modalLayerOpen: () => layer.open }))

afterEach(() => { cleanup(); layer.open = false })

function Bar({ open, close }) {
  useToolbarMenuDismiss(open, close, 'tbMenu')
  return (
    <div>
      <button type="button" aria-haspopup="menu" data-testid="trigger"><span data-testid="trigger-icon" />Add widget</button>
      <div className="addMenu tbMenu" data-testid="menu"><button type="button" data-testid="item">Chart</button></div>
      <div data-testid="guide-card"><button type="button" data-testid="guide-next">Next</button></div>
      <div data-testid="board" onPointerDown={(e) => e.stopPropagation()}><span data-testid="chart" /></div>
    </div>
  )
}
const mount = (open = true) => { const close = vi.fn(); const view = render(<Bar open={open} close={close} />); return { close, ...view } }

describe('an open toolbar menu', () => {
  it('closes on Escape', () => {
    const { close } = mount()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(close).toHaveBeenCalledTimes(1)
  })
  it('⛔ a modal layer above the page owns Escape: the menu stands down and the press goes on', () => {
    const { close } = mount()
    const below = vi.fn()
    document.addEventListener('keydown', below)
    layer.open = true
    fireEvent.keyDown(document.body, { key: 'Escape' })
    document.removeEventListener('keydown', below)
    expect(close).not.toHaveBeenCalled()
    expect(below).toHaveBeenCalledTimes(1)
  })
  it('when it closes the menu it claims the press: nothing listening below hears that Escape', () => {
    const { close } = mount()
    const below = vi.fn()
    document.addEventListener('keydown', below)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    document.removeEventListener('keydown', below)
    expect(close).toHaveBeenCalledTimes(1)
    expect(below).not.toHaveBeenCalled()
  })
  it('⛔ CONTROL: no other key closes it', () => {
    const { close } = mount()
    fireEvent.keyDown(document.body, { key: 'Enter' })
    fireEvent.keyDown(document.body, { key: 'a' })
    expect(close).not.toHaveBeenCalled()
  })
  it('closes on a press anywhere else, even where the press is stopped from bubbling (a chart)', () => {
    const { close, getByTestId } = mount()
    fireEvent.pointerDown(getByTestId('chart'))
    expect(close).toHaveBeenCalledTimes(1)
    fireEvent.pointerDown(document.body)
    expect(close).toHaveBeenCalledTimes(2)
  })
  it('⛔ a press inside the menu, on a menu button, or on the guide’s card leaves it alone', () => {
    const { close, getByTestId } = mount()
    fireEvent.pointerDown(getByTestId('item'))
    fireEvent.pointerDown(getByTestId('menu'))
    fireEvent.pointerDown(getByTestId('trigger-icon'))     // the button's own click decides: closing here would reopen it
    fireEvent.pointerDown(getByTestId('guide-next'))
    expect(close).not.toHaveBeenCalled()
  })
})

describe('with no menu open', () => {
  it('⛔ nothing is listened for: Escape and presses belong to whatever else is on screen', () => {
    const { close, getByTestId } = mount(false)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    fireEvent.pointerDown(getByTestId('chart'))
    expect(close).not.toHaveBeenCalled()
  })
  it('a menu that closes stops listening', () => {
    const close = vi.fn()
    const view = render(<Bar open close={close} />)
    view.rerender(<Bar open={false} close={close} />)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    fireEvent.pointerDown(document.body)
    expect(close).not.toHaveBeenCalled()
    // and its Escape binding is released: a binding still live refuses the next one by name (ShortcutConflictError)
    const off = registerShortcuts({ 'workspace.toolbarMenuEscape': () => {} })
    off()
  })
})

describe('which presses leave a menu alone', () => {
  it('a target that is not an element is not one of them', () => {
    expect(keepsToolbarMenuOpen(null, 'tbMenu')).toBe(false)
    expect(keepsToolbarMenuOpen(document, 'tbMenu')).toBe(false)
  })
  it('without the menus’ class name, the menu buttons and the guide still are', () => {
    const { getByTestId } = mount()
    expect(keepsToolbarMenuOpen(getByTestId('trigger'), undefined)).toBe(true)
    expect(keepsToolbarMenuOpen(getByTestId('guide-next'), undefined)).toBe(true)
    expect(keepsToolbarMenuOpen(getByTestId('chart'), undefined)).toBe(false)
  })
})
