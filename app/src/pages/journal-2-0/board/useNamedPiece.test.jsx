// A link that names a piece of a page ("Read recap", "Closed trades") ends on that piece, also where it stands below the screen.
import { useEffect, useRef } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-grid-layout', () => ({ default: ({ children }) => <div>{children}</div>, WidthProvider: C => C }))
vi.mock('react-grid-layout/css/styles.css', () => ({}))
vi.mock('./PartWidget', () => ({ default: ({ part }) => <div data-part={part} />, BOUND_PARTS: [] }))
import JournalBoard from './JournalBoard'
import { boardFromPreset } from './boardModel'
import { PRESETS } from './presets'
import { TYPES } from './widgetRegistry'
import useNamedPiece, { useArrival } from './useNamedPiece'

const world = { top: 900, shown: [], grow: null }
class Grows { constructor(fn) { world.grow = fn } observe() {} disconnect() { world.grow = null } }
beforeEach(() => {
  Object.assign(world, { top: 900, shown: [], grow: null })
  vi.useFakeTimers()
  vi.stubGlobal('ResizeObserver', Grows)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({ top: world.top, bottom: world.top + 300, left: 0, right: 300, width: 300, height: 300 }))
  Element.prototype.scrollIntoView = function scrolled(how) { world.shown.push([this.getAttribute('aria-label') || this.dataset.testid, how]); world.top = 60 }
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); delete Element.prototype.scrollIntoView })

function Piece({ named }) {
  const me = useRef(null)
  useNamedPiece(me, named)
  return <div data-jboard=""><section ref={me} data-testid="piece">The recap</section></div>
}

describe('the piece a link names', () => {
  it('is brought into sight from under the screen, its top first', () => {
    render(<Piece named="k1" />)
    expect(world.shown).toEqual([['piece', { block: 'start' }]])
  })
  it('is held there while what stands above it still grows, for a moment', () => {
    render(<Piece named="k1" />)
    world.top = 700
    act(() => world.grow())
    expect(world.shown).toHaveLength(2)
    act(() => { vi.advanceTimersByTime(3000) })
    expect(world.grow).toBe(null)
  })
  it.each(['wheel', 'touchstart', 'pointerdown'])('stays where the member puts the page (%s)', (what) => {
    render(<Piece named="k1" />)
    fireEvent(window, new Event(what))
    expect(world.grow).toBe(null)
  })
  it('one that begins in the upper half is left as it is, and so is a page scrolled past it', () => {
    for (const top of [300, -200]) {
      world.top = top
      render(<Piece named="k1" />).unmount()
    }
    expect(world.shown).toEqual([])
  })
  it('each link is answered once: opening another tab of the card and coming back does not move the page', () => {
    const { rerender } = render(<Piece named="k1" />)
    fireEvent(window, new Event('pointerdown'))
    world.top = 900
    rerender(<Piece named={null} />)
    rerender(<Piece named="k1" />)
    expect(world.shown).toHaveLength(1)
    rerender(<Piece named="k2" />)                 // the same link pressed again
    expect(world.shown).toHaveLength(2)
  })
})

describe('arriving', () => {
  const seen = { nav: null }
  function Page() {
    const nav = useNavigate()
    const came = useArrival()
    useEffect(() => { seen.nav = nav })
    return <output>{came ? came.search || 'no words' : 'back'}</output>
  }
  const said = () => screen.getByRole('status').textContent
  const at = (...to) => act(() => seen.nav(...to))
  it('a link counts, also the first address of a visit; Back does not, and a page tidying its address is no new arrival', () => {
    render(<MemoryRouter initialEntries={['/journal/compass?part=day']}><Page /></MemoryRouter>)
    expect(said()).toBe('?part=day')
    at('/journal/trades?seg=closed')
    expect(said()).toBe('?seg=closed')
    at('/journal/trades', { replace: true })
    expect(said()).toBe('?seg=closed')
    at('/journal/calendar', { replace: true })          // an old address sent on to the page it means
    expect(said()).toBe('no words')
    at('/journal/compass?part=week')
    at(-1)
    expect(said()).toBe('back')
  })
})

describe('on a board', () => {
  const trades = boardFromPreset(PRESETS.find(p => p.id === 'day'), 'b-1', TYPES)
  const last = trades.widgets.filter(w => !w.tabOf).at(-1)
  const draw = (named) => render(<MemoryRouter><JournalBoard board={trades} cards={{}} view={{ range: { kind: 'all' }, accountId: 'a', scope: null }} phone api={{}} onSettings={() => {}} named={named} /></MemoryRouter>)
  it('it is the card of the widget that was asked for, and no other', () => {
    const { unmount } = draw({ id: last.id, key: 'k1' })
    const name = document.querySelector(`[data-widget="${last.type}"]`).getAttribute('aria-label')
    expect(world.shown).toEqual([[name, { block: 'start' }]])
    unmount()
    world.shown = []; world.top = 900
    draw(null)
    expect(world.shown).toEqual([])
  })
})
