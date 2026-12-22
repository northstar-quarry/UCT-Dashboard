// ⛔⛔ (2026-12-02, cloud speed rig 46749004232, both builds: `T:FHB_M:rows125+short+answered:4002`) A TIMEFRAME PRESS ONTO
// A YOUNG LISTING NEVER WAITS FOR A HISTORY THAT DOES NOT EXIST. W -> 1M on FHB (listed 2016-08-04: 125 monthly rows, the
// first one 2016-08-01) kept the weekly chart on screen 4,141 ms: the rows were short of the view the press keeps, the
// deep history was still "due", and the hold waits for more rows (useBarSnapshotBars `_viewShort`). But a series whose
// first bar holds the symbol's first trade has nothing older to join, and the chart already knows the listing date
// (`/api/ticker-ipo`, the shell's metadata feed). So such a series is WHOLE (`wholeFromListing`): it paints at once, and is
// never marked partial or unavailable.
// Through the real hook over the real store (the key's rows dispatched; deepPending / subscribeSettled stubbed):
//   L1 (red first) M pressed from W, 125 rows from the listing month, the deep history due: painted at once, no marker
//   L2 (red first) the same on W (the listing week) and on D (the listing day itself)
//   L3 (red first) an UNANSWERED key whose held rows start at the listing: painted at once too (they are all there is)
//   L4 (red first) past the bound nothing was counted: the hold never started (`tfHoldStats`)
//   L5 (red first) a first paint (a symbol switch) of a young listing while the deep read is unavailable: no note
//   C1 CONTROL: no listing read: held for the deep history, as before
//   C1b CONTROL: the press held for the deep history asks for it in the press (never after the frame)
//   C2 CONTROL (review of #3665): a FINAL read that is the list_date fallback (`first_trade_final` true, no
//      `history_from_first_trade`), or one with no first trade date: held. `first_trade_final` alone proves nothing
//   C3 CONTROL: the first bar is AFTER the listing period (a shallow store): held; and one BEFORE it (a predecessor's
//      rows: the series may reach further back): held
//   C4 CONTROL: D needs the listing day exactly (a first bar a session later is not the listing): held
//   C5 CONTROL: the hold that does run to its bound is counted, once, with what it held for
//   P the pure rule, every arm
// All prices are synthetic.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useBarSnapshotBars, TF_SWITCH_EMPTY_HOLD_MS, wholeFromListing, tfHoldStats } from './useBarSnapshotBars'
import { getBarStore, _resetBarStoreForTests } from '../../data/barStore/index'
import { keyOf } from '../../data/barStore/types'
import { memClear } from '../../utils/barsMemCache'
import { viewNeedOfSpan } from './paintLog'

const LISTED = '2016-08-04'   // a Thursday
const IPO = Object.freeze({ list_date: LISTED, first_trade_date: LISTED, first_trade_final: true, history_from_first_trade: true })

/** `n` first-of-month dates from `first`, oldest first */
function months(n, first = '2016-08-01') {
  const out = []
  const d = new Date(`${first}T00:00:00Z`)
  for (let i = 0; i < n; i++) { out.push(d.toISOString().slice(0, 10)); d.setUTCMonth(d.getUTCMonth() + 1) }
  return out
}
/** `n` weekly dates (the week's Friday) from `first`, oldest first */
function weeks(n, first = '2016-08-05') {
  const out = []
  const d = new Date(`${first}T00:00:00Z`)
  for (let i = 0; i < n; i++) { out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 7) }
  return out
}
/** `n` weekdays from `first`, oldest first */
function days(n, first = LISTED) {
  const out = []
  const d = new Date(`${first}T00:00:00Z`)
  while (out.length < n) { const wd = d.getUTCDay(); if (wd !== 0 && wd !== 6) out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 1) }
  return out
}
const bar = (t) => ({ t, o: 10, h: 11, l: 9, c: 10.5, v: 100 })

