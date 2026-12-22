// A DATE BEFORE THE SYMBOL'S SERIES STARTS (2026-12-22, the client half of #5858). The server settles such a window empty
// (`no_data`, `no_intraday_history`) with the series' first rows beside it (`earliest`) and, while its series-start rule
// is on, where the series starts (`series_start`). The store reads it as the window's answer (network `_beforeStartRows`).
//   BS1 the date box: the chart is handed the series' FIRST rows (StockChart frames them: "no bars at <date>: showing the
//       earliest"), never the empty note, and the window is asked ONCE (no question every 5 minutes)
//   BS2 a replay at that date never holds a bar after its cutoff: it reads the window as the empty one, with its dated note
//   BS3 CONTROL, a server that states no start (its rule dry): the empty note as before, asked again at NO_DATA_POLL_MS
// (the harness is the date jump's: useBarSnapshotBars.dateWarming.test.jsx, the real hook over a real store)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createBarStore } from '../../data/barStore/index'
import { NO_DATA_POLL_MS } from '../../data/barStore/network'
import { SERIES_START_KEY } from '../../data/barStore/seriesStart'
import { viewWindowOfDate } from './viewWindow'

const S = vi.hoisted(() => ({ store: null }))
vi.mock('../../data/barStore/index', async (orig) => {
  const m = await orig()
  return { ...m, getBarStore: () => S.store }
})
const { useBarSnapshotBars } = await import('./useBarSnapshotBars')

const SYM = 'SIMS'
const utc = (d, h, m, s = 0) => Date.UTC(2026, 10, d, h, m, s)          // Nov 2026 is EST (UTC-5)
const NOW = utc(13, 16, 50, 28)                                            // Fri 11:50:28 ET
const OPEN = (d) => utc(d, 14, 30) / 1000
const DAY = '2026-11-10'                                                   // the date gone to: before the series starts
const OWN = utc(12, 5, 0) / 1000                                           // 00:00 ET Thu 11-12: the current company's first day
/** RTH 5m buckets of day `d`, closed by `uptoMs`. */
function dayBars(d, uptoMs) {
  const out = []
  for (let b = OPEN(d); b < OPEN(d) + 390 * 60 && (b + 300) * 1000 <= uptoMs; b += 300) {
    const c = Math.round((100 + ((b / 300) % 17) * 0.05) * 100) / 100
    out.push({ t: b, o: c, h: c + 0.1, l: c - 0.1, c, v: 100 })
  }
  return out
}
const contract = (extra) => ({ contract: 1, grid: 'session', session: 'rth', cache_key: `b1:${SYM}:5:session`, series_rev: 1, history_rev: 7,
  complete_through: null, developing: null, tail_status: 'verified', ...extra })
const NO_IO = { memPeekEntry: () => null, idbGet: async () => null, idbGetHistoryEntry: async () => null, memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {} }

/** The server. `armed`: its series-start rule is on for the symbol (the contract and the settled answer state it). */
function world({ armed }) {
  const asked = []
  const start = armed ? { series_start: { own: OWN, from: OWN } } : {}
  const request = vi.fn((url) => new Promise((resolve) => {
    if (/[?&]to=/.test(String(url))) {
      asked.push(Date.now())
      setTimeout(() => resolve({ ticker: SYM, tf: '5', bars: [], no_data: true, reason: 'no_intraday_history', window_complete: true,
        earliest: { bars: dayBars(12, Date.now()), proven: false }, ...start }), 60)
      return
    }
    const bars = [...dayBars(12, Date.now()), ...dayBars(13, Date.now())]
    setTimeout(() => resolve({ ticker: SYM, tf: '5', bars, ...contract({ verified_through: Math.floor(Date.now() / 1000) - 2, ...start }) }), 60)
  }))
  S.store = createBarStore({ request, history: null, pushEnabled: () => false, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), io: NO_IO })
  return { asked }
}
function params(over) {
  const ref = (v = null) => ({ current: v })
  return {
    sym: SYM, resolvedTf: '5', _barsTf: '5', _econId: null, showExtended: false, isIntraday: true,
    breadthSeries: false, replayCutoff: null, compareSymbol: null, backgroundWarm: false, deepWarm: false,
    barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '', instFetcher: vi.fn(),
    _pinnedFull: false, _overlayActive: false, barCount: 600, _intradayDeepArmed: false,
    _setIntradayDeepArmed: () => {}, axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(),
    activeTfRef: ref('5'), _onScreenSrcRef: ref(), _shownTfRef: ref(null), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
    _developingBarISO: () => null, _effLivePrice: () => null,
    _intradayDeepBackfillEnabled: () => false, _intradaySmoothSwitchEnabled: () => false,
    _storeDevRef: ref(), _storeDevPaintRef: ref(() => {}),
    ...over,
  }
}
const step = async (h, p, ms) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }); h.rerender(p) }

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW - 2000); try { localStorage.removeItem(SERIES_START_KEY) } catch { /* no storage */ } })
afterEach(() => { S.store?.dispose(); vi.useRealTimers(); try { localStorage.removeItem(SERIES_START_KEY) } catch { /* no storage */ } })

/** The chart shows the symbol at the present, then the date box goes to DAY. */
async function goToDate(h, p) {
  await step(h, p, 2000)
  expect(h.result.current.bars?.length, 'the present painted first').toBeGreaterThan(0)
  p._shownTfRef.current = { sym: SYM, tf: '5' }
  const q = { ...p, viewWindow: viewWindowOfDate(DAY, '5'), anchorDate: DAY, anchorWidth: 200 }
  h.rerender(q)
  return q
}

describe('a date before the series starts', () => {
  it('BS1 the date box is handed the series\' first rows, and the window is asked once', async () => {
    const w = world({ armed: true })
    const p = params()
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
    const q = await goToDate(h, p)
    await step(h, q, 1500)
    const r = h.result.current
    expect(r.bars?.length, 'rows to frame, not an empty pane').toBe(78)
    expect(r.bars[0].t).toBe(OPEN(12))
    expect(r.bars.every((b) => b.t >= OWN)).toBe(true)
    expect(r.data?.no_data, 'not the empty note').toBeFalsy()
    expect(w.asked.length).toBe(1)
    await step(h, q, NO_DATA_POLL_MS + 5000)
    expect(w.asked.length, 'settled: no question every 5 minutes').toBe(1)
    expect(h.result.current.bars?.length).toBe(78)
  })

  it('BS2 a replay at that date holds no bar after its cutoff: the empty window, said as one', async () => {
    const w = world({ armed: true })
    const p = params({ replayCutoff: DAY })
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
    await step(h, p, 3000)
    const r = h.result.current
    expect(w.asked.length).toBe(1)
    expect(r.bars?.length ?? 0, 'no bar of after the cutoff').toBe(0)
    expect(r.data).toMatchObject({ no_data: true, reason: 'empty_window', dated: true, bars: [] })
  })

  it('BS3 CONTROL: a server that states no start keeps the empty note and its 5-minute question', async () => {
    const w = world({ armed: false })
    const p = params()
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
    const q = await goToDate(h, p)
    await step(h, q, 1500)
    const r = h.result.current
    expect(r.bars?.length ?? 0).toBe(0)
    expect(r.data).toMatchObject({ no_data: true, reason: 'empty_window', dated: true })
    expect(w.asked.length).toBe(1)
    await step(h, q, NO_DATA_POLL_MS + 5000)
    expect(w.asked.length, 'asked again, as before').toBe(2)
  })
})
