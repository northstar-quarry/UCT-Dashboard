import { render, screen, waitFor, fireEvent, within, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { TEXT_COLOR_MENU_LABEL } from './TextColorMenu'
import { MQ } from '../../../../styles/breakpoints'
import { isFirstRunStageHeld } from '../../../../components/firstRun/firstRunStage'
import { formatButton, formatRows } from '../../lib/testing/note.testkit'

// The format bar on a PHONE (NoteEditorPage). It is the line the desktop has, sliding sideways, with Undo and Redo before it
// and the camera beside the picture; font, size, colour, quote, code, a file and the divider wait in "Aa". There is no
// second bar and no switch that unfolds one.
//
// jsdom applies no stylesheet, so "shown on the touch tier only" and "slides sideways" are CSS facts, railed in
// NoteEditorPage.calmToolbar.test.jsx and NoteEditorPage.phoneToolbarCss.test.js. What a rendered test holds here, through
// a REAL NoteEditorPage opened at phone width:
//   1. the line's order is the same as on a computer, touch tools aside;
//   2. a tool acts on the note from where it stands, and what "Aa" opened never outlives a lock;
//   3. the open editor holds the first-run stage on a phone, and only there.

const P = (t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })
const NOTE = {
  id: 'n1', title: 'Main note', subtitle: '', folderId: null, ticker: null,
  tags: [], heroImageUrl: null, updatedAt: '2026-01-01T00:00:00Z', isFavorite: false,
  bodyJson: { type: 'doc', content: [P('Start.')] },
}
// The note the page sees. A cell may swap it (locked / unlocked) and re-render; beforeEach resets it.
let CURRENT = NOTE
vi.mock('../../hooks/useJ2Notes', () => ({
  useJ2Note: () => ({ note: CURRENT, isLoading: false, update: vi.fn(), refresh: vi.fn() }),
  recordNoteOpened: vi.fn(),
  setNoteFavorite: vi.fn(),
}))
// Paid, so the toolbar mic renders too: it is one of the controls a phone must KEEP in the row.
vi.mock('../../../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' }, isPaid: true }) }))
vi.mock('../../hooks/useJ2NoteFolders', () => ({ default: () => ({ folders: [] }) }))
vi.mock('../VoiceInputButton', async () => {
  const React = await import('react')
  const Stub = React.forwardRef(function StubMic(_props, ref) {
    React.useImperativeHandle(ref, () => ({ available: true, start: () => true }))
    return <button type="button" aria-label="Start voice input" />
  })
  return { default: Stub }
})

Range.prototype.getClientRects = () => []
Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })

beforeEach(() => {
  CURRENT = NOTE
  global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }))
})
afterEach(() => { vi.clearAllMocks(); document.body.innerHTML = '' })

let rerenderPage = null
async function mountToolbar() {
  const NoteEditorPage = (await import('./NoteEditorPage')).default
  const div = document.createElement('div')
  document.body.appendChild(div)
  const page = () => <MemoryRouter><NoteEditorPage noteId="n1" onBack={vi.fn()} showBack /></MemoryRouter>
  const { rerender } = render(page(), { container: div })
  rerenderPage = () => rerender(page())
  await waitFor(() => {
    if (!div.querySelector('.ProseMirror')?.editor) throw new Error('editor not mounted')
  })
  const toolbar = within(div).getByRole('toolbar', { name: 'Editor toolbar' })
  // the lazy mic arrives in its own Suspense boundary
  await within(toolbar).findByRole('button', { name: 'Start voice input' })
  return toolbar
}

/** A matchMedia whose queries all answer `matches`, with 'change' listeners kept PER QUERY so
 *  a cell can fire the canonical phone query's change alone (other media hooks untouched). */
function mockMatchMedia(matches) {
  const listeners = new Map()
  const setFor = (q) => { if (!listeners.has(q)) listeners.set(q, new Set()); return listeners.get(q) }
  const original = window.matchMedia
  window.matchMedia = vi.fn((query) => ({
    matches, media: query, onchange: null,
    addEventListener: (type, fn) => { if (type === 'change') setFor(query).add(fn) },
    removeEventListener: (type, fn) => { if (type === 'change') setFor(query).delete(fn) },
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  }))
  const fire = (to) => act(() => { for (const fn of [...setFor(MQ.phone)]) fn({ matches: to, media: MQ.phone }) })
  return { phone: () => setFor(MQ.phone), fire, restore: () => { window.matchMedia = original } }
}
let mm = null
const onA = (matches) => { mm = mockMatchMedia(matches) }
afterEach(() => { mm?.restore(); mm = null })

