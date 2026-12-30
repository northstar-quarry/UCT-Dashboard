// app/src/components/StockChart.dateNoteLate.test.jsx
//
// ⭐ (2026-12-30, the goal scorecard GOAL1229N) HFA DAILY AT 12/20/2007 AND CNS WEEKLY AT 6/22/2004 SAID "LOADING" FOR GOOD. Both dates are
// before the first bar. The chart's own re-check was on its way when the date was drawn; its answer changed no bar, so nothing rendered again
// and the note was never judged again. The REAL StockChart on the REAL bar store, its next read held back by the test.
//   L1 the series is proved whole: the note at once, the re-check still out
//   L2 it is not: the loading line while the read is out; it ends with the bars already held, and the note comes with no render asked for
//   L3 CONTROL no re-check on its way: the note at once
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { installRecordingCanvas } from '../testing/stockChartLibraryTrace'

const S = vi.hoisted(() => ({ calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] }))
vi.mock('lightweight-charts', async () => (await import('../testing/stockChartLibraryTrace')).recordingLibrary(S))
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
vi.mock('../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
const R = vi.hoisted(() => ({ n: 0 }))   // the chart's renders: StockChart asks useIsPaid once in each
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }), useIsPaid: () => { R.n++; return false },
  AuthContext: { Provider: ({ children }) => children },
}))

// the store's word that the series is whole (a sealed deep join, a device copy): said by the test, the rest of the page is real
const W = vi.hoisted(() => ({ whole: null }))
vi.mock('./chart/rangeNav', async (orig) => { const m = await orig(); return { ...m, wholeProof: (o) => W.whole ?? m.wholeProof(o) } })

const clock = pinWallClock('2026-12-22T22:00:00Z')
afterAll(() => clock.restore())
/** The two charts of the scorecard: [ticker, timeframe, the typed date, the note]. */
const CASES = [
  ['HFA', 'D', '2007-12-20', 'No 1D bars at 12/20/2007: showing the earliest, 12/1/2026', 'Loading 1D history to 12/20/2007…'],
  ['CNS', 'W', '2004-06-22', 'No 1W bars at 6/22/2004: showing the earliest, 8/3/2026', 'Loading 1W history to 6/22/2004…'],
]
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const until = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await wait(20) } return false }
const DAYS = (() => {
  const out = []
  for (let ms = Date.parse('2026-12-01T00:00:00Z'); ms <= Date.parse('2026-12-22T00:00:00Z'); ms += 86_400_000) {
    const wd = new Date(ms).getUTCDay()
    if (wd !== 0 && wd !== 6) out.push({ t: new Date(ms).toISOString().slice(0, 10), o: 10, h: 10.5, l: 9.5, c: 10 + (out.length % 5) * 0.1, v: 1000 + out.length })
  }
  return out
})()
const WEEKS = Array.from({ length: 21 }, (_, i) => ({ t: new Date(Date.parse('2026-08-03T00:00:00Z') + i * 7 * 86_400_000).toISOString().slice(0, 10), o: 10, h: 10.5, l: 9.5, c: 10 + (i % 5) * 0.1, v: 5000 + i }))
const note = () => document.querySelector('[data-view-date-note]')?.textContent ?? null
const loading = () => document.querySelector('[data-view-date-loading]')?.textContent ?? null
let M, held, asked

