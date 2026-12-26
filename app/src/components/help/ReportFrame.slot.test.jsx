// One content, whichever frame is around it (ReportFrame.jsx, 2026-12-26): what the panel holds is mounted once, and
// the card and the Sheet take it in turn. A window that crosses 1024 px keeps the words, the focus and whatever the
// content had loaded. And the back button a page of the panel asks for.
import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetSheetHistory } from '../mobile/useSheetHistory'
import ReportFrame from './ReportFrame'
import { flip, narrow, restoreWindow, wide } from './testing/reportWindow'

let mounts = 0
beforeEach(() => { __resetSheetHistory(); wide(); mounts = 0 })
afterEach(() => { cleanup(); restoreWindow(); document.body.style.overflow = '' })

const dialog = () => screen.getByRole('dialog')

/** What the panel puts in the frame: it counts how many times it was mounted. */
function Words() {
  const [n] = useState(() => { mounts += 1; return mounts })
  return (
    <>
      <textarea aria-label="Words" data-mount={n} />
      <button type="button">Send</button>
    </>
  )
}
function Page({ onCloseSpy, ...frame }) {
  const [open, setOpen] = useState(true)
  return (
    <main>
      <input aria-label="Page field" />
      {open && (
        <ReportFrame title="Report a problem" {...frame} onClose={() => { onCloseSpy?.(); setOpen(false) }}>
          <Words />
        </ReportFrame>
      )}
    </main>
  )
}

describe('the window crosses 1024 px', () => {
  it('the content is mounted once: the same box, with its words, in the card and then in the sheet and back', () => {
    render(<Page />)
    const box = screen.getByLabelText('Words')
    fireEvent.change(box, { target: { value: 'The chart froze' } })
    expect(dialog().hasAttribute('data-report-card')).toBe(true)

    flip({ touch: true })
    expect(dialog().hasAttribute('data-sheet-panel')).toBe(true)
    expect(screen.getByLabelText('Words')).toBe(box)
    expect(box.value).toBe('The chart froze')
    expect(dialog().contains(box)).toBe(true)

    flip({ touch: false })
    expect(dialog().hasAttribute('data-report-card')).toBe(true)
    expect(screen.getByLabelText('Words')).toBe(box)
    expect(box.value).toBe('The chart froze')
    expect(mounts).toBe(1)
    // and it is in the page once
    expect(document.querySelectorAll('[aria-label="Words"]')).toHaveLength(1)
  })

  it('focus that was in the content is in the content afterwards, both ways', () => {
    render(<Page />)
    const send = screen.getByRole('button', { name: 'Send' })
    send.focus()
    flip({ touch: true })
    expect(document.activeElement).toBe(send)
    flip({ touch: false })
    expect(document.activeElement).toBe(send)
  })

  it('focus that was in the page is not pulled into the card', () => {
    render(<Page />)
    const field = screen.getByLabelText('Page field')
    field.focus()
    flip({ dock: true, touch: true })
    flip({ dock: false, touch: false })
    expect(dialog().hasAttribute('data-report-card')).toBe(true)
    expect(document.activeElement).toBe(field)
  })

  it('the sheet still marks what it holds as left out of a picture of the page, and the card marks itself', () => {
    render(<Page />)
    const box = screen.getByLabelText('Words')
    expect(box.closest('[data-report-skip]')).toBe(dialog())
    flip({ touch: true })
    const mark = box.closest('[data-report-skip]')
    expect(mark).toBeTruthy()
    expect(dialog().contains(mark)).toBe(true)
  })
})

describe('Escape, with the content in a node of its own', () => {
  it('pressed in the content closes the card once', () => {
    const onClose = vi.fn()
    render(<Page onCloseSpy={onClose} />)
    fireEvent.keyDown(screen.getByLabelText('Words'), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('pressed on the card’s own Close button closes it once', () => {
    const onClose = vi.fn()
    render(<Page onCloseSpy={onClose} />)
    fireEvent.keyDown(screen.getByRole('button', { name: 'Close' }), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a key the content already answered, and one an input method is composing, leave the card open', () => {
    const onClose = vi.fn()
    render(<Page onCloseSpy={onClose} />)
    const box = screen.getByLabelText('Words')
    box.addEventListener('keydown', (e) => e.preventDefault(), { once: true })
    fireEvent.keyDown(box, { key: 'Escape' })
    fireEvent.keyDown(box, { key: 'Escape', keyCode: 229 })
    expect(onClose).not.toHaveBeenCalled()
    expect(dialog()).toBeTruthy()
  })
})

describe('a page of the panel that has somewhere to go back to', () => {
  it('the card: a Back button before the title, which calls the page’s own way back', () => {
    const onBack = vi.fn()
    render(<Page onBack={onBack} backLabel="Back to your reports" tall />)
    const back = screen.getByRole('button', { name: 'Back to your reports' })
    expect(back.hasAttribute('data-report-back')).toBe(true)
    // it comes before the title, and Close after it
    const order = [...dialog().querySelectorAll('button, h2')].slice(0, 3).map((el) => el.getAttribute('aria-label') || el.textContent)
    expect(order).toEqual(['Back to your reports', 'Report a problem', 'Close'])
    fireEvent.click(back)
    expect(onBack).toHaveBeenCalledTimes(1)
    expect(dialog()).toBeTruthy()                         // going back is not closing
    expect(dialog().hasAttribute('data-tall')).toBe(true)
  })

  it('no way back, no button; and a card that is not tall says nothing about it', () => {
    render(<Page />)
    expect(document.querySelector('[data-report-back]')).toBeNull()
    expect(dialog().hasAttribute('data-tall')).toBe(false)
  })

  it('the sheet: the same button in its head, and the dialog is still named by the title', () => {
    narrow()
    const onBack = vi.fn()
    render(<Page onBack={onBack} backLabel="Back to your reports" tall />)
    expect(dialog()).toHaveAccessibleName('Report a problem')
    fireEvent.click(screen.getByRole('button', { name: 'Back to your reports' }))
    expect(onBack).toHaveBeenCalledTimes(1)
  })
})
