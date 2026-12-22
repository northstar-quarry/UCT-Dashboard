// A calendar day or year RESTED ON in the date popover is warmed before the click, from the edge only
// (never-seen paths row 7, 2026-12-02): ChartDateNav's popover (CALENDAR_REST_MS) -> the widget -> dateRest.restWarm
// -> chart/dateWarm.js. Rails:
//   R1  resting on a day names that day after CALENDAR_REST_MS, not before (CONTROL: leaving first names nothing);
//   R2  sweeping across a month names ONLY the day rested on;
//   R3  a year rested on names its Dec 31 (what goToYear sets); a calendar whose years only navigate names none;
//   R4  the popover's own date field speaks through onDraft, whole dates only, like the header field;
//   R5  a click names nothing late (the pick itself goes); a popover closed without a pick ends the draft;
//   R6  CONTROL: a calendar given no hooks (Breadth, Scanner) sets no timer and calls nothing;
//   E1  restWarm primes the lake and NEVER reads through the store: no `tf` reaches the warm (the argument that makes
//       the warm read the pane's window through the store, which can reach the origin), and `ensure` is never called;
//   E2  the widget hands the popover's rest to restWarm (source rail: ChartWidget is not mounted here).
//   L1  (review of #3748) a rest never stops a live typed draft (CONTROL: a rest replaces a rest; typed replaces a rest);
//   U1  the popover's rest timer dies with it (unmount, Escape).
//   P1  (2026-12-22) a day PRESSED (pointer down, primary button) is named to `onWarm` at once, before its click, as the
//       popover field's whole date is (the host's front read-ahead); CONTROL: a hover, a secondary-button press and a
//       day out of range name nothing to `onWarm`, and a calendar given no `onWarm` (Breadth, Scanner) calls nothing (R6);
//   P2  ChartDateNav: the pressed day reaches the host's onDraft before the click picks it, and the pick keeps that draft.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import ChartDateNav, { CalendarPopover, CALENDAR_REST_MS } from './ChartDateNav'
import { restWarm } from './dateRest'
import { createDateWarm } from '../../../components/chart/dateWarm'
import widgetSrc from './ChartWidget.jsx?raw'

const SEED = Date.UTC(2026, 10, 13)
const meta = () => ({ rightMs: SEED, firstMs: Date.UTC(2000, 0, 3), lastMs: SEED, firstYear: 2000, lastYear: 2026, fullyLoaded: true, loading: false })
const day = (n) => screen.getByRole('button', { name: String(n) })
const tick = (ms) => act(() => { vi.advanceTimersByTime(ms) })

