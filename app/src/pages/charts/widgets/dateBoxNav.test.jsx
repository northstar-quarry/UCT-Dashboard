// The date box's jumps (review of #2947): LOW 2 a forward step at an intraday date goes to the next SESSION; LOW 3 the
// present is noted from every unanchored view the date box sees, so a halted name never reads as the present.
import { describe, it, expect, vi } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { createDateBoxNav, nextTradingDayAfter, anchorFromViewFor } from './dateBoxNav'
import ChartDateNav from './ChartDateNav'

// an intraday chart anchored at `day` whose forward step cannot move (the window ends at the date)
const at = (day) => ({ rightMs: Date.parse(`${day}T20:55:00Z`), lastMs: Date.parse(`${day}T20:55:00Z`), anchor: { date: day, width: 78 }, frame: { fromRight: 78, toRight: 0 } })
function rig(day, presentDay = '2026-11-25') {
  let date = { date: day, width: 78 }
  const set = vi.fn((v) => { date = v })
  const nav = createDateBoxNav({ meta: () => at(date ? date.date : day), stepPane: () => {}, setDate: set, getDate: () => date, tf: '5', presentRef: { current: presentDay } })
  return { nav, set }
}

describe('nextTradingDayAfter', () => {
  it('skips weekends and exchange holidays', () => {
    expect(nextTradingDayAfter('2025-03-14')).toBe('2025-03-17')   // Fri -> Mon
    expect(nextTradingDayAfter('2025-03-15')).toBe('2025-03-17')   // Sat -> Mon
    expect(nextTradingDayAfter('2025-11-26')).toBe('2025-11-28')   // Wed -> Fri (Thanksgiving)
    expect(nextTradingDayAfter('2025-12-24')).toBe('2025-12-26')   // Christmas
    expect(nextTradingDayAfter('2025-03-12')).toBe('2025-03-13')
  })
})

describe('stepBar forward at an intraday date (LOW 2)', () => {
  it('Fri goes to Mon, never Sat/Sun (each a dead press re-keying a new @to= read)', () => {
    const { nav, set } = rig('2025-03-14')
    nav.stepBar(1)
    expect(set).toHaveBeenLastCalledWith({ date: '2025-03-17', width: 78 })
  })
  it('the day before a holiday goes past it', () => {
    const { nav, set } = rig('2025-11-26')
    nav.stepBar(1)
    expect(set).toHaveBeenLastCalledWith({ date: '2025-11-28', width: 78 })
  })
})

describe('the present is noted from every unanchored view (LOW 3)', () => {
  it('note() keeps the newest unanchored day; an anchored view never lowers or sets it', () => {
    const presentRef = { current: null }
    let m = { rightMs: Date.parse('2026-11-25T20:55:00Z'), lastMs: Date.parse('2026-11-25T20:55:00Z'), frame: { fromRight: 78, toRight: 0 } }
    const nav = createDateBoxNav({ meta: () => m, stepPane: () => {}, setDate: () => {}, getDate: () => null, tf: '5', presentRef })
    nav.note()
    expect(presentRef.current).toBe('2026-11-25')
    m = { ...m, lastMs: Date.parse('2026-06-02T20:55:00Z') }   // a halted name: its last bar months ago
    nav.note()
    expect(presentRef.current).toBe('2026-11-25')
  })
  it('ChartDateNav calls its host\'s note() whenever the chart\'s view changes, not only on a jump', () => {
    const note = vi.fn()
    const meta = { rightMs: Date.UTC(2026, 10, 25), firstMs: 0, lastMs: Date.UTC(2026, 10, 25), firstYear: 2000, lastYear: 2026, fullyLoaded: true, loading: false }
    render(<ChartDateNav paneRef={{ current: { getDateMeta: () => meta } }} nav={{ note, goToDate: vi.fn() }} />)
    expect(note).toHaveBeenCalledTimes(1)
    cleanup()
  })
})

// (2026-12-02, the date layer) anchorFor is what goToDate sets: one function, so a hidden chart prepared from the typed
// date is prepared at the very anchor the press gives
describe('anchorFor: what Go would set, without setting it', () => {
  const mk = (frame = { fromRight: 150, toRight: -10 }) => {
    const set = vi.fn()
    const nav = createDateBoxNav({ meta: () => ({ frame, lastMs: Date.parse('2026-11-25T00:00:00Z') }), stepPane: () => {}, setDate: set, getDate: () => null, tf: 'D', presentRef: { current: null } })
    return { nav, set }
  }
  it('a past date: the date and the front chart span; goToDate sets exactly that', () => {
    const { nav, set } = mk()
    const ms = Date.UTC(2006, 0, 3)
    const a = nav.anchorFor(ms)
    expect(a).toEqual({ date: '2006-01-03', width: 160 })
    expect(set, 'asking sets nothing').not.toHaveBeenCalled()
    nav.goToDate(ms)
    expect(set).toHaveBeenCalledTimes(1)
    expect(set.mock.calls[0][0]).toEqual(a)
  })
  it('the present or later: null, and goToDate clears the date; no date: undefined, and goToDate sets nothing', () => {
    const { nav, set } = mk()
    expect(nav.anchorFor(Date.UTC(2026, 10, 25))).toBe(null)
    nav.goToDate(Date.UTC(2027, 0, 4))
    expect(set.mock.calls).toEqual([[null]])
    expect(nav.anchorFor(NaN)).toBe(undefined)
    nav.goToDate(NaN)
    expect(set).toHaveBeenCalledTimes(1)
  })
  it('the span follows the chart: another zoom is another width', () => {
    expect(mk({ fromRight: 90, toRight: 0 }).nav.anchorFor(Date.UTC(2006, 0, 3))).toEqual({ date: '2006-01-03', width: 90 })
  })
})

// (review of #3722, F4) a date flip holds the old front at the date it drew at: when the member's own pan or zoom set that
// date, the held layer keeps `anchorFromView`, so its props do not move and the press re-renders no chart
describe('anchorFromViewFor', () => {
  const K = '2026-10-15|160'
  it("following the widget: the widget date's own fromView", () => {
    expect(anchorFromViewFor(null, K, { date: '2026-10-15', width: 160, fromView: true }, K)).toBe(true)
    expect(anchorFromViewFor(null, K, { date: '2026-10-15', width: 160 }, null)).toBe(undefined)
    expect(anchorFromViewFor(null, null, null, K), 'the present').toBe(undefined)
  })
  it('forced to the date the view set: kept; to any other date or the present: none', () => {
    const goneOn = { date: '2026-11-02', width: 160 }   // Go moved the widget on; the view-set date is the held one
    expect(anchorFromViewFor(K, '2026-11-02|160', goneOn, K)).toBe(true)
    expect(anchorFromViewFor('2026-09-01|160', '2026-11-02|160', goneOn, K)).toBe(undefined)
    expect(anchorFromViewFor('present', '2026-11-02|160', goneOn, null)).toBe(undefined)
    expect(anchorFromViewFor(K, '2026-11-02|160', goneOn, null), 'no view-set date').toBe(undefined)
  })
})
