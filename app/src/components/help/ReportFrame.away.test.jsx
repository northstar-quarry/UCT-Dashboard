// Out of the way (ReportFrame.jsx `away`, 2026-12-26): while the tab is recorded for a report the frame is taken down,
// the page under it is usable, and what the panel holds is NOT mounted again: its words are there when it comes back.
import { StrictMode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetSheetHistory } from '../mobile/useSheetHistory'
import ReportFrame from './ReportFrame'
import { flip, narrow, restoreWindow, wide } from './testing/reportWindow'

let mounts = 0
beforeEach(() => { __resetSheetHistory(); wide(); mounts = 0 })
afterEach(() => { cleanup(); restoreWindow(); document.body.style.overflow = '' })

/** What the panel puts in the frame: it counts how many times it was mounted. */
function Words() {
  const [n] = useState(() => { mounts += 1; return mounts })
  return <textarea aria-label="Words" data-mount={n} />
}
function Page({ away = false }) {
  return (
    <main>
      <input aria-label="Page field" />
      <ReportFrame title="Report a problem" away={away} aside={away ? <div data-testid="bar">Recording</div> : null} onClose={() => {}}>
        <Words />
      </ReportFrame>
    </main>
  )
}
/** The page with the frame up; `go(true)` takes it out of the way and `go(false)` brings it back. */
function show() {
  const { rerender } = render(<Page />)
  return (away) => rerender(<Page away={away} />)
}

describe.each([
  ['the card (wider than 1024)', () => wide(), 'data-report-card'],
  ['the sheet (1024 or narrower)', () => narrow(), 'data-sheet-panel'],
])('%s', (_name, size, mark) => {
  it('away: no dialog is on the page, what stands in for it is, and the page is not locked or inert', () => {
    size()
    const go = show()
    expect(screen.getByRole('dialog').hasAttribute(mark)).toBe(true)
    go(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByTestId('bar')).toBeTruthy()
    expect(document.body.style.overflow).not.toBe('hidden')
    expect(document.querySelector('[inert]')).toBeNull()
    // the content is in no frame, so it is not on the page
    expect(screen.queryByLabelText('Words')).toBeNull()
  })

  it('⛔ back again: the same box with its words, never a second mount, and what stood in for it is gone', () => {
    size()
    const go = show()
    const box = screen.getByLabelText('Words')
    fireEvent.change(box, { target: { value: 'The chart froze' } })
    go(true)
    go(false)
    expect(screen.getByRole('dialog').hasAttribute(mark)).toBe(true)
    expect(screen.getByLabelText('Words')).toBe(box)
    expect(box.value).toBe('The chart froze')
    expect(screen.getByRole('dialog').contains(box)).toBe(true)
    expect(mounts).toBe(1)
    expect(screen.queryByTestId('bar')).toBeNull()
  })
})

describe('focus', () => {
  it('a field of the page keeps focus through both changes', () => {
    const go = show()
    const field = screen.getByLabelText('Page field')
    field.focus()
    go(true)
    expect(document.activeElement).toBe(field)
    go(false)
    expect(document.activeElement).toBe(field)
  })

  it('⛔ back in the card, what the panel focuses keeps focus: React\'s development double-run of the card does not hand it to the opener', () => {
    // what the panel does when it is back from a recording: one of its own controls takes focus as the frame returns
    function Watch({ away }) {
      const ref = useRef(null)
      const was = useRef(away)
      useLayoutEffect(() => {
        if (was.current && !away) ref.current?.focus()
        was.current = away
      }, [away])
      return <button ref={ref} type="button">Watch</button>
    }
    function Strict({ away = false, opener }) {
      return (
        <StrictMode>
          <ReportFrame title="Report a problem" returnTo={opener} away={away} aside={null} onClose={() => {}}>
            <Watch away={away} />
          </ReportFrame>
        </StrictMode>
      )
    }
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    try {
      const { rerender } = render(<Strict opener={opener} />)
      screen.getByRole('button', { name: 'Watch' }).focus()
      rerender(<Strict opener={opener} away />)
      // the card closed for real: its opener has focus, as when a member closes it
      expect(document.activeElement).toBe(opener)
      rerender(<Strict opener={opener} />)
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Watch' }))
    } finally { opener.remove() }
  })

  it('⛔ the card stepping away hands focus to where it came from without moving the page (a jump would be the recording\'s first picture)', () => {
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    opener.focus()
    const focus = vi.spyOn(opener, 'focus')
    try {
      const go = show()
      screen.getByLabelText('Words').focus()
      go(true)
      expect(document.activeElement).toBe(opener)
      expect(focus).toHaveBeenCalledTimes(1)
      expect(focus).toHaveBeenCalledWith({ preventScroll: true })
    } finally { opener.remove() }
  })

  describe.each([
    ['the card', () => wide()],
    ['the sheet', () => narrow()],
  ])('⛔ closed after it came back from a recording, with no opener named (%s)', (_name, size) => {
    it('focus goes to where it was before the panel opened, not to the bar that has gone and not to the page\'s body', () => {
      size()
      const origin = document.createElement('button')
      document.body.appendChild(origin)
      origin.focus()
      /** The bar that stands in while it is away takes focus as the recording's own does: once it is on the page,
       *  after the frame that left has handed focus back (recording/RecordingBar.jsx). */
      function Bar() {
        const ref = useRef(null)
        useEffect(() => { ref.current?.focus() }, [])
        return <button ref={ref} type="button">Stop</button>
      }
      function Host({ open = true, away = false }) {
        if (!open) return null
        return (
          <ReportFrame title="Report a problem" away={away} aside={away ? <Bar /> : null} onClose={() => {}}>
            <Words />
          </ReportFrame>
        )
      }
      try {
        const { rerender } = render(<Host />)
        screen.getByLabelText('Words').focus()
        rerender(<Host away />)
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Stop' }))   // CONTROL: the bar has it
        rerender(<Host />)
        screen.getByLabelText('Words').focus()
        rerender(<Host open={false} />)
        expect(document.activeElement).toBe(origin)
      } finally { origin.remove() }
    })
  })

  it('the window crossing 1024 while it is away changes nothing until it is back, and then the right frame is up', () => {
    const go = show()
    const box = screen.getByLabelText('Words')
    go(true)
    flip({ touch: true })
    expect(screen.queryByRole('dialog')).toBeNull()
    go(false)
    expect(screen.getByRole('dialog').hasAttribute('data-sheet-panel')).toBe(true)
    expect(screen.getByLabelText('Words')).toBe(box)
    expect(mounts).toBe(1)
  })
})
