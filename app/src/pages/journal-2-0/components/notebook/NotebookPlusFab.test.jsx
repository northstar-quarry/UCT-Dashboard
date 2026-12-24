// S12 + VIS-4 (audit 2026-11-05, M9): ONE floating "+" on a phone's Notebook, with a Sheet of quick doors, replacing
// the five floating buttons (the Compass orb and its Train Me, paperclip and agent menu, and the Help "?") on
// Notebook routes only. Fix round 1: the sheet is its own chunk (NotebookPlusSheet, fetched on first open); the Help
// row opens the Help menu; the orb's "in a call" attribute is pinned by a RENDERED test
// (FloatingOrb.coachmark.test.jsx). ⛔ jsdom lays nothing out: the phone-only drawing is pinned on the stylesheets.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { useRef, useState } from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import NotebookPlusFab, { NOTEBOOK_ROUTE_ATTR } from './NotebookPlusFab'
import NotebookPlusSheet from './NotebookPlusSheet'
import { OPEN_FEEDBACK_EVENT } from '../../../../components/feedbackDoor'
import { uiconSvgString } from '../../../../components/ui/UIcon'

/** The shapes the icon set draws for `name` (the registry's own markup, stroked in currentColor). */
const glyphShapes = (name) => {
  const host = document.createElement('div')
  host.innerHTML = uiconSvgString(name)
  return host.querySelector('svg')?.innerHTML
}

afterEach(cleanup)
function Where() { const l = useLocation(); return <output data-testid="where">{l.pathname}</output> }
function Harness(props) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  return (
    <>
      <NotebookPlusFab ref={ref} open={open} onOpen={() => setOpen(true)} />
      <NotebookPlusSheet open={open} onClose={() => setOpen(false)} returnFocusTo={ref} onQuickNote={vi.fn()} {...props} />
    </>
  )
}
const mount = (props = {}) => render(
  <MemoryRouter initialEntries={['/journal/notebook']}><Harness {...props} /><Where /></MemoryRouter>,
)
const open = () => { fireEvent.click(screen.getByRole('button', { name: 'Add to your notebook' })); return screen.getByRole('dialog', { name: 'Add' }) }

