// (2026-12-10) The switch shows a thin name's short rows once its prepare has reported and neither the server nor the lake
// has an older one (prefetch nothingOlder), instead of at the 4 s hang guard (GEMQ, MUNJ, XVNV in the 250-switch sweep).
//   T1 (red first) reported, nothing older: shown at once
//   T2 CONTROL reported, older rows may come: held to the hang guard; the proof rule (paintsWholeNow) is untouched
//   T3 CONTROL nothing older, the prepare not reported (its closed-bar rules): held
// (2026-12-10, the extended-hours sweep) ...and a quiet name's answer that reads a bar behind the clock (peekDisplayable false)
//   Q1 (red first) reported, it covers the view, only its newest closed bar unproved: shown at once
//   Q2 CONTROL more than that bar unproved · Q3 CONTROL short of the view · Q4 CONTROL not reported · Q5 not the server's
//      answer: each held
//   Q6 the server's answer landing AFTER the report (a saved copy reported first): shown on it
// (2026-12-14, the extended-hours sweep of 12-14: 13 of its 16 hangs) ...and a reported prepare's rows, short of the view or lacking
// only the session's opening bar, are held at most REPORTED_HOLD_MAX_MS (useSymbolHandoff reportedShows)
//   R1 (red first) short of the view, this page's answer: shown at the bound, not at once, not at the hang guard
//   R2 (red first) covering the view, only the session's opening bar missing (`behind:open`): shown at the bound
//   R3 CONTROL a refusal that may mean wrong or missing rows (a re-read due, a gap, a proof short, a name printing): held
//   R4 CONTROL not this page's answer · R5 CONTROL not reported: held
// (2026-12-14, the live-market sweep of 12-14: 6 `released:short` switches, p50 1,114 ms) ...and not even the bound once the prepare's
// older window came back EMPTY (prefetch.olderWindowEmpty): nothing older is on its way
//   R6 (red first) reported, short, its older window empty: shown at once, not at the bound
//   R7 CONTROL the same rule refuses (a re-read due, not this page's answer) or not reported: held as before
// (2026-12-15, the live sweep: AGYS breadth 5m `behind:unknown`) ...and a held switch looks again while its hold stands
//   W9 (red first) the reason turns with nothing to wake it: shown within HOLD_LOOK_MS, nothing asked
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { HANDOFF_HANG_MS, RECHECK_MAX, REPORTED_HOLD_MAX_MS, HOLD_LOOK_MS } from './handoffBudget'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
const st = { prepared: null, older: false, olderEmpty: false, shows: true, rows: 4, newest: false, answered: true, why: undefined, wake: null, next: null, asks: [], ask: async () => {} }
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: () => st.shows,
  lakePending: () => false,
  deepPending: () => false,
  holdsBars: () => false,
  holdsWholeSeries: () => false,
  viewDrawsNone: () => false,
  nothingOlder: () => st.older,
  olderWindowEmpty: () => st.olderEmpty,
  devicePaints: () => false,
  deviceVerdict: () => ({ paints: false, reason: 'held:rest', held: 'rest' }),
  prepareForDisplay: () => (st.prepared ? Promise.resolve(st.prepared) : new Promise(() => {})),
  prepareDailyForDisplay: () => new Promise(() => {}),
  prefetchBarsToIDB: () => {},
  heldRows: (s, t, o = {}) => (o.answered && !st.answered ? 0 : st.rows),
  onlyNewestUnproven: (s, tf) => (st.newest && typeof st.newest === 'object' ? st.newest[tf] === true : st.newest),
  // (undefined: a store without the read, as before 12-14; useSymbolHandoff reportedShows then never shows a held copy)
  newestBarWhy: () => st.why,
  recheckBehind: () => st.next,
  recheckTail: (...a) => { st.asks.push(a); return st.ask() },
}))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../components/chart/engine/serverCompute', () => ({
  columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {},
}))
import useSymbolHandoff, { __resetGroupRoundsForTests } from './useSymbolHandoff'