beforeEach(() => {
  _resetBarStoreForTests()
  memClear()
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

const ref = (v = null) => ({ current: v })
const chartShowing = (width) => ref({ timeScale: () => ({ getVisibleLogicalRange: () => ({ from: 200 - width, to: 200 }) }) })
function params(tf, over = {}) {
  return {
    sym: 'YNG', resolvedTf: tf, _barsTf: tf, _econId: null, showExtended: false, isIntraday: false,
    breadthSeries: false, replayCutoff: null, compareSymbol: null, backgroundWarm: true, deepWarm: false,
    barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '', instFetcher: vi.fn(),
    _pinnedFull: false, _overlayActive: false, barCount: 600,
    axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(),
    activeTfRef: ref(tf), _onScreenSrcRef: ref(), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
    // what the chart last painted: the same symbol at W (the press is a timeframe switch), 200 bars across
    _shownTfRef: ref({ sym: 'YNG', tf: tf === 'W' ? 'D' : 'W' }),
    _chartRef: chartShowing(200),
    _developingBarISO: () => null, _effLivePrice: () => null,
    _intradayDeepBackfillEnabled: () => true, _intradaySmoothSwitchEnabled: () => false,
    _listingInfo: IPO,
    ...over,
  }
}
const land = (tf, dates) => act(() => {
  const st = getBarStore()
  const K = keyOf({ sym: 'YNG', tf })
  st.registry.dispatch(K, { key: K, gen: st.getSnapshot(K).gen, type: 'rest-full', payload: { ticker: 'YNG', tf, bars: dates.map(bar) } })
})
const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const settleCbs = new Set()
function arm(tf, deep = true) {
  const st = getBarStore()
  const K = keyOf({ sym: 'YNG', tf })
  vi.spyOn(st, 'cutShort').mockReturnValue(false)
  const state = { deep, gone: false }
  vi.spyOn(st, 'deepPending').mockImplementation((k) => k === K && state.deep)
  vi.spyOn(st, 'deepUnavailable').mockImplementation((k) => k === K && !state.deep && state.gone)
  vi.spyOn(st.network, 'subscribeSettled').mockImplementation((k, cb) => { settleCbs.add(cb); return () => settleCbs.delete(cb) })
  return state
}
const SERIES = { M: () => months(125), W: () => weeks(540), D: () => days(300) }

describe('a series that starts at the listing is whole, however few rows it has', () => {
  it('the scene: 125 monthly rows are short of the view a 200-bar weekly chart keeps', () => {
    expect(viewNeedOfSpan(200)).toBeGreaterThan(540)
  })

  it('L1 W -> M on a young listing with the deep history due: painted at once, never marked', () => {
    arm('M')
    const p = params('M')
    const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: p })
    land('M', SERIES.M())
    expect(result.current.bars?.length, 'the press held a complete 125-row history for the deep read').toBe(125)
    expect(p.tfSwitchHoldRef.current, 'the press is still pending').toBe(false)
    expect(result.current._historyPartial, 'a whole history marked partial').toBe(false)
    expect(result.current._historyUnavailable).toBe(0)
  })

  for (const tf of ['W', 'D']) {
    it(`L2 the same on ${tf}: the first bar holds the first trade`, () => {
      arm(tf)
      const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: params(tf) })
      const rows = SERIES[tf]()
      land(tf, rows)
      expect(result.current.bars?.length).toBe(rows.length)
    })
  }

  it('L3 a key not answered in this life whose held rows start at the listing: painted at once', () => {
    arm('M')
    land('M', SERIES.M())                                             // held before the chart subscribes (a kept entry)
    expect(getBarStore().network.answered(keyOf({ sym: 'YNG', tf: 'M' }))).toBe(false)
    const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: params('M') })
    expect(result.current.bars?.length).toBe(125)
  })

  it('L4 nothing is counted: the hold never started', async () => {
    vi.useFakeTimers()
    arm('M')
    const before = tfHoldStats().bound
    const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: params('M') })
    land('M', SERIES.M())
    await wait(TF_SWITCH_EMPTY_HOLD_MS + 300)
    expect(result.current.bars?.length).toBe(125)
    expect(tfHoldStats().bound, 'a press that painted at once was counted as held to its bound').toBe(before)
  })

  it('L5 a first paint of a young listing while the deep read is unavailable: no "history unavailable" note', () => {
    const state = arm('M')
    state.deep = false; state.gone = true
    const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: params('M', { _shownTfRef: ref({ sym: 'OLD', tf: 'M' }) }) })
    land('M', SERIES.M())
    expect(result.current.bars?.length).toBe(125)
    expect(result.current._historyUnavailable, 'a whole history noted as unavailable').toBe(0)
  })

  it('C1 CONTROL: no listing read: held for the deep history, as before', () => {
    const state = arm('M')
    const p = params('M', { _listingInfo: null })
    const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: p })
    land('M', SERIES.M())
    expect(result.current.bars, 'painted short with nothing proving it whole').toBeNull()
    expect(p.tfSwitchHoldRef.current).toBe(true)
    state.deep = false
    act(() => { for (const cb of [...settleCbs]) cb() })
    expect(result.current.bars?.length).toBe(125)
  })

  // (2026-12-22, cold-switch unit 2) a shown chart's deeper ask waits for the frame (utils/afterPaintQueue), EXCEPT while
  // the chart watches its depth: a press held for the deep history asks in the press, as before
  it('C1b CONTROL: the press held for the deep history asks for it in the press, not after the frame', () => {
    arm('M')
    const ensure = vi.spyOn(getBarStore(), 'ensure')
    const p = params('M', { _listingInfo: null })
    renderHook((q) => useBarSnapshotBars(q), { initialProps: p })
    land('M', SERIES.M())
    expect(p.tfSwitchHoldRef.current, 'non-vacuity: held').toBe(true)
    const K = keyOf({ sym: 'YNG', tf: 'M' })
    expect(ensure.mock.calls.filter(([k, o]) => k === K && (o?.depth ?? 0) > 0).length, 'the deeper ask left in the press').toBe(1)
  })

  it('C2 CONTROL: a final read that does not say the history starts at the first trade: held', () => {
    arm('M')
    // (the FINAL read that is the list_date fallback: `first_trade_final` true, the deep history not proved to start there)
    for (const info of [{ ...IPO, history_from_first_trade: false }, { list_date: LISTED, first_trade_date: LISTED, first_trade_final: true }, { list_date: LISTED }, { ...IPO, first_trade_date: null }]) {
      const { result, unmount } = renderHook((q) => useBarSnapshotBars(q), { initialProps: params('M', { _listingInfo: info }) })
      land('M', SERIES.M())
      expect(result.current.bars, `painted on ${JSON.stringify(info)}`).toBeNull()
      unmount()
    }
  })

  it('C3 CONTROL: a first bar after the listing month (a shallow store), or before it: held', () => {
    arm('M')
    for (const first of ['2016-09-01', '2015-12-01']) {
      _resetBarStoreForTests(); memClear(); arm('M')
      const { result, unmount } = renderHook((q) => useBarSnapshotBars(q), { initialProps: params('M') })
      land('M', months(125, first))
      expect(result.current.bars, `painted a series starting ${first} as whole`).toBeNull()
      unmount()
    }
  })

  it('C4 CONTROL: D starting one session after the listing day: held', () => {
    arm('D')
    const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: params('D') })
    land('D', days(300, '2016-08-05'))
    expect(result.current.bars).toBeNull()
  })

  it('C5 CONTROL: a hold that runs to its bound is counted once, with what it held for', async () => {
    vi.useFakeTimers()
    arm('M')
    const before = tfHoldStats()
    const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: params('M', { _listingInfo: null }) })
    land('M', SERIES.M())
    await wait(TF_SWITCH_EMPTY_HOLD_MS - 200)
    expect(tfHoldStats().bound, 'counted before the bound').toBe(before.bound)
    await wait(400)
    expect(result.current.bars?.length, 'past the bound the held rows paint').toBe(125)
    const after = tfHoldStats()
    expect(after.bound, 'the bound firing was not counted').toBe(before.bound + 1)
    expect(after.last.at(-1)).toMatch(new RegExp(`^${keyOf({ sym: 'YNG', tf: 'M' }).replace(/[|]/g, '\\|')}\\|rows125\\+short\\+(un)?answered\\|\\d+$`))
    await wait(TF_SWITCH_EMPTY_HOLD_MS + 500)
    expect(tfHoldStats().bound, 'counted more than once for one press').toBe(before.bound + 1)
  })
})

