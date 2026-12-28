// ⛔⛔ (2026-12-15, the live sweep, review-4348 run 2026-12-15T16-32-03-451Z row 438) A DATE JUMP ONTO A WINDOW THE SERVER IS STILL
// WARMING NEVER BLANKS THE PANE. ENOV 5m, Go to 2018-08-03: ENOV took its name in 2022, so the server answered its window
// 503 `warming` (Retry-After 3) for 20 s and more (bars_fetch `_window_warming`, until the window settles empty). The store
// asked again at the Retry-After (+3.08 s, the rig's date-window log), but the jump handed the chart no rows and no hold:
// updateChart's empty arm cleared the frame at once, and the pane stayed blank ("never shown, no message").
//   DW1 (red without the date hold) warming, then rows: the frame on screen is held (never empty and unheld), the window is
//       asked again and the rows paint once, whole. (2026-12-28, ON PURPOSE: one early re-ask after WARMING_PEEK_MS comes before
//       the Retry-After, network `_nextDelay`; it was "no sooner than its Retry-After")
//   DW2 (red without the date hold) warming forever: held, then released at TF_SWITCH_EMPTY_HOLD_MS with the warming error
//       surfaced (the chart's own warming state); after the one early re-ask every ask is where the Retry-After put it, bounded
//   DW3 the normal path: a window that answers at once paints at once, one request, no hold left on
//   DW4 a settled no_data at the date releases the hold at once, with the dated note
//   DW5 CONTROL: a symbol change is no date jump (the symbol hand-off owns it): no hold here
//   DW6 sameSeriesOtherDate: one series at two dates, never another series or the same key
// (the harness is the timeframe press's: useBarSnapshotBars.tfSwitchEmpty.test.jsx, the real hook over a real store)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createBarStore } from '../../data/barStore/index'
import { viewWindowOfDate } from './viewWindow'

const S = vi.hoisted(() => ({ store: null, saved60: null }))
vi.mock('../../data/barStore/index', async (orig) => {
  const m = await orig()
  return { ...m, getBarStore: () => S.store }
})
const { useBarSnapshotBars } = await import('./useBarSnapshotBars')

const SYM = 'SIMH'
const utc = (d, h, m, s = 0) => Date.UTC(2026, 10, d, h, m, s)          // Nov 2026 is EST (UTC-5)
const SWITCH = utc(13, 16, 50, 28)                                         // Fri 11:50:28 ET
const OPEN = (d) => utc(d, 14, 30) / 1000
const px = (ms) => Math.round((100 + Math.sin(ms / 7000) * 2 + (ms % 997) / 1000) * 100) / 100

function agg(tfMin, b, uptoMs) {
  const end = Math.min(uptoMs, (b + tfMin * 60) * 1000 - 1)
  if (end < b * 1000) return null
  let o = px(b * 1000), h = o, l = o, c = o
  for (let ms = b * 1000; ms <= end; ms += 1000) { const p = px(ms); h = Math.max(h, p); l = Math.min(l, p); c = p }
  return { t: b, o, h, l, c, v: 100 }
}
/** RTH buckets of `tfMin` on day `d` (09:30 grid, 6.5 h), closed by `uptoMs`. */
function dayBars(tfMin, d, uptoMs) {
  const out = []
  for (let b = OPEN(d); b < OPEN(d) + 390 * 60; b += tfMin * 60) {
    if ((b + tfMin * 60) * 1000 > uptoMs) break
    const a = agg(tfMin, b, uptoMs); if (a) out.push(a)
  }
  return out
}
/** The server's answer at `nowMs`: today's session only (a few bars), developing bar included. */
function answer(tfMin, nowMs) {
  const bars = []
  for (let b = OPEN(13); b * 1000 <= nowMs; b += tfMin * 60) { const a = agg(tfMin, b, nowMs); if (a) bars.push(a) }
  const nowS = Math.floor(nowMs / 1000)
  const last = bars.at(-1)
  return {
    bars, contract: 1, grid: 'session', session: 'rth', cache_key: `b1:${SYM}:${tfMin}:session`, series_rev: nowMs, history_rev: 7,
    verified_through: nowS - 2, complete_through: null,
    developing: last && last.t + tfMin * 60 > nowS ? { ...last, rev: nowMs } : null, tail_status: 'verified',
  }
}
/** The lake: the four sessions before today plus today's closed buckets (they prove the basis). */
function lakeRows(tfMin, nowMs) {
  const rows = []
  for (const d of [9, 10, 11, 12, 13]) rows.push(...dayBars(tfMin, d, nowMs))
  return rows
}