beforeEach(() => { Object.assign(st, { prepared: null, older: false, olderEmpty: false, shows: true, rows: 4, newest: false, answered: true, why: undefined, next: null, asks: [], ask: async () => {} }); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })
const switchTo = (to) => {
  const h = renderHook(({ s }) => useSymbolHandoff(s, '1'), { initialProps: { s: 'A' } })
  act(() => { h.rerender({ s: to }) })
  return h
}

describe('a thin intraday name shows when nothing older is coming', () => {
  it('T1 reported, nothing older: shown at once', async () => {
    st.prepared = 'current'
    st.older = true
    const { result } = switchTo('THIN')
    await act(async () => { await vi.advanceTimersByTimeAsync(20) })
    expect(result.current).toBe('THIN')
  })
  it('T2 CONTROL: older rows may come, a store without the newest-bar read: held to the hang guard', async () => {
    st.prepared = 'current'
    const { result } = switchTo('THIN')
    await act(async () => { await vi.advanceTimersByTimeAsync(HANDOFF_HANG_MS - 100) })
    expect(result.current).toBe('A')
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(result.current).toBe('THIN')
  })
  it('T3 CONTROL: the prepare has not reported: held', async () => {
    st.older = true
    const { result } = switchTo('THIN')
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(result.current).toBe('A')
  })
})

describe('a quiet name just after a bar closed (the server proves "no trade" 30 s late)', () => {
  const quiet = (over = {}) => Object.assign(st, { prepared: 'updating', shows: false, rows: 1005, newest: true, ...over })
  const after = async (ms = 20) => {
    const h = switchTo('FTI')
    await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    return h.result
  }
  it('Q1 reported, the answer covers the view, only its newest bar unproved: shown at once', async () => {
    quiet()
    expect((await after()).current, 'held to the 4 s hang guard').toBe('FTI')
  })
  it('Q2 CONTROL more than the newest bar unproved: held', async () => {
    quiet({ newest: false })
    expect((await after(1000)).current).toBe('A')
  })
  it('Q3 CONTROL short of the view: held', async () => {
    quiet({ rows: 468 })
    expect((await after(1000)).current).toBe('A')
  })
  it('Q4 CONTROL the prepare has not reported (its roll hold still runs): held', async () => {
    quiet({ prepared: null })
    expect((await after(1000)).current).toBe('A')
  })
  it("Q5 / Q6 not the server's answer: held; shown when it lands", async () => {
    quiet({ answered: false })
    const result = await after(1000)
    expect(result.current).toBe('A')
    st.answered = true
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    expect(result.current).toBe('FTI')
  })
})

