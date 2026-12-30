// One broken piece breaks alone: a card says so in its place and the other cards stay; a window is closed and a message says so.
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const cards = vi.hoisted(() => ({ broken: 'net-pnl' }))
vi.mock('react-grid-layout', () => ({ default: ({ children }) => <div>{children}</div>, WidthProvider: C => C }))
vi.mock('react-grid-layout/css/styles.css', () => ({}))
vi.mock('../board/PartWidget', () => ({ default: ({ part }) => <div data-testid="part-widget" data-part={part} />, BOUND_PARTS: [] }))
vi.mock('../board/EngineWidget', () => ({ default: ({ title }) => { if (title === cards.broken) throw new Error('boom'); return <p>{`${title} is drawn`}</p> } }))
import Guard, { WINDOW_STOPPED, WindowGuard } from './Guard'
import JournalBoard from '../board/JournalBoard'
import { boardFromPreset, isPlaced } from '../board/boardModel'
import { PRESETS } from '../board/presets'
import { TYPES, widgetDef, widgetTitle } from '../board/widgetRegistry'

const Piece = ({ fail }) => { if (fail.current) throw fail.current; return <p>the piece</p> }

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  sessionStorage.setItem('uct:staleChunkReload', String(Date.now()))       // a page that has just reloaded itself does not again
})
afterEach(() => { vi.restoreAllMocks(); sessionStorage.clear(); cards.broken = 'net-pnl' })

describe('a card or a page', () => {
  it('says what stopped, and Try again draws it anew', () => {
    const fail = { current: new Error('boom') }
    render(<><Guard name="Recent trades"><Piece fail={fail} /></Guard><p>its neighbour</p></>)
    expect(screen.getByRole('status').textContent).toContain('Recent trades stopped working.')
    expect(screen.getByText('its neighbour')).toBeTruthy()
    fail.current = null
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(screen.getByText('the piece')).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('new data tries again by itself', () => {
    const fail = { current: new Error('boom') }
    const { rerender } = render(<Guard name="this page" resetKey="a"><Piece fail={fail} /></Guard>)
    expect(screen.getByRole('status').textContent).toContain('This page stopped working.')
    fail.current = null
    rerender(<Guard name="this page" resetKey="b"><Piece fail={fail} /></Guard>)
    expect(screen.getByText('the piece')).toBeTruthy()
  })

  it('a file that could not be fetched is a load that failed, not a fault', () => {
    render(<Guard name="Recent trades"><Piece fail={{ current: new Error('Failed to fetch dynamically imported module: /assets/x.js') }} /></Guard>)
    expect(screen.getByRole('status').textContent).toContain("Couldn't load Recent trades.")
  })
})

describe('a board', () => {
  it('one card that breaks keeps its name and its menu, and every other card is drawn', () => {
    const board = boardFromPreset(PRESETS.find(p => p.id === 'overview'), 'b-1', TYPES)
    const engine = board.widgets.filter(isPlaced).filter(w => !widgetDef(w.type).part && !widgetDef(w.type).strip).map(widgetTitle)
    cards.broken = engine[0]
    render(<MemoryRouter><JournalBoard board={board} cards={{}} view={{ range: { kind: 'all' }, accountId: 'a', scope: null }} api={{}} onSettings={() => {}} /></MemoryRouter>)
    const broken = screen.getByRole('region', { name: engine[0] })
    expect(broken.textContent).toContain(`${engine[0]} stopped working.`)
    expect(broken.querySelector(`[aria-label="Options for ${engine[0]}"]`)).toBeTruthy()
    expect(document.querySelectorAll('[data-load-failed]')).toHaveLength(1)
    expect(screen.getAllByText(/ is drawn$/).length).toBeGreaterThan(3)
  })
})

describe('a window', () => {
  function Page({ fail }) {
    const [open, setOpen] = useState(null)
    return (
      <>
        <button type="button" onClick={() => setOpen('form')}>Open it</button>
        <WindowGuard open={open} onClose={() => setOpen(null)}>{open && <Piece fail={fail} />}</WindowGuard>
        <p>the page</p>
      </>
    )
  }
  it('is closed with a message, the page stays, and it opens again', () => {
    vi.useFakeTimers()
    const fail = { current: new Error('boom') }
    render(<Page fail={fail} />)
    fireEvent.click(screen.getByText('Open it'))
    expect(screen.getByRole('status').textContent).toContain(WINDOW_STOPPED)
    expect(screen.getByText('the page')).toBeTruthy()
    fail.current = null
    fireEvent.click(screen.getByText('Open it'))
    expect(screen.getByText('the piece')).toBeTruthy()
    act(() => { vi.advanceTimersByTime(5000) })
    expect(screen.getByRole('status')).toBeTruthy()          // what went wrong stands longer than "Saved" (Toast.jsx)
    act(() => { vi.advanceTimersByTime(4000) })
    expect(screen.queryByRole('status')).toBeNull()
    vi.useRealTimers()
  })
})
