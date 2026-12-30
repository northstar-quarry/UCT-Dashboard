// app/src/components/StockChart.dateNoteLate.test.jsx
//
// ⭐ (2026-12-30, the goal scorecard GOAL1229N) HFA DAILY AT 12/20/2007 AND CNS WEEKLY AT 6/22/2004 SAID "LOADING" FOR GOOD. Both dates are
// before the first bar. The chart's own re-check was on its way when the date was drawn; its answer changed no bar, so nothing rendered again
// and the note was never judged again. The REAL StockChart on the REAL bar store, its next read held back by the test.
//   L1 the re-check ends with the bars already held: the note comes, with no render asked for      L2 while it is out: the loading line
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
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }), useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

const clock = pinWallClock('2026-12-22T22:00:00Z')
afterAll(() => clock.restore())
const SYM = 'HFA', DATE = '2007-12-20'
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
const note = () => document.querySelector('[data-view-date-note]')?.textContent ?? null
const loading = () => document.querySelector('[data-view-date-loading]')?.textContent ?? null
let M, held, asked

/** The daily chart, up and settled at the present. `held`: from then on an answer waits until the test lets it go. */
async function chart() {
  Object.assign(S, { calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] })
  held = null; asked = 0
  localStorage.clear()
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const json = (b) => { const r = { ok: true, status: 200, headers: { get: () => null }, json: async () => b }; r.clone = () => r; return r }
    if (!/\/api\/bars(-history)?\/HFA\?/.test(String(url))) return json({})
    asked++
    if (held) await held.p
    return json({ ticker: SYM, tf: 'D', bars: DAYS, newest_bar_is_forming: false })
  }))
  M = await loadWithBarStore(true, async () => ({ StockChart: (await import('./StockChart')).default, pf: await import('../data/barStore/prefetch'), store: (await import('../data/barStore')).getBarStore() }))
  installRecordingCanvas()
  const at = (date) => <M.StockChart sym={SYM} tf="D" backgroundWarm={false} anchorDate={date} anchorWidth={date ? 12 : null} onAnchorRelease={() => {}} />
  const view = render(at(null))
  expect(await until(() => !!M.pf.settledRows(SYM, 'D') && M.store.network.inflight(`${SYM}_D`) === 0, 20_000), 'the daily rows are settled').toBe(true)
  await wait(300)
  return (date) => act(() => { view.rerender(at(date)) })
}
const holdNext = () => { let go; const p = new Promise((r) => { go = r }); held = { p, go: () => { held = null; go() } }; return held }
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('a date before the first bar, drawn while the chart re-reads its bars', () => {
  it('L1, L2 the loading line while the read is out; it brings nothing new, and the note comes all the same', async () => {
    const go = await chart()
    const gate = holdNext(), n = asked
    act(() => { M.store.network.kick(`${SYM}_D`) })
    await go(DATE)
    expect(M.store.network.inflight(`${SYM}_D`), 'NON-VACUITY: a read is on its way').toBeGreaterThan(0)
    expect(asked, 'NON-VACUITY: and it was asked').toBeGreaterThan(n)
    expect([note(), loading()]).toEqual([null, 'Loading 1D history to 12/20/2007…'])
    await wait(300)
    expect(note(), 'not before the read has ended').toBeNull()
    const rows = M.store.peek(`${SYM}_D`).bars
    gate.go()
    expect(await until(() => note() != null, 3000), `the note never came: ${loading()}`).toBe(true)
    expect(note()).toBe('No 1D bars at 12/20/2007: showing the earliest, 12/1/2026')
    expect(loading()).toBeNull()
    expect(M.store.peek(`${SYM}_D`).bars.length, 'NON-VACUITY: the read brought nothing new').toBe(rows.length)
  }, 60_000)
  it('L3 CONTROL no read on its way: the note at once', async () => {
    const go = await chart()
    await go(DATE)
    expect(await until(() => note() != null, 1000), `${loading()}`).toBe(true)
    expect(note()).toBe('No 1D bars at 12/20/2007: showing the earliest, 12/1/2026')
  }, 60_000)
})