// (2026-12-10, the follow-up of #4554) a switch held only on its newest closed bar looks again when that bar is due
describe('a switch held a bar behind looks again before its hang guard', () => {
  const held = (over = {}) => Object.assign(st, { prepared: 'authoritative', shows: false, rows: 1005, newest: false, ...over })
  const to = (s) => { const h = switchTo(s); return h }
  const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  it('W1 the bar lands on the re-ask: shown then, not at the guard', async () => {
    held({ next: { inMs: 500, ask: true }, ask: async () => { st.newest = true; st.next = null } })
    const { result } = to('FTI')
    await wait(480)
    expect(st.asks.length, 'asked before its time').toBe(0)
    expect(result.current).toBe('A')
    await wait(60)
    expect(st.asks.length).toBe(1)
    expect(result.current, 'held to the 4 s hang guard').toBe('FTI')
  })
  it('W2 the lag rule ending needs no request: only a look', async () => {
    held({ next: { inMs: 1000, ask: false } })
    const { result } = to('FTI')
    await wait(900)
    st.newest = true; st.next = null
    await wait(150)
    expect(result.current).toBe('FTI')
    expect(st.asks.length).toBe(0)
  })
  it('W3 the re-ask brings nothing: still held, and it never shows the chart by itself', async () => {
    held({ next: { inMs: 500, ask: true }, ask: async () => { st.next = null } })
    const { result } = to('FTI')
    await wait(2000)
    expect(st.asks.length).toBe(1)
    expect(result.current).toBe('A')
  })
  it('W3c TERM-033: an ABORTED re-ask logs nothing, and the look still runs', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      held({ next: { inMs: 500, ask: true }, ask: async () => {
        st.newest = true; st.next = null
        throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })
      } })
      const { result } = to('FTI')
      await wait(560)
      expect(st.asks.length, 'NON-VACUITY: the re-ask ran and rejected').toBe(1)
      expect(result.current, 'stranded until the 4 s hang guard').toBe('FTI')
      expect(warn.mock.calls.filter((c) => String(c[0]).includes('[handoff]')), 'an abort is not a failure').toEqual([])
    } finally {
      warn.mockRestore()
    }
  })
  it('W3b TERM-033: a re-ask that REJECTS is logged and the look still runs (the bar that landed meanwhile is shown)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      held({ next: { inMs: 500, ask: true }, ask: async () => { st.newest = true; st.next = null; throw new Error('tail down') } })
      const { result } = to('FTI')
      await wait(560)
      expect(st.asks.length).toBe(1)
      expect(result.current, 'stranded until the 4 s hang guard').toBe('FTI')
      expect(warn.mock.calls.some((c) => /\[handoff\].*tail down/.test(String(c[0])))).toBe(true)
    } finally {
      warn.mockRestore()
    }
  })
  it('W4 a switch left before its re-ask asks nothing', async () => {
    held({ next: { inMs: 500, ask: true } })
    const h = to('FTI')
    await wait(100)
    st.prepared = null
    act(() => { h.rerender({ s: 'MOH' }) })
    await wait(1500)
    expect(st.asks.length).toBe(0)
  })
  it('W5 CONTROL held for anything else (short of the view, nothing due, due past the guard): no ask', async () => {
    for (const over of [{ rows: 468, next: { inMs: 500, ask: true } }, { next: null }, { next: { inMs: HANDOFF_HANG_MS, ask: true } }]) {
      held(over)
      const h = to('FTI')
      await wait(3000)
      expect(h.result.current).toBe('A')
      h.unmount()
    }
    expect(st.asks.length).toBe(0)
  })
  // ⭐ (2026-12-15, the live sweep: AGYS breadth 5m held `behind:unknown` to its 4 s guard) a rule of the clock turning with no
  // answer, no frame and no store word (`next: null`) to wake the switch: the hold looks again at most HOLD_LOOK_MS later
  it('W9 a hold whose reason turns with nothing to wake it is looked at again: shown within HOLD_LOOK_MS, nothing asked', async () => {
    held({ rows: 5, why: 'proof-short', next: null })      // short of the view (no ask); the release refused while 'proof-short'
    const { result } = to('AGYS')
    await wait(REPORTED_HOLD_MAX_MS + 500)                  // the release's bound passed while the rule still refused
    expect(result.current, 'non-vacuity: held past the release bound').toBe('A')
    st.why = null                                           // the rule turns: no answer, no frame, no wake
    await wait(HOLD_LOOK_MS + 50)
    expect(result.current, 'stranded until the 4 s hang guard').toBe('AGYS')
    expect(st.asks.length, 'a look is a read, never a request').toBe(0)
  })
  it(`W6 a bar that never lands: ${RECHECK_MAX} asks at most`, async () => {
    held({ next: { inMs: 100, ask: true } })
    const { result } = to('FTI')
    await wait(3800)
    expect(st.asks.length).toBe(RECHECK_MAX)
    expect(result.current).toBe('A')
  })

  // two charts of one linked group, in one tree; every render's pair of shown symbols is kept
  const linked = (tf1, tf2) => {
    __resetGroupRoundsForTests()
    const seen = []
    const h = renderHook(({ s }) => {
      const a = useSymbolHandoff(s, tf1, { group: 'charts:A' })
      const b = useSymbolHandoff(s, tf2, { group: 'charts:A' })
      seen.push(`${a}/${b}`)
      return [a, b]
    }, { initialProps: { s: 'A' } })
    act(() => { h.rerender({ s: 'FTI' }) })
    return { h, seen }
  }
  it('W7 two linked charts on ONE key: shown together, on the answer that brings the bar', async () => {
    held({ next: { inMs: 500, ask: true }, ask: async () => { if (st.asks.length > 2) st.newest = true } })   // (the second round's)
    const { h, seen } = linked('1', '1')
    await wait(900)
    expect(st.asks.length, 'one ask a chart (one request between them: prefetch.quietRoll K5)').toBe(2)
    expect(h.result.current).toEqual(['A', 'A'])
    await wait(200)
    expect(h.result.current).toEqual(['FTI', 'FTI'])
    expect(seen.filter((x) => x === 'A/FTI' || x === 'FTI/A'), 'one chart showed without the other').toEqual([])
    const n = st.asks.length
    await wait(3000)
    expect(st.asks.length, 'asked after it was shown').toBe(n)
  })
  it('W8 a linked chart that is ready and waits for its sibling asks nothing more', async () => {
    held({ next: { inMs: 1000, ask: true } })
    const { h } = linked('1', '5')
    await wait(500)
    st.newest = { 1: true, 5: false }                          // the 1m chart's bar landed another way; the 5m's has not
    await wait(700)
    expect(h.result.current, 'non-vacuity: the 1m chart waits for the group').toEqual(['A', 'A'])
    expect(st.asks.map(([, tf]) => tf)).toEqual(['5'])
    st.newest = { 1: true, 5: true }
    await wait(50)
    expect(h.result.current).toEqual(['FTI', 'FTI'])
  })
})

