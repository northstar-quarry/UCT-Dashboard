// Where the report panel sits (Release 2 spec B4): a card when wide, docked in a landscape tablet window, a bottom
// sheet when narrow, a modal over another dialog. And who gets focus back.
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetSheetHistory } from '../mobile/useSheetHistory'
import ReportFrame from './ReportFrame'
import { flip, narrow, restoreWindow, wide } from './testing/reportWindow'

beforeEach(() => { __resetSheetHistory(); wide() })
afterEach(() => { cleanup(); restoreWindow(); document.body.style.overflow = '' })

const dialog = () => screen.getByRole('dialog')
const scrims = () => [...document.querySelectorAll('[data-sheet-panel]')].map((p) => p.parentElement)

// A page with an opener, a field of its own, and the frame around a text box (what the panel puts in it).
function Page({ overModal = false, startOpen = false, onCloseSpy }) {
  const [open, setOpen] = useState(startOpen)
  const [opener, setOpener] = useState(null)
  return (
    <main>
      <button ref={setOpener} onClick={() => setOpen(true)}>Help</button>
      <input aria-label="Page field" />
      {open && (
        <ReportFrame title="Report a problem" subtitle="Charts, NVDA, 1D" overModal={overModal} returnTo={opener}
          onClose={() => { onCloseSpy?.(); setOpen(false) }}>
          <textarea aria-label="Words" />
        </ReportFrame>
      )}
    </main>
  )
}
const openIt = () => {
  const opener = screen.getByRole('button', { name: 'Help' })
  opener.focus()
  fireEvent.click(opener)
  return opener
}