describe('the floating "+"', () => {
  it('opens a sheet of Quick note, Voice note, Photo, Ask your Notebook and Help (every gate on)', () => {
    mount({ onVoiceNote: vi.fn(), onPhoto: vi.fn(), onAskNotebook: vi.fn() })
    const sheet = open()
    expect(screen.getByRole('button', { name: 'Add to your notebook' })).toHaveAttribute('aria-expanded', 'true')
    for (const name of ['Quick note', 'Voice note', 'Ask your Notebook', 'Help']) {
      expect(within(sheet).getByRole('button', { name })).toBeTruthy()
    }
    expect(within(sheet).getByLabelText('Photo / chart screenshot')).toHaveAttribute('type', 'file')
    // Task 1 fix round 1: the rows, exactly and in order, so an "Ask AI" row (the Compass door this replaced) cannot
    // come back beside the new one unseen.
    const rows = [...sheet.querySelectorAll('[class*="rows"] > button, [class*="rows"] > label')].map((el) => el.textContent.trim())
    expect(rows).toEqual(['Quick note', 'Voice note', 'Photo / chart screenshot', 'Ask your Notebook', 'Help'])
  })

  // Release 2 of Help (2026-12-23): the row read "Help & feedback", the removed corner button's name. It opens the one
  // Help menu, so it is named and drawn as every other door to that menu is (the rail's Help row, More's Help button).
  it('the Help row is named "Help", nothing more, and draws the Help glyph', () => {
    mount()
    const sheet = open()
    const row = within(sheet).getByRole('button', { name: 'Help' })   // the whole name: not "Help & feedback"
    expect(row.querySelector('svg').innerHTML).toBe(glyphShapes('help'))
    expect(glyphShapes('help')).not.toBe(glyphShapes('info'))           // CONTROL: the two glyphs are different drawings
  })

  // Simplify pass 2 (A8): the row was "Ask AI" and opened Compass (the voice coach page). It is the Notebook's own
  // Ask now, the same door as the list's More row "Ask your Notebook", and it never leaves the Notebook.
  it('each row runs its door: Quick note creates, Ask your Notebook opens the Notebook\'s Ask, Help opens the Help menu', async () => {
    const onQuickNote = vi.fn()
    const onAskNotebook = vi.fn()
    const feedback = vi.fn()
    window.addEventListener(OPEN_FEEDBACK_EVENT, feedback)
    mount({ onQuickNote, onAskNotebook })
    fireEvent.click(within(open()).getByRole('button', { name: 'Quick note' }))
    expect(onQuickNote).toHaveBeenCalledTimes(1)
    fireEvent.click(within(open()).getByRole('button', { name: 'Ask your Notebook' }))
    expect(onAskNotebook).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('where').textContent).toBe('/journal/notebook')
    expect(screen.queryByRole('dialog', { name: 'Add' })).toBeNull()
    fireEvent.click(within(open()).getByRole('button', { name: 'Help' }))
    await waitFor(() => expect(feedback).toHaveBeenCalledTimes(1))   // on the next frame (fix round 2, N2)
    expect(feedback.mock.calls[0][0].detail.mode).toBe('menu')       // the Help menu, not the report panel
    window.removeEventListener(OPEN_FEEDBACK_EVENT, feedback)
  })

  it('Photo / chart screenshot is the file input label (the picker opens inside the tap) and hands the file on', () => {
    const onPhoto = vi.fn()
    mount({ onPhoto })
    const input = within(open()).getByLabelText('Photo / chart screenshot')
    expect(input).toHaveAttribute('accept', 'image/*')
    const f = new File(['x'], 'chart.png', { type: 'image/png' })
    fireEvent.change(input, { target: { files: [f] } })
    expect(onPhoto).toHaveBeenCalledWith(f)
    expect(screen.queryByRole('dialog', { name: 'Add' })).toBeNull()
  })

  it('a gate that is off leaves no row that opens nothing', () => {
    mount()
    const sheet = open()
    expect(within(sheet).queryByRole('button', { name: 'Voice note' })).toBeNull()
    expect(within(sheet).queryByRole('button', { name: 'Ask your Notebook' })).toBeNull()
    expect(within(sheet).queryByLabelText('Photo / chart screenshot')).toBeNull()
    expect(within(sheet).getByRole('button', { name: 'Help' })).toBeTruthy()
  })

  it('marks <html> while the Notebook is on screen, and clears it after', () => {
    const view = mount()
    expect(document.documentElement.hasAttribute(NOTEBOOK_ROUTE_ATTR)).toBe(true)
    view.unmount()
    expect(document.documentElement.hasAttribute(NOTEBOOK_ROUTE_ATTR)).toBe(false)
  })
})

describe('the stylesheets: phone-only, and the five floating buttons give way on the Notebook only', () => {
  const css = (p) => readFileSync(join(process.cwd(), 'src', p), 'utf8')
  it('the "+" is drawn only at <=640 px, and steps up above an orb in a call', () => {
    const fab = css('pages/journal-2-0/components/notebook/NotebookPlusFab.module.css')
    expect(fab).toMatch(/^\.fab \{\s*display: none;\s*\}/m)
    expect(fab).toMatch(/@media \(max-width: 640px\) \{\s*\.fab \{\s*position: fixed;/)
    expect(fab).toMatch(/:global\(html\[data-orb-in-session\]\) \.fab \{\s*bottom: calc\(100px/)
    expect(fab).not.toMatch(/:has\(/)   // fix round 2 (N6): no document-wide :has()
  })
  it('the orb cluster gives way on the phone Notebook unless a call is live or failing', () => {
    expect(css('components/voice/FloatingOrb.module.css'))
      .toMatch(/@media \(max-width: 640px\) \{\s*:global\(html\[data-notebook-route\]\) \.orbCluster:not\(\[data-in-session\]\) \{\s*display: none;/)
  })
  // Release 2 of Help (2026-12-23): the corner Help "?" is deleted on every page, so it has nothing left to give
  // way with. The "+" sheet's "Help" row (above) still opens the Help menu.
  it('the Help "?" is gone: no stylesheet of it is left', () => {
    expect(() => css('components/FeedbackWidget.module.css')).toThrow(/ENOENT/)
    expect(() => css('components/voice/FloatingOrb.module.css')).not.toThrow()   // CONTROL: the probe reads the tree
  })
})
