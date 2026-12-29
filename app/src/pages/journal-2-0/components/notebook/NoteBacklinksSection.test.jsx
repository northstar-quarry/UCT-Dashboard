import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'

const navSpy = vi.fn()
vi.mock('react-router-dom', () => ({ useNavigate: () => navSpy }))

let hookResult
let related
vi.mock('../../hooks/useNoteBacklinksList', () => ({ default: () => hookResult }))
vi.mock('../../hooks/useNoteRelatedFrom', () => ({ default: () => related }))
let mentions
vi.mock('./UnlinkedMentions', async (original) => ({ ...(await original()), useUnlinkedMentions: () => mentions }))

import NoteBacklinksSection from './NoteBacklinksSection'
import { SplitViewContext } from '../../lib/splitView'

const NONE = { count: 0, notes: [], isLoading: false, error: null, refresh: () => {} }

beforeEach(() => {
  navSpy.mockClear()
  hookResult = NONE
  related = NONE
  mentions = { ...NONE, title: 'This note' }
  // CollapsibleSection persists its open/closed state to REAL localStorage (one preference for every note), so a click
  // that opens the section in one test would leak into the next as an already-open initial state without this.
  window.localStorage.clear()
})

const openLinks = () => fireEvent.click(screen.getByRole('button', { name: /^Links/ }))

