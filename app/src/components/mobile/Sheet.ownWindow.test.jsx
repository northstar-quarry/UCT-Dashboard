// A sheet opened from a widget in a window of its own (a second screen) opens in that window: it, its keys, its focus and the page it
// covers. It used to open on the page the window came from, on the other screen.
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import Sheet from './Sheet'
import { OwnPage } from './ownPage'

let other          // the document of the other window
beforeEach(() => {
  const frame = document.createElement('iframe')
  document.body.appendChild(frame)
  other = frame.contentDocument
  other.body.innerHTML = '<div id="root"></div>'
})
afterEach(() => { cleanup(); document.querySelector('iframe')?.remove() })      // the page goes before its window does

function Widget({ closed }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Edit</button>
      <Sheet open={open} onClose={() => { closed?.(); setOpen(false) }} title="Edit NVDA" labelledByTitle><button type="button">Save</button></Sheet>
    </>
  )
}
const draw = (closed) => render(<><p>the main page</p>{createPortal(<OwnPage.Provider value={other}><Widget closed={closed} /></OwnPage.Provider>, other.getElementById('root'))}</>)
const there = () => within(other.body)

describe('a sheet of a widget in a window of its own', () => {
  it('opens in that window, over what is there; the page it came from stays usable', async () => {
    draw()
    there().getByRole('button', { name: 'Edit' }).focus()
    fireEvent.click(there().getByRole('button', { name: 'Edit' }))
    const sheet = there().getByRole('dialog', { name: 'Edit NVDA' })
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(sheet.contains(other.activeElement)).toBe(true))
    expect(other.getElementById('root')).toHaveAttribute('inert')
    expect(other.body.style.overflow).toBe('hidden')
    expect([...document.body.children].filter((el) => el.hasAttribute('inert'))).toEqual([])
    expect(document.body.style.overflow).toBe('')
  })
  it('answers the keys pressed there: Tab goes round in it, Escape closes it and gives the focus back', async () => {
    const closed = vi.fn()
    draw(closed)
    const opener = there().getByRole('button', { name: 'Edit' })
    opener.focus()
    fireEvent.click(opener)
    const [close, save] = [there().getByRole('button', { name: 'Close' }), there().getByRole('button', { name: 'Save' })]
    save.focus()
    fireEvent.keyDown(save, { key: 'Tab' })
    expect(other.activeElement).toBe(close)
    fireEvent.keyDown(document.body, { key: 'Escape' })      // pressed in the other window: not for this one
    expect(closed).not.toHaveBeenCalled()
    fireEvent.keyDown(close, { key: 'Escape' })
    expect(closed).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(other.activeElement).toBe(opener))
    expect(other.getElementById('root')).not.toHaveAttribute('inert')
    expect(other.body.style.overflow).toBe('')
  })
  it('CONTROL: without a window of its own it opens on this page', () => {
    render(<Widget />)
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.getByRole('dialog', { name: 'Edit NVDA' }).closest('body')).toBe(document.body)
    expect(other.querySelector('[role="dialog"]')).toBeNull()
  })
})