const NO_IO = {
  memPeekEntry: (sym, tf) => (tf === '60' && S.saved60 ? { bars: S.saved60, savedAt: Date.now() - 60_000 } : null), idbGet: async () => null, idbGetHistoryEntry: async () => null,
  memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {},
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




/** The server: the present key answers today's rows; a window (`to=`) answers per `win`: 'rows' (the date's session at
 *  once), 'warm1' (503 warming, Retry-After `ra` ms, then rows), 'warm' (warming forever), 'nodata' (settled empty). */
function world({ win = 'rows', ra = 3000, restDelayMs = 60 } = {}) {
  let warmLeft = win === 'warm1' ? 1 : Infinity
  const asked = []   // when each window ask left (ms)
  const request = vi.fn((url) => new Promise((resolve, reject) => {
    const tf = Number(/[?&]tf=(\w+)/.exec(url)?.[1])
    if (/[?&]to=/.test(String(url))) {
      asked.push(Date.now())
      if (win === 'nodata') {
        setTimeout(() => resolve({ bars: [], no_data: true, contract: 1, grid: 'session', session: 'rth', series_rev: Date.now(), history_rev: 7, developing: null }), restDelayMs)
        return
      }
      if ((win === 'warm1' || win === 'warm') && warmLeft > 0) {
        warmLeft--
        const e = Object.assign(new Error('HTTP 503'), { status: 503, warming: true, retryAfterMs: ra })
        setTimeout(() => reject(e), restDelayMs)
        return
      }
      const bars = dayBars(tf, 10, Date.now())
      setTimeout(() => resolve({ bars, contract: 1, grid: 'session', session: 'rth', cache_key: `b1:${SYM}:${tf}:session`, series_rev: 1, history_rev: 7,
        verified_through: bars.at(-1).t + tf * 60, complete_through: bars.at(-1).t + tf * 60, developing: null, tail_status: 'verified' }), restDelayMs)
      return
    }
    setTimeout(() => resolve(answer(tf, Date.now())), restDelayMs)
  }))
  const store = createBarStore({
    request, history: null, pushEnabled: () => false,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), io: NO_IO,
  })
  S.store = store
  return { store, request, asked }
}

const DAY = '2026-11-10'
const WINDOW_ROWS = 78   // a 5m regular session

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(SWITCH - 2000); S.saved60 = null })
afterEach(() => { S.store?.dispose(); vi.useRealTimers(); S.saved60 = null })

/** The chart shows SIMH 5m at the present (painted: StockChart notes what it drew in `_shownTfRef`), then Go to DAY. */
async function goToDate(h, p, { sym = SYM } = {}) {
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  h.rerender(p)
  expect(h.result.current.bars?.length, 'the present painted first').toBeGreaterThan(0)
  p._shownTfRef.current = { sym: SYM, tf: '5' }
  const q = { ...p, sym, viewWindow: viewWindowOfDate(DAY, '5') }
  h.rerender(q)
  return q
}
/** Steps of `ms`, `n` times: each render's state, as the chart would read it. */
async function watch(h, q, n, ms) {
  const seen = []
  for (let i = 0; i < n; i++) {
    await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    h.rerender(q)
    const r = h.result.current
    seen.push({ at: (i + 1) * ms, hold: !!r._tfSwitchHold, n: Array.isArray(r.bars) ? r.bars.length : null, warming: !!r.error?.warming })
  }
  return seen
}

