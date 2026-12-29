import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { SWRConfig } from 'swr'

const navSpy = vi.fn()
vi.mock('react-router-dom', () => ({ useNavigate: () => navSpy }))

import NoteBacklinksSection from './NoteBacklinksSection'
import { SplitViewContext, NotePaneContext } from '../../lib/splitView'

const PAYLOAD = {
  title: 'Cup and handle',
  count: 2,
  skipped: null,
  notes: [
    { id: 'a1', title: 'Tuesday', updatedAt: '2026-09-22', occurrences: 1,
      snippet: { before: 'NVDA formed a ', match: 'cup and handle', after: ' on the daily.' } },
    { id: 'b2', title: 'Setups', updatedAt: '2026-09-21', occurrences: 3,
      snippet: { before: '…a clean ', match: 'Cup and Handle', after: ' again' } },
  ],
}

// The rows live in the note's "Links" fold, beside the notes that do link here (none in this file).
vi.mock('../../hooks/useNoteBacklinksList', () => ({ default: () => ({ count: 0, notes: [], isLoading: false, error: null }) }))
vi.mock('../../hooks/useNoteRelatedFrom', () => ({ default: () => ({ count: 0, notes: [], isLoading: false, error: null }) }))

let fetchSpy
function respond(body, ok = true) {
  fetchSpy = vi.fn(() => Promise.resolve({ ok, json: () => Promise.resolve(body) }))
  vi.stubGlobal('fetch', fetchSpy)
}
const theFold = () => screen.findByRole('button', { name: /^Links.*Unlinked mentions 2$/ })

function renderIt(noteId = 'n1') {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <NoteBacklinksSection noteId={noteId} />
    </SWRConfig>,
  )
}

beforeEach(() => {
  navSpy.mockClear()
  window.localStorage.clear()   // CollapsibleSection persists open/closed by id
})
afterEach(() => { vi.unstubAllGlobals() })

describe('UnlinkedMentions', () => {
  it('asks the server about this note', async () => {
    respond(PAYLOAD)
    renderIt('note 7')
    await theFold()
    expect(fetchSpy.mock.calls[0][0]).toBe('/api/j2/notes/note%207/unlinked-mentions')
  })

  it('renders nothing when there are no mentions, when the title was too short, and on an error', async () => {
    respond({ title: 'x', count: 0, notes: [], skipped: null })
    const a = renderIt()
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled())
    expect(a.container).toBeEmptyDOMElement()
    a.unmount()

    respond({ title: 'AI', count: 0, notes: [], skipped: 'short-title' })
    const b = renderIt()
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled())
    expect(b.container).toBeEmptyDOMElement()
    b.unmount()

    // ⛔ Wave 10 F7 (Part A, 5d): an ERROR is not "no mentions" -- it is said, in one sentence.
    respond({ detail: 'nope' }, false)
    renderIt()
    expect(await screen.findByText("Couldn't load the notes that mention this one.")).toBeInTheDocument()
  })

  it('shows each snippet with the match highlighted, and Open goes to that note', async () => {
    respond(PAYLOAD)
    renderIt()
    fireEvent.click(await theFold())
    const marks = document.querySelectorAll('mark')
    expect([...marks].map((m) => m.textContent)).toEqual(['cup and handle', 'Cup and Handle'])
    expect(marks[0].parentElement.textContent).toBe('NVDA formed a cup and handle on the daily.')
    expect(screen.getByText('3 mentions')).toBeTruthy()
    expect(screen.getByText('They name “Cup and handle” without a link. Open one to add it there.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open Setups' }))
    expect(navSpy).toHaveBeenCalledWith('/journal/notebook?note=b2')
  })

  it('offers Open ONLY — no "Link it", and nothing here ever writes', async () => {
    // The v1 decision, railed: linking from here would be a second writer
    // into another note, and the offline layer forks that note.
    respond(PAYLOAD)
    renderIt()
    fireEvent.click(await theFold())
    const list = screen.getByRole('list', { name: 'Notes that mention this one' })
    const buttons = within(list).getAllByRole('button')
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Open Tuesday', 'Open Setups'])
    // (The fold "Links" is not a link control: it opens the list.)
    expect(screen.queryByRole('button', { name: /^link\b|link it|add link/i })).toBeNull()
    for (const b of buttons) fireEvent.click(b)
    for (const [, init] of fetchSpy.mock.calls) {
      expect((init?.method || 'GET').toUpperCase()).toBe('GET')
    }
  })

  // Wave 7 carry-over M-3: "Open" follows the split view like every other
  // note link inside a pane (NoteBacklinksSection, NoteLinkView,
  // RelationPropertyValue) -- a bare navigate() replaced the WHOLE split with
  // the opened note and closed the side pane the member was working in.
  it('opens in THIS pane when the page is split, and never replaces the route', async () => {
    respond(PAYLOAD)
    const paneOpen = vi.fn()
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <SplitViewContext.Provider value={{ canSplit: true, openToSide: vi.fn() }}>
          <NotePaneContext.Provider value={{ pane: 'side', open: paneOpen }}>
            <NoteBacklinksSection noteId="n1" />
          </NotePaneContext.Provider>
        </SplitViewContext.Provider>
      </SWRConfig>,
    )
    fireEvent.click(await theFold())
    fireEvent.click(screen.getByRole('button', { name: 'Open Setups' }))
    expect(paneOpen).toHaveBeenCalledWith('b2')
    expect(navSpy).not.toHaveBeenCalled()
  })

  it('opens BESIDE on Ctrl/Cmd+click where the page can split', async () => {
    respond(PAYLOAD)
    const openToSide = vi.fn()
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <SplitViewContext.Provider value={{ canSplit: true, openToSide }}>
          <NoteBacklinksSection noteId="n1" />
        </SplitViewContext.Provider>
      </SWRConfig>,
    )
    fireEvent.click(await theFold())
    fireEvent.click(screen.getByRole('button', { name: 'Open Tuesday' }), { ctrlKey: true, button: 0 })
    expect(openToSide).toHaveBeenCalledWith('a1')
    expect(navSpy).not.toHaveBeenCalled()
    // Control: a plain click on the same row still takes the route.
    fireEvent.click(screen.getByRole('button', { name: 'Open Tuesday' }))
    expect(navSpy).toHaveBeenCalledWith('/journal/notebook?note=a1')
  })

  it('renders nothing without a note id and never fetches', () => {
    respond(PAYLOAD)
    const { container } = render(
      <SWRConfig value={{ provider: () => new Map() }}><NoteBacklinksSection noteId={null} /></SWRConfig>,
    )
    expect(container).toBeEmptyDOMElement()
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