const nameOf = (el) => (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim()
const controlsIn = (root) => [...root.querySelectorAll('button, select, input, textarea, a[href]')]
const touchOnly = (el) => Boolean(el.closest('[class*="touchTools"]'))
const LINE = ['Undo', 'Redo', 'Bold', 'Italic', 'Heading 1', 'Heading 2', 'Bulleted list', 'Numbered list', 'Checklist', 'Insert link',
  'Insert image', 'Scan a document with the camera', 'Start voice input', 'More formatting', 'Insert']

describe('the bar on a phone', () => {
  it('is one line with every tool in it, and only Undo, Redo and the camera are the touch tier\'s own', async () => {
    onA(true)
    const toolbar = await mountToolbar()
    expect(controlsIn(toolbar).map(nameOf)).toEqual(LINE)
    expect(controlsIn(toolbar).filter(touchOnly).map(nameOf)).toEqual(['Undo', 'Redo', 'Scan a document with the camera'])
    // no switch that unfolds a second bar, no second Insert
    expect(toolbar.querySelector('[data-format-toggle], [data-format-run], [data-format-open]')).toBeNull()
  }, 60000)

  it('CONTROL: a computer has the same elements in the same order', async () => {
    onA(false)
    const toolbar = await mountToolbar()
    expect(controlsIn(toolbar).map(nameOf)).toEqual(LINE)
  }, 60000)

  it('"Aa" holds everything that is not in the line, and nothing that is', async () => {
    onA(true)
    const toolbar = await mountToolbar()
    const rows = formatRows(within(toolbar)).map((el) => el.textContent.trim())
    expect(rows).toEqual(['Font', 'Size', TEXT_COLOR_MENU_LABEL, 'Quote', 'Code', 'Attach a file', 'Divider'])
    expect(rows.filter((r) => LINE.includes(r))).toEqual([])
  }, 60000)

  it('a tool acts on the note from where it stands (H1 toggles the heading), and keeps the caret in the note', async () => {
    onA(true)
    const toolbar = await mountToolbar()
    const h1 = within(toolbar).getByRole('button', { name: 'Heading 1' })
    expect(fireEvent.mouseDown(h1), 'the press does not take the focus out of the note').toBe(false)
    fireEvent.click(h1)
    await waitFor(() => expect(document.querySelector('.ProseMirror h1')?.textContent).toBe('Start.'))
  }, 60000)
})

describe('what "Aa" opened never outlives what it was opened on', () => {
  // M-5. Locking the note takes the bar away; on unlock it must come back closed, with nothing having moved focus into it.
  it('open -> lock -> unlock: the bar comes back with "Aa" closed', async () => {
    onA(true)
    const toolbar = await mountToolbar()
    fireEvent.click(formatButton(within(toolbar)))
    expect(formatButton(within(toolbar))).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('menu', { name: 'More formatting' })).toBeInTheDocument()

    CURRENT = { ...NOTE, locked: true }
    rerenderPage()
    // non-vacuity: the lock really took the bar away, so the reset below is a reset, not a no-op
    await waitFor(() => expect(screen.queryByRole('toolbar', { name: 'Editor toolbar' })).toBeNull())
    expect(screen.queryByRole('menu', { name: 'More formatting' })).toBeNull()

    CURRENT = { ...NOTE, locked: false }
    rerenderPage()
    const back = await screen.findByRole('toolbar', { name: 'Editor toolbar' })
    expect(formatButton(within(back))).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('menu', { name: 'More formatting' })).toBeNull()
  }, 60000)
})

// Round 2 (owner-delegated ruling a): on a phone the open editor holds the first-run stage, so no tip or coach card lies on it.
describe('the first-run stage follows the phone tier', () => {
  it('a change that leaves the phone tier releases it', async () => {
    onA(true)
    await mountToolbar()
    expect(isFirstRunStageHeld(), 'at phone width the open editor holds the first-run stage').toBe(true)
    expect(mm.phone().size, 'non-vacuity: something listens on the canonical phone query').toBeGreaterThan(0)
    mm.fire(false)
    expect(isFirstRunStageHeld(), 'widened past 640 px, the editor lets go of it').toBe(false)
  }, 60000)

  it('a change that enters the phone tier with the editor open claims it', async () => {
    onA(false)
    await mountToolbar()
    expect(isFirstRunStageHeld(), 'above 640 px the editor holds nothing').toBe(false)
    expect(mm.phone().size, 'non-vacuity: something listens on the canonical phone query').toBeGreaterThan(0)
    mm.fire(true)
    expect(isFirstRunStageHeld(), 'narrowed to a phone, the open editor now holds the stage').toBe(true)
  }, 60000)
})
