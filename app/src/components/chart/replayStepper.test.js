// The replay step bar's arithmetic (owner 12-08): one candle on D / W / M, one trading day on intraday, read from the
// LOADED bars only; a new window is asked for only past an intraday (or legacy `to=`) window's end.
import { describe, it, expect } from 'vitest'
import {
  replayStepTarget, replayStepMany, lastShownIndex, nextWeekday, nextPeriodStart, replayDateLabel, replayStepFrameOf,
  replayStepped, replayStartedAt, NO_REPLAY, replayKeyAllowed, replayIntervalMs, REPLAY_SPEEDS, barDay,
} from './replayStepper'

// synthetic bars (dates only matter; no market values)
const D = ['2008-03-10', '2008-03-11', '2008-03-12', '2008-03-13', '2008-03-14', '2008-03-17', '2008-03-18'].map(t => ({ t }))
const W = ['2008-02-25', '2008-03-03', '2008-03-10', '2008-03-17', '2008-03-24'].map(t => ({ t }))
const M = ['2008-01-01', '2008-02-01', '2008-03-01', '2008-04-01'].map(t => ({ t }))
const TODAY = '2026-12-08'
// intraday: three ET sessions of 3 bars each (14:30Z, 15:30Z, 16:30Z = 09:30 / 10:30 / 11:30 ET in March 2008 EDT)
const sec = (iso, hh) => Date.parse(`${iso}T${hh}:30:00Z`) / 1000
const I = ['2008-03-12', '2008-03-13', '2008-03-14'].flatMap(d => [sec(d, '13'), sec(d, '14'), sec(d, '15')]).map(t => ({ t }))

describe('D: one candle', () => {
  it('forward / back move the cutoff to the next / previous loaded bar\'s own date', () => {
    expect(replayStepTarget({ bars: D, cutoff: '2008-03-12', dir: 1, today: TODAY })).toEqual({ view: '2008-03-13', load: null })
    expect(replayStepTarget({ bars: D, cutoff: '2008-03-12', dir: -1, today: TODAY })).toEqual({ view: '2008-03-11', load: null })
    // across a weekend: the next bar, not the next calendar day
    expect(replayStepTarget({ bars: D, cutoff: '2008-03-14', dir: 1, today: TODAY })).toEqual({ view: '2008-03-17', load: null })
  })
  it('a cutoff on a non-trading day steps from the bar it shows', () => {
    expect(replayStepTarget({ bars: D, cutoff: '2008-03-15', dir: 1, today: TODAY }).view).toBe('2008-03-17')
    expect(replayStepTarget({ bars: D, cutoff: '2008-03-15', dir: -1, today: TODAY }).view).toBe('2008-03-13')
  })
  it('stops at the first bar and at the newest bar there is (a full-depth key: nothing to load)', () => {
    expect(replayStepTarget({ bars: D, cutoff: '2008-03-10', dir: -1, today: TODAY })).toBeNull()
    expect(replayStepTarget({ bars: D, cutoff: '2008-03-18', load: '2008-03-12', dir: 1, today: '2008-03-18' })).toBeNull()
    // the loaded bars reach past the load day (the BarStore's plain key): the newest bar is the end
    expect(replayStepTarget({ bars: D, cutoff: '2008-03-18', load: '2008-03-12', dir: 1, today: TODAY })).toBeNull()
  })
  it('a legacy `to=` window that ends at the load day loads through today ONCE, past its end', () => {
    const win = D.slice(0, 3)   // fetched to 03-12
    expect(replayStepTarget({ bars: win, cutoff: '2008-03-12', load: '2008-03-12', dir: 1, today: TODAY }))
      .toEqual({ view: '2008-03-13', load: TODAY })
  })
  it('several steps at once never load', () => {
    expect(replayStepMany({ bars: D, cutoff: '2008-03-11', dir: 1, steps: 3, today: TODAY })).toBe('2008-03-14')
    expect(replayStepMany({ bars: D, cutoff: '2008-03-11', dir: -1, steps: 5, today: TODAY })).toBe('2008-03-10')
    expect(replayStepMany({ bars: D, cutoff: '2008-03-10', dir: -1, steps: 2, today: TODAY })).toBeNull()
  })
})

describe('W / M: one period, never a period cut part-way', () => {
  it('W: the cutoff lands on the next / previous week bar\'s own first day (exactly one candle in or out)', () => {
    // a Friday cutoff shows the week bar of Mon 03-10; forward reveals the week of 03-17, back hides 03-10
    expect(lastShownIndex(W, '2008-03-14')).toBe(2)
    expect(replayStepTarget({ bars: W, tf: 'W', cutoff: '2008-03-14', dir: 1, today: TODAY }).view).toBe('2008-03-17')
    expect(lastShownIndex(W, '2008-03-17')).toBe(3)
    expect(replayStepTarget({ bars: W, tf: 'W', cutoff: '2008-03-14', dir: -1, today: TODAY }).view).toBe('2008-03-03')
    expect(lastShownIndex(W, '2008-03-03')).toBe(1)
  })
  it('M: the next / previous month bar', () => {
    expect(replayStepTarget({ bars: M, tf: 'M', cutoff: '2008-03-14', dir: 1, today: TODAY }).view).toBe('2008-04-01')
    expect(replayStepTarget({ bars: M, tf: 'M', cutoff: '2008-03-14', dir: -1, today: TODAY }).view).toBe('2008-02-01')
  })
  it('the next period\'s first day (a legacy window\'s load past its end)', () => {
    expect(nextPeriodStart('2008-03-14', 'W')).toBe('2008-03-17')
    expect(nextPeriodStart('2008-03-17', 'W')).toBe('2008-03-24')
    expect(nextPeriodStart('2008-03-14', 'M')).toBe('2008-04-01')
    expect(nextPeriodStart('2008-12-31', 'M')).toBe('2009-01-01')
    expect(nextPeriodStart('2008-03-14', 'D')).toBe('2008-03-17')
  })
})