function popover(props = {}) {
  const p = { anchor: null, seedMs: SEED, minMs: Date.UTC(2000, 0, 3), maxMs: SEED, years: [2026, 2025, 2006], loadingYears: false,
    onPickDate: vi.fn(), onPickYear: vi.fn(), onClose: vi.fn(), ...props }
  render(<CalendarPopover {...p} />)
  return p
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('the calendar popover names the day rested on', () => {
  it('R1: a day rested on is named after CALENDAR_REST_MS, not before; CONTROL: leaving first names nothing', () => {
    expect(CALENDAR_REST_MS).toBe(150)
    const onRest = vi.fn()
    popover({ onRest })
    fireEvent.mouseEnter(day(5))
    tick(CALENDAR_REST_MS - 1)
    expect(onRest).not.toHaveBeenCalled()
    tick(1)
    expect(onRest.mock.calls).toEqual([[Date.UTC(2026, 10, 5)]])
    fireEvent.mouseEnter(day(6))
    tick(CALENDAR_REST_MS - 1)
    fireEvent.mouseLeave(day(6))
    tick(1000)
    expect(onRest).toHaveBeenCalledTimes(1)
    // the keyboard's rest is the pointer's
    fireEvent.focus(day(9))
    tick(CALENDAR_REST_MS)
    expect(onRest.mock.calls.at(-1)).toEqual([Date.UTC(2026, 10, 9)])
    fireEvent.focus(day(10))
    fireEvent.blur(day(10))
    tick(1000)
    expect(onRest).toHaveBeenCalledTimes(2)
  })

  it('R2: sweeping across the month names only the day rested on', () => {
    const onRest = vi.fn()
    popover({ onRest })
    for (const n of [2, 3, 4, 5, 6, 9, 10, 11]) {
      fireEvent.mouseEnter(day(n))
      tick(40)                                   // faster than a rest, with no leave between two days (a fast sweep)
    }
    expect(onRest).not.toHaveBeenCalled()
    tick(CALENDAR_REST_MS)
    expect(onRest.mock.calls).toEqual([[Date.UTC(2026, 10, 11)]])
  })

  it('R3: a year rested on names its Dec 31; a calendar whose years only navigate names none', () => {
    const onRest = vi.fn()
    popover({ onRest })
    fireEvent.mouseEnter(screen.getByRole('button', { name: '2006' }))
    tick(CALENDAR_REST_MS)
    expect(onRest.mock.calls).toEqual([[Date.UTC(2006, 11, 31)]])
  })
  it('R3b: with yearNavigates a year is not a destination, so it is never named', () => {
    const onRest = vi.fn()
    popover({ onRest, yearNavigates: true })
    fireEvent.mouseEnter(screen.getByRole('button', { name: '2006' }))
    tick(1000)
    expect(onRest).not.toHaveBeenCalled()
  })

  it('R4: the popover field speaks through onWarm, a date only once it is whole', () => {
    const onWarm = vi.fn()
    popover({ onWarm })
    const field = screen.getByLabelText('Go to a date')
    let typed = ''
    for (const d of '03142006') { typed += d; fireEvent.change(field, { target: { value: typed } }) }
    expect(onWarm.mock.calls.at(-1)).toEqual(['03/14/2006', Date.UTC(2006, 2, 14)])
    // (2026-12-19) 03/14/20 is no date yet: the year is still being typed
    expect(onWarm.mock.calls.map((c) => c[1]).filter((x) => x != null)).toEqual([Date.UTC(2006, 2, 14)])
  })

  it('R5: a click goes at once and names nothing late', () => {
    const onRest = vi.fn()
    const p = popover({ onRest })
    fireEvent.mouseEnter(day(5))
    tick(50)
    fireEvent.click(day(5))
    expect(p.onPickDate).toHaveBeenCalledWith(Date.UTC(2026, 10, 5))
    tick(1000)
    expect(onRest).not.toHaveBeenCalled()
  })

  it('R6 CONTROL: a calendar with no hooks sets no timer and calls nothing', () => {
    const p = popover()
    tick(1)                                      // (the popover's own outside-click listener is armed a tick late)
    fireEvent.mouseEnter(day(5))
    fireEvent.focus(day(6))
    fireEvent.change(screen.getByLabelText('Go to a date'), { target: { value: '03142006' } })
    fireEvent.pointerDown(day(7), { button: 0 })
    expect(vi.getTimerCount()).toBe(0)
    tick(1000)
    expect(p.onPickDate).not.toHaveBeenCalled()
  })
})

describe('a day pressed is read ahead from the press (2026-12-22)', () => {
  it('P1: the press names the day to onWarm at once, before the click; CONTROL: hover, secondary button, out of range', () => {
    const onWarm = vi.fn()
    const onRest = vi.fn()
    const p = popover({ onWarm, onRest, minMs: Date.UTC(2026, 10, 3) })
    fireEvent.mouseEnter(day(5))
    tick(CALENDAR_REST_MS - 1)
    expect(onWarm, 'CONTROL: a hover is no date picked').not.toHaveBeenCalled()
    fireEvent.pointerDown(day(5), { button: 2 })
    expect(onWarm, 'CONTROL: a secondary-button press picks nothing').not.toHaveBeenCalled()
    fireEvent.pointerDown(day(5), { button: 0 })
    expect(onWarm.mock.calls).toEqual([['11/5/2026', Date.UTC(2026, 10, 5)]])
    expect(p.onPickDate, 'the press only reads ahead: the click picks').not.toHaveBeenCalled()
    tick(1000)
    expect(onRest, 'the press ends the rest it would duplicate').not.toHaveBeenCalled()
    fireEvent.click(day(5))
    expect(p.onPickDate).toHaveBeenCalledWith(Date.UTC(2026, 10, 5))
    expect(onWarm).toHaveBeenCalledTimes(1)
    fireEvent.pointerDown(day(1), { button: 0 })
    expect(onWarm, 'CONTROL: a day out of range (disabled) names nothing').toHaveBeenCalledTimes(1)
  })
})

describe('ChartDateNav hands the popover to its host', () => {
  const open = (props) => {
    render(<ChartDateNav paneRef={{ current: { getDateMeta: meta } }} nav={{ goToDate: vi.fn(), goToYear: vi.fn() }} {...props} />)
    fireEvent.click(screen.getByLabelText('Pick a date or year'))
  }
  it('a rested day reaches onRest; the popover field reaches onDraft; closing without a pick ends the draft', () => {
    const onRest = vi.fn()
    const onDraft = vi.fn()
    open({ onRest, onDraft })
    fireEvent.mouseEnter(day(5))
    tick(CALENDAR_REST_MS)
    expect(onRest.mock.calls).toEqual([[Date.UTC(2026, 10, 5)]])
    fireEvent.change(screen.getByLabelText('Go to a date'), { target: { value: '03142006' } })
    expect(onDraft).toHaveBeenLastCalledWith('03/14/2006', Date.UTC(2006, 2, 14))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onDraft).toHaveBeenLastCalledWith('', null)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('P2: a pressed day reaches onDraft before the click picks it, and the pick keeps that draft', () => {
    const onDraft = vi.fn()
    const nav = { goToDate: vi.fn(), goToYear: vi.fn() }
    render(<ChartDateNav paneRef={{ current: { getDateMeta: meta } }} nav={nav} onDraft={onDraft} onRest={vi.fn()} />)
    fireEvent.click(screen.getByLabelText('Pick a date or year'))
    fireEvent.pointerDown(day(5), { button: 0 })
    expect(onDraft.mock.calls).toEqual([['11/5/2026', Date.UTC(2026, 10, 5)]])
    expect(nav.goToDate).not.toHaveBeenCalled()
    fireEvent.click(day(5))
    expect(nav.goToDate).toHaveBeenCalledWith(Date.UTC(2026, 10, 5))
    expect(onDraft, 'the pick does not end the read-ahead it is about to read').toHaveBeenCalledTimes(1)
  })
  it('a pick does not end the draft (the jump reads what the warm brought in)', () => {
    const onDraft = vi.fn()
    const nav = { goToDate: vi.fn(), goToYear: vi.fn() }
    render(<ChartDateNav paneRef={{ current: { getDateMeta: meta } }} nav={nav} onDraft={onDraft} onRest={vi.fn()} />)
    fireEvent.click(screen.getByLabelText('Pick a date or year'))
    fireEvent.click(day(5))
    expect(nav.goToDate).toHaveBeenCalledWith(Date.UTC(2026, 10, 5))
    expect(onDraft).not.toHaveBeenCalled()
  })
})

describe('restWarm: the edge only', () => {
  const NOW = Date.UTC(2026, 10, 27, 17)
  function rig() {
    const store = {
      primeLake: vi.fn(),
      lakeCarriesWindow: vi.fn(() => true),
      ensure: vi.fn(() => Promise.resolve(null)),
    }
    const dw = createDateWarm({ store: () => store, enabled: true, touch: () => false, now: () => NOW })
    return { dw, store }
  }
  const ctx = { sym: 'AAA', tf: '5', tfs: new Set(['5', '15', 'D']) }

  it('E1: primes the front symbol and its neighbours on the intraday timeframes and never reads through the store', () => {
    const { dw, store } = rig()
    const draft = vi.spyOn(dw, 'draft')
    const keys = restWarm(dw, ctx, Date.UTC(2006, 2, 14), { neighbors: () => ['BBB', 'CCC', 'DDD'], showExtended: false })
    expect(keys.length).toBe(6)                                  // 2 intraday timeframes x (front + 2 neighbours)
    expect(store.primeLake).toHaveBeenCalledTimes(6)
    expect(store.ensure, 'a rested day never reads through the store (that read can reach the origin)').not.toHaveBeenCalled()
    expect('tf' in draft.mock.calls[0][1], 'no pane timeframe is named').toBe(false)
  })
  it('nothing without a symbol, a date or a warm; a throwing neighbour list is no neighbours', () => {
    const { dw, store } = rig()
    expect(restWarm(dw, null, 1)).toEqual([])
    expect(restWarm(dw, { tf: '5' }, 1)).toEqual([])
    expect(restWarm(dw, ctx, NaN)).toEqual([])
    expect(restWarm(null, ctx, 1)).toEqual([])
    expect(store.primeLake).not.toHaveBeenCalled()
    const keys = restWarm(dw, ctx, Date.UTC(2006, 2, 14), { neighbors: () => { throw new Error('x') } })
    expect(keys.length).toBe(2)
  })
  it('E2: the widget hands the popover\'s rest to restWarm', () => {
    expect(widgetSrc).toMatch(/onRest=\{onDateRest\}/)
    expect(widgetSrc).toMatch(/const onDateRest = useCallback\(\(ms\) => \{\s*restWarm\(dateWarm, dateWarmCtx\.current, ms,/)
  })
})

// (review of #3748) the widget's one warm holds one draft: a rest must never stop a live TYPED draft (its prime and its
// read-ahead are what Go reads), and the popover's rest timer must die with the popover.
describe('a rest never stops a typed draft (review of #3748)', () => {
  const NOW = Date.UTC(2026, 10, 27, 17)
  const TYPED = Date.UTC(2006, 2, 14)
  function rig(touchRef = { v: false }) {
    const primeSignals = []
    const ensureSignals = []
    const store = {
      primeLake: vi.fn((key, o) => { primeSignals.push(o?.signal) }),
      lakeCarriesWindow: vi.fn(() => true),
      ensure: vi.fn((key, o) => { ensureSignals.push(o?.signal); return new Promise(() => {}) }),   // in flight
    }
    const dw = createDateWarm({ store: () => store, enabled: true, touch: () => touchRef.v, now: () => NOW })
    return { dw, store, primeSignals, ensureSignals }
  }
  const ctx = { sym: 'AAA', tf: '5', tfs: new Set(['5', '15']) }
  const typed = (dw, ms = TYPED) => dw.draft(ms, { sym: 'AAA', neighbors: [], tfs: ['5', '15'], tf: '5' })

  it('L1: a typed draft in flight, then a rest on another day, the same day, the present, or on the touch tier: the typed warm is not aborted', () => {
    const touchRef = { v: false }
    const { dw, store, primeSignals, ensureSignals } = rig(touchRef)
    expect(typed(dw).length).toBe(2)
    expect(store.ensure).toHaveBeenCalledTimes(1)
    const primed = store.primeLake.mock.calls.length
    expect(restWarm(dw, ctx, Date.UTC(2006, 2, 15))).toEqual([])          // another day
    expect(restWarm(dw, ctx, TYPED)).toEqual([])                          // the typed day itself
    expect(restWarm(dw, ctx, Date.UTC(2026, 11, 31))).toEqual([])         // the current year's Dec 31 (the present)
    touchRef.v = true
    expect(restWarm(dw, ctx, Date.UTC(2006, 2, 16))).toEqual([])          // the touch tier
    expect(store.primeLake.mock.calls.length, 'a rest primes nothing over a typed draft').toBe(primed)
    expect(store.ensure).toHaveBeenCalledTimes(1)
    expect(ensureSignals[0].aborted, 'the typed read-ahead is still pending').toBe(false)
    expect(primeSignals.every((s) => !s.aborted), 'the typed prime is still pending').toBe(true)
    // the typed draft's own end still ends it
    touchRef.v = false
    dw.draft(null, { sym: 'AAA', tfs: ['5', '15'], tf: '5' })
    expect(ensureSignals[0].aborted).toBe(true)
  })
  it('L1 CONTROL: a rest then a rest replaces (the older is aborted); a typed draft replaces a rest', () => {
    const { dw, store, primeSignals } = rig()
    expect(restWarm(dw, ctx, Date.UTC(2006, 2, 14)).length).toBe(2)
    const first = primeSignals.slice()
    expect(restWarm(dw, ctx, Date.UTC(2006, 2, 15)).length).toBe(2)
    expect(first.every((s) => s.aborted), 'the older rest is given up').toBe(true)
    const second = primeSignals.slice(first.length)
    expect(second.every((s) => !s.aborted)).toBe(true)
    expect(typed(dw).length).toBe(2)
    expect(second.every((s) => s.aborted), 'a typed draft replaces a rest').toBe(true)
    expect(store.ensure).toHaveBeenCalledTimes(1)
  })
})

describe('the popover rest timer dies with the popover', () => {
  it('U1: a day entered, then the popover unmounted before the rest: onRest is never called', () => {
    const onRest = vi.fn()
    const p = { anchor: null, seedMs: SEED, minMs: Date.UTC(2000, 0, 3), maxMs: SEED, years: [2026], loadingYears: false,
      onPickDate: vi.fn(), onPickYear: vi.fn(), onClose: vi.fn(), onRest }
    const { unmount } = render(<CalendarPopover {...p} />)
    fireEvent.mouseEnter(day(5))
    tick(CALENDAR_REST_MS - 1)
    unmount()
    tick(CALENDAR_REST_MS * 4)
    expect(onRest).not.toHaveBeenCalled()
  })
  it('U1b: through ChartDateNav, Escape closes the popover and the pending rest is never heard', () => {
    const onRest = vi.fn()
    render(<ChartDateNav paneRef={{ current: { getDateMeta: meta } }} nav={{ goToDate: vi.fn(), goToYear: vi.fn() }} onRest={onRest} onDraft={vi.fn()} />)
    fireEvent.click(screen.getByLabelText('Pick a date or year'))
    fireEvent.mouseEnter(day(5))
    tick(CALENDAR_REST_MS - 1)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    tick(CALENDAR_REST_MS * 4)
    expect(onRest).not.toHaveBeenCalled()
  })
})