describe('a date jump onto a window the server is warming never blanks the pane', () => {
  it('DW1 (red without the date hold) warming, then rows: held, asked again after a second, painted once and whole', async () => {
    const w = world({ win: 'warm1', ra: 3000 })
    const p = params()
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
    const q = await goToDate(h, p)
    const seen = await watch(h, q, 160, 25)   // 4 s
    for (const s of seen) expect(s.hold || s.n > 0, `empty and unheld at +${s.at} ms`).toBe(true)
    // the case is the one it claims: the window answered warming first, and was asked again once
    expect(w.asked.length, 'warming, then one more ask').toBe(2)
    expect(w.asked[1] - w.asked[0], 'the early re-ask, no sooner').toBeGreaterThanOrEqual(1000)
    expect(w.asked[1] - w.asked[0], '...and before the Retry-After').toBeLessThan(1200)
    const painted = seen.filter((s) => s.n > 0)
    expect(painted.length, 'the rows landed inside the bound').toBeGreaterThan(0)
    expect(painted[0].at, 'as soon as the re-ask is answered').toBeLessThan(1400)
    // painted ONCE and WHOLE: every render that drew rows drew the whole window, and the hold was off by then
    for (const s of painted) { expect(s.n).toBe(WINDOW_ROWS); expect(s.hold).toBe(false) }
  })

  it('DW2 (red without the date hold) warming forever: held to the bound, then the warming state; the asks stay bounded', async () => {
    const { TF_SWITCH_EMPTY_HOLD_MS } = await import('./useBarSnapshotBars')
    const w = world({ win: 'warm', ra: 3000 })
    const p = params()
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
    const q = await goToDate(h, p)
    const t0 = Date.now()
    const held = await watch(h, q, Math.floor((TF_SWITCH_EMPTY_HOLD_MS - 100) / 50), 50)
    for (const s of held) expect(s.hold, `held at +${s.at} ms`).toBe(true)
    const after = await watch(h, q, 4, 100)
    expect(after.at(-1).hold, 'released at the bound: no infinite hold').toBe(false)
    expect(after.at(-1).warming, 'the warming state is the chart\'s to show (its own give-up clock)').toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    // asked again all along (the server's fill may still land), once early and then never sooner than before, and bounded
    expect(w.asked.length, 'asked again past the bound').toBeGreaterThanOrEqual(4)
    const after0 = w.asked.map((t) => t - w.asked[0])
    expect(after0[1], 'the early re-ask').toBeLessThan(1200)
    expect(after0[2], 'the second is where it was').toBeGreaterThanOrEqual(2950)
    for (let i = 3; i < w.asked.length; i++) expect(w.asked[i] - w.asked[i - 1], `ask ${i}`).toBeGreaterThanOrEqual(3000)
    expect(w.asked.length).toBeLessThanOrEqual(Math.ceil((Date.now() - t0) / 3000) + 2)
  })

  it('DW3 the normal path: a window that answers at once paints at once, one request, no hold left on', async () => {
    const w = world({ win: 'rows' })
    const p = params()
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
    const q = await goToDate(h, p)
    const seen = await watch(h, q, 40, 25)
    const first = seen.findIndex((s) => s.n > 0)
    expect(first, 'painted').toBeGreaterThanOrEqual(0)
    expect(seen[first].at, 'at its answer (60 ms), not at a bound').toBeLessThanOrEqual(200)
    for (const s of seen.slice(first)) { expect(s.n).toBe(WINDOW_ROWS); expect(s.hold).toBe(false) }
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(w.asked.length, 'a window is read once: no extra request').toBe(1)
  })

  it('DW4 a settled no_data at the date releases the hold at once, with the dated note', async () => {
    world({ win: 'nodata' })
    const p = params()
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
    const q = await goToDate(h, p)
    const seen = await watch(h, q, 12, 25)
    expect(seen.at(-1).hold, 'released by the settled answer, not the bound').toBe(false)
    expect(h.result.current.data).toMatchObject({ no_data: true, reason: 'empty_window', dated: true })
  })

  it('DW5 CONTROL: a symbol change is no date jump (the symbol hand-off owns its hold): no hold here', async () => {
    world({ win: 'warm' })
    const p = params()
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
    const q = await goToDate(h, p, { sym: 'OTHR' })
    const seen = await watch(h, q, 4, 25)
    for (const s of seen) expect(s.hold).toBe(false)
  })
})

describe('sameSeriesOtherDate', () => {
  it('DW6 one series at two dates; never another series, never the same key', async () => {
    const { sameSeriesOtherDate } = await import('./useBarSnapshotBars')
    expect(sameSeriesOtherDate('ENOV_5', 'ENOV_5@to=1533470400')).toBe(true)
    expect(sameSeriesOtherDate('ENOV_5@to=1533470400', 'ENOV_5')).toBe(true)
    expect(sameSeriesOtherDate('ENOV_5@to=1533470400', 'ENOV_5@to=1596628800')).toBe(true)
    expect(sameSeriesOtherDate('ENOV_5', 'ENOV_5')).toBe(false)
    expect(sameSeriesOtherDate('ENOV_5', 'ENOV_15@to=1533470400')).toBe(false)
    expect(sameSeriesOtherDate('GT_5', 'ENOV_5@to=1533470400')).toBe(false)
    expect(sameSeriesOtherDate('ENOV_60', 'ENOV_60e')).toBe(false)
    expect(sameSeriesOtherDate(null, 'ENOV_5@to=1533470400')).toBe(false)
  })
})