describe('(2026-12-14) a reported prepare holds a short or opening copy at most REPORTED_HOLD_MAX_MS', () => {
  const rep = (over = {}) => Object.assign(st, { prepared: 'current', shows: true, rows: 5, why: null, ...over })
  const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  it("R1 short of the view, this page's answer (DIRT 60m extended: 5 rows): shown at the bound", async () => {
    rep()
    const { result } = switchTo('DIRT')
    await wait(REPORTED_HOLD_MAX_MS - 60)
    expect(result.current, 'NON-VACUITY: a short copy is not shown at once').toBe('A')
    await wait(120)
    expect(result.current, 'held to the 4 s hang guard').toBe('DIRT')
  })
  it("R2 covering the view, only the session's opening bar missing (behind:open, 04:00:29 ET): shown at the bound", async () => {
    rep({ prepared: 'updating', shows: false, rows: 1005, why: 'open' })
    const { result } = switchTo('MOG-B')
    await wait(REPORTED_HOLD_MAX_MS - 60)
    expect(result.current).toBe('A')
    await wait(120)
    expect(result.current, 'held to the 4 s hang guard').toBe('MOG-B')
  })
  it('R3 CONTROL a refusal that may mean wrong or missing rows: held to the hang guard', async () => {
    const cases = [
      { shows: true, why: 'reread' }, { shows: false, why: 'reread' }, { shows: false, why: 'gap' }, { shows: false, why: 'no-proof' },
      { shows: false, why: 'proof-short' }, { shows: false, why: 'active' }, { shows: false, why: 'printing' }, { shows: false, why: 'unanswered' },
    ]
    for (const over of cases) {
      rep(over)
      const h = switchTo('ZTEK')
      await wait(HANDOFF_HANG_MS - 200)
      expect(h.result.current, JSON.stringify(over)).toBe('A')
      h.unmount()
    }
  })
  it("R4 CONTROL not this page's answer (a saved, lake or device copy): held", async () => {
    rep({ answered: false })
    const { result } = switchTo('DIRT')
    await wait(HANDOFF_HANG_MS - 200)
    expect(result.current).toBe('A')
  })
  it('R5 CONTROL the prepare has not reported: held', async () => {
    rep({ prepared: null })
    const { result } = switchTo('DIRT')
    await wait(HANDOFF_HANG_MS - 200)
    expect(result.current).toBe('A')
  })
  it('R6 short of the view, its older window came back empty: shown at once, not at the bound', async () => {
    rep({ olderEmpty: true })
    const { result } = switchTo('GEMQ')
    await wait(20)
    expect(result.current, 'waited out REPORTED_HOLD_MAX_MS for the same rows').toBe('GEMQ')
  })
  it('R7 CONTROL the older window empty, but the rule refuses or the prepare has not reported: held as before', async () => {
    for (const over of [{ why: 'reread' }, { answered: false }, { prepared: null }]) {
      rep({ olderEmpty: true, ...over })
      const h = switchTo('GEMQ')
      await wait(REPORTED_HOLD_MAX_MS + 200)
      expect(h.result.current, JSON.stringify(over)).toBe('A')
      h.unmount()
    }
  })
})
