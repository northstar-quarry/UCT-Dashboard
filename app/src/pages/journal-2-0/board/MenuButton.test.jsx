// The one "…" of the Journal (MenuButton.jsx): how it is reached, how it closes, and where the keyboard is after.
import { createRef } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import MenuButton from './MenuButton'

const run = { settings: vi.fn(), remove: vi.fn(), list: vi.fn(), stops: vi.fn() }
const ITEMS = [
  { label: 'List', on: false, run: run.list },
  { label: 'Table', on: true, run: () => {} },
  { label: 'Show stops', tick: true, line: true, run: run.stops },
  { label: 'Save image', icon: 'save', off: true, run: () => {} },
  { label: 'Settings', name: 'Settings for Open book', icon: 'sliders', run: run.settings },
  { label: 'Remove from the board', icon: 'trash', danger: true, line: true, run: run.remove },
]
const button = () => screen.getByRole('button', { name: 'Options for Open book' })
const open = (props) => { render(<MenuButton label="Options for Open book" items={ITEMS} {...props} />); fireEvent.click(button()) }
const press = (key) => fireEvent.keyDown(document.activeElement, { key })

describe('a menu of the Journal', () => {
  it('opens with the keyboard on its first row, and the arrows go round past a row that is off', () => {
    open()
    expect(button()).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('menuitemradio', { name: 'List' })).toHaveFocus()
    press('ArrowUp')
    expect(screen.getByRole('menuitem', { name: 'Remove from the board' })).toHaveFocus()
    press('ArrowUp')
    expect(screen.getByRole('menuitem', { name: 'Settings for Open book' })).toHaveFocus()
    press('ArrowUp')
    expect(screen.getByRole('menuitemcheckbox', { name: 'Show stops' })).toHaveFocus()      // "Save image" is off
  })

  it('says which of a choice is chosen, and what is on by itself', () => {
    open()
    expect(screen.getByRole('menuitemradio', { name: 'Table' })).toBeChecked()
    expect(screen.getByRole('menuitemradio', { name: 'List' })).not.toBeChecked()
    expect(screen.getByRole('menuitemcheckbox', { name: 'Show stops' })).toBeChecked()
    expect(screen.getByRole('menuitem', { name: 'Save image' })).toBeDisabled()
  })

  it.each(['Escape', 'Tab'])('%s closes it, gives the keyboard back to its button, and nothing around it hears the key', (key) => {
    const heard = vi.fn()
    render(<div onKeyDown={heard}><MenuButton label="Options for Open book" items={ITEMS} /></div>)
    fireEvent.click(button())
    press(key)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(button()).toHaveFocus()
    expect(heard).not.toHaveBeenCalled()
  })

  it('a chosen row runs once the keyboard is back on the button, so a window it opens gives it back there', () => {
    let at = null
    run.settings.mockImplementationOnce(() => { at = document.activeElement })
    open()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Settings for Open book' }))
    expect(at).toBe(button())
    expect(run.settings).toHaveBeenCalledWith(button())
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('a list of names alone asks for no picture and keeps no place for one; with one picture in it every row does', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const names = [{ label: 'Net P&L', run: () => {} }, { label: 'Win rate', run: () => {} }]
    const { unmount } = render(<MenuButton label="Add a card" items={names} />)
    const parts = () => { fireEvent.click(screen.getByRole('button', { name: 'Add a card' })); return screen.getAllByRole('menuitem').map((row) => row.childElementCount) }
    expect(parts()).toEqual([1, 1])
    unmount()
    render(<MenuButton label="Add a card" items={[...names, { label: 'Remove', icon: 'trash', run: () => {} }]} />)
    expect(parts()).toEqual([2, 2, 2])
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('a press anywhere else closes it; words under the rows say what it holds back', () => {
    open({ foot: 'Privacy mode is on.' })
    expect(screen.getByTestId('widget-menu')).toHaveTextContent('Privacy mode is on.')
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('another button opens the same list: under itself, on screen, and it has the keyboard back after', () => {
    const openRef = createRef()
    render(<><button type="button">On the card</button><MenuButton label="Options for Open book" items={ITEMS} openRef={openRef} /></>)
    const card = screen.getByRole('button', { name: 'On the card' })
    card.getBoundingClientRect = () => ({ left: 20, right: 120, top: 300, bottom: 344 })
    act(() => openRef.current(card))
    expect(screen.getAllByRole('menuitem').map((e) => e.textContent)).toContain('Settings')
    expect(screen.getByTestId('widget-menu').style.top).toBe('348px')
    expect(screen.getByTestId('widget-menu').style.right).toBe(`${window.innerWidth - 120}px`)
    press('Escape')
    expect(card).toHaveFocus()
    act(() => openRef.current(card))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Settings for Open book' }))
    expect(run.settings).toHaveBeenLastCalledWith(card)
    // a second press closes it, and its own button opens it at home again
    act(() => openRef.current(card))
    fireEvent.pointerDown(card)
    act(() => openRef.current(card))
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(button())
    press('Escape')
    expect(button()).toHaveFocus()
  })

  it('is not there at all when it would hold nothing', () => {
    render(<MenuButton label="Options for Open book" items={[]} />)
    expect(screen.queryByRole('button')).toBeNull()
  })
})