describe('wholeFromListing (pure)', () => {
  const rows = (dates) => dates.map(bar)
  it('true only for a final listing read whose period holds the first bar', () => {
    expect(wholeFromListing(rows(months(125)), 'M', IPO)).toBe(true)
    expect(wholeFromListing(rows(weeks(10)), 'W', IPO)).toBe(true)
    expect(wholeFromListing(rows(days(10)), 'D', IPO)).toBe(true)
  })
  it('false for everything else', () => {
    expect(wholeFromListing(rows(months(125)), 'M', null)).toBe(false)
    expect(wholeFromListing(rows(months(125)), 'M', { ...IPO, history_from_first_trade: false }), 'the list_date fallback read as proof').toBe(false)
    expect(wholeFromListing(rows(months(125)), 'M', { list_date: LISTED, first_trade_date: LISTED, first_trade_final: true }), 'a final read without the fact').toBe(false)
    expect(wholeFromListing(rows(months(125)), 'M', { ...IPO, first_trade_date: undefined }), 'list_date stood in for the first trade').toBe(false)
    expect(wholeFromListing(rows(months(125)), 'M', { list_date: LISTED })).toBe(false)
    expect(wholeFromListing(rows(months(125, '2016-09-01')), 'M', IPO)).toBe(false)
    expect(wholeFromListing(rows(weeks(10, '2016-08-12')), 'W', IPO)).toBe(false)
    expect(wholeFromListing(rows(days(10, '2016-08-05')), 'D', IPO)).toBe(false)
    expect(wholeFromListing([], 'M', IPO)).toBe(false)
    expect(wholeFromListing(rows(months(125)), '60', IPO)).toBe(false)
    expect(wholeFromListing([{ t: 1470009600 }], 'M', IPO), 'a numeric key is not a dated bar').toBe(false)
    expect(wholeFromListing(null, 'M', IPO)).toBe(false)
  })
  it('the first TRADE date wins over the listing date (an ETF\'s inception is days before its first session)', () => {
    const etf = { list_date: '2016-07-29', first_trade_date: '2016-08-04', first_trade_final: true, history_from_first_trade: true }
    expect(wholeFromListing(rows(months(125)), 'M', etf)).toBe(true)
    expect(wholeFromListing(rows(days(10)), 'D', etf)).toBe(true)
  })
})