/** The chart, up and settled at the present. `held`: from then on an answer waits until the test lets it go. */
async function chart(SYM, TF) {
  Object.assign(S, { calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] })
  held = null; asked = 0
  localStorage.clear()
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const json = (b) => { const r = { ok: true, status: 200, headers: { get: () => null }, json: async () => b }; r.clone = () => r; return r }
    const u = new URL(String(url), 'http://x')
    if (!/^\/api\/bars(-history)?\/(HFA|CNS)$/.test(u.pathname)) return json({})
    const tf = u.searchParams.get('tf')
    if (tf === TF) { asked++; if (held) await held.p }
    return json({ ticker: SYM, tf, bars: tf === 'W' ? WEEKS : tf === 'D' ? DAYS : [], newest_bar_is_forming: false })
  }))
  M = await loadWithBarStore(true, async () => ({ StockChart: (await import('./StockChart')).default, pf: await import('../data/barStore/prefetch'), store: (await import('../data/barStore')).getBarStore() }))
  installRecordingCanvas()
  const at = (date) => <M.StockChart sym={SYM} tf={TF} backgroundWarm={false} anchorDate={date} anchorWidth={date ? 12 : null} onAnchorRelease={() => {}} />
  const view = render(at(null))
  expect(await until(() => !!M.pf.settledRows(SYM, TF) && M.store.network.inflight(`${SYM}_${TF}`) === 0, 20_000), 'the rows are settled').toBe(true)
  await wait(300)
  return (date) => act(() => { view.rerender(at(date)) })
}
const holdNext = () => { let go; const p = new Promise((r) => { go = r }); held = { p, go: () => { held = null; go() } }; return held }
afterEach(() => { W.whole = null; cleanup(); vi.unstubAllGlobals() })

describe.each(CASES)('a date before the first bar, drawn while the chart re-reads its bars: %s %s', (SYM, TF, DATE, SAID, LOADING) => {
  it('L1 its series is proved whole: the note at once, the read still out', async () => {
    W.whole = true
    const go = await chart(SYM, TF)
    const gate = holdNext()
    act(() => { M.store.network.kick(`${SYM}_${TF}`) })
    expect(await until(() => M.store.network.inflight(`${SYM}_${TF}`) > 0, 5000), 'NON-VACUITY: a read is on its way').toBe(true)
    await go(DATE)
    expect(await until(() => note() != null, 1000), `${loading()}`).toBe(true)
    expect(M.store.network.inflight(`${SYM}_${TF}`), 'NON-VACUITY: a read is on its way').toBeGreaterThan(0)
    expect(note()).toBe(SAID)
    gate.go()
  }, 60_000)
  it('L2 its series is not proved whole: the loading line while the read is out; it brings nothing new, and the note comes all the same', async () => {
    W.whole = false
    const go = await chart(SYM, TF)
    const gate = holdNext(), n = asked
    act(() => { M.store.network.kick(`${SYM}_${TF}`) })
    expect(await until(() => M.store.network.inflight(`${SYM}_${TF}`) > 0, 5000), 'NON-VACUITY: a read is on its way').toBe(true)
    await go(DATE)
    expect(M.store.network.inflight(`${SYM}_${TF}`), 'NON-VACUITY: a read is on its way').toBeGreaterThan(0)
    expect(asked, 'NON-VACUITY: and it was asked').toBeGreaterThan(n)
    expect([note(), loading()]).toEqual([null, LOADING])
    // half a second is ten looks. In steps of 20 ms: one long `act` would hold every render back and make one of them. (Two renders of the
    // chart's own are let pass: it is still settling after the jump)
    await until(() => false, 300)
    const renders = R.n
    expect(renders, 'NON-VACUITY: the renders are counted').toBeGreaterThan(0)
    await until(() => false, 500)
    expect(note(), 'not before the read has ended').toBeNull()
    expect(R.n - renders, 'the looks rendered the chart').toBeLessThanOrEqual(2)
    const rows = M.store.peek(`${SYM}_${TF}`).bars
    gate.go()
    expect(await until(() => note() != null, 3000), `the note never came: ${loading()}`).toBe(true)
    expect(note()).toBe(SAID)
    expect(loading()).toBeNull()
    expect(M.store.peek(`${SYM}_${TF}`).bars.length, 'NON-VACUITY: the read brought nothing new').toBe(rows.length)
  }, 60_000)
  it('L3 CONTROL no read on its way: the note at once', async () => {
    const go = await chart(SYM, TF)
    await go(DATE)
    expect(await until(() => note() != null, 1000), `${loading()}`).toBe(true)
    expect(note()).toBe(SAID)
  }, 60_000)
})
