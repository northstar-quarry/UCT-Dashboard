// N3 (re-review round 2): the chart's Keyboard Shortcuts overlay is a backdrop modal (aria-modal since R1)
// but it never took focus, so Tab walked the page behind it. It now moves focus to its Close button on
// open, keeps Tab inside, and returns focus to whatever opened it on close.
import { afterEach, describe, it, expect, vi } from 'vitest'
import { useState } from 'react'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { registerShortcutsHost } from '../feedbackDoor'
import KeyboardHelpOverlay from './KeyboardHelpOverlay'

function Harness() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Show shortcuts</button>
      <button type="button">Behind the overlay</button>
      <KeyboardHelpOverlay open={open} onClose={() => setOpen(false)} />
    </>
  )
}

// `?` in the Journal was answered twice, by the page and by its chart: two windows of shortcuts lay over each other (2026-12-28).
describe('on a page that lists its own shortcuts', () => {
  let release
  afterEach(() => { release?.(); document.documentElement.removeAttribute('data-journal-page') })
  it('in the Journal the page\'s window opens on the chart\'s keys, and this one does not', async () => {
    const own = vi.fn()
    release = registerShortcutsHost(own)
    document.documentElement.setAttribute('data-journal-page', '')
    render(<Harness />)
    expect(own).not.toHaveBeenCalled()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show shortcuts' }))
    expect(own).toHaveBeenCalledTimes(1)
    expect(own).toHaveBeenCalledWith('chart')
    expect(screen.queryByRole('dialog')).toBeNull()
    // and it is closed again: the next press asks again
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show shortcuts' }))
    expect(own).toHaveBeenCalledTimes(2)
  })
  it('anywhere else it is its own window', async () => {
    const own = vi.fn()
    release = registerShortcutsHost(own)
    render(<Harness />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show shortcuts' }))
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeInTheDocument()
    expect(own).not.toHaveBeenCalled()
  })
  it('a Journal page with no window of its own keeps this one', async () => {
    act(() => document.documentElement.setAttribute('data-journal-page', ''))
    render(<Harness />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show shortcuts' }))
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toHaveAttribute('role', 'dialog')
    expect(screen.getByRole('dialog').parentElement).toHaveAttribute('data-menus', 'theme')
  })
})

describe('KeyboardHelpOverlay holds focus while open', () => {
  it('focus moves to Close, Tab stays inside, Escape closes and returns focus to the opener', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const opener = screen.getByRole('button', { name: 'Show shortcuts' })
    await user.click(opener)
    const dialog = screen.getByRole('dialog', { name: 'Keyboard shortcuts' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }))
    await user.tab()
    expect(dialog.contains(document.activeElement)).toBe(true)
    await user.tab({ shift: true })
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Behind the overlay' }))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('the Close button also returns focus to the opener', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const opener = screen.getByRole('button', { name: 'Show shortcuts' })
    await user.click(opener)
    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })
})