describe('wider than 1024: the card', () => {
  it('is a dialog named by its title that is not modal: no scrim, nothing inert, no scroll lock', () => {
    render(<Page />)
    openIt()
    const card = dialog()
    expect(card).toHaveAccessibleName('Report a problem')
    expect(card.getAttribute('aria-modal')).toBe('false')
    expect(card.hasAttribute('data-report-card')).toBe(true)
    expect(card.parentElement).toBe(document.body)
    expect(document.querySelector('[data-sheet-panel]')).toBeNull()
    expect(document.querySelector('[inert]')).toBeNull()
    expect(document.body.style.overflow).toBe('')
    // the page beside it is live: its own field still takes a press and typing
    const field = screen.getByLabelText('Page field')
    field.focus()
    expect(document.activeElement).toBe(field)
    expect(dialog()).toBeTruthy()
  })

  it('shows the title as a heading, the context line under it and a Close button', () => {
    render(<Page />)
    openIt()
    expect(screen.getByRole('heading', { name: 'Report a problem' })).toBeTruthy()
    expect(screen.getByText('Charts, NVDA, 1D')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()
    expect(dialog().className).toContain('uct-sig')
  })

  it('Close closes it and hands focus back to the opener', () => {
    render(<Page />)
    const opener = openIt()
    screen.getByLabelText('Words').focus()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('Escape inside the card closes it once and hands focus back to the opener', () => {
    const onClose = vi.fn()
    render(<Page onCloseSpy={onClose} />)
    const opener = openIt()
    const words = screen.getByLabelText('Words')
    words.focus()
    fireEvent.keyDown(words, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('Escape pressed in the page (not in the card) is the page\'s own: the card stays', () => {
    render(<Page />)
    openIt()
    fireEvent.keyDown(screen.getByLabelText('Page field'), { key: 'Escape' })
    expect(dialog()).toBeTruthy()
  })

  it('a member who went back to the page keeps their place when the card closes', () => {
    function Outside() {
      const [open, setOpen] = useState(true)
      return (<>
        <button onClick={() => setOpen(false)}>shut from outside</button>
        <input aria-label="Page field" />
        {open && <ReportFrame title="Report a problem" onClose={() => setOpen(false)}><textarea aria-label="Words" /></ReportFrame>}
      </>)
    }
    render(<Outside />)
    const field = screen.getByLabelText('Page field')
    field.focus()
    fireEvent.click(screen.getByText('shut from outside'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(field)
  })

  it('with no opener named, focus goes back to where it was when the card opened', () => {
    function Bare() {
      const [open, setOpen] = useState(false)
      return (<>
        <button onClick={() => setOpen(true)}>palette row</button>
        {open && <ReportFrame title="Ask a question" onClose={() => setOpen(false)}><textarea aria-label="Words" /></ReportFrame>}
      </>)
    }
    render(<Bare />)
    const row = screen.getByText('palette row')
    row.focus()
    fireEvent.click(row)
    screen.getByLabelText('Words').focus()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(document.activeElement).toBe(row)
  })
})

describe('1024 or narrower: the app\'s Sheet', () => {
  it('portrait: a bottom sheet, modal, named by its title, with the page behind it inert', () => {
    narrow()
    render(<Page />)
    openIt()
    const panel = dialog()
    expect(panel.hasAttribute('data-sheet-panel')).toBe(true)
    expect(panel).toHaveAccessibleName('Report a problem')
    expect(panel.getAttribute('aria-modal')).toBe('true')
    expect(panel.className).toMatch(/panel_bottom-sheet/)
    expect(panel.className).toContain('uct-sig')
    expect(document.querySelector('[data-report-card]')).toBeNull()
    expect(document.querySelector('main').closest('[inert]')).not.toBeNull()
    expect(document.body.style.overflow).toBe('hidden')
    expect(screen.getByRole('heading', { name: 'Report a problem' })).toBeTruthy()
  })

  it('a landscape tablet window: docked beside the page, not modal, the page live', () => {
    narrow({ dock: true })
    render(<Page />)
    openIt()
    const panel = dialog()
    expect(panel.className).toMatch(/panel_docked/)
    expect(panel.getAttribute('aria-modal')).toBe('false')
    expect(document.querySelector('main').closest('[inert]')).toBeNull()
    expect(document.body.style.overflow).toBe('')
  })

  it('rotating out of the docked window makes the SAME open panel a bottom sheet, and back', () => {
    narrow({ dock: true })
    render(<Page />)
    openIt()
    const words = screen.getByLabelText('Words')
    fireEvent.change(words, { target: { value: 'half a thought' } })
    flip({ dock: false })
    expect(dialog().className).toMatch(/panel_bottom-sheet/)
    expect(dialog().getAttribute('aria-modal')).toBe('true')
    expect(screen.getByLabelText('Words')).toBe(words)
    expect(words.value).toBe('half a thought')
    flip({ dock: true })
    expect(dialog().className).toMatch(/panel_docked/)
  })

  it('closing the sheet hands focus back to the opener', () => {
    narrow()
    render(<Page />)
    const opener = openIt()
    screen.getByLabelText('Words').focus()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('Escape closes the sheet', () => {
    narrow()
    const onClose = vi.fn()
    render(<Page onCloseSpy={onClose} />)
    openIt()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('another dialog is up (overModal)', () => {
  it('wide: a modal Sheet over it, never the card under its scrim', () => {
    render(<Page overModal />)
    openIt()
    const panel = dialog()
    expect(panel.hasAttribute('data-sheet-panel')).toBe(true)
    expect(panel.className).toMatch(/panel_modal/)
    expect(panel.getAttribute('aria-modal')).toBe('true')
    expect(document.querySelector('[data-report-card]')).toBeNull()
    expect(scrims()).toHaveLength(1)
  })

  it('narrow: a bottom sheet even in a window that would dock it', () => {
    narrow({ dock: true })
    render(<Page overModal />)
    openIt()
    expect(dialog().className).toMatch(/panel_bottom-sheet/)
    expect(dialog().getAttribute('aria-modal')).toBe('true')
  })
})

// The Help menu's row, the stars popup's door and the error screen each NAME the control that focus goes back to; it
// is not always the one that had focus when the panel opened.
describe.each([
  ['the card', () => wide(), false],
  ['the bottom sheet', () => narrow(), false],
  ['the docked pane', () => narrow({ dock: true }), false],
  ['the modal over another dialog', () => wide(), true],
])('⛔ the opener that was NAMED gets focus back: %s', (_name, size, overModal) => {
  function Named() {
    const [open, setOpen] = useState(false)
    const [opener, setOpener] = useState(null)
    return (
      <main>
        <button ref={setOpener}>Help</button>
        <button onClick={() => setOpen(true)}>somewhere else</button>
        {open && (
          <ReportFrame title="Report a problem" overModal={overModal} returnTo={opener} onClose={() => setOpen(false)}>
            <textarea aria-label="Words" />
          </ReportFrame>
        )}
      </main>
    )
  }

  it('not the control that happened to have focus when the panel opened', () => {
    size()
    render(<Named />)
    const other = screen.getByText('somewhere else')
    other.focus()
    fireEvent.click(other)
    screen.getByLabelText('Words').focus()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Help' }))
  })
})

describe('the layout prop', () => {
  it('a caller that already knows the layout decides it', () => {
    render(<ReportFrame title="Share an idea" layout="bottom-sheet" onClose={() => {}}><p>body</p></ReportFrame>)
    expect(dialog().className).toMatch(/panel_bottom-sheet/)
    act(() => {})
  })
})