describe('intraday: one trading day', () => {
  it('reads each bar\'s New York day', () => {
    expect(barDay(I[0])).toBe('2008-03-12')
    expect(barDay(D[0])).toBe('2008-03-10')
  })
  it('back = the previous loaded day (no load); forward within the loaded window = the next loaded day', () => {
    expect(replayStepTarget({ bars: I, intraday: true, cutoff: '2008-03-14', load: '2008-03-14', dir: -1, today: TODAY })).toEqual({ view: '2008-03-13', load: null })
    expect(replayStepTarget({ bars: I, intraday: true, cutoff: '2008-03-12', load: '2008-03-14', dir: 1, today: TODAY })).toEqual({ view: '2008-03-13', load: null })
    expect(replayStepTarget({ bars: I, intraday: true, cutoff: '2008-03-12', load: '2008-03-14', dir: -1, today: TODAY })).toBeNull()
  })
  it('past the window\'s day: the next weekday, with a window ending there (the one fetch the step needs)', () => {
    expect(replayStepTarget({ bars: I, intraday: true, cutoff: '2008-03-14', load: '2008-03-14', dir: 1, today: TODAY }))
      .toEqual({ view: '2008-03-17', load: '2008-03-17' })
    expect(nextWeekday('2008-03-14')).toBe('2008-03-17')
    // today is the end
    expect(replayStepTarget({ bars: I, intraday: true, cutoff: '2008-03-14', load: '2008-03-14', dir: 1, today: '2008-03-14' })).toBeNull()
  })
})

describe('the view after a step (no re-frame, no flash)', () => {
  const pin = (w, last) => ({ from: last - w + 3, to: last + 3 })
  it('keeps the range when the newest candle is still in it', () => {
    expect(replayStepFrameOf({ from: 10, to: 60 }, 40, pin)).toEqual({ from: 10, to: 60 })
    expect(replayStepFrameOf({ from: 10, to: 60 }, 39, pin)).toEqual({ from: 10, to: 60 })
  })
  it('scrolls just enough when the new candle would leave the right edge (spacing kept)', () => {
    expect(replayStepFrameOf({ from: 10, to: 60 }, 60, pin)).toEqual({ from: 11, to: 61 })
    expect(replayStepFrameOf({ from: 10.5, to: 60.5 }, 62, pin)).toEqual({ from: 13, to: 63 })
  })
  it('stepped back off the left edge: back at the usual seat, width kept', () => {
    expect(replayStepFrameOf({ from: 10, to: 60 }, 10, pin)).toEqual({ from: -37, to: 13 })
  })
  it('nothing to keep: null', () => {
    expect(replayStepFrameOf(null, 5, pin)).toBeNull()
    expect(replayStepFrameOf({ from: 5, to: 5 }, 5, pin)).toBeNull()
  })
})

describe('the workspace\'s replay', () => {
  it('start / clear set all three days; a step moves only the shown day, and the load day only forward', () => {
    const r = replayStartedAt('2008-03-14')
    expect(r).toEqual({ cutoff: '2008-03-14', load: '2008-03-14', origin: '2008-03-14' })
    expect(replayStartedAt(null)).toBe(NO_REPLAY)
    expect(replayStepped(r, '2008-03-13')).toEqual({ cutoff: '2008-03-13', load: '2008-03-14', origin: '2008-03-14' })
    expect(replayStepped(r, '2008-03-17', '2008-03-17')).toEqual({ cutoff: '2008-03-17', load: '2008-03-17', origin: '2008-03-14' })
    expect(replayStepped({ ...r, load: '2008-03-20' }, '2008-03-17', '2008-03-17').load).toBe('2008-03-20')
    expect(replayStepped(NO_REPLAY, '2008-03-17')).toBe(NO_REPLAY)
    expect(replayStepped(r, '2008-03-14')).toBe(r)
  })
  it('labels, speeds, the key gate', () => {
    expect(replayDateLabel('2008-03-14', 'D')).toBe('Mar 14, 2008')
    expect(replayDateLabel('2008-03-10', 'W')).toBe('Week of Mar 10, 2008')
    expect(replayDateLabel('2008-03-01', 'M')).toBe('Mar 2008')
    expect(replayDateLabel('2008-03-14', '5')).toBe('Mar 14, 2008')
    expect(REPLAY_SPEEDS).toEqual([1, 2, 5, 10])
    expect(REPLAY_SPEEDS.map(replayIntervalMs)).toEqual([1000, 500, 200, 100])
    expect(replayKeyAllowed({ on: true, drawingSelected: false, handled: false })).toBe(true)
    // a selected drawing owns the arrows (ChartDrawingOverlay nudges it); off; another chart took this press
    expect(replayKeyAllowed({ on: true, drawingSelected: true, handled: false })).toBe(false)
    expect(replayKeyAllowed({ on: false, drawingSelected: false, handled: false })).toBe(false)
    expect(replayKeyAllowed({ on: true, drawingSelected: false, handled: true })).toBe(false)
  })
})
