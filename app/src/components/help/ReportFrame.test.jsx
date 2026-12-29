// Where the report panel sits (Release 2 spec B4): a card when wide, docked in a landscape tablet window, a bottom
// sheet when narrow, a modal over another dialog. And who gets focus back.
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Sheet from '../mobile/Sheet'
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

// Every window of the Journal wears the member's theme (components/chart/menusOf.js); this one is graphite everywhere else.
describe('the theme of the page that opened it', () => {
  afterEach(() => document.documentElement.removeAttribute('data-journal-page'))
  const inJournal = () => document.documentElement.setAttribute('data-journal-page', '')
  const marked = () => [...document.querySelectorAll('[data-menus="theme"]')]
  it('the card: marked when the Journal opened it, not elsewhere', () => {
    inJournal()
    render(<Page startOpen />)
    expect(marked()).toEqual([dialog()])
    cleanup()
    document.documentElement.removeAttribute('data-journal-page')
    render(<Page startOpen />)
    expect(marked()).toEqual([])
    expect(dialog().hasAttribute('data-menus')).toBe(false)
  })
  it('it is read as it opens: it stays what it was when the member goes on to another page', () => {
    inJournal()
    const { rerender } = render(<Page startOpen />)
    document.documentElement.removeAttribute('data-journal-page')
    rerender(<Page startOpen />)
    expect(marked()).toEqual([dialog()])
  })
  it('the sheet of a narrow window, and a window that opens from inside it', () => {
    narrow()
    inJournal()
    render(
      <ReportFrame title="Report a problem" onClose={() => {}}>
        <Sheet open onClose={() => {}} title="Picture" ariaLabel="Picture"><p>the picture</p></Sheet>
      </ReportFrame>,
    )
    expect(scrims()).toHaveLength(2)
    for (const layer of scrims()) expect(layer).toHaveAttribute('data-menus', 'theme')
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

// ── Fix round (2026-12-23) ──────────────────────────────────────────────────────────────────────────────────────

describe('the card can hold focus itself', () => {
  it('⛔ a press on its own padding leaves focus in the card, never on the page body (where Escape would be dead)', () => {
    const onClose = vi.fn()
    render(<Page onCloseSpy={onClose} />)
    openIt()
    const card = dialog()
    expect(card.getAttribute('tabindex')).toBe('-1')       // focusable, and not a Tab stop
    card.focus()                                           // what a press on a non-control inside it does
    expect(document.activeElement).toBe(card)
    fireEvent.keyDown(card, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('Escape while an input method is composing', () => {
  it.each([
    ['isComposing', { isComposing: true }],
    ['keyCode 229 (what Safari reports)', { keyCode: 229 }],
  ])('⛔ %s: the key cancels the composition, and the card stays', (_name, init) => {
    const onClose = vi.fn()
    render(<Page onCloseSpy={onClose} />)
    openIt()
    const words = screen.getByLabelText('Words')
    words.focus()
    fireEvent.keyDown(words, { key: 'Escape', ...init })
    expect(onClose).not.toHaveBeenCalled()
    expect(dialog()).toBeTruthy()
    // CONTROL: the next Escape, with nothing composing, closes it
    fireEvent.keyDown(words, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

// The ticker popup is a layer on the body at z-index 8600, far above the card's rung (400) and the Sheet's (1000). A
// panel opened from a control inside it must be drawn above it, or the member presses the shortcut and sees nothing.
describe('⛔ opened from inside a layer above the app (the ticker popup): the panel is drawn above that layer', () => {
  const layers = []
  /** A layer on the body, like the popup's portal: not #root, not a sheet. Its z-index is inline, where jsdom reads it. */
  function layerAt(z) {
    const el = document.createElement('div')
    el.setAttribute('data-test-layer', '')
    el.style.position = 'fixed'
    el.style.zIndex = String(z)
    const button = document.createElement('button')
    button.textContent = 'inside the popup'
    el.appendChild(button)
    document.body.appendChild(el)
    layers.push(el)
    return button
  }
  /** The app's own root, with a control in it. */
  function appRoot() {
    const root = document.createElement('div')
    root.id = 'root'
    root.style.zIndex = '9000'          // even a z-index on the app root is not a layer to climb over
    const button = document.createElement('button')
    button.textContent = 'in the app'
    root.appendChild(button)
    document.body.appendChild(root)
    layers.push(root)
    return button
  }
  afterEach(() => { while (layers.length) layers.pop().remove() })

  const frame = (props) => (
    <ReportFrame title="Report a problem" onClose={() => {}} {...props}><textarea aria-label="Words" /></ReportFrame>
  )
  const scrim = () => document.querySelector('[data-sheet-panel]').parentElement

  it('the card: one above the layer its opener is in', () => {
    render(frame({ returnTo: layerAt(8600) }))
    expect(dialog().hasAttribute('data-report-card')).toBe(true)
    expect(dialog().style.zIndex).toBe('8601')
  })

  it('the bottom sheet: its scrim is one above the layer', () => {
    narrow()
    render(frame({ returnTo: layerAt(8600) }))
    expect(scrim().style.zIndex).toBe('8601')
  })

  it('the docked pane, and the modal over another dialog, the same', () => {
    narrow({ dock: true })
    const first = render(frame({ returnTo: layerAt(8600) }))
    expect(dialog().className).toMatch(/panel_docked/)
    expect(scrim().style.zIndex).toBe('8601')
    first.unmount()
    wide()
    render(frame({ returnTo: layerAt(8600), overModal: true }))
    expect(dialog().className).toMatch(/panel_modal/)
    expect(scrim().style.zIndex).toBe('8601')
  })

  it('no opener named (the shortcut, the command bar): the layer that holds focus as the panel opens', () => {
    const inside = layerAt(8600)
    inside.focus()
    render(frame({}))
    expect(dialog().style.zIndex).toBe('8601')
  })

  it('it is read once, as the panel opens: focus moving into the panel afterwards changes nothing', () => {
    const inside = layerAt(8600)
    inside.focus()
    const utils = render(frame({}))
    screen.getByLabelText('Words').focus()
    utils.rerender(frame({}))
    expect(dialog().style.zIndex).toBe('8601')
  })

  it('CONTROL: opened from the app itself, the panel keeps its own rung (no inline z-index at all)', () => {
    const first = render(frame({ returnTo: appRoot() }))
    expect(dialog().style.zIndex).toBe('')
    first.unmount()
    narrow()
    render(frame({ returnTo: appRoot() }))
    expect(scrim().style.zIndex).toBe('')
  })

  it('a layer between the two rungs lifts the card (400) and leaves the Sheet (1000) where it is, already above', () => {
    const first = render(frame({ returnTo: layerAt(500) }))
    expect(dialog().style.zIndex).toBe('501')
    first.unmount()
    narrow()
    render(frame({ returnTo: layerAt(500) }))
    expect(scrim().style.zIndex).toBe('')
  })

  it('a layer under the card\'s rung lifts nothing; one exactly on it is climbed over', () => {
    const first = render(frame({ returnTo: layerAt(300) }))
    expect(dialog().style.zIndex).toBe('')
    first.unmount()
    render(frame({ returnTo: layerAt(400) }))
    expect(dialog().style.zIndex).toBe('401')
  })

  it('an opener that has left the page lifts nothing (and does not throw)', () => {
    const gone = layerAt(8600)
    gone.remove()
    render(frame({ returnTo: gone }))
    expect(dialog().style.zIndex).toBe('')
  })
})
