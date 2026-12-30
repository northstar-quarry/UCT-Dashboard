// A phone's column of cards: a card holds the room it took last time from the first paint, and the open book's card
// starts from the room its first rows take, so the cards under it are not pushed down when the numbers arrive (2026-12-23). Neither
// is a rule for good: a book with one position is as tall as one position (2026-12-28; it used to keep 480 px, mostly empty).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('react-grid-layout', () => ({ default: ({ children }) => <div>{children}</div>, WidthProvider: C => C }))
vi.mock('react-grid-layout/css/styles.css', () => ({}))
vi.mock('./PartWidget', () => ({ default: ({ part }) => <div data-testid="part-widget" data-part={part} />, BOUND_PARTS: [] }))
import JournalBoard from './JournalBoard'
import { boardFromPreset, inOrder, isPlaced } from './boardModel'
import { ROOM_KEY, SETTLED_MS, forgetRooms, keepRoom } from './keptRoom'
import { PRESETS } from './presets'
import { TYPES } from './widgetRegistry'

const VIEW = { range: { kind: 'all' }, accountId: 'acc-1', scope: null }
const TODAY = boardFromPreset(PRESETS.find(p => p.id === 'today'), 'b-1', TYPES)
const draw = (board = TODAY) => render(<MemoryRouter><JournalBoard board={board} cards={{}} view={VIEW} phone api={{}} onSettings={() => {}} /></MemoryRouter>)
const rooms = () => [...screen.getByTestId('journal-board').children].map(e => e.style.minHeight)
// The cards of the column, in order: two widgets that share a place are one card.
const CARDS = inOrder(TODAY.widgets.filter(isPlaced))
const at = type => CARDS.findIndex(w => w.type === type)

beforeEach(() => { window.localStorage.removeItem(ROOM_KEY); forgetRooms() })
afterEach(() => { vi.useRealTimers() })

describe('a phone column', () => {
  it('first visit: the open book starts from the room of its first rows, a card that is as tall as what it says from none', () => {
    draw()
    expect(rooms()).toHaveLength(CARDS.length)
    expect(CARDS.length).toBeLessThan(TODAY.widgets.length)
    expect(rooms()[at('open-book')]).toBe('340px')
    expect(rooms()[at('recent-trades')]).toBe('')
  })
  it('once it has its data it is as tall as what it says', () => {
    vi.useFakeTimers()
    draw()
    expect(rooms()[at('open-book')]).toBe('340px')
    act(() => { vi.advanceTimersByTime(SETTLED_MS + 10) })
    expect(rooms()[at('open-book')]).toBe('')
  })
  it('next visit: every card starts at the height it had', () => {
    const id = t => TODAY.widgets.find(w => w.type === t).id
    keepRoom(`card:${id('open-book')}`, 900); keepRoom(`card:${id('recent-trades')}`, 854)
    draw()
    expect(rooms()[at('open-book')]).toBe('900px')
    expect(rooms()[at('recent-trades')]).toBe('854px')
  })
  it('small figure tiles stand two to a row, their settings in the menu; an odd one keeps the whole row', () => {
    const over = boardFromPreset(PRESETS.find(p => p.id === 'day'), 'b-3', TYPES)
    const halves = () => [...document.querySelectorAll('[data-half]')].map(e => e.querySelector('[data-widget]').getAttribute('data-widget'))
    const { unmount } = draw(over)
    expect(halves()).toHaveLength(4)
    expect(document.querySelectorAll('[data-half] [data-slim]')).toHaveLength(4)
    expect(document.querySelectorAll('[data-half] header button')).toHaveLength(4)       // one button each
    fireEvent.click(document.querySelector('[data-half] [aria-label^="Options for"]'))
    expect(screen.getByRole('menuitem', { name: /^Settings for / })).toBeTruthy()
    const first = halves()[0]
    unmount()
    draw({ ...over, widgets: over.widgets.filter(w => w.type !== first) })
    expect(halves()).toHaveLength(2)
  })
  it('a card with its title off shows it here: its buttons are always out, and lay over the figures', () => {
    const risk = boardFromPreset(PRESETS.find(p => p.id === 'risk'), 'b-4', TYPES)
    const strip = () => document.querySelector('[data-widget="open-summary"]')
    const { unmount } = draw(risk)
    expect(strip().getAttribute('data-head')).toBeNull()
    unmount()
    render(<MemoryRouter><JournalBoard board={risk} cards={{}} view={VIEW} api={{}} onSettings={() => {}} /></MemoryRouter>)
    expect(strip().getAttribute('data-head')).toBe('off')           // CONTROL: a wide board keeps it off
  })
  it('a card that shows another of its tabs takes that tab\'s room, not the open book\'s', () => {
    const trades = boardFromPreset(PRESETS.find(p => p.id === 'trades'), 'b-2', TYPES)
    const log = trades.widgets.find(w => w.type === 'trade-log')
    const book = trades.widgets.find(w => w.type === 'open-book')
    draw({ ...trades, widgets: trades.widgets.map(w => (w.id === book.id ? { ...w, opts: { ...w.opts, tab: log.id } } : w)) })
    expect(rooms()[0]).toBe('')
  })
})