describe('NoteBacklinksSection', () => {
  it('renders nothing while loading', () => {
    hookResult = { count: 0, notes: [], isLoading: true, error: null }
    const { container } = render(<NoteBacklinksSection noteId="n1" />)
    expect(container).toBeEmptyDOMElement()
  })

  // ⛔ Wave 10 F7 (Part A, 5d): this used to render NOTHING on a fetch error -- an empty space
  // that reads as "no note links here". It says so now, in one compact sentence (it blocks
  // nothing: the note above it is whole).
  it('says so on a fetch error, in one sentence, never an empty space', () => {
    hookResult = { count: 0, notes: [], isLoading: false, error: new Error('500'), refresh: vi.fn() }
    render(<NoteBacklinksSection noteId="n1" />)
    expect(screen.getByRole('status')).toHaveTextContent("Couldn't load the notes that link here.")
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(hookResult.refresh).toHaveBeenCalled()
  })

  it('renders nothing when there are zero backlinks', () => {
    hookResult = { count: 0, notes: [], isLoading: false, error: null }
    const { container } = render(<NoteBacklinksSection noteId="n1" />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows one closed "Links" line with the count when backlinks exist', () => {
    hookResult = {
      count: 2, isLoading: false, error: null,
      notes: [
        { id: 'a', title: 'Source A', refs: 1 },
        { id: 'b', title: 'Source B', refs: 3 },
      ],
    }
    render(<NoteBacklinksSection noteId="n1" />)
    const fold = screen.getByRole('button', { name: /^Links/ })
    expect(fold).toHaveTextContent('Linked from 2')
    expect(fold).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Source A')).toBeNull()
  })

  it('expanding the section and clicking a row navigates to the source note', () => {
    hookResult = {
      count: 1, isLoading: false, error: null,
      notes: [{ id: 'a', title: 'Source A', refs: 1 }],
    }
    render(<NoteBacklinksSection noteId="n1" />)
    openLinks()
    fireEvent.click(screen.getByText('Source A'))
    expect(navSpy).toHaveBeenCalledWith('/journal/notebook?note=a')
  })

  it('shows a ref-count badge only when a source links more than once', () => {
    hookResult = {
      count: 1, isLoading: false, error: null,
      notes: [{ id: 'a', title: 'Source A', refs: 3 }],
    }
    render(<NoteBacklinksSection noteId="n1" />)
    openLinks()
    expect(screen.getByText('3×')).toBeTruthy()
  })

  it('shows the context snippet beneath the title when present (Obsidian "show more context" parity)', () => {
    hookResult = {
      count: 1, isLoading: false, error: null,
      notes: [{ id: 'a', title: 'Source A', refs: 1, context: 'Worth revisiting this thesis' }],
    }
    render(<NoteBacklinksSection noteId="n1" />)
    openLinks()
    expect(screen.getByText('Source A')).toBeTruthy()
    expect(screen.getByText('Worth revisiting this thesis')).toBeTruthy()
  })

  it('renders no context line when the backend sends none (link alone in its block, or a parse failure)', () => {
    hookResult = {
      count: 1, isLoading: false, error: null,
      notes: [{ id: 'a', title: 'Source A', refs: 1, context: null }],
    }
    const { container } = render(<NoteBacklinksSection noteId="n1" />)
    openLinks()
    expect(screen.getByText('Source A')).toBeTruthy()
    expect(container.querySelector('[class*="rowContext"]')).toBeNull()
  })
})

// The three kinds of link stand in one fold; a kind without notes is not named at all.
describe('NoteBacklinksSection: one fold for every kind of link', () => {
  it('the closed line counts each kind, and each kind is a named part with its own rows', () => {
    hookResult = { ...NONE, count: 1, notes: [{ id: 'a', title: 'Source A', refs: 1 }] }
    related = { ...NONE, count: 1, notes: [{ id: 'r', title: 'AMD thesis', properties: ['Peers', 'Supply chain'] }] }
    mentions = { ...NONE, title: 'NVDA', count: 2, notes: [
      { id: 'm1', title: 'Tuesday', occurrences: 1, snippet: { before: 'Bought ', match: 'nvda', after: ' today' } },
      { id: 'm2', title: 'Setups', occurrences: 3, snippet: null },
    ] }
    render(<NoteBacklinksSection noteId="n1" />)
    expect(screen.getAllByRole('button')).toHaveLength(1)
    expect(screen.getByRole('button', { name: /^Links/ })).toHaveTextContent('Linked from 1 · Related 1 · Unlinked mentions 2')
    openLinks()
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(['Linked from', 'Related', 'Unlinked mentions'])
    expect(within(screen.getByRole('region', { name: 'Related' })).getByText('Peers · Supply chain')).toBeTruthy()
    expect(within(screen.getByRole('region', { name: 'Unlinked mentions' })).getByText('3 mentions')).toBeTruthy()
    fireEvent.click(screen.getByText('AMD thesis'))
    expect(navSpy).toHaveBeenCalledWith('/journal/notebook?note=r')
  })

  it('a kind without notes is not named, and a failed one is said beside the ones that loaded', () => {
    hookResult = { ...NONE, count: 1, notes: [{ id: 'a', title: 'Source A', refs: 1 }] }
    related = { ...NONE, error: new Error('500'), refresh: vi.fn() }
    render(<NoteBacklinksSection noteId="n1" />)
    expect(screen.getByRole('button', { name: /^Links/ })).toHaveTextContent(/^LinksLinked from 1$/)
    expect(screen.getByRole('status')).toHaveTextContent("Couldn't load the notes related to this one.")
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(related.refresh).toHaveBeenCalled()
  })

  it('open or closed is one choice for every note', () => {
    hookResult = { ...NONE, count: 1, notes: [{ id: 'a', title: 'Source A', refs: 1 }] }
    const { unmount } = render(<NoteBacklinksSection noteId="n1" />)
    openLinks()
    unmount()
    render(<NoteBacklinksSection noteId="n2" />)
    expect(screen.getByText('Source A')).toBeTruthy()
  })
})

// Wave 6 (lane E, item 7): Ctrl/Cmd+click a "Linked from" row opens the source
// note beside the one being read (desktop split view).
describe('NoteBacklinksSection — split view', () => {
  it('Ctrl+click opens the source note beside; a plain click still navigates', () => {
    hookResult = { count: 1, isLoading: false, error: null, notes: [{ id: 'a', title: 'Source A', refs: 1 }] }
    const openToSide = vi.fn()
    render(
      <SplitViewContext.Provider value={{ canSplit: true, openToSide }}>
        <NoteBacklinksSection noteId="n1" />
      </SplitViewContext.Provider>,
    )
    openLinks()
    fireEvent.click(screen.getByText('Source A'), { ctrlKey: true })
    expect(openToSide).toHaveBeenCalledWith('a')
    expect(navSpy).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Source A'))
    expect(navSpy).toHaveBeenCalledWith('/journal/notebook?note=a')
  })
})
